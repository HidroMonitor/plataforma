// Área da equipe HidroMonitor: lista, cadastro e gestão de condomínios.
// Rotas públicas (#/equipe, #/equipe/novo, #/equipe/c/<id>[/aba]) que conferem
// sozinhas o login e a permissão; quem grava são funções do banco que só
// aceitam a equipe (cadastrar/excluir) ou o síndico/equipe (o resto).
import { esc, icon, toast, haQuanto } from "../util.js";
import { supa, supabaseConfigurado, chamarConvite } from "../supabase.js";
import { montarGestao, ABAS } from "./gestao.js";

const MAX_UNIDADES = 500;
const dataBr = (d) => new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" }).replace(".", "");

// rascunho do formulário (sobrevive a trocar de tela e voltar)
let rascunho = null;
// convite gerado no cadastro, mostrado uma vez na página do condomínio
let avisoCadastro = null;
const novoRascunho = () => ({
  nome: "", endereco: "", cidade: "",
  andares: 4, porAndar: 3, primeiroAndar: 1, moradores: 2,
  unidades: [],
  fechamento_dia: 5, conta_valor: "", area_comum_pct: 10,
  email: "",
});

/** "101, 102…" a partir de andares × unidades por andar. Andar 0 vira "T01". */
export function gerarUnidades({ andares, porAndar, primeiroAndar, moradores }) {
  const lista = [];
  const larg = porAndar > 99 ? 3 : 2;
  for (let a = primeiroAndar; a < primeiroAndar + andares; a++) {
    for (let i = 1; i <= porAndar; i++) {
      const n = String(i).padStart(larg, "0");
      lista.push({ codigo: a === 0 ? `T${n}` : `${a}${n}`, andar: a, moradores });
    }
  }
  return lista;
}

/** Problemas que impedem enviar (mesmas regras do banco, para avisar antes). */
export function validar(r) {
  const erros = [];
  if (!r.nome.trim()) erros.push("Informe o nome do condomínio.");
  if (!r.unidades.length) erros.push("Gere ou adicione pelo menos uma unidade.");
  if (r.unidades.length > MAX_UNIDADES) erros.push(`No máximo ${MAX_UNIDADES} unidades por cadastro.`);
  const vistos = new Set();
  for (const u of r.unidades) {
    const c = String(u.codigo).trim();
    if (!c) { erros.push("Há uma unidade sem número."); break; }
    if (vistos.has(c)) { erros.push(`A unidade ${c} aparece duas vezes.`); break; }
    vistos.add(c);
    if (!(u.moradores >= 1 && u.moradores <= 30)) { erros.push(`Moradores da unidade ${c}: de 1 a 30.`); break; }
  }
  if (!(r.fechamento_dia >= 1 && r.fechamento_dia <= 28)) erros.push("Dia de fechamento: de 1 a 28.");
  if (!(r.area_comum_pct >= 0 && r.area_comum_pct <= 60)) erros.push("Área comum: de 0% a 60%.");
  if (r.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) erros.push("E-mail do síndico inválido.");
  return erros;
}

const MSG_BANCO = [
  [/unidades_condominio_id_codigo_key/i, "Há números de unidade repetidos."],
  [/JWT|not authenticated|sessão/i, "Sua sessão expirou. Entre de novo."],
];
const traduz = (m = "") => MSG_BANCO.find(([re]) => re.test(m))?.[1] || m || "Não foi possível cadastrar agora.";

function topo(email) {
  return `
  <header class="eq-top">
    <a class="brand" href="#/equipe" aria-label="HidroMonitor, condomínios da equipe">
      <img src="/img/logo-mark.webp" width="36" height="36" alt="" />
      <span class="wordmark"><span class="w-hidro">Hidro</span><span class="w-monitor">Monitor</span></span>
    </a>
    <span class="eq-tag">Equipe</span>
    ${email ? `<span class="eq-quem">${esc(email)}</span><button type="button" class="btn-sm" data-eq-sair>${icon("sair")}Sair</button>` : ""}
  </header>`;
}

const aviso = (titulo, txt, acao = "") => `
  <section class="card eq-aviso">
    <h1 class="page-h">${titulo}</h1>
    <p class="muted">${txt}</p>
    ${acao}
  </section>`;

