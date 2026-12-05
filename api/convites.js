import { admin, json, erro, corpoJson, usuarioDoPedido, sha256, tokenNovo, appUrl } from "./_lib/servidor.js";
import { enviarEmail, layoutEmail } from "./_lib/email.js";

/**
 * POST /api/convites — o síndico convida um morador (ou a equipe convida um síndico).
 *   Authorization: Bearer <JWT do Supabase>   { "email": "...", "unidade_id": "uuid" }
 *   (síndico: { "email": "...", "condominio_id": "uuid", "papel": "sindico" } — só a equipe)
 * Resposta: { ok, enviado, link } — o link volta sempre, para o síndico poder
 * copiar e mandar por outro meio se o e-mail não estiver configurado.
 *
 * GET /api/convites?token=... — dados do convite para a tela de aceite.
 */
const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function POST(request) {
  const user = await usuarioDoPedido(request);
  if (!user) return erro(401, "entre no painel para convidar");
  const corpo = await corpoJson(request, 8 * 1024);
  const email = String(corpo?.email || "").trim().toLowerCase();
  const papel = corpo?.papel === "sindico" ? "sindico" : "morador";
  if (!EMAIL_OK.test(email)) return erro(400, "e-mail inválido");

  const db = admin();
  let condominioId; let unidade = null;
  if (papel === "morador") {
    const { data } = await db.from("unidades").select("id, codigo, condominio_id, condominios(nome)").eq("id", corpo?.unidade_id || "").maybeSingle();
    if (!data) return erro(400, "unidade não encontrada");
    unidade = data; condominioId = data.condominio_id;
  } else {
    condominioId = corpo?.condominio_id;
  }

  // permissão: síndico do condomínio (morador) ou equipe (síndico)
  const { data: equipe } = await db.from("equipe").select("user_id").eq("user_id", user.id).maybeSingle();
  const { data: sou } = await db.from("membros").select("papel").eq("user_id", user.id).eq("condominio_id", condominioId || "").maybeSingle();
  const pode = equipe || (papel === "morador" && sou?.papel === "sindico");
  if (!pode) return erro(403, papel === "sindico" ? "só a equipe HidroMonitor convida síndicos" : "só o síndico do condomínio pode convidar");

  const { data: cond } = await db.from("condominios").select("nome").eq("id", condominioId || "").maybeSingle();
  if (!cond) return erro(400, "condomínio não encontrado");

  const token = tokenNovo();
  const { error } = await db.from("convites").insert({
    condominio_id: condominioId, unidade_id: unidade?.id ?? null, papel, email, token_hash: sha256(token), criado_por: user.id,
  });
  if (error) { console.error("[convites]", error); return erro(500, "não foi possível criar o convite"); }

  const link = `${appUrl()}/app/#/convite/${token}`;
  const onde = unidade ? `Apto ${unidade.codigo} · ${cond.nome}` : cond.nome;
  const envio = await enviarEmail({
    para: email,
    assunto: `Convite para o painel de água · ${onde}`,
    texto: `Você foi convidado para acompanhar o consumo de água em ${onde}.\n\nCrie sua senha: ${link}\n\nO link vale por 7 dias.`,
    html: layoutEmail({
      titulo: "Seu acesso ao painel de água",
      paragrafos: [`Você foi convidado para acompanhar o consumo de água em ${onde}.`, "O link vale por 7 dias."],
      botao: { href: link, texto: "Criar minha senha" },
    }),
  });
  return json({ ok: true, enviado: envio.enviado, link, aviso: envio.enviado ? undefined : envio.erro });
}

export async function GET(request) {
  const token = new URL(request.url).searchParams.get("token") || "";
  if (token.length < 20) return erro(400, "convite inválido");
  const { data } = await admin()
    .from("convites")
    .select("email, papel, expira_em, aceito_em, condominios(nome), unidades(codigo)")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  if (!data) return erro(404, "convite não encontrado");
  if (data.aceito_em) return erro(410, "este convite já foi usado; entre com seu e-mail e senha");
  if (new Date(data.expira_em) < new Date()) return erro(410, "este convite expirou; peça outro ao síndico");
  return json({ ok: true, email: data.email, papel: data.papel, condominio: data.condominios?.nome, unidade: data.unidades?.codigo ?? null });
}
