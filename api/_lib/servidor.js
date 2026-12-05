// Utilidades das funções do Vercel (api/). O "_" no nome da pasta impede o
// Vercel de publicar este arquivo como endpoint.
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

let _admin;

/** Cliente com a chave de serviço (ignora RLS). Só no servidor. */
export function admin() {
  if (globalThis.__hmAdmin) return globalThis.__hmAdmin; // testes injetam um falso
  if (_admin) return _admin;
  const url = process.env.SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) throw new Error("Faltam SUPABASE_URL e/ou SUPABASE_SERVICE_ROLE_KEY no ambiente.");
  _admin = createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
  return _admin;
}

export const json = (dados, status = 200, extra = {}) =>
  new Response(JSON.stringify(dados), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });

export const erro = (status, mensagem) => json({ ok: false, erro: mensagem }, status);

/** Lê o corpo JSON com limite de tamanho. Devolve null se inválido. */
export async function corpoJson(request, limiteBytes = 64 * 1024) {
  const texto = await request.text();
  if (texto.length > limiteBytes) return null;
  try { const v = JSON.parse(texto); return v && typeof v === "object" ? v : null; } catch { return null; }
}

export function bearer(request) {
  const h = request.headers.get("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Compara segredos sem vazar tempo. */
export function mesmoSegredo(a, b) {
  if (!a || !b) return false;
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
export const tokenNovo = () => randomBytes(32).toString("base64url");

/** Usuário dono do JWT do Supabase enviado pelo painel (ou null). */
export async function usuarioDoPedido(request) {
  const jwt = bearer(request);
  if (!jwt) return null;
  const { data, error } = await admin().auth.getUser(jwt);
  return error ? null : data.user;
}

export const appUrl = () => (process.env.APP_URL || "https://hidromonitor.vercel.app").replace(/\/$/, "");

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
