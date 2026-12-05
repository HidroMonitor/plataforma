// Cliente do Supabase no navegador. Usa a chave "publishable" (pública por
// natureza): a segurança vem das regras de acesso (RLS) do banco.
// Sem as variáveis VITE_SUPABASE_*, o painel funciona só em demonstração.
import { createClient } from "@supabase/supabase-js";

const URL_SUPA = import.meta.env?.VITE_SUPABASE_URL;
const CHAVE = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY;

let cliente = null;

export const supabaseConfigurado = () => Boolean(URL_SUPA && CHAVE);

export function supa() {
  if (!supabaseConfigurado()) throw new Error("Supabase não configurado (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).");
  if (!cliente) {
    cliente = createClient(URL_SUPA, CHAVE, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        // PKCE: o link de "esqueci a senha" volta com ?code=..., sem brigar
        // com as rotas do painel, que usam o # da URL.
        flowType: "pkce",
      },
    });
  }
  return cliente;
}

/**
 * Chama a Edge Function "convite" (criar / ver / aceitar). Devolve o JSON da
 * resposta; em erro HTTP lança Error com a mensagem que a função mandou.
 */
export async function chamarConvite(corpo) {
  const { data, error } = await supa().functions.invoke("convite", { body: corpo });
  if (error) {
    let msg = "Não foi possível falar com o servidor agora.";
    try { msg = (await error.context.json()).erro || msg; } catch { /* sem corpo */ }
    const e = new Error(msg); e.status = error.context?.status; throw e;
  }
  return data;
}
