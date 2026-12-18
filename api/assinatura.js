import { admin, json, erro, corpoJson, usuarioDoPedido } from "./_lib/servidor.js";
import { asaas } from "./_lib/asaas.js";

/**
 * POST /api/assinatura — assinatura mensal do condomínio no Asaas.
 *   Authorization: Bearer <JWT do Supabase>
 *   { "acao": "situacao",  "condominio_id": "uuid" }                       → sincroniza preço/vencimento e devolve o link da cobrança aberta
 *   { "acao": "assinar",   "condominio_id": "uuid", "cpf_cnpj": "..." }    → cria cliente + assinatura (forma de pagamento: o síndico escolhe no Asaas)
 *   { "acao": "cancelar",  "condominio_id": "uuid" }
 * Só o síndico do condomínio (a equipe pode "situacao"). Preço e meses grátis vêm do banco.
 */
const ACOES = ["situacao", "assinar", "cancelar"];

const hojeBr = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const maisUmDia = (iso) => new Date(Date.parse(iso + "T12:00:00Z") + 86400e3).toISOString().slice(0, 10);

export async function POST(request) {
  const user = await usuarioDoPedido(request);
  if (!user) return erro(401, "entre no painel");
  const corpo = await corpoJson(request, 4 * 1024);
  const acao = corpo?.acao;
  const condId = String(corpo?.condominio_id || "");
  if (!ACOES.includes(acao) || !condId) return erro(400, "pedido inválido");

  const db = admin();
  const { data: eq } = await db.from("equipe").select("user_id").eq("user_id", user.id).maybeSingle();
  const { data: sou } = await db.from("membros").select("papel").eq("user_id", user.id).eq("condominio_id", condId).maybeSingle();
  const sindico = sou?.papel === "sindico";
  if (!(sindico || (eq && acao === "situacao"))) return erro(403, "só o síndico do condomínio gerencia a assinatura");

  const { data: cond } = await db.from("condominios").select("nome").eq("id", condId).maybeSingle();
  if (!cond) return erro(404, "condomínio não encontrado");
  const { data: linha } = await db.from("assinaturas").select("*").eq("condominio_id", condId).maybeSingle();
  const { data: valor } = await db.rpc("valor_mensal", { p_condominio: condId });

  try {
    if (acao === "assinar") return await assinar({ db, user, condId, cond, linha, valor, cpfCnpj: corpo?.cpf_cnpj });
    if (acao === "cancelar") return await cancelar({ db, condId, linha });
    return await situacao({ db, condId, linha, valor });
  } catch (e) {
    console.error("[assinatura]", acao, e.status, e.message);
    return erro(e.status === 400 ? 400 : 502, e.status === 400 ? e.message : "não foi possível falar com o Asaas agora; tente de novo");
  }
}

async function assinar({ db, user, condId, cond, linha, valor, cpfCnpj }) {
  if (linha?.asaas_subscription_id && linha.status !== "cancelada") return erro(409, "este condomínio já tem assinatura");
  const doc = String(cpfCnpj || "").replace(/\D/g, "");
  if (doc.length !== 11 && doc.length !== 14) return erro(400, "informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido");

  let cliente = linha?.asaas_customer_id;
  if (!cliente) {
    cliente = (await asaas("POST", "/customers", { name: cond.nome, email: user.email, cpfCnpj: doc, externalReference: condId })).id;
  }
  // 1º vencimento: logo após os meses grátis (se houver); nunca no passado
  const hoje = hojeBr();
  const vence = linha?.gratis_ate && maisUmDia(linha.gratis_ate) > hoje ? maisUmDia(linha.gratis_ate) : hoje;
  const sub = await asaas("POST", "/subscriptions", {
    customer: cliente, billingType: "UNDEFINED", cycle: "MONTHLY", value: valor, nextDueDate: vence,
    description: `HidroMonitor · ${cond.nome}`, externalReference: condId,
  });
  const { error } = await db.from("assinaturas").upsert({
    condominio_id: condId, status: "aguardando", asaas_customer_id: cliente, asaas_subscription_id: sub.id, atualizado_em: new Date().toISOString(),
  });
  if (error) { console.error("[assinatura] gravar", error); return erro(500, "assinatura criada no Asaas, mas não foi salva; avise a equipe"); }
  return json({ ok: true, link: await linkAberto(sub.id), valor });
}

async function cancelar({ db, condId, linha }) {
  if (!linha?.asaas_subscription_id) return erro(404, "não há assinatura para cancelar");
  await asaas("DELETE", `/subscriptions/${linha.asaas_subscription_id}`);
  await db.from("assinaturas").update({ status: "cancelada", asaas_subscription_id: null, atualizado_em: new Date().toISOString() }).eq("condominio_id", condId);
  return json({ ok: true });
}

async function situacao({ db, condId, linha, valor }) {
  if (!linha?.asaas_subscription_id || linha.status === "cancelada") return json({ ok: true, link: null, valor });
  const id = linha.asaas_subscription_id;
  const sub = await asaas("GET", `/subscriptions/${id}`);
  if (sub.deleted || sub.status === "INACTIVE" || sub.status === "EXPIRED") {
    await db.from("assinaturas").update({ status: "cancelada", asaas_subscription_id: null, atualizado_em: new Date().toISOString() }).eq("condominio_id", condId);
    return json({ ok: true, link: null, valor });
  }
  // O Asaas não repassa valor/vencimento novos às cobranças já criadas (updatePendingPayments não pega):
  // atualizamos cada cobrança aberta. Meses grátis resgatados depois de assinar empurram o 1º vencimento.
  const quer = linha.status === "aguardando" && linha.gratis_ate ? maisUmDia(linha.gratis_ate) : null;
  const { data: abertas } = await asaas("GET", `/subscriptions/${id}/payments?status=PENDING`);
  for (const p of abertas || []) {
    const mudar = {};
    if (Number(p.value) !== Number(valor)) mudar.value = valor;
    if (quer && p.dueDate < quer) mudar.dueDate = quer;
    if (Object.keys(mudar).length) await asaas("PUT", `/payments/${p.id}`, mudar);
  }
  const novoVence = quer && quer > sub.nextDueDate ? quer : null;
  if (Number(sub.value) !== Number(valor) || novoVence) {
    await asaas("PUT", `/subscriptions/${id}`, { value: valor, ...(novoVence && { nextDueDate: novoVence }) });
  }
  return json({ ok: true, link: await linkAberto(id), valor });
}

/** Link (fatura do Asaas) da cobrança ainda não paga: é nele que o síndico escolhe Pix, boleto ou cartão. */
async function linkAberto(subId) {
  const { data } = await asaas("GET", `/subscriptions/${subId}/payments?status=PENDING`);
  const abertas = (data || []).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const vencida = await asaas("GET", `/subscriptions/${subId}/payments?status=OVERDUE`);
  return vencida.data?.[0]?.invoiceUrl || abertas[0]?.invoiceUrl || null;
}
