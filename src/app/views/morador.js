// Telas do morador: só a própria unidade.
import * as D from "../data.js";
import { estado, salvar, alertasDaUnidade, rateio as calcRateio } from "../store.js";
import { esc, icon, litros, m3, reais, pct, diaCurto, hora, toast } from "../util.js";
import { barras, anel } from "../charts.js";
import { cabecalho, aoVivo, card, alertaItem, vazio } from "./ui.js";
import { painelDeWidgets } from "../widgets.js";

const hAtual = () => D.agora.getHours();

const corpoKpi = ({ valor, un = "", nota = "", live = null, tom = "" }) => `
  <p class="kpi-v ${tom}"><span ${live ? `data-live="${live.v}" data-rate="${live.rate}"` : ""}>${valor}</span>${un ? ` <small>${esc(un)}</small>` : ""}</p>
  ${nota ? `<p class="kpi-n">${nota}</p>` : ""}`;

const minhaUnidade = () => D.unidade(D.MINHA_UNIDADE);
// números do prédio vêm do resumo agregado: no modo real o morador não vê as outras unidades
const porPessoaPredio = () => D.resumo.litros / D.resumo.moradores;

const CATALOGO_MORADOR = {
  hoje: {
    nome: "Hoje", desc: "Litros desde 0h, ao vivo", ic: "gota", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => { const u = minhaUnidade(); return corpoKpi({ valor: litros(u.hoje), un: "litros", live: { v: u.hoje, rate: u.horas[hAtual()] ?? 0 }, nota: `Sua média é ${litros(u.media30)} L por dia` })
        + `<div class="wave wave-card" data-wave="card" aria-hidden="true"></div>`; },
  },
  mes: {
    nome: "Neste mês", desc: "Metros cúbicos no ciclo", ic: "visao", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => { const u = minhaUnidade(); return corpoKpi({ valor: m3(u.mes), un: "m³", nota: `≈ ${litros(Math.round(u.mes / 30))} L por dia` }); },
  },
  pessoa: {
    nome: "Por morador", desc: "Seu consumo dividido pelos moradores", ic: "unidades", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => {
      const u = minhaUnidade();
      const minha = u.mes / u.moradores;
      return corpoKpi({ valor: m3(minha), un: "m³", nota: `${pct(Math.round(((minha - porPessoaPredio()) / porPessoaPredio()) * 100))} que a média do prédio` });
    },
  },
  parte: {
    nome: "Minha parte", desc: "Sua parte estimada da conta", ic: "conta", tamanhos: [1, 2], tamanho: 1, compacto: true,
    link: { href: "#/m/conta", txt: "Conta" },
    render: () => corpoKpi({ valor: reais(calcRateio().porUnidade.find((p) => p.id === D.MINHA_UNIDADE).total), nota: "Pelo consumo medido até agora" }),
  },
  consumo: {
    nome: "Meu consumo", desc: "Gráfico por hora ou por dia", ic: "visao", tamanhos: [2, 4], tamanho: 2,
    opcoes: [{ chave: "periodo", rotulo: "Período", valores: [["hoje", "Hoje"], ["7", "7 dias"], ["30", "30 dias"]] }],
    titulo: (o) => (o.periodo === "hoje" ? "Hoje, hora a hora" : `Últimos ${o.periodo} dias`),
    render: (o) => {
      const u = minhaUnidade();
      const vaza = u.status === "vazamento";
      if (o.periodo === "hoje") {
        return barras(u.horas, { rotulos: u.horas.map((_, h) => `${h}h`), destaque: hAtual(), alerta: new Set(vaza ? [1, 2, 3, 4, 5, 6] : []), label: "Meu consumo por hora hoje", altura: 220 })
          + (vaza ? `<p class="small muted"><span class="dot-crit" aria-hidden="true"></span>Em vermelho: horas de madrugada em que a água não parou.</p>` : "");
      }
      const n = Number(o.periodo);
      const fatia = u.dias.slice(-n);
      const alerta = new Set(vaza ? fatia.map((_, i) => i).filter((i) => i >= n - 4) : []);
      return barras(fatia.map((d) => d.litros), { rotulos: fatia.map((d) => diaCurto(d.data)), destaque: n - 1, media: u.media30, alerta, label: `Meu consumo por dia nos últimos ${n} dias`, altura: 220 })
        + `<p class="small muted">Linha tracejada: sua média de ${litros(u.media30)} L por dia.</p>`;
    },
  },
  meta: {
    nome: "Meta do mês", desc: "Quanto do limite que você definiu já foi usado", ic: "check", tamanhos: [1, 2], tamanho: 1,
    render: () => {
      const u = minhaUnidade();
      return `
        ${anel(u.mes / estado.meta, `${Math.round((u.mes / estado.meta) * 100)}%`, `de ${m3(estado.meta)} m³`)}
        <p class="small muted center">${u.mes > estado.meta ? `Passou da meta em ${m3(u.mes - estado.meta)} m³.` : `Faltam ${m3(estado.meta - u.mes)} m³.`}</p>
        <form class="meta-form" data-meta>
          <label class="field field-inline"><span>Meta</span>
            <span class="input-suf"><input type="number" name="meta" min="1" max="60" step="0.5" value="${estado.meta / 1000}" inputmode="decimal" /><span aria-hidden="true">m³</span></span>
          </label>
          <button type="submit" class="btn-sm">Salvar</button>
        </form>`;
    },
  },
  comparacao: {
    nome: "Você × prédio", desc: "Seu consumo por morador comparado aos vizinhos", ic: "rateio", tamanhos: [2, 4], tamanho: 2,
    render: () => {
      const u = minhaUnidade();
      const linhas = [
        ["Você", u.mes / u.moradores, "is-me"],
        ["Média do prédio", porPessoaPredio(), ""],
        ["Mais econômico", D.resumo.menorPorMorador, ""],
      ];
      const max = Math.max(...linhas.map((l) => l[1]));
      return `<ul class="cmp">${linhas.map(([t, v, c]) => `
        <li class="${c}"><span class="cmp-t">${t}</span><span class="cmp-bar"><span style="--w:${(v / max) * 100}%"></span></span><span class="cmp-v">${m3(v)} m³</span></li>`).join("")}</ul>
        <p class="small muted">Por morador, no mês. Os outros apartamentos não são identificados.</p>`;
    },
  },
  alertas: {
    nome: "Alertas da unidade", desc: "O que o sensor notou de diferente", ic: "alerta", tamanhos: [1, 2, 4], tamanho: 1,
    link: { href: "#/m/alertas", txt: "Ver" },
    render: () => {
      const al = alertasDaUnidade(D.MINHA_UNIDADE).filter((a) => a.status !== "resolvido");
      return al.length ? `<div class="alert-list compact">${al.map((a) => alertaItem(a, { linkUnidade: false })).join("")}</div>` : vazio("Nada fora do normal.");
    },
  },
};

