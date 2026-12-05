// Painel de widgets personalizável: cada pessoa monta a própria tela.
//
//  - Modo "Personalizar": arrastar para reordenar (mouse, toque ou teclado),
//    trocar tamanho (P/M/G), remover e adicionar a partir do catálogo.
//  - Opções dentro de cada widget (ex.: período do gráfico), salvas junto.
//  - O layout fica em estado.layouts[chave]; o backend depois só persiste isso.
//
// Um catálogo é { id: { nome, desc, ic, tamanhos: [1,2,4], tamanho, compacto,
//   opcoes: [{ chave, rotulo, valores: [[valor, texto], ...] }], render(opts) } }.
import { estado, salvar } from "./store.js";
import { esc, icon, toast } from "./util.js";

const NOME_TAM = { 1: "P", 2: "M", 4: "G" };
const DESC_TAM = { 1: "pequeno", 2: "médio", 4: "grande" };

const avisarAoVivo = () => window.dispatchEvent(new Event("hm:conteudo"));

function layoutDe(chave, catalogo, padrao) {
  const salvo = estado.layouts?.[chave];
  const valido = Array.isArray(salvo) && salvo.every((w) => catalogo[w.id]);
  return (valido ? salvo : padrao).map((w) => ({
    id: w.id,
    tamanho: catalogo[w.id].tamanhos.includes(w.tamanho) ? w.tamanho : catalogo[w.id].tamanho,
    opts: { ...padraoOpts(catalogo[w.id]), ...w.opts },
  }));
}
const padraoOpts = (def) => Object.fromEntries((def.opcoes || []).map((o) => [o.chave, o.valores[0][0]]));

function gravar(chave, layout) {
  estado.layouts = { ...estado.layouts, [chave]: layout.map(({ id, tamanho, opts }) => ({ id, tamanho, opts })) };
  salvar();
}

function widgetHTML(def, w) {
  const opcoes = (def.opcoes || []).map((o) => `
    <div class="w-seg" role="group" aria-label="${esc(o.rotulo)}">
      ${o.valores.map(([v, t]) => `<button type="button" data-opt="${o.chave}" data-val="${v}" aria-pressed="${String(w.opts[o.chave]) === String(v)}">${esc(t)}</button>`).join("")}
    </div>`).join("");
  const tamanhos = def.tamanhos.length > 1 ? `
    <div class="w-sizes" role="group" aria-label="Tamanho de ${esc(def.nome)}">
      ${def.tamanhos.map((t) => `<button type="button" data-tam="${t}" aria-pressed="${t === w.tamanho}" aria-label="Tamanho ${DESC_TAM[t]}">${NOME_TAM[t]}</button>`).join("")}
    </div>` : "";
  return `
  <article class="w w-${w.tamanho} ${def.compacto ? "w-compacto" : ""}" data-w="${w.id}" aria-label="${esc(def.nome)}">
    <div class="w-edit">
      <button type="button" class="w-handle" data-handle aria-label="Mover ${esc(def.nome)}. Use as setas para mudar de posição." title="Arraste para mover">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g></svg>
      </button>
      <span class="w-edit-fill"></span>
      ${tamanhos}
      <button type="button" class="w-remove" data-remover aria-label="Remover ${esc(def.nome)}">${icon("x")}</button>
    </div>
    <div class="w-head">
      <h2 class="w-h">${def.ic ? `<span class="w-ic">${icon(def.ic)}</span>` : ""}${esc(def.titulo?.(w.opts) ?? def.nome)}</h2>
      ${def.link ? `<a class="link-more" href="${def.link.href}">${esc(def.link.txt)} ${icon("seta")}</a>` : ""}
    </div>
    ${opcoes ? `<div class="w-opts">${opcoes}</div>` : ""}
    <div class="w-body">${def.render(w.opts)}</div>
  </article>`;
}

/**
 * Monta a tela de widgets. Devolve { html, montar } para a view usar.
 * cab = HTML do cabeçalho da página (recebe o botão Personalizar em {acoes}).
 */
