// Gráficos em SVG, sem biblioteca. Cada função devolve HTML pronto.
// Cores vêm do CSS (currentColor e classes), para seguir os tokens da marca.
import { esc, litros } from "./util.js";

/**
 * Barras verticais. `valores` pode ter null (sem leitura: barra tracejada).
 * opts: { rotulos[], destaque (índice), alerta (Set de índices), unidade, label, media }
 */
export function barras(valores, opts = {}) {
  const { rotulos = [], destaque = -1, alerta = new Set(), label = "Gráfico de barras", media = null, altura = 180 } = opts;
  const max = Math.max(1, ...valores.map((v) => v ?? 0), media ?? 0) * 1.08;
  const n = valores.length;
  const W = 100 / n;
  const bars = valores.map((v, i) => {
    const cls = ["bar", i === destaque && "is-now", alerta.has(i) && "is-alert", v == null && "is-empty"].filter(Boolean).join(" ");
    const h = v == null ? 100 : (v / max) * 100;
    const valor = v == null ? "sem leitura" : `${litros(v)} ${opts.unidade ?? "litros"}`;
    const nota = alerta.has(i) ? "fora do normal" : i === destaque ? "agora" : media != null && v != null && media > 0
      ? `${v >= media ? "+" : "−"}${Math.round(Math.abs(v / media - 1) * 100)}% da média` : "";
    // coluna inteira é a área do mouse/toque, para barras baixas também mostrarem o valor
    return `<rect class="${cls}" x="${i * W + W * 0.16}" y="${100 - h}" width="${W * 0.68}" height="${h}" rx="0.6"/>`
      + `<rect class="bar-hit" x="${i * W}" y="0" width="${W}" height="100" data-rot="${esc(rotulos[i] ?? "")}" data-val="${esc(valor)}" data-nota="${esc(nota)}"/>`;
  }).join("");
  const linha = media != null
    ? `<line class="avg" x1="0" x2="100" y1="${100 - (media / max) * 100}" y2="${100 - (media / max) * 100}" vector-effect="non-scaling-stroke"/>`
    : "";
  const marcas = rotulos.length
    ? `<div class="axis" aria-hidden="true">${pickTicks(rotulos).map((r) => `<span style="--x:${(r.i + 0.5) * W}%">${esc(r.t)}</span>`).join("")}</div>`
    : "";
  // o desenho é decorativo para leitores de tela; o resumo diz o essencial em texto
  const lidos = valores.map((v, i) => ({ v, i })).filter((x) => x.v != null);
  const pico = lidos.reduce((a, b) => (b.v > a.v ? b : a), lidos[0] || { v: 0, i: 0 });
  const total = lidos.reduce((a, b) => a + b.v, 0);
  const un = opts.unidade ?? "litros";
  const resumo = `${label}. Total ${litros(total)} ${un}. Maior valor: ${litros(pico.v)} ${un}${rotulos[pico.i] ? ` (${rotulos[pico.i]})` : ""}.`
    + (alerta.size ? ` ${alerta.size} ${alerta.size === 1 ? "período destacado" : "períodos destacados"} como fora do normal.` : "")
    + (valores.length - lidos.length ? ` ${valores.length - lidos.length} sem leitura.` : "");
  return `<figure class="chart" style="--h:${altura}px"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${bars}${linha}</svg>${marcas}<div class="chart-tip" aria-hidden="true" hidden></div><figcaption class="sr-only">${esc(resumo)}</figcaption></figure>`;
}

// Balão com o valor ao passar o mouse (ou tocar) numa barra. Um único ouvinte
// para a página toda, porque os gráficos são redesenhados como HTML.
let barraAtiva = null;
function mostrarDica(hit) {
  if (hit === barraAtiva) return;
  esconderDica();
  const fig = hit.closest(".chart"), tip = fig?.querySelector(".chart-tip");
  if (!tip) return;
  barraAtiva = hit;
  const barra = hit.previousElementSibling;
  barra?.classList.add("is-hover");
  const { rot, val, nota } = hit.dataset;
  tip.innerHTML = `<span class="chart-tip-rot">${esc(rot)}</span><strong>${esc(val)}</strong>${nota ? `<span class="chart-tip-nota">${esc(nota)}</span>` : ""}`;
  tip.hidden = false;
  const f = fig.getBoundingClientRect(), c = hit.getBoundingClientRect(), b = (barra || hit).getBoundingClientRect();
  const meio = c.left + c.width / 2 - f.left;
  const metade = tip.offsetWidth / 2;
  tip.style.left = `${Math.min(Math.max(meio, metade), f.width - metade)}px`;
  // não deixa o balão sair por cima do cartão (o widget corta o que vaza)
  const caixa = fig.closest(".w, .card")?.getBoundingClientRect() ?? f;
  const minimo = tip.offsetHeight + 6 - (f.top - caixa.top);
  tip.style.top = `${Math.max(b.top - f.top - 8, minimo)}px`;
}
function esconderDica() {
  if (!barraAtiva) return;
  barraAtiva.previousElementSibling?.classList.remove("is-hover");
  const tip = barraAtiva.closest(".chart")?.querySelector(".chart-tip");
  if (tip) tip.hidden = true;
  barraAtiva = null;
}
if (typeof document !== "undefined") {
  document.addEventListener("pointerover", (e) => {
    const hit = e.target.closest?.(".bar-hit");
    if (hit) mostrarDica(hit); else if (!e.target.closest?.(".chart-tip")) esconderDica();
  });
  // toque: o "over" do dedo nem sempre chega, então o toque também abre/fecha o balão
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    const hit = e.target.closest?.(".bar-hit");
    if (hit) mostrarDica(hit); else if (barraAtiva) esconderDica();
  }, { passive: true });
  window.addEventListener("scroll", () => { if (barraAtiva) esconderDica(); }, { passive: true });
}

function pickTicks(rotulos) {
  const n = rotulos.length;
  const passo = n > 20 ? Math.ceil(n / 6) : n > 10 ? 3 : 1;
  const out = [];
  for (let i = 0; i < n; i += passo) out.push({ i, t: rotulos[i] });
  if ((n - 1) % passo !== 0 && n - 1 - out[out.length - 1].i > passo / 2) out.push({ i: n - 1, t: rotulos[n - 1] });
  return out;
}

/** Linha fina para listas (tendência). */
export function sparkline(valores, cls = "") {
  const v = valores.map((x) => x ?? 0);
  const max = Math.max(1, ...v), min = Math.min(...v);
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * 100},${28 - ((x - min) / (max - min || 1)) * 24}`).join(" ");
  return `<svg class="spark ${cls}" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Barra horizontal de proporção (0–1). */
export const proporcao = (f, cls = "") => `<span class="prop ${cls}" style="--w:${Math.max(2, Math.min(100, f * 100))}%"></span>`;

/** Anel de progresso (0–1) com texto no meio. */
export function anel(f, texto, sub = "") {
  const r = 42, c = 2 * Math.PI * r;
  const cheio = Math.min(1, f);
  return `<div class="ring ${f > 1 ? "is-over" : ""}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="ring-bg" cx="50" cy="50" r="${r}"/><circle class="ring-fg" cx="50" cy="50" r="${r}" stroke-dasharray="${c * cheio} ${c}"/></svg><div class="ring-txt"><strong>${esc(texto)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</div></div>`;
}
