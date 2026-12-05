// Telas do síndico: o prédio inteiro.
import * as D from "../data.js";
import { estado, salvar, alertasAbertos, alertasDaUnidade, rateio as calcRateio, definirStatusAlerta, salvarConta, salvarConfig } from "../store.js";
import { chamarConvite } from "../supabase.js";
import { montarGestao, ABAS } from "./gestao.js";
import { esc, icon, litros, m3, num1, reais, pct, haQuanto, diaCurto, hora, toast } from "../util.js";
import { barras, sparkline, proporcao } from "../charts.js";
import { cabecalho, aoVivo, kpi, card, chip, alertaItem, vazio } from "./ui.js";
import { painelDeWidgets } from "../widgets.js";

const hAtual = () => D.agora.getHours();
const ritmoAgora = (horas) => horas[hAtual()] ?? horas[hAtual() - 1] ?? 0; // litros/hora na hora atual

// Liga os botões de status dos alertas em qualquer tela que os mostre.
function ligarAlertas(root, aoMudar) {
  root.querySelectorAll("[data-alerta]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await definirStatusAlerta(b.dataset.alerta, b.dataset.acao);
      toast("Alerta em análise. Ele continua aqui até o problema acabar.");
      aoMudar();
    } catch {
      b.disabled = false;
      toast("Não foi possível salvar. Tente de novo.");
    }
  }));
}
const recarregar = () => window.dispatchEvent(new HashChangeEvent("hashchange"));

/* ---------------- Visão geral (widgets) ---------------- */
const corpoKpi = ({ valor, un = "", nota = "", live = null, tom = "" }) => `
  <p class="kpi-v ${tom}"><span ${live ? `data-live="${live.v}" data-rate="${live.rate}"` : ""}>${valor}</span>${un ? ` <small>${esc(un)}</small>` : ""}</p>
  ${nota ? `<p class="kpi-n">${nota}</p>` : ""}`;

const PERIODO = [["hoje", "Hoje"], ["7", "7 dias"], ["30", "30 dias"]];

function graficoPeriodo(periodo, horas, dias, rotulo) {
  if (periodo === "hoje") {
    return barras(horas, { rotulos: horas.map((_, h) => `${h}h`), destaque: hAtual(), label: `${rotulo} por hora hoje`, altura: 240 });
  }
  const n = Number(periodo);
  const fatia = dias.slice(-n);
  const media = Math.round(fatia.reduce((a, d) => a + (d.litros ?? 0), 0) / n);
  return barras(fatia.map((d) => d.litros), { rotulos: fatia.map((d) => diaCurto(d.data)), destaque: n - 1, media, label: `${rotulo} por dia nos últimos ${n} dias`, altura: 240 })
    + `<p class="small muted">Linha tracejada: média de ${litros(media)} L por dia.</p>`;
}

function mapaPredio(metrica) {
  const valor = (u) => (metrica === "hoje" ? u.hoje : u.mes);
  const max = Math.max(...D.unidades.map(valor));
  const andares = [...new Set(D.unidades.map((u) => u.andar))].sort((a, b) => b - a);
  const fmt = (u) => (metrica === "hoje" ? `${litros(u.hoje)} L` : `${m3(u.mes)} m³`);
  const nota = { vazamento: "vazamento", acima: "acima do padrão", offline: "sensor sem sinal" };
  return `
    <div class="map" role="list" aria-label="Apartamentos por andar, cor pelo consumo ${metrica === "hoje" ? "de hoje" : "do mês"}">
      ${andares.map((a) => `
        <div class="map-row" role="presentation">
          <span class="map-floor" aria-hidden="true">${a}º</span>
          ${D.unidades.filter((u) => u.andar === a).map((u) => `
            <a role="listitem" class="map-u st-${u.status}" href="#/s/unidades/${u.id}" style="--f:${(valor(u) / max).toFixed(2)}"
               aria-label="Apto ${u.id}: ${fmt(u)}${nota[u.status] ? `, ${nota[u.status]}` : ""}">
              <strong>${u.id}</strong><span>${fmt(u)}</span>${u.status !== "ok" ? '<i aria-hidden="true"></i>' : ""}
            </a>`).join("")}
        </div>`).join("")}
    </div>
    <div class="map-legend" aria-hidden="true"><span>menos</span><b></b><span>mais</span><em><i></i>atenção</em></div>`;
}