export function painelDeWidgets({ chave, catalogo, padrao, cabecalho, aoMontar }) {
  let layout = layoutDe(chave, catalogo, padrao);

  const botao = `<button type="button" class="btn-sm" data-personalizar aria-pressed="false">${icon("config")}<span>Personalizar</span></button>`;

  const html = `
    ${cabecalho(botao)}
    <div class="w-toolbar" data-toolbar hidden>
      <p class="w-tip">Arraste pelos pontinhos para mudar a ordem. Use <strong>P</strong>, <strong>M</strong> e <strong>G</strong> para o tamanho.</p>
      <div class="w-toolbar-actions">
        <button type="button" class="btn-sm" data-restaurar>Restaurar padrão</button>
        <button type="button" class="btn-sm btn-sm-solid" data-concluir>${icon("check")}Concluir</button>
      </div>
    </div>
    <div class="wgrid" data-grid>${layout.map((w) => widgetHTML(catalogo[w.id], w)).join("")}</div>
    <section class="w-catalog" data-catalogo hidden aria-labelledby="cat-h">
      <h2 class="w-cat-h" id="cat-h">Adicionar ao painel</h2>
      <div class="w-cat-list" data-cat-list></div>
    </section>`;

  function montar(root) {
    const grid = root.querySelector("[data-grid]");
    const btn = root.querySelector("[data-personalizar]");
    const barra = root.querySelector("[data-toolbar]");
    const cat = root.querySelector("[data-catalogo]");
    const catList = root.querySelector("[data-cat-list]");

    const doDom = () => [...grid.children].map((el) => layout.find((w) => w.id === el.dataset.w));
    const salvarOrdem = () => { layout = doDom(); gravar(chave, layout); };

    const desenharCatalogo = () => {
      const fora = Object.entries(catalogo).filter(([id]) => !layout.some((w) => w.id === id));
      catList.innerHTML = fora.length
        ? fora.map(([id, d]) => `
          <button type="button" class="w-cat-item" data-add="${id}">
            <span class="w-cat-ic">${icon(d.ic || "visao")}</span>
            <span><strong>${esc(d.nome)}</strong><small>${esc(d.desc || "")}</small></span>
            <span class="w-cat-plus" aria-hidden="true">+</span>
          </button>`).join("")
        : `<p class="muted small">Todos os widgets já estão no painel.</p>`;
    };

    const editar = (on) => {
      root.querySelector(".main, main")?.classList.toggle("is-editing", on);
      grid.classList.toggle("is-editing", on);
      barra.hidden = !on; cat.hidden = !on;
      btn.setAttribute("aria-pressed", String(on));
      btn.querySelector("span").textContent = on ? "Personalizando…" : "Personalizar";
      if (on) { desenharCatalogo(); grid.querySelector("[data-handle]")?.focus(); }
    };
    btn.addEventListener("click", () => editar(btn.getAttribute("aria-pressed") !== "true"));
    root.querySelector("[data-concluir]").addEventListener("click", () => { editar(false); btn.focus(); toast("Painel salvo."); });
    root.querySelector("[data-restaurar]").addEventListener("click", () => {
      layout = layoutDe("__nenhum__", catalogo, padrao);
      gravar(chave, layout);
      flip(() => { grid.innerHTML = layout.map((w) => widgetHTML(catalogo[w.id], w)).join(""); });
      desenharCatalogo(); aoMontar?.(grid); avisarAoVivo();
      toast("Painel voltou ao padrão.");
    });

    // FLIP: anima os vizinhos quando a ordem ou o tamanho muda
    function flip(mudar) {
      const antes = new Map([...grid.children].map((el) => [el.dataset.w, el.getBoundingClientRect()]));
      mudar();
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      for (const el of grid.children) {
        const a = antes.get(el.dataset.w); if (!a || el.classList.contains("is-dragging")) continue;
        const b = el.getBoundingClientRect();
        const dx = a.left - b.left, dy = a.top - b.top;
        if (!dx && !dy) continue;
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
      }
    }

    // Cliques dentro da grade: opções, tamanho, remover
    grid.addEventListener("click", (e) => {
      const art = e.target.closest("[data-w]"); if (!art) return;
      const w = layout.find((x) => x.id === art.dataset.w);
      const def = catalogo[w.id];
      const opt = e.target.closest("[data-opt]");
      if (opt) {
        const atual = w.opts[opt.dataset.opt];
        const novo = typeof atual === "number" ? Number(opt.dataset.val) : opt.dataset.val;
        w.opts = { ...w.opts, [opt.dataset.opt]: novo };
        gravar(chave, layout);
        const novoEl = htmlParaEl(widgetHTML(def, w));
        art.replaceWith(novoEl);
        novoEl.querySelector(`[data-opt="${opt.dataset.opt}"][data-val="${opt.dataset.val}"]`)?.focus();
        aoMontar?.(novoEl); avisarAoVivo();
        return;
      }
      const tam = e.target.closest("[data-tam]");
      if (tam) {
        w.tamanho = Number(tam.dataset.tam);
        gravar(chave, layout);
        flip(() => {
          art.className = art.className.replace(/\bw-[124]\b/, `w-${w.tamanho}`);
          art.querySelectorAll("[data-tam]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.tam) === w.tamanho)));
        });
        return;
      }
      if (e.target.closest("[data-remover]")) {
        const prox = art.nextElementSibling || art.previousElementSibling;
        flip(() => art.remove());
        layout = doDom(); gravar(chave, layout);
        desenharCatalogo();
        (prox?.querySelector("[data-handle]") || btn).focus();
        toast(`${def.nome} removido. Dá para adicionar de volta logo abaixo.`);
      }
    });

    catList.addEventListener("click", (e) => {
      const b = e.target.closest("[data-add]"); if (!b) return;
      const def = catalogo[b.dataset.add];
      const w = { id: b.dataset.add, tamanho: def.tamanho, opts: padraoOpts(def) };
      layout.push(w); gravar(chave, layout);
      const el = htmlParaEl(widgetHTML(def, w));
      flip(() => grid.appendChild(el));
      aoMontar?.(el); avisarAoVivo();
      desenharCatalogo();
      el.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      el.querySelector("[data-handle]")?.focus();
      toast(`${def.nome} adicionado.`);
    });

    // Teclado: setas no puxador mudam a posição
    grid.addEventListener("keydown", (e) => {
      const h = e.target.closest("[data-handle]"); if (!h) return;
      const art = h.closest("[data-w]");
      const passo = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
      if (!passo) return;
      e.preventDefault();
      const alvo = passo < 0 ? art.previousElementSibling : art.nextElementSibling;
      if (!alvo) return;
      flip(() => (passo < 0 ? grid.insertBefore(art, alvo) : grid.insertBefore(alvo, art)));
      salvarOrdem();
      h.focus();
      const pos = [...grid.children].indexOf(art) + 1;
      toast(`${catalogo[art.dataset.w].nome}: posição ${pos} de ${grid.children.length}.`);
    });

    // Arrastar com ponteiro (mouse e toque usam o mesmo caminho)
    grid.addEventListener("pointerdown", (e) => {
      const h = e.target.closest("[data-handle]");
      if (!h || !grid.classList.contains("is-editing") || e.button > 0) return;
      e.preventDefault();
      const art = h.closest("[data-w]");
      art.classList.add("is-dragging");
      document.body.classList.add("is-dragging-w");
      let x = e.clientX, y = e.clientY, rolagem = 0, pendente = false, livreEm = 0;

      // Decide onde o widget entra, olhando o que está sob o ponteiro.
      // Enquanto os vizinhos ainda animam para o lugar novo, espera: senão o
      // alvo "foge" do ponteiro e o widget para no meio do caminho.
      const avaliar = () => {
        const sob = document.elementFromPoint(x, y)?.closest("[data-w]");
        if (!sob || sob === art || sob.parentElement !== grid) return;
        const r = sob.getBoundingClientRect();
        const mesmaLinha = Math.abs(r.top - art.offsetTop - grid.getBoundingClientRect().top) < 8;
        const depois = mesmaLinha ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
        const ref = depois ? sob.nextElementSibling : sob;
        if (ref === art || ref === art.nextElementSibling) return; // já está ali
        flip(() => grid.insertBefore(art, ref));
        livreEm = performance.now() + 280;
        pendente = true; // reavalia quando assentar: pode faltar mais um passo até o ponteiro
      };

      const quadro = () => {
        const borda = 90; // perto das bordas da tela, rola sozinho (celular)
        const v = y < borda ? -(borda - y) / 6 : y > innerHeight - borda ? (y - (innerHeight - borda)) / 6 : 0;
        if (v) { window.scrollBy(0, v); pendente = true; }
        if (pendente && performance.now() >= livreEm) { pendente = false; avaliar(); }
        rolagem = requestAnimationFrame(quadro);
      };
      rolagem = requestAnimationFrame(quadro);

      const mover = (ev) => { x = ev.clientX; y = ev.clientY; pendente = true; };
      const soltar = () => {
        cancelAnimationFrame(rolagem);
        art.classList.remove("is-dragging");
        document.body.classList.remove("is-dragging-w");
        window.removeEventListener("pointermove", mover);
        window.removeEventListener("pointerup", soltar);
        window.removeEventListener("pointercancel", soltar);
        salvarOrdem();
      };
      // escuta na janela: mover o widget no DOM solta a captura do ponteiro
      window.addEventListener("pointermove", mover);
      window.addEventListener("pointerup", soltar);
      window.addEventListener("pointercancel", soltar);
    });

    aoMontar?.(grid);
  }

  return { html, montar };
}

function htmlParaEl(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
