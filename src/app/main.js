import "@fontsource/outfit/latin-300.css";
import "@fontsource/outfit/latin-700.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-600.css";
import "../tokens.css";
import "../waves.css";
import "./app.css";

import { estado, salvar, alertasAbertos, iniciarEstado } from "./store.js";
import * as D from "./data.js";
import { predio, MINHA_UNIDADE } from "./data.js";
import { supa, supabaseConfigurado } from "./supabase.js";
import { buscarReal, SemAcesso } from "./fonte.js";
import { esc, icon } from "./util.js";
import { setupWaves } from "../waves.js";
import { login, convite, novaSenha, semAcesso } from "./views/login.js";
import * as S from "./views/sindico.js";
import * as M from "./views/morador.js";
import { equipe } from "./views/equipe.js";
import { valvulas } from "./views/valvulas.js";
import { assinatura, assin, carregarAssinatura } from "./views/assinatura.js";

// Rotas por hash: funcionam em qualquer hospedagem estática, sem reescrita.
// Cada rota diz a qual perfil pertence e qual item do menu acende.
const ROTAS = [
  { re: /^\/entrar$/, perfil: null, view: login },
  // públicas, com ou sem login (perfil "*")
  { re: /^\/convite\/([\w-]+)$/, perfil: "*", view: convite },
  { re: /^\/nova-senha$/, perfil: "*", view: novaSenha },
  { re: /^\/sem-acesso$/, perfil: "*", view: semAcesso },
  { re: /^\/equipe$/, perfil: "*", view: () => equipe("lista") },
  { re: /^\/equipe\/novo$/, perfil: "*", view: () => equipe("novo") },
  { re: /^\/equipe\/codigos$/, perfil: "*", view: () => equipe("codigos") },
  { re: /^\/equipe\/firmware$/, perfil: "*", view: () => equipe("firmware") },
  { re: /^\/equipe\/c\/([\w-]+)(?:\/(\w+))?$/, perfil: "*", view: (id, aba) => equipe("condominio", id, aba) },
  { re: /^\/s$/, perfil: "sindico", nav: "visao", view: S.visao },
  { re: /^\/s\/unidades$/, perfil: "sindico", nav: "unidades", view: S.unidades },
  { re: /^\/s\/unidades\/(\w+)$/, perfil: "sindico", nav: "unidades", view: S.detalheUnidade },
  { re: /^\/s\/alertas$/, perfil: "sindico", nav: "alertas", view: S.alertas },
  { re: /^\/s\/rateio$/, perfil: "sindico", nav: "rateio", view: S.rateio },
  { re: /^\/s\/sensores$/, perfil: "sindico", nav: "sensores", view: S.sensores },
  { re: /^\/s\/valvulas$/, perfil: "sindico", nav: "valvulas", view: valvulas },
  { re: /^\/s\/sensores\/([\w-]+)$/, perfil: "sindico", nav: "sensores", view: S.detalheSensor },
  { re: /^\/s\/assinatura$/, perfil: "sindico", nav: "assinatura", view: assinatura },
  { re: /^\/s\/config$/, perfil: "sindico", nav: "config", view: S.config },
  { re: /^\/s\/gestao(?:\/(\w+))?$/, perfil: "sindico", nav: "config", view: S.gestao },
  { re: /^\/m$/, perfil: "morador", nav: "consumo", view: M.consumo },
  { re: /^\/m\/alertas$/, perfil: "morador", nav: "alertas", view: M.alertas },
  { re: /^\/m\/conta$/, perfil: "morador", nav: "conta", view: M.conta },
];

const NAV = {
  sindico: [
    { id: "visao", href: "#/s", txt: "Visão geral", ic: "visao" },
    { id: "unidades", href: "#/s/unidades", txt: "Unidades", ic: "unidades" },
    { id: "alertas", href: "#/s/alertas", txt: "Alertas", ic: "alerta", badge: () => alertasAbertos().filter((a) => a.status === "aberto").length },
    { id: "rateio", href: "#/s/rateio", txt: "Rateio", ic: "rateio" },
    { id: "sensores", href: "#/s/sensores", txt: "Sensores", ic: "sensor" },
    { id: "valvulas", href: "#/s/valvulas", txt: "Válvulas", ic: "valvula" },
    { id: "assinatura", href: "#/s/assinatura", txt: "Assinatura", ic: "rateio", soLateral: true },
    { id: "config", href: "#/s/config", txt: "Configurações", ic: "config", soLateral: true },
  ],
  morador: [
    { id: "consumo", href: "#/m", txt: "Meu consumo", ic: "gota" },
    { id: "alertas", href: "#/m/alertas", txt: "Alertas", ic: "alerta", badge: () => estado.alertas.filter((a) => a.unidade === MINHA_UNIDADE && a.status === "aberto").length },
    { id: "conta", href: "#/m/conta", txt: "Minha conta", ic: "conta" },
  ],
};

