/**
 * Utilitários do funil que só rodam no servidor.
 *
 * Fica em api/_lib/ (o "_" impede o Vercel de publicar este arquivo como
 * endpoint). A chave de serviço só é lida aqui, no servidor.
 */

import { createClient } from "@supabase/supabase-js";

let _db;

/** Cliente do Supabase com a chave de serviço (ignora RLS — só no servidor). */
export function bancoAdmin() {
  if (_db) return _db;
  const url = process.env.SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) {
    throw new Error(
      "Faltam SUPABASE_URL e/ou SUPABASE_SERVICE_ROLE_KEY nas variáveis de ambiente do Vercel.",
    );
  }
  _db = createClient(url, chave, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
  return _db;
}

/**
 * Zera o último trecho do IP. `189.45.12.77` vira `189.45.12.0`.
 *
 * Mantém a utilidade analítica (dá para separar regiões e perceber acessos
 * repetidos da mesma rede) sem guardar um endereço que identifique uma pessoa
 * específica — o que reduz bastante a exposição na LGPD.
 */
export function mascararIp(ip) {
  if (!ip) return null;
  const limpo = ip.trim();
  if (!limpo) return null;

  // IPv6: preserva os quatro primeiros grupos (a rede), descarta o resto.
  if (limpo.includes(":")) {
    const grupos = limpo.split(":").filter(Boolean).slice(0, 4);
    return grupos.length ? `${grupos.join(":")}::` : null;
  }

  const partes = limpo.split(".");
  if (partes.length !== 4) return null;
  return `${partes[0]}.${partes[1]}.${partes[2]}.0`;
}

/**
 * Lê IP, cidade e país dos cabeçalhos que o Vercel adiciona a cada requisição
 * (`x-vercel-ip-*`; a cidade vem codificada para URL). Se faltar algum, o campo
 * fica nulo e o resto segue normalmente.
 */
export function localDaRequisicao(request) {
  const cabecalho = (nome) => request.headers.get(nome);

  const ipBruto =
    cabecalho("x-real-ip") ?? cabecalho("x-forwarded-for")?.split(",")[0] ?? null;

  const cidade = cabecalho("x-vercel-ip-city");

  return {
    ip_mascarado: mascararIp(ipBruto),
    cidade: cidade ? decodeURIComponent(cidade) : null,
    pais: cabecalho("x-vercel-ip-country") ?? null,
  };
}

/** Corta o texto no limite e devolve nulo quando vem vazio. */
export function texto(valor, limite) {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim().slice(0, limite);
  return limpo === "" ? null : limpo;
}

/** Aceita só número dentro da faixa; qualquer outra coisa vira nulo. */
export function inteiro(valor, minimo, maximo) {
  const n = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(n)) return null;
  const arredondado = Math.round(n);
  if (arredondado < minimo || arredondado > maximo) return null;
  return arredondado;
}

/** Igual a `inteiro`, mas preserva casas decimais (pixel ratio, memória). */
export function decimal(valor, minimo, maximo) {
  const n = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(n)) return null;
  if (n < minimo || n > maximo) return null;
  return Math.round(n * 100) / 100;
}

/** Só deixa passar valores de uma lista fechada — evita lixo vindo do cliente. */
export function dentreOpcoes(valor, opcoes) {
  return typeof valor === "string" && opcoes.includes(valor) ? valor : null;
}

export const TIPOS_APARELHO = ["celular", "tablet", "computador"];

/** Resposta padrão: o rastreio nunca devolve erro que possa travar a página. */
export function respostaOk(extra = {}) {
  return new Response(JSON.stringify({ ok: true, ...extra }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
