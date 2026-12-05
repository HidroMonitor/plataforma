// Estado editável do painel (status dos alertas, valor da conta, regras) e as
// ações que o mudam.
//   - demonstração: tudo fica no navegador (localStorage)
//   - modo real: as ações gravam no Supabase; no navegador ficam só conveniências
//     (perfil escolhido, layout dos widgets, meta do morador)
import * as D from "./data.js";
import { supa } from "./supabase.js";

const CHAVE = "hm-painel-v1";

function ler() {
  try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; }
}
function gravar(s) {
  try { localStorage.setItem(CHAVE, JSON.stringify(s)); } catch { /* modo privado: segue só na memória */ }
}

const salvo = ler();

export const estado = {
  perfil: salvo.perfil || null, // "sindico" | "morador" | null (não entrou)
  meta: salvo.meta ?? 6000,      // meta mensal do morador, em litros
  layouts: salvo.layouts || {},  // painéis de widgets montados por cada perfil
  sessao: null,                  // sessão do Supabase (modo real)
  condominioId: null,            // condomínio carregado (modo real)
  alertas: [],
  conta: {},
  regras: {},
};

/** Monta o estado a partir da fonte de dados atual (chamar depois de D.aplicar). */
export function iniciarEstado() {
  const demo = D.modo === "demo";
  if (demo && salvo.predio) Object.assign(D.predio, salvo.predio);
  estado.alertas = D.alertas.map((a) => ({ ...a, status: demo ? (salvo.alertas?.[a.id] ?? a.status) : a.status }));
  estado.conta = { ...D.conta, ...(demo ? salvo.conta : {}) };
  estado.regras = { ...D.regras, ...(demo ? salvo.regras : {}), canais: { ...D.regras.canais, ...(demo ? salvo.regras?.canais : {}) } };
}
iniciarEstado();

export function salvar() {
  const demo = D.modo === "demo";
  Object.assign(salvo, {
    perfil: estado.perfil,
    meta: estado.meta,
    layouts: estado.layouts,
    ...(demo ? {
      alertas: Object.fromEntries(estado.alertas.map((a) => [a.id, a.status])),
      conta: estado.conta,
      regras: estado.regras,
      predio: { nome: D.predio.nome, endereco: D.predio.endereco, fechamentoDia: D.predio.fechamentoDia },
    } : {}),
  });
  gravar(salvo);
}

export const alertasAbertos = () => estado.alertas.filter((a) => a.status !== "resolvido");
export const alertasDaUnidade = (id) => estado.alertas.filter((a) => a.unidade === id);

/**
 * Rateio: a parte da área comum é dividida igualmente; o resto, pelo consumo
 * medido de cada unidade no ciclo. Total e número de unidades vêm do resumo do
 * prédio (no modo real o morador só enxerga a própria unidade).
 */
export function rateio() {
  const { valor, areaComumPct } = estado.conta;
  const fixo = (valor * areaComumPct) / 100;
  const variavel = valor - fixo;
  const total = D.resumo.litros;
  const n = Math.max(1, D.resumo.unidades);
  const porUnidade = D.unidades.map((u) => {
    const parteFixa = fixo / n;
    const parteVar = total ? (variavel * u.mes) / total : 0;
    return { id: u.id, litros: u.mes, fixo: parteFixa, variavel: parteVar, total: parteFixa + parteVar, igual: valor / n };
  });
  return { valor, fixo, variavel, totalLitros: total, porUnidade, precoM3: total ? variavel / (total / 1000) : 0 };
}

// ---------------- Ações que gravam ----------------

/** Muda o status de um alerta. Lança erro se o banco recusar (o estado volta). */
export async function definirStatusAlerta(id, status) {
  // alertas não podem ser ignorados: só "Estou vendo"; quem fecha é o sistema
  if (status !== "reconhecido") throw new Error("Alertas fecham sozinhos quando o problema acaba.");
  const a = estado.alertas.find((x) => x.id === id);
  if (!a) return;
  const antes = a.status;
  a.status = status;
  if (D.modo === "demo") { salvar(); return; }
  const { error } = await supa().rpc("mudar_status_alerta", { p_alerta: id, p_status: status });
  if (error) { a.status = antes; throw new Error(error.message); }
}

let esperaConta = 0;
/** Valor da conta e % da área comum (o rateio chama a cada tecla: grava com folga). */
export function salvarConta() {
  if (D.modo === "demo") { salvar(); return Promise.resolve(); }
  clearTimeout(esperaConta);
  return new Promise((ok, falha) => {
    esperaConta = setTimeout(async () => {
      const { error } = await supa().from("condominios")
        .update({ conta_valor: estado.conta.valor, area_comum_pct: estado.conta.areaComumPct })
        .eq("id", estado.condominioId);
      error ? falha(new Error(error.message)) : ok();
    }, 700);
  });
}

/** Dados do prédio e regras dos alertas (tela Configurações). */
export async function salvarConfig() {
  if (D.modo === "demo") { salvar(); return; }
  const r = estado.regras;
  const { error } = await supa().from("condominios").update({
    nome: D.predio.nome,
    endereco: D.predio.endereco,
    fechamento_dia: D.predio.fechamentoDia,
    regras: {
      fluxo_continuo_horas: r.fluxoContinuoHoras,
      acima_padrao_pct: r.acimaPadraoPct,
      sem_sinal_horas: r.semSinalHoras,
      perda_pct: r.perdaPct,
      canais: { painel: true, email: r.canais.email },
      silencio_noturno: r.horarioSilencio,
    },
  }).eq("id", estado.condominioId);
  if (error) throw new Error(error.message);
}