const root = document.getElementById("app");
let limpar = null;

function caminho() {
  return location.hash.replace(/^#/, "") || "/";
}

export function ir(hash) {
  if (location.hash === hash) render(); else location.hash = hash;
}

function inicio() {
  return estado.perfil === "sindico" ? "#/s" : estado.perfil === "morador" ? "#/m" : "#/entrar";
}

function render({ manterPosicao = false } = {}) {
  const p = caminho();
  const rota = ROTAS.find((r) => r.re.test(p));
  const publica = rota?.perfil === "*";
  // sem rota, ou rota de outro perfil: volta para o início do perfil atual
  if (!rota || (!publica && rota.perfil && rota.perfil !== estado.perfil)) { location.replace(inicio()); return; }
  if (!publica && !rota.perfil && estado.perfil) { location.replace(inicio()); return; }

  // síndico sem plano (nem código) só vê a tela de assinatura
  if (rota.perfil === "sindico" && D.modo === "real" && !assin.liberado && !/^\/s\/assinatura$/.test(p)) { location.replace("#/s/assinatura"); return; }

  limpar?.(); limpar = null;
  const params = p.match(rota.re).slice(1);
  const v = rota.view(...params);
  document.title = `${v.titulo} · HidroMonitor`;

  const y = window.scrollY;
  root.innerHTML = rota.perfil && !publica ? casca(rota, v) : v.html;
  const main = root.querySelector("main");
  limpar = v.montar?.(root) || null;
  ligarCasca();
  ligarAoVivo();
  marcarRolagem();
  setupWaves(root);

  // foco no título a cada troca de tela (leitores de tela anunciam a página)
  if (manterPosicao) window.scrollTo(0, y);
  else if (render.jaRodou) { main?.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  render.jaRodou = true;
}

function casca(rota, v) {
  const perfil = rota.perfil;
  const itens = NAV[perfil].filter((it) => !it.soLateral);
  const inicio = perfil === "sindico" ? "#/s" : "#/m";
  const link = (it, cls) => {
    const n = it.badge?.() || 0;
    const atual = rota.nav === it.id;
    return `<a class="${cls}" href="${it.href}" ${atual ? 'aria-current="page"' : ""}>${icon(it.ic)}<span class="nav-txt">${it.txt}</span>${n ? `<span class="badge"><span class="sr-only">, </span>${n}<span class="sr-only"> abertos</span></span>` : ""}</a>`;
  };
  const quem = perfil === "sindico"
    ? { nome: "Síndico", sub: predio.nome, ini: "S" }
    : { nome: `Apto ${MINHA_UNIDADE}`, sub: predio.nome, ini: MINHA_UNIDADE };
  return `
  <div class="shell shell-${perfil}">
    <div class="glow" aria-hidden="true"></div>

    <header class="topbar">
      <a class="brand" href="${inicio}" aria-label="HidroMonitor, início do painel">
        <img src="/img/logo-mark.webp" width="36" height="36" alt="" />
        <span class="wordmark"><span class="w-hidro">Hidro</span><span class="w-monitor">Monitor</span></span>
      </a>
      <nav class="topnav" aria-label="Seções do painel">${itens.map((it) => link(it, "pill")).join("")}</nav>
      <button type="button" class="avatar-btn" data-menu aria-expanded="false" aria-controls="menu-mais">
        <span class="who"><strong>${esc(quem.nome)}</strong><span>${esc(quem.sub)}</span></span>
        <span class="avatar" aria-hidden="true">${esc(quem.ini)}</span>
        <span class="sr-only">Abrir menu da conta</span>
      </button>
      <div class="menu-mais" id="menu-mais" hidden>
        <p class="menu-who"><strong>${esc(quem.nome)}</strong><span>${esc(quem.sub)}</span></p>
        ${perfil === "sindico" && D.modo === "real" ? `<a href="#/s/gestao">${icon("unidades")}Gerenciar condomínio</a>` : ""}
        ${perfil === "sindico" ? `<a href="#/s/config">${icon("config")}Configurações</a>` : ""}
        ${estado.equipe && D.modo === "real" ? `<a href="#/equipe">${icon("unidades")}Cadastrar condomínios</a>` : ""}
        ${D.modo === "demo" ? `<button type="button" data-trocar>${icon("troca")}Ver como ${perfil === "sindico" ? "morador" : "síndico"}</button>` : ""}
        <button type="button" data-sair>${icon("sair")}Sair</button>
      </div>
    </header>

    <main id="conteudo" class="main" tabindex="-1">
      ${D.modo === "demo" ? '<p class="demo-strip"><strong>Demonstração</strong> · dados de exemplo, não são medições reais</p>' : ""}
      ${faixaAlertas(perfil, rota)}
      ${v.html}
    </main>

    <div class="app-foot-wrap">
      <div class="wave wave-foot" data-wave="fill" aria-hidden="true"></div>
      <footer class="app-foot">
        <span class="wordmark"><span class="w-hidro">Hidro</span><span class="w-monitor">Monitor</span></span>
        <span class="app-foot-txt">Medição individual de água · Taquara, RS</span>
        <a class="app-foot-link" href="/">Voltar ao site</a>
      </footer>
    </div>

    <nav class="dock" aria-label="Seções do painel">
      ${itens.map((it) => link(it, "dock-a")).join("")}
    </nav>
  </div>`;
}

/**
 * Faixa de alertas ativos no topo de todas as páginas (exceto a própria página de
 * alertas). Não tem botão de fechar: some sozinha quando o sistema fecha o alerta.
 */
function faixaAlertas(perfil, rota) {
  if (rota.nav === "alertas") return "";
  const ativos = (perfil === "sindico" ? alertasAbertos() : estado.alertas.filter((a) => a.unidade === MINHA_UNIDADE && a.status !== "resolvido"))
    .slice().sort((a, b) => (a.gravidade === "critico" ? -1 : 0) - (b.gravidade === "critico" ? -1 : 0));
  if (!ativos.length) return "";
  const a = ativos[0];
  const onde = a.unidade ? `Apto ${esc(a.unidade)}` : "Prédio todo";
  const mais = ativos.length > 1 ? ` <span class="faixa-mais">+ ${ativos.length - 1} ${ativos.length - 1 === 1 ? "outro" : "outros"}</span>` : "";
  const href = perfil === "sindico" ? "#/s/alertas" : "#/m/alertas";
  return `<a class="faixa-alerta ${a.gravidade === "critico" ? "is-crit" : ""}" href="${href}" role="alert">
    ${icon("alerta")}<span class="faixa-txt"><strong>${esc(a.titulo)}</strong> · ${onde}${mais}</span>
    <span class="faixa-ver">Ver alertas ${icon("seta")}</span></a>`;
}

function ligarCasca() {
  root.querySelectorAll("[data-sair]").forEach((b) => b.addEventListener("click", async () => {
    if (D.modo === "real") {
      pararTempoReal();
      await supa().auth.signOut().catch(() => {});
      D.usarDemo(); estado.condominioId = null; iniciarEstado();
    }
    try { localStorage.removeItem("hm-modo"); } catch { /* sem armazenamento */ }
    estado.perfil = null; salvar(); ir("#/entrar");
  }));
  root.querySelectorAll("[data-trocar]").forEach((b) => b.addEventListener("click", () => {
    estado.perfil = estado.perfil === "sindico" ? "morador" : "sindico"; salvar(); ir(inicio());
  }));
  const btn = root.querySelector("[data-menu]");
  const menu = root.querySelector("#menu-mais");
  if (btn && menu) {
    // Menu "mais" do celular: foco entra ao abrir, fica preso entre o botão e
    // os itens, Esc fecha e devolve o foco, clique fora ou num item fecha.
    const itens = () => [...menu.querySelectorAll("a, button")];
    // o clique pode cair no texto de dentro do botão: por isso contains()
    const foraClique = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) fechar(); };
    let espera = 0;
    const fechar = (devolverFoco = false) => {
      clearTimeout(espera);
      document.removeEventListener("click", foraClique);
      if (menu.hidden) return;
      menu.hidden = true; btn.setAttribute("aria-expanded", "false");
      if (devolverFoco) btn.focus();
    };
    const abrir = () => {
      menu.hidden = false; btn.setAttribute("aria-expanded", "true");
      itens()[0]?.focus();
      clearTimeout(espera);
      espera = setTimeout(() => document.addEventListener("click", foraClique));
    };
    btn.addEventListener("click", () => (menu.hidden ? abrir() : fechar()));
    const teclas = (e) => {
      if (menu.hidden) return;
      if (e.key === "Escape") { e.preventDefault(); fechar(true); return; }
      if (e.key !== "Tab") return;
      const ciclo = [btn, ...itens()];
      const i = ciclo.indexOf(document.activeElement);
      const j = e.shiftKey ? (i <= 0 ? ciclo.length - 1 : i - 1) : (i === ciclo.length - 1 ? 0 : i + 1);
      e.preventDefault();
      ciclo[j].focus();
    };
    menu.addEventListener("keydown", teclas);
    btn.addEventListener("keydown", teclas);
    menu.addEventListener("click", (e) => { if (e.target.closest("a")) fechar(); });
  }
}