const PADRAO_MORADOR = [
  { id: "hoje", tamanho: 1 }, { id: "mes", tamanho: 1 }, { id: "pessoa", tamanho: 1 }, { id: "parte", tamanho: 1 },
  { id: "consumo", tamanho: 2 }, { id: "alertas", tamanho: 1 }, { id: "meta", tamanho: 1 },
  { id: "comparacao", tamanho: 4 },
];

// o formulário da meta pode ser redesenhado (opção trocada, widget re-adicionado): liga sempre
function ligarMeta(el) {
  el.querySelectorAll("[data-meta]").forEach((f) => f.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = parseFloat(f.meta.value.replace(",", "."));
    if (!(v > 0)) { toast("Informe uma meta em m³."); return; }
    estado.meta = Math.round(v * 1000);
    salvar();
    toast("Meta salva.");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }));
}

export function consumo() {
  const p = painelDeWidgets({
    chave: "morador",
    catalogo: CATALOGO_MORADOR,
    padrao: PADRAO_MORADOR,
    cabecalho: (botao) => cabecalho({ titulo: "Meu consumo", sub: `Apto ${D.MINHA_UNIDADE} · hoje até ${hora(D.agora)}`, extra: `${aoVivo()}${botao}` }),
    aoMontar: ligarMeta,
  });
  return { titulo: "Meu consumo", html: p.html, montar: p.montar };
}

