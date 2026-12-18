// Cliente mínimo da API v3 do Asaas. Sandbox × produção só por ambiente:
//   ASAAS_API_KEY  chave de API (sandbox ou real)
//   ASAAS_URL      https://api-sandbox.asaas.com/v3  (padrão)  |  https://api.asaas.com/v3
// Testes trocam o fetch por globalThis.__hmFetch.

export async function asaas(metodo, caminho, corpo) {
  const chave = process.env.ASAAS_API_KEY;
  if (!chave) throw new Error("Falta ASAAS_API_KEY no ambiente.");
  const base = (process.env.ASAAS_URL || "https://api-sandbox.asaas.com/v3").replace(/\/$/, "");
  const f = globalThis.__hmFetch || fetch;
  const pedir = () => f(base + caminho, {
    method: metodo,
    headers: { "content-type": "application/json", access_token: chave, "user-agent": "HidroMonitor" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  let r = await pedir();
  // o sandbox dá 500 passageiro logo depois de criar assinatura; repetir só o que não cria nada
  if (r.status >= 500 && metodo !== "POST") r = await pedir();
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(dados?.errors?.[0]?.description || `Asaas respondeu ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return dados;
}