/** Versão "X.Y.Z" gravada no binário do firmware ("https-X.Y.Z\0"), ou null se não houver exatamente uma. */
export function versaoDoBinario(bytes) {
  if (bytes[0] !== 0xe9) return null;
  const txt = new TextDecoder("latin1").decode(bytes);
  const achadas = [...new Set([...txt.matchAll(/https-(\d{1,6}\.\d{1,6}\.\d{1,6})\0/g)].map((m) => m[1]))];
  return achadas.length === 1 ? achadas[0] : null;
}
const mb = (n) => `${(n / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} MB`;
const RESULTADO_OTA = { sucesso: ["chip-ok", "Atualizou"], falha: ["chip-crit", "Falhou"], rollback: ["chip-crit", "Voltou à anterior"] };

/** Rota da equipe. `tela` = "lista" | "novo" | "condominio" | "firmware". */
export function equipe(tela = "lista", condId = null, aba = null) {
  return {
    titulo: tela === "novo" ? "Novo condomínio" : tela === "condominio" ? "Condomínio" : tela === "firmware" ? "Firmware" : tela === "codigos" ? "Códigos grátis" : "Condomínios",
    html: `<div class="eq" data-eq>${topo("")}<main id="conteudo" class="main eq-main" tabindex="-1"><p class="boot" role="status">Conferindo o acesso…</p></main></div>`,
    montar(root) {
      const casca = root.querySelector("[data-eq]");
      const main = () => casca.querySelector("main");
      let vivo = true;
      let limparGestao = null;

      const trocarTopo = (email) => {
        casca.querySelector(".eq-top").outerHTML = topo(email);
        casca.querySelector("[data-eq-sair]")?.addEventListener("click", async () => {
          await supa().auth.signOut().catch(() => {});
          location.hash = "#/entrar";
        });
      };

      (async () => {
        if (!supabaseConfigurado()) {
          main().innerHTML = aviso("Cadastro indisponível", "O banco de dados não está configurado neste endereço.");
          return;
        }
        const s = supa();
        const { data: { user } } = await s.auth.getUser();
        if (!vivo) return;
        if (!user) {
          main().innerHTML = aviso("Entre para cadastrar", "Esta área é da equipe HidroMonitor. Entre com a sua conta para cadastrar condomínios.",
            `<a class="btn" href="#/entrar" data-eq-entrar>Entrar ${icon("seta", "ic arrow")}</a>`);
          main().querySelector("[data-eq-entrar]").addEventListener("click", () => {
            try { sessionStorage.setItem("hm-voltar", location.hash || "#/equipe"); } catch { /* sem armazenamento */ }
          });
          return;
        }
        trocarTopo(user.email);
        const { data: eq } = await s.from("equipe").select("user_id").eq("user_id", user.id).maybeSingle();
        if (!vivo) return;
        if (!eq) {
          main().innerHTML = aviso("Sem permissão", `A conta <strong>${esc(user.email)}</strong> não faz parte da equipe HidroMonitor. Peça para alguém da equipe incluir você.`);
          return;
        }
        if (tela === "novo") telaForm();
        else if (tela === "condominio") telaCondominio();
        else if (tela === "firmware") telaFirmware();
        else if (tela === "codigos") telaCodigos();
        else telaLista();
      })().catch((e) => { console.error(e); if (vivo) main().innerHTML = aviso("Algo deu errado", "Não foi possível carregar agora. Recarregue a página."); });

      // ---------------- lista ----------------
      async function telaLista() {
        main().innerHTML = `
          <header class="page-head"><div class="page-head-row">
            <div><h1 class="page-h">Condomínios</h1><p class="page-sub">Abra um condomínio para editar dados, unidades, acessos e sensores.</p></div>
            <div class="page-actions"><a class="btn-sm" href="#/equipe/codigos">${icon("rateio")}Códigos grátis</a><a class="btn-sm" href="#/equipe/firmware">${icon("sensor")}Firmware</a><a class="btn" href="#/equipe/novo">Novo condomínio ${icon("seta", "ic arrow")}</a></div>
          </div></header>
          <section class="card card-table" aria-label="Condomínios cadastrados" data-lista><p class="boot" role="status">Carregando…</p></section>`;
        const { data, error } = await supa().rpc("condominios_da_equipe");
        if (!vivo) return;
        const alvo = main().querySelector("[data-lista]");
        if (!alvo) return;
        if (error) { alvo.innerHTML = `<p class="form-erro">${esc(traduz(error.message))}</p>`; return; }
        if (!data.length) {
          alvo.innerHTML = `<div class="eq-vazio">${icon("unidades")}<p><strong>Nenhum condomínio ainda.</strong><br />Comece pelo primeiro: leva uns dois minutos.</p></div>`;
          return;
        }
        alvo.innerHTML = `
          <table class="tbl">
            <thead><tr><th scope="col">Condomínio</th><th scope="col">Unidades</th><th scope="col">Sensores</th><th scope="col">Síndico</th><th scope="col">Cadastrado</th></tr></thead>
            <tbody>${data.map((c) => `
              <tr>
                <th scope="row"><a href="#/equipe/c/${c.id}">${esc(c.nome)}</a><span class="sub">${esc(c.cidade || "—")}</span></th>
                <td data-k="Unidades">${c.unidades}</td>
                <td data-k="Sensores">${c.sensores}</td>
                <td data-k="Síndico">${Number(c.sindicos) > 0 ? '<span class="chip chip-ok">Ativo</span>' : Number(c.convites_pendentes) > 0 ? '<span class="chip chip-warn">Convite enviado</span>' : '<span class="chip chip-crit">Sem síndico</span>'}</td>
                <td data-k="Cadastrado">${dataBr(c.criado_em)}</td>
              </tr>`).join("")}</tbody>
          </table>`;
      }

      // ---------------- página do condomínio ----------------
      async function telaCondominio() {
        const { data: c } = await supa().from("condominios").select("nome, cidade").eq("id", condId).maybeSingle();
        if (!vivo) return;
        if (!c) { main().innerHTML = aviso("Condomínio não encontrado", "Ele pode ter sido excluído.", `<a class="btn-sm" href="#/equipe">${icon("voltar")}Condomínios</a>`); return; }
        document.title = `${c.nome} · HidroMonitor`;
        main().innerHTML = `
          <header class="page-head">
            <a class="back" href="#/equipe">${icon("voltar")}Condomínios</a>
            <div class="page-head-row"><div><h1 class="page-h" data-nome>${esc(c.nome)}</h1><p class="page-sub">${esc(c.cidade || "")}</p></div></div>
          </header>
          <div data-gestao></div>`;
        const av = avisoCadastro?.id === condId ? avisoCadastro.html : "";
        avisoCadastro = null;
        limparGestao = montarGestao(main().querySelector("[data-gestao]"), condId, {
          equipe: true, base: `#/equipe/c/${condId}`, aba: ABAS.some((a) => a.id === aba) ? aba : "dados", aviso: av,
          aoExcluir: () => { location.hash = "#/equipe"; },
          aoMudar: async () => {
            const { data: n } = await supa().from("condominios").select("nome").eq("id", condId).maybeSingle();
            const h = main()?.querySelector("[data-nome]");
            if (n && h) h.textContent = n.nome;
          },
        });
      }

      // ---------------- códigos de meses grátis ----------------
      async function telaCodigos() {
        main().innerHTML = `
          <header class="page-head">
            <a class="back" href="#/equipe">${icon("voltar")}Condomínios</a>
            <div class="page-head-row"><div><h1 class="page-h">Códigos grátis</h1><p class="page-sub">Cada código vale uma vez. O síndico digita em Configurações → Assinatura e ganha os meses; a cobrança só começa depois.</p></div></div>
          </header>
          <section class="card">
            <form class="fw-form" data-novo novalidate>
              <label class="field"><span>Meses grátis (1 a 24)</span><input type="number" name="meses" value="3" min="1" max="24" inputmode="numeric" /></label>
              <label class="field"><span>Quantos códigos (1 a 50)</span><input type="number" name="qtd" value="1" min="1" max="50" inputmode="numeric" /></label>
              <p class="form-erro" role="alert" hidden></p>
              <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid">Gerar</button></span>
            </form>
          </section>
          <section class="card card-table" aria-label="Códigos" data-cods><p class="boot" role="status">Carregando…</p></section>`;
        const f = main().querySelector("[data-novo]"); const er = f.querySelector(".form-erro");
        f.addEventListener("submit", async (e) => {
          e.preventDefault(); er.hidden = true;
          const { error } = await supa().rpc("criar_codigos_gratis", { p_meses: Number(f.meses.value), p_quantidade: Number(f.qtd.value) });
          if (error) { er.textContent = traduz(error.message); er.hidden = false; return; }
          await listar();
        });
        async function listar() {
          const { data, error } = await supa().from("codigos_gratis").select("codigo, meses, criado_em, usado_em, condominios(nome)").order("criado_em", { ascending: false }).limit(200);
          if (!vivo) return;
          const alvo = main().querySelector("[data-cods]");
          if (error) { alvo.innerHTML = `<p class="form-erro">${esc(traduz(error.message))}</p>`; return; }
          alvo.innerHTML = data.length ? `
            <table class="tbl">
              <thead><tr><th scope="col">Código</th><th scope="col">Meses</th><th scope="col">Situação</th></tr></thead>
              <tbody>${data.map((c) => `<tr>
                <th scope="row"><code>${esc(c.codigo)}</code></th>
                <td data-k="Meses">${c.meses}</td>
                <td data-k="Situação">${c.usado_em ? `<span class="chip">Usado${c.condominios?.nome ? ` · ${esc(c.condominios.nome)}` : ""}</span>` : '<span class="chip chip-ok">Disponível</span>'}</td>
              </tr>`).join("")}</tbody>
            </table>` : `<p class="empty">Nenhum código ainda.</p>`;
        }
        await listar();
      }

      // ---------------- firmware (OTA) ----------------
      async function telaFirmware() {
        main().innerHTML = `
          <header class="page-head">
            <a class="back" href="#/equipe">${icon("voltar")}Condomínios</a>
            <div class="page-head-row"><div><h1 class="page-h">Firmware</h1><p class="page-sub">Publique a versão nova e as placas atualizam sozinhas pela internet. Cada uma espera a água parar e a válvula estar aberta, e volta para a versão anterior se a nova não funcionar.</p></div></div>
          </header>
          <section class="card fw-pub">
            <div class="card-head"><h2 class="card-h">Publicar versão nova</h2><span class="card-note" data-atual></span></div>
            <form class="fw-form" data-pub novalidate>
              <label class="field"><span>Arquivo .ino.bin</span><input type="file" name="arq" accept=".bin,application/octet-stream" /></label>
              <p class="hint" data-info>Arduino IDE → <strong>Sketch → Exportar binário compilado</strong> → use o <code>hidromonitor-esp32-https.ino.bin</code> (não o <code>merged</code>). Antes, suba <code>VERSAO_SEMVER</code> no código.</p>
              <label class="switch"><input type="checkbox" name="todos" checked /><span class="switch-ui" aria-hidden="true"></span><span><strong>Atualizar agora</strong><small>Desligado, cada placa pega a versão nova em até 6 h</small></span></label>
              <label class="switch"><input type="checkbox" name="teste" checked /><span class="switch-ui" aria-hidden="true"></span><span><strong>Só nas placas de teste</strong><small>As outras recebem quando você clicar em "Liberar para todas"</small></span></label>
              <p class="form-erro" role="alert" hidden></p>
              <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid" disabled>${icon("baixar")}Publicar</button></span>
            </form>
          </section>
          <section class="card card-table" aria-label="Placas" data-placas><p class="boot" role="status">Carregando…</p></section>
          <section class="card card-table" aria-label="Versões publicadas" data-versoes></section>`;
        const f = main().querySelector("[data-pub]");
        const info = f.querySelector("[data-info]"); const er = f.querySelector(".form-erro"); const btn = f.querySelector("button");
        let escolhido = null;
        const erro = (m) => { er.textContent = m; er.hidden = !m; };

        f.arq.addEventListener("change", async () => {
          escolhido = null; btn.disabled = true; erro("");
          const arq = f.arq.files[0];
          if (!arq) return;
          const bytes = new Uint8Array(await arq.arrayBuffer());
          const versao = versaoDoBinario(bytes);
          if (!versao) { erro("Esse arquivo não é o firmware do HidroMonitor (use o .ino.bin exportado pela Arduino IDE)."); return; }
          escolhido = { arq, versao };
          info.innerHTML = `Versão <strong>${esc(versao)}</strong> · ${mb(arq.size)}`;
          btn.disabled = false;
          btn.innerHTML = `${icon("baixar")}Publicar ${esc(versao)}`;
        });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          if (!escolhido) return;
          const todos = f.todos.checked; const soTeste = f.teste.checked;
          if (!confirm(`Publicar o firmware ${escolhido.versao} ${soTeste ? "só nas placas de teste" : "para TODAS as placas"}?${todos ? " Elas procuram a versão nova no próximo envio (até 1 min)." : ""}`)) return;
          btn.disabled = true; erro("");
          try {
            const b64 = await new Promise((ok, falha) => { const l = new FileReader(); l.onload = () => ok(String(l.result).split(",")[1]); l.onerror = falha; l.readAsDataURL(escolhido.arq); });
            const { data, error } = await supa().rpc("publicar_firmware", { p_binario_base64: b64, p_atualizar_todos: todos, p_so_teste: soTeste });
            if (error) throw error;
            toast(`Firmware ${data.versao} publicado${data.so_teste ? " em teste" : ""}${data.placas_avisadas ? ` · ${data.placas_avisadas} ${data.placas_avisadas === 1 ? "placa avisada" : "placas avisadas"}` : ""}`);
            f.reset(); escolhido = null; btn.innerHTML = `${icon("baixar")}Publicar`;
            info.textContent = "Publicado. Acompanhe abaixo: cada placa mostra o resultado depois de reiniciar.";
            await carregarFw();
          } catch (err) { erro(err.message || "Não foi possível publicar agora."); btn.disabled = false; }
        });
        await carregarFw();
      }

      async function carregarFw() {
        const { data, error } = await supa().rpc("firmware_painel");
        if (!vivo) return;
        const alvoP = main().querySelector("[data-placas]"); const alvoV = main().querySelector("[data-versoes]");
        if (!alvoP) return;
        if (error) { alvoP.innerHTML = `<p class="form-erro">${esc(traduz(error.message))}</p>`; return; }
        const atual = data.versoes.find((v) => v.liberada_em)?.versao;   // a que todas recebem
        const emTeste = data.versoes[0] && !data.versoes[0].liberada_em ? data.versoes[0].versao : null;   // a que só as de teste recebem
        main().querySelector("[data-atual]").textContent = [atual ? `Liberada: ${atual}` : "", emTeste ? `Em teste: ${emTeste}` : ""].filter(Boolean).join(" · ") || "Nenhuma publicada ainda";
        const verPlaca = (p) => p.ota?.versao || String(p.firmware || "").replace(/^https-/, "") || "—";
        const temOta = (p) => Boolean(p.ota?.versao);
        alvoP.innerHTML = `
          <div class="card-head"><h2 class="card-h">Placas</h2><button type="button" class="btn-sm" data-todas ${data.placas.length && atual ? "" : "disabled"}>${icon("troca")}Atualizar todas agora</button></div>
          ${data.placas.length ? `
          <table class="tbl">
            <thead><tr><th scope="col">Placa</th><th scope="col">Teste</th><th scope="col">Condomínio</th><th scope="col">Versão</th><th scope="col">Última atualização</th><th scope="col">Último envio</th></tr></thead>
            <tbody>${data.placas.map((p) => {
              const [cls, txt] = RESULTADO_OTA[p.ota?.resultado] || [];
              const alvo = p.teste ? emTeste || atual : atual;
              const naVersao = alvo && verPlaca(p) === alvo;
              return `
              <tr>
                <th scope="row"><code>${esc(p.serial)}</code></th>
                <td data-k="Teste"><label class="chk"><input type="checkbox" data-teste="${p.id}" ${p.teste ? "checked" : ""} aria-label="Placa de teste ${esc(p.serial)}" /> ${p.teste ? '<span class="chip chip-warn">teste</span>' : ""}</label></td>
                <td data-k="Condomínio"><a href="#/equipe/c/${p.condominio_id}/sensores">${esc(p.condominio)}</a></td>
                <td data-k="Versão">${esc(verPlaca(p))}${naVersao ? ' <span class="chip chip-ok">em dia</span>' : ""}${!temOta(p) ? '<span class="sub txt-warn">sem OTA: grave a 1.4.0 por USB</span>' : ""}</td>
                <td data-k="Última atualização">${p.pedido_em ? '<span class="chip chip-warn">Pedido enviado</span><span class="sub">aguardando o próximo envio</span>' : ""}${txt ? `<span class="chip ${cls}">${txt}${p.ota.alvo ? ` ${esc(p.ota.alvo)}` : ""}</span>` : ""}${p.ota?.adiada ? `<span class="sub">adiada: ${esc(p.ota.adiada)}</span>` : ""}${p.ota?.motivo && p.ota?.resultado !== "sucesso" ? `<span class="sub">${esc(p.ota.motivo)}</span>` : ""}${!p.pedido_em && !txt && !p.ota?.adiada ? "—" : ""}</td>
                <td data-k="Último envio">${p.ultimo_contato ? haQuanto(new Date(p.ultimo_contato)) : "—"}</td>
              </tr>`;
            }).join("")}</tbody>
          </table>` : `<p class="empty">${icon("sensor")}Nenhuma placa pareada ainda.</p>`}`;
        alvoV.innerHTML = `
          <div class="card-head"><h2 class="card-h">Versões publicadas</h2></div>
          ${data.versoes.length ? `
          <table class="tbl">
            <thead><tr><th scope="col">Versão</th><th scope="col">Tamanho</th><th scope="col">Publicada</th><th scope="col">SHA-256</th><th scope="col">Situação</th></tr></thead>
            <tbody>${data.versoes.map((v) => `
              <tr>
                <th scope="row">${esc(v.versao)}${v.versao === atual ? ' <span class="chip chip-ok">atual</span>' : ""}</th>
                <td data-k="Tamanho">${mb(v.tamanho)}</td>
                <td data-k="Publicada">${dataBr(v.publicado_em)}</td>
                <td data-k="SHA-256"><code title="${esc(v.sha256)}">${esc(v.sha256.slice(0, 12))}…</code></td>
                <td data-k="Situação">${v.liberada_em ? `liberada ${dataBr(v.liberada_em)}` : `<span class="chip chip-warn">em teste</span> <button type="button" class="btn-sm" data-liberar="${esc(v.versao)}">Liberar para todas</button>`}</td>
              </tr>`).join("")}</tbody>
          </table>` : `<p class="empty">Nenhuma versão publicada. A primeira entra pelo formulário acima.</p>`}`;
        alvoP.querySelectorAll("[data-teste]").forEach((c) => c.addEventListener("change", async () => {
          c.disabled = true;
          const { error: e2 } = await supa().rpc("marcar_placa_teste", { p_sensor: c.dataset.teste, p_teste: c.checked });
          if (e2) { toast(traduz(e2.message)); c.checked = !c.checked; c.disabled = false; return; }
          await carregarFw();
        }));
        alvoV.querySelectorAll("[data-liberar]").forEach((b) => b.addEventListener("click", async () => {
          if (!confirm(`Liberar a versão ${b.dataset.liberar} para TODAS as placas? Elas procuram a versão no próximo envio (até 1 min). Libere só depois de testar nas placas de teste.`)) return;
          b.disabled = true;
          const { data: r, error: e2 } = await supa().rpc("liberar_firmware", { p_versao: b.dataset.liberar, p_atualizar_todos: true });
          if (e2) { toast(traduz(e2.message)); b.disabled = false; return; }
          toast(`Versão ${r.versao} liberada · ${r.placas_avisadas} ${r.placas_avisadas === 1 ? "placa avisada" : "placas avisadas"}`);
          await carregarFw();
        }));
        alvoP.querySelector("[data-todas]")?.addEventListener("click", async (ev) => {
          if (!confirm(`Pedir para todas as ${data.placas.length} placas procurarem a versão ${atual} agora? Placas já nessa versão não fazem nada.`)) return;
          ev.currentTarget.disabled = true;
          const { data: n, error: e2 } = await supa().rpc("pedir_atualizacao_todos");
          if (e2) { toast(traduz(e2.message)); ev.currentTarget.disabled = false; return; }
          toast(`${n} ${n === 1 ? "placa avisada" : "placas avisadas"}`);
          await carregarFw();
        });
      }

      // ---------------- cadastro ----------------
      function telaForm() {
        rascunho ||= novoRascunho();
        const r = rascunho;
        const num = (name, val, { min, max, step = 1, suf = "", pre = "" } = {}) => `
          <span class="${pre ? "input-pre" : "input-suf"}">${pre ? `<span aria-hidden="true">${pre}</span>` : ""}<input type="number" name="${name}" value="${esc(val)}" ${min != null ? `min="${min}"` : ""} ${max != null ? `max="${max}"` : ""} step="${step}" inputmode="decimal" />${suf ? `<span aria-hidden="true">${suf}</span>` : ""}</span>`;
        main().innerHTML = `
          <header class="page-head">
            <a class="back" href="#/equipe">${icon("voltar")}Condomínios</a>
            <div class="page-head-row"><div><h1 class="page-h">Novo condomínio</h1><p class="page-sub">Os sensores entram depois, pareando cada ESP32 com um código. Tudo aqui pode ser editado mais tarde.</p></div></div>
          </header>
          <form class="eq-form" data-form novalidate>
            <section class="card eq-passo">
              <h2 class="card-h"><span class="eq-n">1</span>Prédio</h2>
              <label class="field"><span>Nome do condomínio</span><input name="nome" required maxlength="120" autocomplete="off" value="${esc(r.nome)}" placeholder="Residencial Primavera" /></label>
              <div class="eq-2">
                <label class="field"><span>Endereço <small>(opcional)</small></span><input name="endereco" maxlength="200" value="${esc(r.endereco)}" placeholder="Rua, número" /></label>
                <label class="field"><span>Cidade <small>(opcional)</small></span><input name="cidade" maxlength="80" value="${esc(r.cidade)}" placeholder="Taquara" /></label>
              </div>
            </section>

            <section class="card eq-passo">
              <div class="card-head"><h2 class="card-h"><span class="eq-n">2</span>Unidades</h2><span class="card-note" data-total-un></span></div>
              <div class="eq-gerar">
                <label class="field"><span>Andares</span>${num("andares", r.andares, { min: 1, max: 60 })}</label>
                <label class="field"><span>Por andar</span>${num("porAndar", r.porAndar, { min: 1, max: 40 })}</label>
                <label class="field"><span>Primeiro andar</span>${num("primeiroAndar", r.primeiroAndar, { min: 0, max: 20 })}</label>
                <label class="field"><span>Moradores</span>${num("moradores", r.moradores, { min: 1, max: 30, suf: "por apto" })}</label>
                <button type="button" class="btn-sm btn-sm-solid" data-gerar>${icon("unidades")}Gerar lista</button>
              </div>
              <p class="hint">Gera 101, 102… por andar (andar 0 vira T01). Depois dá para editar, apagar ou incluir unidades soltas.</p>
              <div class="eq-unidades" data-unidades></div>
              <button type="button" class="link-btn" data-add>+ Adicionar unidade</button>
            </section>

            <section class="card eq-passo">
              <h2 class="card-h"><span class="eq-n">3</span>Conta de água <small class="eq-opc">opcional</small></h2>
              <div class="eq-3">
                <label class="field"><span>Dia do fechamento</span>${num("fechamento_dia", r.fechamento_dia, { min: 1, max: 28 })}</label>
                <label class="field"><span>Valor da conta</span>${num("conta_valor", r.conta_valor, { min: 0, step: 0.01, pre: "R$" })}</label>
                <label class="field"><span>Área comum</span>${num("area_comum_pct", r.area_comum_pct, { min: 0, max: 60, step: 0.5, suf: "%" })}</label>
              </div>
              <p class="hint">Usado no rateio da conta entre as unidades. O síndico também pode ajustar depois.</p>
            </section>

            <section class="card eq-passo">
              <h2 class="card-h"><span class="eq-n">4</span>Síndico <small class="eq-opc">opcional</small></h2>
              <label class="field"><span>E-mail do síndico</span><input type="email" name="email" autocomplete="off" value="${esc(r.email)}" placeholder="sindico@email.com" /></label>
              <p class="hint">Gera um convite que vale 7 dias. Mais acessos (outros síndicos, administradora, moradores) entram depois em “Acessos”.</p>
            </section>

            <div class="eq-barra">
              <p data-resumo aria-live="polite"></p>
              <p class="form-erro" data-erro role="alert" hidden></p>
              <button type="submit" class="btn">Cadastrar condomínio ${icon("seta", "ic arrow")}</button>
            </div>
          </form>`;

        const form = main().querySelector("[data-form]");
        const caixa = form.querySelector("[data-unidades]");
        const erro = form.querySelector("[data-erro]");
        const mostrarErro = (m) => { erro.innerHTML = m; erro.hidden = !m; };

        const resumir = () => {
          const n = r.unidades.length;
          form.querySelector("[data-total-un]").textContent = n ? `${n} ${n === 1 ? "unidade" : "unidades"}` : "";
          form.querySelector("[data-resumo]").innerHTML = `<strong>${n}</strong> ${n === 1 ? "unidade" : "unidades"}${r.email ? " · convite para o síndico" : ""}`;
        };

        const desenharUnidades = () => {
          if (!r.unidades.length) { caixa.innerHTML = `<p class="eq-sem-un">Nenhuma unidade ainda. Use “Gerar lista”.</p>`; resumir(); return; }
          caixa.innerHTML = `
            <div class="eq-un-head" aria-hidden="true"><span>Número</span><span>Andar</span><span>Moradores</span><span></span></div>
            ${r.unidades.map((u, i) => `
              <div class="eq-un" data-i="${i}">
                <input name="u-codigo" value="${esc(u.codigo)}" maxlength="20" aria-label="Número da unidade ${i + 1}" />
                <input name="u-andar" type="number" value="${u.andar ?? ""}" min="-5" max="200" aria-label="Andar da unidade ${esc(u.codigo)}" />
                <input name="u-moradores" type="number" value="${u.moradores}" min="1" max="30" aria-label="Moradores da unidade ${esc(u.codigo)}" />
                <button type="button" class="eq-del" data-del aria-label="Remover unidade ${esc(u.codigo)}">${icon("x")}</button>
              </div>`).join("")}`;
          resumir();
        };

        form.addEventListener("input", (e) => {
          const t = e.target;
          if (!erro.hidden) mostrarErro("");
          const linha = t.closest(".eq-un");
          if (linha) {
            const u = r.unidades[Number(linha.dataset.i)];
            if (t.name === "u-codigo") u.codigo = t.value;
            if (t.name === "u-andar") u.andar = t.value === "" ? null : Number(t.value);
            if (t.name === "u-moradores") u.moradores = Number(t.value);
          } else if (t.name in r) {
            r[t.name] = t.type === "number" ? (t.value === "" ? "" : Number(t.value)) : t.value;
          }
          resumir();
        });
        form.addEventListener("click", (e) => {
          const del = e.target.closest("[data-del]");
          if (del) {
            const i = Number(del.closest(".eq-un").dataset.i);
            r.unidades.splice(i, 1);
            desenharUnidades();
            (caixa.querySelectorAll("[data-del]")[Math.min(i, r.unidades.length - 1)] || form.querySelector("[data-add]")).focus();
          }
        });
        form.querySelector("[data-gerar]").addEventListener("click", () => {
          const andares = Math.max(1, Math.min(60, Number(r.andares) || 1));
          const porAndar = Math.max(1, Math.min(40, Number(r.porAndar) || 1));
          if (r.unidades.length && !confirm(`Substituir as ${r.unidades.length} unidades da lista?`)) return;
          r.unidades = gerarUnidades({ andares, porAndar, primeiroAndar: Number(r.primeiroAndar) || 0, moradores: Math.max(1, Math.min(30, Number(r.moradores) || 1)) });
          desenharUnidades();
          toast(`${r.unidades.length} unidades na lista`);
        });
        form.querySelector("[data-add]").addEventListener("click", () => {
          const ult = r.unidades[r.unidades.length - 1];
          r.unidades.push({ codigo: "", andar: ult?.andar ?? null, moradores: Number(r.moradores) || 1 });
          desenharUnidades();
          caixa.querySelector(".eq-un:last-child input")?.focus();
        });

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const erros = validar({ ...r, email: r.email.trim(), conta_valor: Number(r.conta_valor) || 0 });
          if (erros.length) { mostrarErro(erros.map(esc).join("<br />")); return; }
          mostrarErro("");
          const btn = form.querySelector("[type=submit]");
          btn.disabled = true; btn.firstChild.textContent = "Cadastrando… ";
          const { data, error } = await supa().rpc("cadastrar_condominio", { p: {
            nome: r.nome.trim(), endereco: r.endereco.trim(), cidade: r.cidade.trim(),
            fechamento_dia: Number(r.fechamento_dia), conta_valor: Number(r.conta_valor) || 0, area_comum_pct: Number(r.area_comum_pct),
            unidades: r.unidades.map((u) => ({ codigo: String(u.codigo).trim(), andar: u.andar ?? null, moradores: Number(u.moradores) || 1 })),
            sindico: { email: r.email.trim() },
          } });
          if (!vivo) return;
          if (error) { btn.disabled = false; btn.firstChild.textContent = "Cadastrar condomínio "; mostrarErro(esc(traduz(error.message))); return; }
          rascunho = null;
          // o convite sai pela Edge Function: vai por e-mail quando o envio estiver ligado
          let link = data.convite_token ? `${location.origin}/app/#/convite/${data.convite_token}` : null;
          let enviado = false;
          if (data.sindico_email) {
            try {
              const c = await chamarConvite({ acao: "criar", condominio_id: data.condominio_id, email: data.sindico_email, papel: "sindico", origem: location.origin });
              link = c.link; enviado = c.enviado;
            } catch (err) { console.warn("[cadastro] convite pela função falhou; usando o link do cadastro", err); }
          }
          avisoCadastro = {
            id: data.condominio_id,
            html: `<div class="callout callout-ok"><p><strong>${esc(data.nome)}</strong> cadastrado.${enviado ? ` Convite enviado por e-mail para <strong>${esc(data.sindico_email)}</strong>.` : link ? ` Mande este link para <strong>${esc(data.sindico_email)}</strong> criar a senha (vale 7 dias, uso único):` : " Agora convide o síndico em “Acessos” e pareie os sensores em “Sensores”."}</p>
              ${link && !enviado ? `<div class="copiar"><input readonly value="${esc(link)}" aria-label="Link do convite do síndico" /><button type="button" class="btn-sm btn-sm-solid" data-copiar>Copiar</button></div>` : ""}</div>`,
          };
          toast("Condomínio cadastrado");
          location.hash = `#/equipe/c/${data.condominio_id}/${link ? "dados" : "acessos"}`;
        });

        desenharUnidades();
      }

      return () => { vivo = false; limparGestao?.(); };
    },
  };
}