const CATALOGO_SINDICO = {
  hoje: {
    nome: "Consumo de hoje", desc: "Litros do prédio desde 0h, ao vivo", ic: "gota", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => {
      const ontem = D.diasPredio[28].litros;
      const ate = Math.round((ontem * D.horasPredio.length) / 24);
      return corpoKpi({ valor: litros(D.totalHoje), un: "litros", live: { v: D.totalHoje, rate: ritmoAgora(D.horasPredio) }, nota: `${pct(Math.round(((D.totalHoje - ate) / ate) * 100))} que ontem até agora` })
        + `<div class="wave wave-card" data-wave="card" aria-hidden="true"></div>`;
    },
  },
  mes: {
    nome: "Consumo do mês", desc: "Metros cúbicos no ciclo", ic: "visao", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => corpoKpi({ valor: m3(D.totalMes), un: "m³", nota: `Ciclo fecha dia ${D.predio.fechamentoDia}` }),
  },
  custo: {
    nome: "Custo estimado", desc: "Valor da conta e preço do m³", ic: "rateio", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => { const r = calcRateio(); return corpoKpi({ valor: reais(r.valor), nota: `${reais(r.precoM3)} por m³ medido` }); },
  },
  nAlertas: {
    nome: "Alertas abertos", desc: "Quantos alertas esperam ação", ic: "alerta", tamanhos: [1, 2], tamanho: 1, compacto: true,
    link: { href: "#/s/alertas", txt: "Ver" },
    render: () => {
      const ab = alertasAbertos();
      const n = ab.filter((a) => a.status === "aberto").length;
      return corpoKpi({ valor: String(n), nota: `${ab.filter((a) => a.status === "reconhecido").length} em análise` });
    },
  },
  nSensores: {
    nome: "Sensores online", desc: "Quantos sensores estão enviando pulsos", ic: "sensor", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => { const on = D.sensores.filter((x) => x.status === "online").length; return corpoKpi({ valor: String(on), un: `de ${D.sensores.length}`, nota: `${D.sensores.length - on} pedindo atenção`, tom: on < D.sensores.length ? "is-warn" : "" }); },
  },
  perda: {
    nome: "Água sem origem", desc: "Medidor geral menos a soma das unidades", ic: "troca", tamanhos: [1, 2], tamanho: 1, compacto: true,
    render: () => { const p = D.geral.hoje - D.totalHoje; return corpoKpi({ valor: litros(p), un: "L hoje", nota: `${num1((p / D.geral.hoje) * 100)}% do que entrou no prédio`, tom: "is-warn" }); },
  },
  consumo: {
    nome: "Consumo do prédio", desc: "Gráfico por hora ou por dia", ic: "visao", tamanhos: [2, 4], tamanho: 2,
    opcoes: [{ chave: "periodo", rotulo: "Período", valores: PERIODO }],
    titulo: (o) => (o.periodo === "hoje" ? "Consumo do prédio, hora a hora" : `Consumo do prédio, ${o.periodo} dias`),
    render: (o) => graficoPeriodo(o.periodo, D.horasPredio, D.diasPredio, "Consumo do prédio"),
  },
  mapa: {
    nome: "Mapa do prédio", desc: "Apartamentos por andar, cor pelo consumo", ic: "unidades", tamanhos: [2, 4], tamanho: 2,
    opcoes: [{ chave: "metrica", rotulo: "Mostrar", valores: [["mes", "Mês"], ["hoje", "Hoje"]] }],
    render: (o) => mapaPredio(o.metrica),
  },
  alertas: {
    nome: "Alertas", desc: "Os alertas abertos mais recentes", ic: "alerta", tamanhos: [1, 2, 4], tamanho: 2,
    link: { href: "#/s/alertas", txt: "Ver todos" },
    opcoes: [{ chave: "qtd", rotulo: "Quantos mostrar", valores: [[2, "2 itens"], [4, "4 itens"]] }],
    render: (o) => {
      const ab = alertasAbertos();
      return ab.length ? `<div class="alert-list compact">${ab.slice(0, o.qtd).map((a) => alertaItem(a)).join("")}</div>` : vazio("Nenhum alerta aberto.");
    },
  },
  ranking: {
    nome: "Maiores consumos", desc: "Apartamentos que mais gastaram", ic: "unidades", tamanhos: [1, 2], tamanho: 1,
    link: { href: "#/s/unidades", txt: "Unidades" },
    opcoes: [
      { chave: "metrica", rotulo: "Período", valores: [["mes", "Mês"], ["hoje", "Hoje"]] },
      { chave: "qtd", rotulo: "Quantos", valores: [[5, "Top 5"], [12, "Todos"]] },
    ],
    render: (o) => {
      const v = (u) => (o.metrica === "hoje" ? u.hoje : u.mes);
      const lista = [...D.unidades].sort((a, b) => v(b) - v(a)).slice(0, o.qtd);
      const max = v(lista[0]);
      return `<ol class="rank">${lista.map((u) => `
        <li><a href="#/s/unidades/${u.id}">
          <span class="rank-id">Apto ${u.id}</span>
          ${proporcao(v(u) / max, u.status === "acima" ? "is-warn" : "")}
          <span class="rank-v">${o.metrica === "hoje" ? `${litros(u.hoje)} L` : `${m3(u.mes)} m³`}</span>
        </a></li>`).join("")}</ol>`;
    },
  },
  medidor: {
    nome: "Medidor geral × unidades", desc: "Quanto entrou e quanto passou pelos apartamentos", ic: "gota", tamanhos: [1, 2], tamanho: 1,
    render: () => {
      if (D.geral.existe === false) return vazio("Nenhum medidor geral cadastrado neste prédio.");
      const perda = D.geral.hoje - D.totalHoje;
      const perdaPct = (perda / D.geral.hoje) * 100;
      return `
        <div class="split-num">
          <div><p class="kpi-k">Entrou</p><p class="num-md">${litros(D.geral.hoje)} <small>L</small></p></div>
          <div><p class="kpi-k">Nas unidades</p><p class="num-md">${litros(D.totalHoje)} <small>L</small></p></div>
        </div>
        <div class="stack" role="img" aria-label="${num1(perdaPct)}% da água de hoje não passou por nenhuma unidade">
          <span style="--w:${100 - perdaPct}%"></span><span class="is-gap" style="--w:${perdaPct}%"></span>
        </div>
        <p class="small muted"><strong class="txt-warn">${litros(perda)} L (${num1(perdaPct)}%)</strong> sem unidade de origem.</p>`;
    },
  },
  sensores: {
    nome: "Saúde dos sensores", desc: "Sensores com sinal fraco ou sem sinal", ic: "sensor", tamanhos: [1, 2], tamanho: 1,
    link: { href: "#/s/sensores", txt: "Ver todos" },
    render: () => {
      const ruins = D.sensores.filter((x) => x.status !== "online");
      return `<ul class="sens-mini">${ruins.map((x) => `<li><a href="#/s/sensores/${x.id}"><span>${esc(x.nome)}</span>${chip(x.status)}</a></li>`).join("")}</ul>
        ${ruins.length ? "" : vazio("Todos os sensores online.")}
        <p class="small muted">Último pulso do medidor geral ${haQuanto(D.sensores[0].ultimoPulso)}.</p>`;
    },
  },
};

