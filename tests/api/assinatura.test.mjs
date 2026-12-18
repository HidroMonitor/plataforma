// /api/assinatura e /api/asaas-webhook sem rede: Supabase e Asaas são falsos.
// Uso: npm run test:api
let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));

const COND = "c0000000-0000-0000-0000-000000000001";
const tabelas = { equipe: [], membros: [{ user_id: "u1", condominio_id: COND, papel: "sindico" }], condominios: [{ id: COND, nome: "Aurora" }], assinaturas: [] };
const filtrar = (linhas, fs) => linhas.filter((l) => fs.every(([k, v]) => l[k] === v));
let valor = 24;
const usuarios = { "jwt-sindico": { id: "u1", email: "sin@x.com" }, "jwt-outro": { id: "u9", email: "o@x.com" } };
globalThis.__hmAdmin = {
  auth: { async getUser(jwt) { return usuarios[jwt] ? { data: { user: usuarios[jwt] }, error: null } : { data: {}, error: { message: "x" } }; } },
  rpc: async (n, p) => {
    if (n === "valor_mensal") return { data: valor, error: null };
    if (n === "pode_administrar") {
      const sin = tabelas.membros.some((m) => m.user_id === p.p_usuario && m.condominio_id === p.p_condominio && m.papel === "sindico" && (!m.valido_ate || m.valido_ate > new Date().toISOString()));
      const eqp = tabelas.equipe.some((e) => e.user_id === p.p_usuario);
      return { data: (["sindico", "qualquer"].includes(p.p_modo) && sin) || (["equipe", "qualquer"].includes(p.p_modo) && eqp), error: null };
    }
    return { data: null, error: { message: "?" } };
  },
  from(t) {
    const fs = []; let op = null; let dados = null;
    const q = {
      select() { op ||= "select"; return q; },
      eq(k, v) { fs.push([k, v]); return q; },
      update(d) { op = "update"; dados = d; return q; },
      upsert(d) { tabelas[t] = tabelas[t].filter((l) => l.condominio_id !== d.condominio_id).concat({ ...tabelas[t].find((l) => l.condominio_id === d.condominio_id), ...d }); return Promise.resolve({ error: null }); },
      maybeSingle: async () => ({ data: filtrar(tabelas[t], fs)[0] || null }),
      then(res) {
        const linhas = filtrar(tabelas[t], fs);
        if (op === "update") linhas.forEach((l) => Object.assign(l, dados));
        return Promise.resolve({ data: linhas.map((l) => ({ condominio_id: l.condominio_id })), error: null }).then(res);
      },
    };
    return q;
  },
};
process.env.ASAAS_API_KEY = "chave-falsa"; process.env.ASAAS_WEBHOOK_TOKEN = "token-do-webhook-com-tamanho";

// Asaas falso: guarda o que recebeu
const chamadas = [];
const sub = { id: "sub_1", value: 24, nextDueDate: "2099-01-10", status: "ACTIVE" };
const pagamentos = [{ id: "pay_1", value: 24, dueDate: "2099-01-10", invoiceUrl: "https://sandbox.asaas.com/i/abc" }];
globalThis.__hmFetch = async (url, o) => {
  const caminho = url.replace("https://api-sandbox.asaas.com/v3", ""); const corpo = o.body ? JSON.parse(o.body) : null;
  chamadas.push([o.method, caminho, corpo, o.headers.access_token]);
  const r = (d, status = 200) => ({ ok: status < 400, status, json: async () => d });
  if (o.method === "POST" && caminho === "/customers") return corpo.cpfCnpj === "11111111111" ? r({ errors: [{ description: "CPF inválido" }] }, 400) : r({ id: "cus_1" });
  if (o.method === "POST" && caminho === "/subscriptions") { Object.assign(sub, { value: corpo.value, nextDueDate: corpo.nextDueDate }); pagamentos[0].dueDate = corpo.nextDueDate; pagamentos[0].value = corpo.value; return r(sub); }
  if (o.method === "GET" && caminho === "/subscriptions/sub_1") return r(sub);
  if (o.method === "PUT" && caminho === "/subscriptions/sub_1") { Object.assign(sub, corpo); return r(sub); }
  if (o.method === "PUT" && caminho === "/payments/pay_1") { Object.assign(pagamentos[0], corpo); return r(pagamentos[0]); }
  if (o.method === "DELETE" && caminho === "/subscriptions/sub_1") return r({ deleted: true });
  if (caminho.startsWith("/subscriptions/sub_1/payments?status=PENDING")) return r({ data: pagamentos });
  if (caminho.startsWith("/subscriptions/sub_1/payments?status=OVERDUE")) return r({ data: [] });
  return r({}, 404);
};