export function alertas() {
  const al = alertasDaUnidade(D.MINHA_UNIDADE);
  const abertos = al.filter((a) => a.status !== "resolvido");
  const antigos = al.filter((a) => a.status === "resolvido");
  return {
    titulo: "Alertas",
    html: `
    ${cabecalho({ titulo: "Alertas da minha unidade", sub: `Apto ${D.MINHA_UNIDADE}` })}
    <div class="grid-side">
      <div class="alert-list">
        ${abertos.map((a) => alertaItem(a, { linkUnidade: false })).join("") || vazio("Tudo certo por aqui. Nenhum alerta aberto.")}
        ${antigos.length ? `<h2 class="sec-h">Resolvidos</h2>${antigos.map((a) => alertaItem(a, { linkUnidade: false })).join("")}` : ""}
      </div>
      ${card({
        titulo: "Como achar um vazamento",
        corpo: `
          <ol class="steps">
            <li><strong>Feche todas as torneiras</strong> e não use água por 10 minutos.</li>
            <li><strong>Olhe o hidrômetro.</strong> Se o ponteiro continuar girando, há vazamento.</li>
            <li><strong>Teste a descarga:</strong> pingue corante no reservatório. Se a cor aparecer no vaso sem dar descarga, a vedação está gasta.</li>
            <li><strong>Avise o síndico</strong> se o vazamento for na parede ou no piso.</li>
          </ol>`,
      })}
    </div>`,
  };
}

export function conta() {
  const r = calcRateio();
  const minha = r.porUnidade.find((p) => p.id === D.MINHA_UNIDADE);
  const u = D.unidade(D.MINHA_UNIDADE);
  const meses = D.historico.map((h, i) => {
    // parte histórica do apto: proporcional ao consumo médio dele no prédio
    const fator = i === D.historico.length - 1 ? minha.total / r.valor : (u.media30 * 30) / D.resumo.litros;
    return { ...h, minha: h.conta * fator };
  });
  const max = Math.max(...meses.map((m) => m.minha));
  return {
    titulo: "Minha conta",
    html: `
    ${cabecalho({ titulo: "Minha conta de água", sub: `Apto ${D.MINHA_UNIDADE} · ciclo que fecha dia ${D.predio.fechamentoDia}` })}
    <div class="grid-side grid-side-left">
      ${card({
        titulo: "Este ciclo (estimativa)",
        corpo: `
          <p class="num-xl">${reais(minha.total)}</p>
          <dl class="facts">
            <div><dt>Meu consumo</dt><dd>${m3(minha.litros)} m³</dd></div>
            <div><dt>Pelo consumo medido</dt><dd>${reais(minha.variavel)}</dd></div>
            <div><dt>Área comum (dividida igual)</dt><dd>${reais(minha.fixo)}</dd></div>
            <div><dt>Se fosse dividido igual</dt><dd>${reais(minha.igual)}</dd></div>
          </dl>
          <p class="callout ${minha.total < minha.igual ? "callout-ok" : ""}">${minha.total < minha.igual
            ? `Com a medição individual você paga <strong>${reais(minha.igual - minha.total)} a menos</strong> do que pagaria na divisão igual.`
            : `Seu consumo está acima da média do prédio, por isso a sua parte é maior que a divisão igual.`}</p>`,
      })}
      ${card({
        titulo: "Últimos 6 meses",
        corpo: `
          <ol class="months">
            ${meses.map((m, i) => `
              <li class="${i === meses.length - 1 ? "is-now" : ""}">
                <span class="m-label">${m.mes}${i === meses.length - 1 ? " · atual" : ""}</span>
                <span class="m-bar"><span style="--w:${(m.minha / max) * 100}%"></span></span>
                <span class="m-v">${reais(m.minha)}</span>
              </li>`).join("")}
          </ol>
          <p class="small muted">Meses anteriores estimados pela sua média de consumo.</p>`,
      })}
    </div>`,
  };
}