// "Ao vivo": simula os pulsos chegando. Elementos com data-live sobem
// devagar no ritmo de data-rate (litros por hora). O backend troca isso
// por uma assinatura em tempo real.
let tick = null;
function ligarAoVivo() {
  clearInterval(tick);
  const els = [...root.querySelectorAll("[data-live]")];
  // só na demonstração: no modo real o número muda quando chegam pulsos de verdade
  if (D.modo !== "demo" || !els.length || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const fmt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
  for (const el of els) el._v = Number(el.dataset.live);
  tick = setInterval(() => {
    for (const el of els) {
      el._v += (Number(el.dataset.rate) / 3600) * 3 * (0.6 + Math.random() * 0.8);
      el.textContent = fmt.format(el._v);
    }
  }, 3000);
}

// O topo começa transparente (como a landing) e vira vidro depois de rolar.
function marcarRolagem() {
  root.querySelector(".topbar")?.classList.toggle("is-scrolled", window.scrollY > 8);
}
window.addEventListener("scroll", marcarRolagem, { passive: true });

// widgets redesenhados (opção trocada, widget adicionado) voltam a contar ao vivo
window.addEventListener("hm:conteudo", () => { ligarAoVivo(); setupWaves(root); });

window.addEventListener("hashchange", () => render());

// a gestão (unidades, acessos, sensores) mudou algo: atualiza os dados do painel em segundo plano
window.addEventListener("hm:dados-mudaram", () => { if (D.modo === "real") carregarReal({ silencioso: true }); });

// ---------------- Modo real (Supabase) ----------------
function telaCarregando(msg = "Carregando o painel…") {
  root.innerHTML = `<p class="boot" role="status">${esc(msg)}</p>`;
}

/** Busca os dados do usuário logado e troca a fonte para "real". */
async function carregarReal({ silencioso = false } = {}) {
  if (!silencioso) telaCarregando();
  try {
    const r = await buscarReal();
    D.aplicar(r.dados, "real");
    estado.perfil = r.perfil;
    estado.condominioId = r.condominioId;
    estado.equipe = Boolean(r.equipe);
    if (r.perfil === "sindico" && !r.equipe) await carregarAssinatura(); else assin.liberado = true;
    iniciarEstado();
    salvar();
    try { localStorage.setItem("hm-modo", "real"); } catch { /* sem armazenamento */ }
    assinarTempoReal();
    return true;
  } catch (e) {
    if (e instanceof SemAcesso && e.equipe) { location.hash = "#/equipe"; return false; }
    if (e instanceof SemAcesso) { semAcesso.motivo = e.message; location.hash = "#/sem-acesso"; return false; }
    console.error(e);
    if (!silencioso) telaCarregando("Não foi possível carregar os dados agora. Confira a conexão e recarregue a página.");
    return false;
  }
}

// Tempo real: pulsos e alertas novos redesenham o painel (com folga, em lote).
let canal = null, espera = 0;
function assinarTempoReal() {
  if (canal) return;
  const agendar = () => {
    clearTimeout(espera);
    espera = setTimeout(async () => {
      // não atrapalha quem está personalizando widgets ou digitando
      if (root.querySelector(".wgrid.is-editing") || root.contains(document.activeElement) && document.activeElement.matches("input, textarea, select")) { agendar(); return; }
      if (await carregarReal({ silencioso: true })) render({ manterPosicao: true });
    }, 4000);
  };
  canal = supa().channel("painel")
    .on("postgres_changes", { event: "*", schema: "public", table: "consumo_hora" }, agendar)
    .on("postgres_changes", { event: "*", schema: "public", table: "alertas" }, agendar)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sensores" }, agendar)
    .subscribe();
}
function pararTempoReal() {
  clearTimeout(espera);
  if (canal) { supa().removeChannel(canal); canal = null; }
}

// a tela de entrar (e a de convite) avisam quando a pessoa entrou
window.addEventListener("hm:entrou", async () => {
  let voltar = null;
  try { voltar = sessionStorage.getItem("hm-voltar"); sessionStorage.removeItem("hm-voltar"); } catch { /* sem armazenamento */ }
  if (voltar?.startsWith("#/equipe")) { location.hash = voltar; return; }
  if (await carregarReal()) { location.hash = inicio(); render(); }
});

async function iniciar() {
  if (supabaseConfigurado()) {
    const cliente = supa();
    cliente.auth.onAuthStateChange((evento) => {
      if (evento === "PASSWORD_RECOVERY") location.hash = "#/nova-senha";
      if (evento === "SIGNED_OUT" && D.modo === "real") { pararTempoReal(); D.usarDemo(); iniciarEstado(); estado.perfil = null; salvar(); location.hash = "#/entrar"; }
    });
    const { data: { session } } = await cliente.auth.getSession();
    const publica = /^#\/(convite|nova-senha|equipe)/.test(location.hash);
    if (session && !publica) await carregarReal();
    else if (!session && estado.perfil && localStorage.getItem("hm-modo") === "real") { estado.perfil = null; salvar(); }
  }
  render();
}
iniciar();
