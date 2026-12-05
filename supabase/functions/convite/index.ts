// Edge Function "convite" (Supabase): substitui /api/convites do Vercel, que
// dependia da chave secreta configurada lá. Aqui a chave de serviço já vem
// no ambiente da função.
//
// POST { acao: "criar", condominio_id, email, papel, unidade_id, origem }
//      (com o login do síndico/equipe) → { ok, link, enviado }
// POST { acao: "ver", token }                     → dados do convite
// POST { acao: "aceitar", token, senha, nome }    → cria a conta (se preciso) e libera o acesso
//
// E-mail: se os segredos RESEND_API_KEY e EMAIL_REMETENTE existirem, o convite
// sai por e-mail; senão volta só o link para copiar.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const URL_SUPA = Deno.env.get("SUPABASE_URL")!;
const SERVICO = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const ORIGENS = [/^https:\/\/hidromonitor\.vercel\.app$/, /^https:\/\/hidromonitor[\w-]*\.vercel\.app$/, /^http:\/\/localhost:\d+$/];
const APP_PADRAO = Deno.env.get("APP_URL") ?? "https://hidromonitor.vercel.app";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const erro = (status: number, msg: string) => json({ ok: false, erro: msg }, status);
const admin = () => createClient(URL_SUPA, SERVICO, { auth: { persistSession: false } });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function enviarEmail(para: string, assunto: string, texto: string, html: string) {
  const chave = Deno.env.get("RESEND_API_KEY"), de = Deno.env.get("EMAIL_REMETENTE");
  if (!chave || !de) return { enviado: false, aviso: "e-mail automático ainda não configurado" };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: de, to: [para], subject: assunto, text: texto, html }),
    });
    if (!r.ok) return { enviado: false, aviso: `falha no envio (${r.status})` };
    return { enviado: true };
  } catch {
    return { enviado: false, aviso: "falha no envio" };
  }
}

function emailConvite(onde: string, link: string, papel: string) {
  const titulo = papel === "sindico" ? "Seu acesso de síndico ao HidroMonitor" : "Seu acesso ao painel de água";
  const p = (t: string) => `<p style="margin:0 0 14px;font:16px/1.55 Arial,sans-serif;color:#0f2440">${esc(t)}</p>`;
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#e8effb;padding:24px">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px">
    <tr><td style="padding:28px 28px 8px;font:700 20px Arial,sans-serif;color:#1e4fa6">Hidro<span style="color:#008bcc">Monitor</span></td></tr>
    <tr><td style="padding:8px 28px 28px">
      <h1 style="margin:0 0 14px;font:700 22px/1.25 Arial,sans-serif;color:#0f2440">${esc(titulo)}</h1>
      ${p(`Você foi convidado para acompanhar o consumo de água em ${onde}.`)}${p("O link vale por 7 dias.")}
      <p style="margin:22px 0 0"><a href="${esc(link)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#5b9bff;color:#00142b;font:600 15px Arial,sans-serif;text-decoration:none">Criar minha senha</a></p>
    </td></tr>
  </table></body></html>`;
  const texto = `Você foi convidado para acompanhar o consumo de água em ${onde}.\n\nCrie sua senha: ${link}\n\nO link vale por 7 dias.`;
  return { assunto: `Convite para o painel de água · ${onde}`, texto, html };
}

async function criar(req: Request, c: Record<string, unknown>) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return erro(401, "entre no painel para convidar");
  const comoUsuario = createClient(URL_SUPA, ANON || SERVICO, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: { user } } = await comoUsuario.auth.getUser(auth.slice(7));
  if (!user) return erro(401, "sessão expirada; entre de novo");

  // a função do banco confere a permissão com o login de quem chamou
  const { data, error } = await comoUsuario.rpc("criar_convite", {
    p_condominio: c.condominio_id, p_email: String(c.email ?? ""),
    p_papel: c.papel === "sindico" ? "sindico" : "morador", p_unidade: c.unidade_id ?? null,
  });
  if (error) return erro(error.code === "42501" ? 403 : 400, error.message);

  const origem = String(c.origem ?? "");
  const base = ORIGENS.some((re) => re.test(origem)) ? origem : APP_PADRAO;
  const link = `${base}/app/#/convite/${data.token}`;
  const onde = data.unidade ? `Apto ${data.unidade} · ${data.condominio}` : data.condominio;
  const m = emailConvite(onde, link, data.papel);
  const envio = await enviarEmail(data.email, m.assunto, m.texto, m.html);
  return json({ ok: true, link, email: data.email, ...envio });
}

async function ver(c: Record<string, unknown>) {
  const token = String(c.token ?? "");
  if (token.length < 20) return erro(400, "convite inválido");
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const { data } = await admin().from("convites")
    .select("email, papel, expira_em, aceito_em, condominios(nome), unidades(codigo)")
    .eq("token_hash", hash).maybeSingle();
  if (!data) return erro(404, "convite não encontrado");
  if (data.aceito_em) return erro(410, "este convite já foi usado; entre com seu e-mail e senha");
  if (new Date(data.expira_em) < new Date()) return erro(410, "este convite expirou; peça outro ao síndico");
  const { data: existe } = await admin().rpc("usuario_por_email", { p_email: data.email });
  // deno-lint-ignore no-explicit-any
  const d = data as any;
  return json({ ok: true, email: d.email, papel: d.papel, condominio: d.condominios?.nome, unidade: d.unidades?.codigo ?? null, conta_existente: Boolean(existe) });
}

async function aceitar(c: Record<string, unknown>) {
  const token = String(c.token ?? ""), senha = String(c.senha ?? "");
  const nome = String(c.nome ?? "").trim().slice(0, 80) || null;
  if (token.length < 20) return erro(400, "convite inválido");
  const db = admin();
  const r = await ver({ token });
  if (r.status !== 200) return r;
  const info = await r.json();

  let { data: userId } = await db.rpc("usuario_por_email", { p_email: info.email });
  const existente = Boolean(userId);
  if (!existente) {
    if (senha.length < 8) return erro(400, "a senha precisa de pelo menos 8 caracteres");
    const { data, error } = await db.auth.admin.createUser({ email: info.email, password: senha, email_confirm: true, user_metadata: { nome } });
    if (error) { console.error("[convite] criar conta", error); return erro(500, "não foi possível criar a conta"); }
    userId = data.user.id;
  }
  const { data: res, error } = await db.rpc("aceitar_convite", { p_token: token, p_usuario: userId, p_nome: nome });
  if (error) { console.error("[convite] aceitar", error); return erro(500, "não foi possível liberar o acesso"); }
  if (!res?.ok) return erro(410, res?.erro ?? "convite inválido");
  return json({ ok: true, email: info.email, existente });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return erro(405, "use POST");
  let c: Record<string, unknown>;
  try { c = await req.json(); } catch { return erro(400, "JSON inválido"); }
  try {
    if (c.acao === "criar") return await criar(req, c);
    if (c.acao === "ver") return await ver(c);
    if (c.acao === "aceitar") return await aceitar(c);
    return erro(400, "ação desconhecida");
  } catch (e) {
    console.error("[convite]", e);
    return erro(500, "erro interno");
  }
});
