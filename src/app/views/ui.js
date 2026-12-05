// Peças de interface reutilizadas pelas telas.
import { esc, icon, haQuanto } from "../util.js";

export const cabecalho = ({ titulo, sub = "", voltar = null, extra = "" }) => `
  <header class="page-head">
    ${voltar ? `<a class="back" href="${voltar.href}">${icon("voltar")}${esc(voltar.txt)}</a>` : ""}
    <div class="page-head-row">
      <div>
        <h1 class="page-h">${titulo}</h1>
        ${sub ? `<p class="page-sub">${sub}</p>` : ""}
      </div>
      ${extra ? `<div class="page-actions">${extra}</div>` : ""}
    </div>
  </header>`;

export const aoVivo = (txt = "Ao vivo") => `<span class="live"><i aria-hidden="true"></i>${esc(txt)}</span>`;

/** Número grande com rótulo. `valor` já formatado; `live` liga a contagem. */
export const kpi = ({ k, valor, un = "", nota = "", live = null, tom = "", ic = "" }) => `
  <div class="kpi ${tom}">
    <div class="kpi-top">${ic ? `<span class="kpi-ic">${icon(ic)}</span>` : ""}<p class="kpi-k">${esc(k)}</p></div>
    <p class="kpi-v"><span ${live ? `data-live="${live.v}" data-rate="${live.rate}"` : ""}>${valor}</span>${un ? ` <small>${esc(un)}</small>` : ""}</p>
    ${nota ? `<p class="kpi-n">${nota}</p>` : ""}
  </div>`;

export const card = ({ titulo = "", acao = "", corpo, cls = "" }) => `
  <section class="card ${cls}" ${titulo ? `aria-label="${esc(titulo.replace(/<[^>]+>/g, ""))}"` : ""}>
    ${titulo || acao ? `<div class="card-head">${titulo ? `<h2 class="card-h">${titulo}</h2>` : ""}${acao}</div>` : ""}
    ${corpo}
  </section>`;

const ROT_STATUS = {
  ok: ["Normal", "ok"], vazamento: ["Vazamento", "crit"], acima: ["Acima do padrão", "warn"], offline: ["Sem sinal", "warn"],
  online: ["Online", "ok"], fraco: ["Sinal fraco", "warn"],
  aberto: ["Aberto", "crit"], reconhecido: ["Em análise", "warn"], resolvido: ["Resolvido", "ok"],
};
export const chip = (status) => {
  const [txt, tom] = ROT_STATUS[status] || [status, ""];
  return `<span class="chip chip-${tom}">${esc(txt)}</span>`;
};

const IC_ALERTA = { vazamento: "gota", acima: "visao", offline: "sensor", perda: "alerta" };

/** Cartão de alerta. `acoes` = true mostra os botões de status (síndico). */
export function alertaItem(a, { acoes = false, linkUnidade = true } = {}) {
  const onde = a.unidade
    ? (linkUnidade ? `<a href="#/s/unidades/${a.unidade}">Apto ${a.unidade}</a>` : `Apto ${a.unidade}`)
    : "Prédio todo";
  // Alertas não podem ser ignorados: só dá para avisar que está vendo; quem fecha é o sistema,
  // quando o problema acaba de verdade (fluxo parou, consumo voltou ao padrão, sensor voltou).
  const aviso = a.status === "resolvido"
    ? `<p class="alert-fecha">${icon("check")}Fechado automaticamente: o problema acabou.</p>`
    : `<p class="alert-fecha">Este alerta fecha sozinho quando o problema acabar.</p>`;
  const botoes = acoes && a.status === "aberto" ? `
    <div class="alert-actions">
      <button type="button" class="btn-sm" data-alerta="${a.id}" data-acao="reconhecido">${icon("olho")}Estou vendo</button>
    </div>` : "";
  return `
  <article class="alert-item sev-${a.gravidade} st-${a.status}">
    <span class="alert-ic">${icon(IC_ALERTA[a.tipo] || "alerta")}</span>
    <div class="alert-body">
      <div class="alert-top"><h3>${esc(a.titulo)}</h3>${chip(a.status)}</div>
      <p class="alert-meta">${onde} · ${haQuanto(a.criado)}</p>
      <p class="alert-txt">${esc(a.detalhe)}</p>
      ${a.impacto ? `<p class="alert-imp">${esc(a.impacto)}</p>` : ""}
      ${aviso}
      ${botoes}
    </div>
  </article>`;
}

export const vazio = (txt) => `<p class="empty">${icon("check")}${esc(txt)}</p>`;