const PADRAO_SINDICO = [
  { id: "hoje", tamanho: 1 }, { id: "mes", tamanho: 1 }, { id: "custo", tamanho: 1 }, { id: "nAlertas", tamanho: 1 },
  { id: "consumo", tamanho: 2 }, { id: "mapa", tamanho: 2 },
  { id: "alertas", tamanho: 2 }, { id: "ranking", tamanho: 1 }, { id: "medidor", tamanho: 1 },
];

export function visao() {
  const p = painelDeWidgets({
    chave: "sindico",
    catalogo: CATALOGO_SINDICO,
    padrao: PADRAO_SINDICO,
    cabecalho: (botao) => cabecalho({ titulo: "Visão geral", sub: `${esc(D.predio.nome)} · hoje até ${hora(D.agora)}`, extra: `${aoVivo()}${botao}` }),
  });
  return { titulo: "Visão geral", html: p.html, montar: p.montar };
}

/* ---------------- Unidades ---------------- */
export function unidades() {
  const mediaPredio = D.totalMes / D.unidades.length;
  const linhas = D.unidades.map((u) => {
    const ult7 = u.dias.slice(-7).reduce((a, d) => a + (d.litros ?? 0), 0) / 7;
    const variacao = ((ult7 - u.media30) / u.media30) * 100;
    return { u, variacao, porPessoa: u.mes / u.moradores };
  });
  const linha = ({ u, variacao, porPessoa }) => `
    <tr data-busca="${u.id}" data-status="${u.status}" data-mes="${u.mes}" data-hoje="${u.hoje}" data-var="${Math.round(variacao)}" data-pessoa="${Math.round(porPessoa)}">
      <th scope="row"><a href="#/s/unidades/${u.id}">Apto ${u.id}</a></th>
      <td data-k="Hoje">${litros(u.hoje)} L</td>
      <td data-k="Mês">${m3(u.mes)} m³</td>
      <td data-k="7 dias × média" class="${variacao > 40 ? "txt-warn" : ""}">${pct(Math.round(variacao))}</td>
      <td data-k="Por morador">${m3(porPessoa)} m³</td>
      <td data-k="30 dias" class="td-spark">${sparkline(u.dias.map((d) => d.litros), u.status !== "ok" ? "is-warn" : "")}</td>
      <td data-k="Situação">${chip(u.status)}</td>
    </tr>`;
  return {
    titulo: "Unidades",
    html: `
    ${cabecalho({ titulo: "Unidades", sub: `12 apartamentos · média do prédio ${m3(mediaPredio)} m³ por unidade no mês` })}
    <div class="toolbar">
      <label class="search">${icon("busca")}<span class="sr-only">Buscar apartamento</span><input type="search" inputmode="numeric" placeholder="Buscar apto" data-busca-input /></label>
      <div class="seg" role="group" aria-label="Filtrar">
        <button type="button" aria-pressed="true" data-filtro="todos">Todos</button>
        <button type="button" aria-pressed="false" data-filtro="atencao">Com atenção</button>
      </div>
      <label class="select"><span>Ordenar</span>
        <select data-ordem>
          <option value="id">Apartamento</option>
          <option value="mes">Maior consumo no mês</option>
          <option value="hoje">Maior consumo hoje</option>
          <option value="var">Maior alta</option>
          <option value="pessoa">Por morador</option>
        </select>
      </label>
    </div>
    <div class="card card-table">
      <table class="tbl tbl-units">
        <caption class="sr-only">Consumo por apartamento</caption>
        <thead><tr><th scope="col">Unidade</th><th scope="col">Hoje</th><th scope="col">Mês</th><th scope="col">7 dias × média</th><th scope="col">Por morador</th><th scope="col">30 dias</th><th scope="col">Situação</th></tr></thead>
        <tbody>${linhas.map(linha).join("")}</tbody>
      </table>
      <p class="empty" data-sem-resultado hidden>Nenhum apartamento encontrado.</p>
    </div>`,
    montar(root) {
      const tbody = root.querySelector("tbody");
      const busca = root.querySelector("[data-busca-input]");
      const ordem = root.querySelector("[data-ordem]");
      const vazioEl = root.querySelector("[data-sem-resultado]");
      let filtro = "todos";
      const aplicar = () => {
        const q = busca.value.trim();
        const rows = [...tbody.rows];
        const k = ordem.value;
        rows.sort((a, b) => k === "id" ? a.dataset.busca.localeCompare(b.dataset.busca) : Number(b.dataset[k]) - Number(a.dataset[k]));
        rows.forEach((r) => tbody.appendChild(r));
        let vis = 0;
        for (const r of rows) {
          const ok = r.dataset.busca.includes(q) && (filtro === "todos" || r.dataset.status !== "ok");
          r.hidden = !ok; vis += ok;
        }
        vazioEl.hidden = vis > 0;
      };
      busca.addEventListener("input", aplicar);
      ordem.addEventListener("change", aplicar);
      root.querySelectorAll("[data-filtro]").forEach((b) => b.addEventListener("click", () => {
        filtro = b.dataset.filtro;
        root.querySelectorAll("[data-filtro]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        aplicar();
      }));
    },
  };
}

/* ---------------- Detalhe da unidade ---------------- */
export function detalheUnidade(id) {
  const u = D.unidade(id);
  if (!u) return { titulo: "Unidade", html: `${cabecalho({ titulo: "Unidade não encontrada", voltar: { href: "#/s/unidades", txt: "Unidades" } })}` };
  const s = D.sensores.find((x) => x.unidade === id);
  const al = alertasDaUnidade(id);
  const r = calcRateio().porUnidade.find((x) => x.id === id);
  const madrugada = new Set(u.status === "vazamento" ? [1, 2, 3, 4, 5, 6] : []);
  const rotDias = u.dias.map((d) => diaCurto(d.data));
  const mediaDia = u.media30;
  return {
    titulo: `Apto ${id}`,
    html: `
    ${cabecalho({ titulo: `Apto ${id} ${chip(u.status)}`, sub: `${u.andar}º andar · ${u.moradores} ${u.moradores === 1 ? "morador" : "moradores"}${s ? ` · sensor ${s.id}` : " · sem sensor instalado"}`, voltar: { href: "#/s/unidades", txt: "Unidades" }, extra: !s || s.status === "offline" ? "" : aoVivo() })}
    <div class="kpis">
      ${kpi({ k: "Hoje", valor: litros(u.hoje), un: "litros", live: !s || s.status === "offline" ? null : { v: u.hoje, rate: ritmoAgora(u.horas) } })}
      ${kpi({ k: "Mês", valor: m3(u.mes), un: "m³" })}
      ${kpi({ k: "Média por dia", valor: litros(mediaDia), un: "L", nota: "30 dias, sem a última semana" })}
      ${kpi({ k: "Parte no rateio", valor: reais(r.total), nota: `Divisão igual daria ${reais(r.igual)}` })}
    </div>
    <div class="grid-main">
      ${card({
        titulo: "Hoje, hora a hora",
        acao: madrugada.size ? `<span class="card-note txt-crit">Fluxo sem parar de madrugada</span>` : `<span class="card-note">litros</span>`,
        cls: "span-2",
        corpo: barras(u.horas, { rotulos: u.horas.map((_, h) => `${h}h`), destaque: hAtual(), alerta: madrugada, label: `Consumo do Apto ${id} por hora hoje` }),
      })}
      ${card({
        titulo: "Alertas da unidade",
        corpo: al.length ? `<div class="alert-list compact">${al.map((a) => alertaItem(a, { acoes: true, linkUnidade: false })).join("")}</div>` : vazio("Nada fora do normal nesta unidade."),
      })}
      ${card({
        titulo: "Últimos 30 dias",
        acao: `<span class="card-note">linha = média diária</span>`,
        cls: "span-2",
        corpo: barras(u.dias.map((d) => d.litros), { rotulos: rotDias, destaque: 29, media: mediaDia, label: `Consumo diário do Apto ${id} nos últimos 30 dias` }),
      })}
      ${s ? card({
        titulo: "Sensor",
        acao: `<a class="link-more" href="#/s/sensores/${s.id}">Detalhes ${icon("seta")}</a>`,
        corpo: `
          <dl class="facts">
            <div><dt>Situação</dt><dd>${chip(s.status)}</dd></div>
            <div><dt>Último pulso</dt><dd>${s.semContato ? "nunca" : haQuanto(s.ultimoPulso)}</dd></div>
            <div><dt>Bateria</dt><dd>${s.bateria == null ? "—" : `${s.bateria}%`}</dd></div>
            <div><dt>Litros por pulso</dt><dd>${s.litrosPorPulso}</dd></div>
          </dl>`,
      }) : card({ titulo: "Sensor", corpo: vazio("Nenhum sensor ligado a esta unidade ainda.") })}
      ${card({ titulo: "Acesso dos moradores", cls: "span-3", corpo: acessoMoradores(u) })}
    </div>`,
    montar(root) { ligarAlertas(root, recarregar); ligarConvite(root, u); },
  };
}

// Quem da unidade já tem acesso + convite por e-mail (só no modo real).
function acessoMoradores(u) {
  if (D.modo !== "real") {
    return `<p class="muted small">Ao entrar com a sua conta de síndico, aqui você convida os moradores desta unidade por e-mail. Cada um vê só o consumo do próprio apartamento.</p>`;
  }
  const lista = D.membros.filter((m) => m.unidade === u.id);
  return `
    ${lista.length
      ? `<ul class="acessos">${lista.map((m) => `<li><span class="avatar avatar-sm" aria-hidden="true">${esc((m.nome || m.email || "?").slice(0, 1).toUpperCase())}</span><span><strong>${esc(m.nome || m.email)}</strong>${m.nome ? `<small>${esc(m.email || "")}</small>` : ""}</span></li>`).join("")}</ul>`
      : `<p class="muted small">Ninguém desta unidade tem acesso ainda.</p>`}
    <form class="convite-form" data-convite novalidate>
      <label class="field"><span>Convidar morador por e-mail</span><input type="email" name="email" autocomplete="off" placeholder="morador@email.com" required /></label>
      <button type="submit" class="btn-sm btn-sm-solid">${icon("seta")}Enviar convite</button>
    </form>
    <div data-convite-res role="status"></div>`;
}

function ligarConvite(root, u) {
  const f = root.querySelector("[data-convite]");
  if (!f) return;
  const res = root.querySelector("[data-convite-res]");
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = f.email.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { res.innerHTML = `<p class="form-erro">Digite um e-mail válido.</p>`; return; }
    const btn = f.querySelector("button"); btn.disabled = true;
    try {
      const j = await chamarConvite({ acao: "criar", condominio_id: estado.condominioId, email, papel: "morador", unidade_id: u.uuid, origem: location.origin });
      f.reset();
      res.innerHTML = j.enviado
        ? `<p class="callout callout-ok">Convite enviado para <strong>${esc(email)}</strong>. O link vale por 7 dias.</p>`
        : `<div class="callout"><p>O e-mail automático ainda não está configurado. Copie o link e mande para <strong>${esc(email)}</strong> (vale por 7 dias):</p>
             <div class="copiar"><input type="text" readonly value="${esc(j.link)}" aria-label="Link do convite" /><button type="button" class="btn-sm" data-copiar>Copiar</button></div></div>`;
      res.querySelector("[data-copiar]")?.addEventListener("click", async (ev) => {
        const campo = res.querySelector("input");
        try { await navigator.clipboard.writeText(campo.value); toast("Link copiado."); } catch { campo.select(); }
        ev.currentTarget.focus();
      });
    } catch (err) {
      res.innerHTML = `<p class="form-erro">${esc(err.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  });
}

/* ---------------- Alertas ---------------- */
export function alertas() {
  const grupos = [
    { id: "ativo", txt: "Ativos", f: (a) => a.status !== "resolvido" },   // "Estou vendo" não tira o alerta daqui
    { id: "reconhecido", txt: "Em análise" },
    { id: "resolvido", txt: "Resolvidos" },
  ];
  const salvo = sessionStorage.getItem("hm-aba-alertas");
  const sel = grupos.some((g) => g.id === salvo) ? salvo : "ativo";
  const filtro = (g) => g.f || ((a) => a.status === g.id);
  const daAba = estado.alertas.filter(filtro(grupos.find((g) => g.id === sel)));
  const rg = estado.regras;
  return {
    titulo: "Alertas",
    html: `
    ${cabecalho({ titulo: "Alertas", sub: "Vazamentos, consumo fora do padrão e sensores sem sinal" })}
    <div class="grid-side">
      <div>
        <div class="seg seg-tabs" role="tablist" aria-label="Situação dos alertas">
          ${grupos.map((g) => {
            const n = estado.alertas.filter(filtro(g)).length;
            return `<button type="button" role="tab" id="aba-${g.id}" aria-selected="${g.id === sel}" aria-controls="lista-alertas" data-aba="${g.id}">${g.txt} <span class="count">${n}</span></button>`;
          }).join("")}
        </div>
        <div class="alert-list" id="lista-alertas" role="tabpanel" aria-labelledby="aba-${sel}">
          ${daAba.map((a) => alertaItem(a, { acoes: true })).join("") || vazio("Nenhum alerta aqui.")}
        </div>
      </div>
      ${card({
        titulo: "Regras ativas",
        acao: `<a class="link-more" href="#/s/config">Ajustar ${icon("seta")}</a>`,
        corpo: `
          <ul class="rules">
            <li>${icon("gota")}<span><strong>Vazamento</strong>Fluxo sem parar por ${rg.fluxoContinuoHoras} h ou mais</span></li>
            <li>${icon("visao")}<span><strong>Acima do padrão</strong>Semana ${rg.acimaPadraoPct}% acima da média da unidade</span></li>
            <li>${icon("sensor")}<span><strong>Sensor sem sinal</strong>Nenhum pulso por ${rg.semSinalHoras} h</span></li>
            <li>${icon("alerta")}<span><strong>Perda no prédio</strong>Medidor geral ${rg.perdaPct}% acima da soma das unidades</span></li>
          </ul>
          <p class="small muted">Avisos vão para: ${Object.entries(rg.canais).filter(([, v]) => v).map(([k]) => ({ painel: "painel", whatsapp: "WhatsApp", email: "e-mail" })[k]).join(", ")}.</p>`,
      })}
    </div>`,
    montar(root) {
      root.querySelectorAll("[data-aba]").forEach((b) => b.addEventListener("click", () => {
        sessionStorage.setItem("hm-aba-alertas", b.dataset.aba);
        recarregar();
      }));
      const tabs = [...root.querySelectorAll("[data-aba]")];
      root.querySelector("[role=tablist]").addEventListener("keydown", (e) => {
        const i = tabs.indexOf(document.activeElement);
        const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
        if (i < 0 || j === null) return;
        tabs[(j + tabs.length) % tabs.length].focus();
      });
      ligarAlertas(root, recarregar);
    },
  };
}

/* ---------------- Rateio ---------------- */
export function rateio() {
  const corpoTabela = () => {
    const r = calcRateio();
    return {
      r,
      linhas: r.porUnidade.map((p) => {
        const dif = p.total - p.igual;
        return `<tr>
          <th scope="row"><a href="#/s/unidades/${p.id}">Apto ${p.id}</a></th>
          <td data-k="Consumo">${m3(p.litros)} m³</td>
          <td data-k="Área comum">${reais(p.fixo)}</td>
          <td data-k="Consumo medido">${reais(p.variavel)}</td>
          <td data-k="Total" class="td-strong">${reais(p.total)}</td>
          <td data-k="vs. divisão igual" class="${dif > 0 ? "txt-warn" : "txt-ok"}">${dif > 0 ? "+" : "−"}${reais(Math.abs(dif))}</td>
        </tr>`;
      }).join(""),
    };
  };
  const { r, linhas } = corpoTabela();
  return {
    titulo: "Rateio",
    html: `
    ${cabecalho({ titulo: "Rateio do mês", sub: `Ciclo que fecha dia ${D.predio.fechamentoDia} · ${m3(r.totalLitros)} m³ medidos nas unidades`, extra: `<button type="button" class="btn-sm" data-csv>${icon("baixar")}Baixar planilha</button>` })}
    <div class="grid-side grid-side-left">
      ${card({
        titulo: "Conta do prédio",
        corpo: `
          <form class="form" data-conta>
            <label class="field"><span>Valor da fatura da concessionária</span>
              <span class="input-pre"><span aria-hidden="true">R$</span><input type="number" inputmode="decimal" min="0" step="0.01" name="valor" value="${r.valor}" /></span>
            </label>
            <label class="field"><span>Parte da área comum, dividida igual: <output name="pctOut">${estado.conta.areaComumPct}%</output></span>
              <input type="range" min="0" max="40" step="1" name="pct" value="${estado.conta.areaComumPct}" />
            </label>
          </form>
          <dl class="facts facts-lg" data-resumo>
            ${resumo(r)}
          </dl>`,
      })}
      <div class="card card-table">
        <table class="tbl">
          <caption class="sr-only">Rateio por apartamento</caption>
          <thead><tr><th scope="col">Unidade</th><th scope="col">Consumo</th><th scope="col">Área comum</th><th scope="col">Consumo medido</th><th scope="col">Total</th><th scope="col">vs. igual</th></tr></thead>
          <tbody data-linhas>${linhas}</tbody>
        </table>
      </div>
    </div>`,
    montar(root) {
      const form = root.querySelector("[data-conta]");
      form.addEventListener("input", () => {
        const v = parseFloat(form.valor.value);
        estado.conta.valor = Number.isFinite(v) && v >= 0 ? v : 0;
        estado.conta.areaComumPct = Number(form.pct.value);
        form.pctOut.value = `${form.pct.value}%`;
        salvarConta().catch(() => toast("Não foi possível salvar o valor da conta."));
        const t = corpoTabela();
        root.querySelector("[data-linhas]").innerHTML = t.linhas;
        root.querySelector("[data-resumo]").innerHTML = resumo(t.r);
      });
      root.querySelector("[data-csv]").addEventListener("click", () => {
        const t = calcRateio();
        const n2 = (x) => x.toFixed(2).replace(".", ",");
        const csv = ["Unidade;Consumo (m3);Area comum (R$);Consumo medido (R$);Total (R$)",
          ...t.porUnidade.map((p) => `Apto ${p.id};${(p.litros / 1000).toFixed(1).replace(".", ",")};${n2(p.fixo)};${n2(p.variavel)};${n2(p.total)}`)].join("\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
        a.download = "rateio-residencial-exemplo.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        toast("Planilha do rateio baixada.");
      });
    },
  };
}
function resumo(r) {
  return `
    <div><dt>Preço do m³ medido</dt><dd>${reais(r.precoM3)}</dd></div>
    <div><dt>Área comum (dividida igual)</dt><dd>${reais(r.fixo)}</dd></div>
    <div><dt>Pelo consumo de cada um</dt><dd>${reais(r.variavel)}</dd></div>
    <div><dt>Se fosse dividido igual</dt><dd>${reais(r.valor / D.unidades.length)} <small>cada</small></dd></div>`;
}

/* ---------------- Sensores ---------------- */
export function sensores() {
  const ss = D.sensores;
  const cont = (st) => ss.filter((s) => s.status === st).length;
  const sinal = (s) => s.sinal == null ? "—" : `${s.sinal} dBm`;
  return {
    titulo: "Sensores",
    html: `
    ${cabecalho({ titulo: "Sensores", sub: "Um sensor de pulso em cada hidrômetro, mais o medidor geral da entrada",
      extra: D.modo === "real" ? `<a class="btn-sm btn-sm-solid" href="#/s/gestao/sensores">${icon("sensor")}Adicionar sensor</a>` : "" })}
    <div class="kpis kpis-3">
      ${kpi({ k: "Online", valor: String(cont("online")), un: `de ${ss.length}` })}
      ${kpi({ k: "Sinal fraco", valor: String(cont("fraco")), tom: cont("fraco") ? "kpi-warn" : "" })}
      ${kpi({ k: "Sem sinal", valor: String(cont("offline")), tom: cont("offline") ? "kpi-warn" : "" })}
    </div>
    <div class="card card-table">
      <table class="tbl tbl-sens">
        <caption class="sr-only">Sensores instalados</caption>
        <thead><tr><th scope="col">Sensor</th><th scope="col">Local</th><th scope="col">Situação</th><th scope="col">Último pulso</th><th scope="col">Sinal</th><th scope="col">Bateria</th><th scope="col">Pulsos hoje</th></tr></thead>
        <tbody>${ss.map((s) => `
          <tr class="${s.id === "HM-GERAL" ? "is-main" : ""}">
            <th scope="row"><a href="#/s/sensores/${s.id}">${esc(s.nome)}</a><span class="sub">${s.id}</span></th>
            <td data-k="Local">${esc(s.local)}</td>
            <td data-k="Situação">${chip(s.status)}</td>
            <td data-k="Último pulso">${s.semContato ? "nunca" : haQuanto(s.ultimoPulso)}</td>
            <td data-k="Sinal" class="${s.status === "fraco" ? "txt-warn" : ""}">${sinal(s)}</td>
            <td data-k="Bateria" class="${s.bateria != null && s.bateria < 20 ? "txt-warn" : ""}">${s.bateria == null ? "Rede" : `${s.bateria}%`}</td>
            <td data-k="Pulsos hoje">${litros(s.pulsosHoje)}</td>
          </tr>`).join("")}</tbody>
      </table>
    </div>`,
  };
}

export function detalheSensor(id) {
  const s = D.sensores.find((x) => x.id === id);
  if (!s) return { titulo: "Sensor", html: cabecalho({ titulo: "Sensor não encontrado", voltar: { href: "#/s/sensores", txt: "Sensores" } }) };
  const u = s.unidade ? D.unidade(s.unidade) : null;
  // trem de pulsos dos últimos 30 minutos (cada traço = 1 pulso registrado)
  const rate = s.status === "offline" ? 0 : (u ? (u.horas[hAtual()] ?? 0) : D.horasPredio[hAtual()] * 1.07) / s.litrosPorPulso / 60;
  const pulsos = Array.from({ length: 60 }, (_, i) => (s.status === "offline" ? 0 : Math.min(4, Math.round(rate / 2 * (0.4 + ((i * 37) % 11) / 8)))));
  return {
    titulo: s.nome,
    html: `
    ${cabecalho({ titulo: `${esc(s.nome)} ${chip(s.status)}`, sub: `${s.id} · ${esc(s.local)}`, voltar: { href: "#/s/sensores", txt: "Sensores" } })}
    <div class="grid-main">
      ${card({
        titulo: "Pulsos dos últimos 30 minutos",
        acao: s.status === "offline" ? `<span class="card-note txt-warn">sem pulsos desde ${hora(s.ultimoPulso)}</span>` : aoVivo(),
        cls: "span-2",
        corpo: `
          <div class="pulses ${s.status === "offline" ? "is-off" : ""}" role="img" aria-label="${s.status === "offline" ? "Nenhum pulso recebido" : "Pulsos chegando continuamente"}">
            ${pulsos.map((n) => `<i style="--n:${n}"></i>`).join("")}
          </div>
          <p class="tela-axis"><span>−30 min</span><span>−15 min</span><span>agora</span></p>
          <p class="small muted">Cada pulso equivale a ${s.litrosPorPulso} ${s.litrosPorPulso === 1 ? "litro" : "litros"}, definido pelo hidrômetro.</p>`,
      })}
      ${card({
        titulo: "Ficha técnica",
        corpo: `
          <dl class="facts">
            <div><dt>Último pulso</dt><dd>${s.semContato ? "nunca" : `${haQuanto(s.ultimoPulso)} · ${hora(s.ultimoPulso)}`}</dd></div>
            <div><dt>Sinal</dt><dd>${s.sinal == null ? "—" : `${s.sinal} dBm`}</dd></div>
            <div><dt>Alimentação</dt><dd>${esc(s.alimentacao)}${s.bateria != null ? ` · ${s.bateria}%` : ""}</dd></div>
            <div><dt>Litros por pulso</dt><dd>${s.litrosPorPulso}</dd></div>
            <div><dt>Firmware</dt><dd>${esc(s.firmware)}</dd></div>
            <div><dt>Pulsos hoje</dt><dd>${litros(s.pulsosHoje)}</dd></div>
          </dl>
          <button type="button" class="btn-sm btn-block-sm" data-ping>${icon("wifi")}${D.modo === "real" ? "Ver último contato" : "Testar comunicação"}</button>`,
      })}
      ${s.status !== "online" ? card({
        titulo: "O que verificar",
        cls: "span-3",
        corpo: `<ol class="steps">
          ${s.status === "offline" ? `<li>Troque a bateria do sensor (estava em ${s.bateria}%).</li><li>Confira se o cabo do pulso continua encaixado no hidrômetro.</li>` : `<li>O sinal está fraco (${s.sinal} dBm). Se possível, aproxime o repetidor do ${s.local.split("·")[0].trim()}.</li>`}
          <li>Depois, confira se o “último pulso” volta a atualizar.</li>
        </ol>`,
      }) : ""}
    </div>`,
    montar(root) {
      root.querySelector("[data-ping]").addEventListener("click", (e) => {
        const btn = e.currentTarget;
        if (D.modo === "real") {
          // o servidor não manda comandos ao aparelho: mostra o último contato real
          toast(s.semContato ? `${s.id} ainda não enviou nenhum pulso.` : `Último contato de ${s.id}: ${haQuanto(s.ultimoPulso)} (${hora(s.ultimoPulso)}).`);
          return;
        }
        btn.disabled = true;
        toast("Enviando teste ao sensor…");
        setTimeout(() => {
          btn.disabled = false;
          toast(s.status === "offline" ? `${s.id} não respondeu.` : `${s.id} respondeu em 412 ms.`);
        }, 1400);
      });
    },
  };
}

/* ---------------- Configurações ---------------- */
export function config() {
  const rg = estado.regras;
  const num = (name, label, val, un, min, max) => `
    <label class="field field-inline"><span>${label}</span>
      <span class="input-suf"><input type="number" name="${name}" value="${val}" min="${min}" max="${max}" inputmode="numeric" /><span aria-hidden="true">${un}</span></span>
    </label>`;
  const sw = (name, label, on, nota) => `
    <label class="switch"><input type="checkbox" name="${name}" ${on ? "checked" : ""} /><span class="switch-ui" aria-hidden="true"></span><span><strong>${label}</strong>${nota ? `<small>${nota}</small>` : ""}</span></label>`;
  return {
    titulo: "Configurações",
    html: `
    ${cabecalho({ titulo: "Configurações", sub: esc(D.predio.nome),
      extra: D.modo === "real" ? `<a class="btn-sm" href="#/s/gestao">${icon("unidades")}Unidades, acessos e sensores</a>` : "" })}
    <form class="settings" data-config>
      ${card({
        titulo: "Prédio",
        corpo: `
          <label class="field"><span>Nome do condomínio</span><input type="text" name="nome" value="${esc(D.predio.nome)}" autocomplete="off" /></label>
          <label class="field"><span>Endereço</span><input type="text" name="endereco" value="${esc(D.predio.endereco)}" autocomplete="off" /></label>
          ${num("fechamento", "Dia de fechamento do ciclo", D.predio.fechamentoDia, "do mês", 1, 28)}`,
      })}
      ${card({
        titulo: "Quando avisar",
        corpo: `
          ${num("fluxoContinuoHoras", "Vazamento: fluxo sem parar por", rg.fluxoContinuoHoras, "horas", 1, 12)}
          ${num("acimaPadraoPct", "Acima do padrão: semana acima da média em", rg.acimaPadraoPct, "%", 10, 300)}
          ${num("semSinalHoras", "Sensor sem sinal por", rg.semSinalHoras, "horas", 1, 48)}
          ${num("perdaPct", "Perda: medidor geral acima da soma em", rg.perdaPct, "%", 1, 50)}`,
      })}
      ${card({
        titulo: "Para onde avisar",
        corpo: `
          ${sw("painel", "No painel", rg.canais.painel, "Sempre aparece aqui")}
          <label class="switch is-off"><input type="checkbox" name="whatsapp" disabled /><span class="switch-ui" aria-hidden="true"></span><span><strong>WhatsApp</strong><small>Em breve</small></span></label>
          ${sw("email", "E-mail", rg.canais.email, "Resumo diário com os alertas")}
          ${sw("horarioSilencio", "Silêncio à noite", rg.horarioSilencio, "Alertas que não são vazamento esperam até as 7h")}`,
      })}
      <div class="form-actions"><button type="submit" class="btn">Salvar configurações</button></div>
    </form>`,
    montar(root) {
      const f = root.querySelector("[data-config]");
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const int = (n, min, max) => Math.min(max, Math.max(min, parseInt(f[n].value, 10) || min));
        rg.fluxoContinuoHoras = int("fluxoContinuoHoras", 1, 12);
        rg.acimaPadraoPct = int("acimaPadraoPct", 10, 300);
        rg.semSinalHoras = int("semSinalHoras", 1, 48);
        rg.perdaPct = int("perdaPct", 1, 50);
        rg.canais = { painel: true, whatsapp: false, email: f.email.checked };
        rg.horarioSilencio = f.horarioSilencio.checked;
        D.predio.nome = f.nome.value.trim() || D.predio.nome;
        D.predio.endereco = f.endereco.value.trim();
        D.predio.fechamentoDia = int("fechamento", 1, 28);
        const btn = f.querySelector("[type=submit]"); btn.disabled = true;
        try { await salvarConfig(); toast("Configurações salvas."); }
        catch { toast("Não foi possível salvar. Tente de novo."); }
        finally { btn.disabled = false; }
      });
    },
  };
}


/* ---------------- Gestão do condomínio (unidades, acessos, sensores) ---------------- */
export function gestao(aba) {
  if (D.modo !== "real" || !estado.condominioId) {
    return {
      titulo: "Gerenciar condomínio",
      html: `${cabecalho({ titulo: "Gerenciar condomínio", voltar: { href: "#/s/config", txt: "Configurações" } })}
        ${card({ corpo: `<p class="muted">Disponível ao entrar com a sua conta de síndico. Na demonstração não há um condomínio real para editar.</p>` })}`,
    };
  }
  return {
    titulo: "Gerenciar condomínio",
    html: `${cabecalho({ titulo: "Gerenciar condomínio", sub: esc(D.predio.nome) })}<div data-gestao></div>`,
    montar(root) {
      return montarGestao(root.querySelector("[data-gestao]"), estado.condominioId, {
        base: "#/s/gestao", aba: ABAS.some((a) => a.id === aba) ? aba : "dados",
        aoMudar: () => window.dispatchEvent(new Event("hm:dados-mudaram")),
      });
    },
  };
}