const { POST: assinatura } = await import("../../api/assinatura.js");
const { POST: webhook } = await import("../../api/asaas-webhook.js");
const pedir = (corpo, jwt = "jwt-sindico") => assinatura(new Request("http://x/api", { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: JSON.stringify(corpo) }));
const base = { condominio_id: COND };
const dia = (mais) => new Date(Date.now() + mais * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const hoje = dia(0);

check((await assinatura(new Request("http://x", { method: "POST", body: "{}" }))).status === 401, "sem login deveria dar 401");
check((await pedir({ ...base, acao: "assinar", cpf_cnpj: "12345678000195" }, "jwt-outro")).status === 403, "quem não é síndico deveria dar 403");
tabelas.membros[0].valido_ate = "2020-01-01T00:00:00Z";
check((await pedir({ ...base, acao: "situacao" })).status === 403, "síndico com mandato vencido deveria dar 403");
delete tabelas.membros[0].valido_ate;
check((await pedir({ ...base, acao: "voar" })).status === 400, "ação desconhecida deveria dar 400");
check((await pedir({ ...base, acao: "assinar", cpf_cnpj: "123" })).status === 400, "CPF/CNPJ curto deveria dar 400");
check(chamadas.length === 0, "nada deveria ir ao Asaas antes das validações");
let r = await pedir({ ...base, acao: "assinar", cpf_cnpj: "11111111111" });
check(r.status === 400 && (await r.json()).erro === "CPF inválido", "erro de CPF do Asaas deveria chegar ao síndico");

// assinar com 3 meses grátis: 1º vencimento = dia seguinte ao fim do grátis
const ate = dia(90);
tabelas.assinaturas.push({ condominio_id: COND, status: "sem_plano", gratis_ate: ate });
r = await pedir({ ...base, acao: "assinar", cpf_cnpj: "12.345.678/0001-95" });
const d = await r.json();
const cria = chamadas.find((c) => c[1] === "/subscriptions" && c[0] === "POST");
check(r.status === 200 && d.link === "https://sandbox.asaas.com/i/abc" && d.valor === 24, `assinar: ${r.status} ${JSON.stringify(d)}`);
check(cria[2].billingType === "UNDEFINED" && cria[2].cycle === "MONTHLY" && cria[2].value === 24 && cria[2].externalReference === COND, "assinatura deveria ser mensal, valor do banco, forma livre");
check(cria[2].nextDueDate > ate && cria[2].nextDueDate > hoje, `1º vencimento deveria ser depois do grátis (${cria[2].nextDueDate} vs ${ate})`);
check(cria[3] === "chave-falsa", "deveria mandar a chave no header access_token");
check(chamadas.findLast((c) => c[1] === "/customers")[2].cpfCnpj === "12345678000195", "CPF/CNPJ deveria ir só com dígitos");
check(tabelas.assinaturas[0].status === "aguardando" && tabelas.assinaturas[0].asaas_subscription_id === "sub_1" && tabelas.assinaturas[0].gratis_ate === ate, "linha deveria ficar aguardando, com o grátis preservado");
check((await pedir({ ...base, acao: "assinar", cpf_cnpj: "12345678000195" })).status === 409, "assinar de novo deveria dar 409");

// unidades mudaram: situação ajusta o valor no Asaas
valor = 30; chamadas.length = 0;
await pedir({ ...base, acao: "situacao" });
check(sub.value === 30 && pagamentos[0].value === 30, "valor novo deveria ir para a assinatura E para a cobrança aberta");
// mais meses grátis antes do 1º pagamento: empurra o vencimento (assinatura e cobrança aberta)
const ate2 = dia(200);
tabelas.assinaturas[0].gratis_ate = ate2; chamadas.length = 0;
await pedir({ ...base, acao: "situacao" });
check(sub.nextDueDate > ate2 && pagamentos[0].dueDate === sub.nextDueDate, "vencimento deveria ir para depois do novo grátis");
chamadas.length = 0; await pedir({ ...base, acao: "situacao" });
check(!chamadas.some((c) => c[0] === "PUT"), "sem mudança, não deveria alterar nada no Asaas");

// webhook
const hook = (corpo, token = "token-do-webhook-com-tamanho") => webhook(new Request("http://x", { method: "POST", headers: { "asaas-access-token": token }, body: JSON.stringify(corpo) }));
check((await hook({}, "errado")).status === 401, "webhook sem token certo deveria dar 401");
await hook({ event: "PAYMENT_RECEIVED", payment: { subscription: "sub_1" } });
check(tabelas.assinaturas[0].status === "ativa", "pagamento deveria ativar");
await hook({ event: "PAYMENT_OVERDUE", payment: { subscription: "sub_1" } });
check(tabelas.assinaturas[0].status === "inadimplente", "atraso deveria marcar inadimplente");
r = await hook({ event: "PAYMENT_CREATED", payment: { subscription: "sub_1" } });
check((await r.json()).ignorado && tabelas.assinaturas[0].status === "inadimplente", "evento sem efeito deveria ser ignorado");
await hook({ event: "PAYMENT_CONFIRMED", payment: { subscription: "outra" } });
check(tabelas.assinaturas[0].status === "inadimplente", "assinatura desconhecida não deveria mexer em ninguém");

// cancelar
r = await pedir({ ...base, acao: "cancelar" });
check(r.status === 200 && tabelas.assinaturas[0].status === "cancelada" && !tabelas.assinaturas[0].asaas_subscription_id, "cancelar deveria limpar a assinatura");
check((await pedir({ ...base, acao: "cancelar" })).status === 404, "cancelar sem assinatura deveria dar 404");

console.log(`assinatura (api): ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log("  ✗", f);
process.exit(falhas.length ? 1 : 0);
