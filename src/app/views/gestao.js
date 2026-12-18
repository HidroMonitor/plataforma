// Gestão de um condomínio: dados, unidades, acessos e sensores.
// Usado pela equipe (#/equipe/c/<id>) e pelo síndico (#/s/gestao).
// Tudo grava por funções do banco que conferem a permissão por dentro.
import { esc, icon, toast, haQuanto } from "../util.js";
import { supa, chamarConvite } from "../supabase.js";

export const ABAS = [
  { id: "dados", txt: "Dados" },
  { id: "unidades", txt: "Unidades" },
  { id: "acessos", txt: "Acessos" },
  { id: "sensores", txt: "Sensores" },
];

const unica = async (q) => { const { data, error } = await q; if (error) throw new Error(error.message); return data; };
const dataHora = (d) => new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).replace(".", "");
const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MSG = [
  [/sensores_uma_por_unidade/, "Esta unidade já tem um sensor."],
  [/JWT|sess/i, "Sua sessão expirou. Entre de novo."],
];
const traduz = (m = "") => MSG.find(([re]) => re.test(m))?.[1] || m || "Não foi possível salvar agora.";

async function rpc(nome, args) {
  const { data, error } = await supa().rpc(nome, args);
  if (error) throw new Error(traduz(error.message));
  return data;
}

/** Copiar com retorno visível; se o navegador recusar, seleciona o campo. */
async function copiar(texto, campo) {
  try { await navigator.clipboard.writeText(texto); toast("Copiado"); }
  catch { campo?.select?.(); toast("Selecione e copie com Ctrl+C"); }
}

const linkCopiar = (link, rotulo = "Link do convite") => `
  <div class="copiar"><input readonly value="${esc(link)}" aria-label="${esc(rotulo)}" /><button type="button" class="btn-sm btn-sm-solid" data-copiar>Copiar</button></div>`;

function resultadoConvite(r) {
  return r.enviado
    ? `<p class="callout callout-ok">Convite enviado por e-mail para <strong>${esc(r.email)}</strong>. Vale 7 dias.</p>`
    : `<div class="callout"><p>O e-mail automático ainda não está ligado. Copie o link e mande para <strong>${esc(r.email)}</strong> (vale 7 dias, uso único):</p>${linkCopiar(r.link)}</div>`;
}

/**
 * Monta a gestão dentro de `alvo`. Opções:
 *   equipe   – mostra "Excluir condomínio"
 *   base     – prefixo do hash das abas (ex.: "#/equipe/c/<id>" ou "#/s/gestao")
 *   aba      – aba inicial
 *   aviso    – HTML mostrado no topo (ex.: link de convite do cadastro)
 *   aoExcluir, aoMudar – callbacks
 */
export function montarGestao(alvo, condId, { equipe = false, base, aba = "dados", aviso = "", aoExcluir, aoMudar } = {}) {
  let vivo = true;
  let d = null;            // dados carregados
  let pollPar = 0;         // espera do pareamento
  let pollVal = 0;         // espera da válvula obedecer
  const mudou = () => aoMudar?.();

  async function carregar() {
    const s = supa();
    const [cond, unidades, sensores] = await Promise.all([
      unica(s.from("condominios").select("*").eq("id", condId).maybeSingle()),
      unica(s.from("unidades").select("*").eq("condominio_id", condId).order("andar", { nullsFirst: true }).order("codigo")),
      unica(s.from("sensores").select("id, serial, tipo, unidade_id, local, litros_por_pulso, firmware, ultimo_contato, ultimo_rssi, bateria, criado_em, ativo").eq("condominio_id", condId)),
    ]);
    if (!cond) throw new Error("Condomínio não encontrado ou sem acesso.");
    const ids = sensores.map((x) => x.id);
    const [configs, acessos] = await Promise.all([
      ids.length ? unica(s.from("sensor_config").select("sensor_id, versao, wifi_ssid, pedido_em, entregue_em, resultado, resultado_em, valvula_cmd, valvula_versao, valvula_pedido_em, valvula_estado, valvula_versao_aplicada, valvula_relatada_em, ota_pedido_em, estado_aparelho").in("sensor_id", ids)) : [],
      rpc("acessos_condominio", { p_condominio: condId }),
    ]);
    d = { cond, unidades, sensores, configs: new Map(configs.map((c) => [c.sensor_id, c])), acessos };
  }

  const nomeUnidade = (id) => d.unidades.find((u) => u.id === id)?.codigo;

  function desenhar() {
    if (!vivo) return;
    const n = { unidades: d.unidades.length, acessos: d.acessos.membros.length, sensores: d.sensores.length };
    alvo.innerHTML = `
      ${aviso ? `<div class="gs-aviso">${aviso}</div>` : ""}
      <div class="seg seg-tabs gs-tabs" role="tablist" aria-label="Partes do condomínio">
        ${ABAS.map((a) => `<button type="button" role="tab" id="gs-aba-${a.id}" aria-selected="${a.id === aba}" aria-controls="gs-painel" data-aba="${a.id}" tabindex="${a.id === aba ? 0 : -1}">${a.txt}${n[a.id] != null ? ` <span class="count">${n[a.id]}</span>` : ""}</button>`).join("")}
      </div>
      <div id="gs-painel" role="tabpanel" aria-labelledby="gs-aba-${aba}" data-painel></div>`;
    const tabs = [...alvo.querySelectorAll("[data-aba]")];
    tabs.forEach((b, i) => {
      b.addEventListener("click", () => trocarAba(b.dataset.aba));
      b.addEventListener("keydown", (e) => {
        const j = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : -1;
        if (j >= 0) { e.preventDefault(); tabs[j].focus(); trocarAba(tabs[j].dataset.aba); }
      });
    });
    alvo.querySelectorAll(".gs-aviso [data-copiar]").forEach((b) => b.addEventListener("click", () => copiar(b.previousElementSibling.value, b.previousElementSibling)));
    painel();
  }

  function trocarAba(id) {
    if (id === aba) return;
    aba = id;
    clearInterval(pollPar); clearInterval(pollVal);
    if (base) history.replaceState(null, "", `${location.pathname}${location.search}${base}/${id}`);
    desenhar();
    alvo.querySelector(`#gs-aba-${id}`)?.focus();
  }

  async function recarregar(manterAba = true) {
    try { await carregar(); } catch (e) { toast(e.message); return; }
    if (manterAba) desenhar();
  }

  function painel() {
    const p = alvo.querySelector("[data-painel]");
    ({ dados, unidades, acessos, sensores })[aba](p);
  }

  // ---------------- Dados ----------------
  function dados(p) {
    const c = d.cond;
    p.innerHTML = `
      <form class="card gs-form" data-dados novalidate>
        <h2 class="card-h">Dados do condomínio</h2>
        <label class="field"><span>Nome</span><input name="nome" required maxlength="120" value="${esc(c.nome)}" /></label>
        <div class="eq-2">
          <label class="field"><span>Endereço</span><input name="endereco" maxlength="200" value="${esc(c.endereco || "")}" /></label>
          <label class="field"><span>Cidade</span><input name="cidade" maxlength="80" value="${esc(c.cidade || "")}" /></label>
        </div>
        <div class="eq-3">
          <label class="field"><span>Dia do fechamento</span><span class="input-suf"><input type="number" name="fechamento_dia" min="1" max="28" value="${c.fechamento_dia}" /></span></label>
          <label class="field"><span>Valor da conta</span><span class="input-pre"><span aria-hidden="true">R$</span><input type="number" name="conta_valor" min="0" step="0.01" value="${Number(c.conta_valor)}" /></span></label>
          <label class="field"><span>Área comum</span><span class="input-suf"><input type="number" name="area_comum_pct" min="0" max="60" step="0.5" value="${Number(c.area_comum_pct)}" /><span aria-hidden="true">%</span></span></label>
        </div>
        <p class="form-erro" data-erro role="alert" hidden></p>
        <div class="gs-acoes"><button type="submit" class="btn-sm btn-sm-solid">${icon("check")}Salvar alterações</button></div>
      </form>
      ${equipe ? `
      <section class="card gs-perigo" aria-labelledby="gs-excluir-h">
        <h2 class="card-h" id="gs-excluir-h">Excluir condomínio</h2>
        <p class="muted small">Apaga o condomínio com unidades, sensores, leituras, alertas e acessos. Não dá para desfazer.</p>
        <form class="gs-excluir" data-excluir novalidate>
          <label class="field"><span>Para confirmar, digite <strong>${esc(c.nome)}</strong></span><input name="conf" autocomplete="off" /></label>
          <button type="submit" class="btn-sm gs-btn-perigo" disabled>Excluir para sempre</button>
        </form>
      </section>` : ""}`;
    const f = p.querySelector("[data-dados]");
    const erro = f.querySelector("[data-erro]");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!f.nome.value.trim()) { erro.textContent = "Informe o nome."; erro.hidden = false; return; }
      const dia = Number(f.fechamento_dia.value);
      if (!(dia >= 1 && dia <= 28)) { erro.textContent = "Dia do fechamento: de 1 a 28."; erro.hidden = false; return; }
      const btn = f.querySelector("button"); btn.disabled = true; erro.hidden = true;
      try {
        await rpc("atualizar_condominio", { p_condominio: condId, p: {
          nome: f.nome.value, endereco: f.endereco.value, cidade: f.cidade.value,
          fechamento_dia: dia, conta_valor: Number(f.conta_valor.value) || 0, area_comum_pct: Number(f.area_comum_pct.value) || 0,
        } });
        toast("Dados salvos"); mudou(); await recarregar(false); d && (d.cond.nome = f.nome.value.trim());
      } catch (err) { erro.textContent = err.message; erro.hidden = false; }
      btn.disabled = false;
    });
    const fx = p.querySelector("[data-excluir]");
    if (fx) {
      const btn = fx.querySelector("button");
      fx.conf.addEventListener("input", () => { btn.disabled = fx.conf.value.trim().toLowerCase() !== c.nome.trim().toLowerCase(); });
      fx.addEventListener("submit", async (e) => {
        e.preventDefault(); btn.disabled = true;
        try { await rpc("excluir_condominio", { p_condominio: condId, p_confirmacao: fx.conf.value }); toast("Condomínio excluído"); aoExcluir?.(); }
        catch (err) { toast(err.message); btn.disabled = false; }
      });
    }
  }

  // ---------------- Unidades ----------------
  function unidades(p) {
    const temSensor = new Set(d.sensores.map((s) => s.unidade_id).filter(Boolean));
    const membrosPor = (id) => d.acessos.membros.filter((m) => m.unidade_id === id).length;
    p.innerHTML = `
      <form class="card gs-nova-un" data-nova novalidate>
        <h2 class="card-h">Adicionar unidade</h2>
        <div class="gs-linha">
          <label class="field"><span>Número</span><input name="codigo" maxlength="20" placeholder="501" autocomplete="off" /></label>
          <label class="field"><span>Andar</span><input type="number" name="andar" min="-5" max="200" /></label>
          <label class="field"><span>Moradores</span><input type="number" name="moradores" min="1" max="30" value="2" /></label>
          <button type="submit" class="btn-sm btn-sm-solid">${icon("check")}Adicionar</button>
        </div>
        <p class="form-erro" data-erro role="alert" hidden></p>
      </form>
      <section class="card card-table" aria-label="Unidades">
        ${d.unidades.length ? `
        <table class="tbl gs-tbl">
          <thead><tr><th scope="col">Unidade</th><th scope="col">Andar</th><th scope="col">Moradores</th><th scope="col">Sensor</th><th scope="col">Acessos</th><th scope="col"><span class="sr-only">Ações</span></th></tr></thead>
          <tbody>${d.unidades.map((u) => `
            <tr data-u="${u.id}">
              <th scope="row">${esc(u.codigo)}</th>
              <td data-k="Andar">${u.andar ?? "—"}</td>
              <td data-k="Moradores">${u.moradores}</td>
              <td data-k="Sensor">${temSensor.has(u.id) ? '<span class="chip chip-ok">Instalado</span>' : '<span class="chip chip-warn">Sem sensor</span>'}</td>
              <td data-k="Acessos">${membrosPor(u.id)}</td>
              <td class="gs-td-acoes"><button type="button" class="btn-sm" data-editar>Editar</button><button type="button" class="btn-sm gs-btn-x" data-excluir aria-label="Excluir unidade ${esc(u.codigo)}">${icon("x")}</button></td>
            </tr>`).join("")}</tbody>
        </table>` : `<p class="empty">${icon("unidades")}Nenhuma unidade. Adicione a primeira acima.</p>`}
      </section>`;
    const f = p.querySelector("[data-nova]");
    const erro = f.querySelector("[data-erro]");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!f.codigo.value.trim()) { erro.textContent = "Informe o número da unidade."; erro.hidden = false; return; }
      erro.hidden = true;
      try {
        await rpc("salvar_unidade", { p_condominio: condId, p_unidade: null, p_codigo: f.codigo.value, p_andar: f.andar.value === "" ? null : Number(f.andar.value), p_moradores: Number(f.moradores.value) || 1 });
        toast(`Unidade ${f.codigo.value.trim()} adicionada`); mudou(); await recarregar();
        alvo.querySelector("[data-nova] [name=codigo]")?.focus();
      } catch (err) { erro.textContent = err.message; erro.hidden = false; }
    });
    p.querySelectorAll("[data-u]").forEach((tr) => {
      const u = d.unidades.find((x) => x.id === tr.dataset.u);
      tr.querySelector("[data-editar]").addEventListener("click", () => {
        tr.innerHTML = `
          <td colspan="6"><form class="gs-linha gs-editar" novalidate>
            <label class="field"><span>Número</span><input name="codigo" maxlength="20" value="${esc(u.codigo)}" /></label>
            <label class="field"><span>Andar</span><input type="number" name="andar" value="${u.andar ?? ""}" /></label>
            <label class="field"><span>Moradores</span><input type="number" name="moradores" min="1" max="30" value="${u.moradores}" /></label>
            <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid">Salvar</button><button type="button" class="btn-sm" data-cancelar>Cancelar</button></span>
          </form></td>`;
        const fe = tr.querySelector("form");
        fe.codigo.focus();
        fe.querySelector("[data-cancelar]").addEventListener("click", () => painel());
        fe.addEventListener("submit", async (e) => {
          e.preventDefault();
          try {
            await rpc("salvar_unidade", { p_condominio: condId, p_unidade: u.id, p_codigo: fe.codigo.value, p_andar: fe.andar.value === "" ? null : Number(fe.andar.value), p_moradores: Number(fe.moradores.value) || 1 });
            toast("Unidade salva"); mudou(); await recarregar();
          } catch (err) { toast(err.message); }
        });
      });
      tr.querySelector("[data-excluir]").addEventListener("click", async () => {
        const extra = temSensor.has(u.id) ? " O sensor dela fica no condomínio, sem unidade." : "";
        if (!confirm(`Excluir a unidade ${u.codigo}? Os acessos dos moradores dela também saem.${extra}`)) return;
        try { await rpc("excluir_unidade", { p_unidade: u.id }); toast(`Unidade ${u.codigo} excluída`); mudou(); await recarregar(); }
        catch (err) { toast(err.message); }
      });
    });
  }

  // ---------------- Acessos ----------------
  function acessos(p) {
    const { membros, convites } = d.acessos;
    const papel = (x) => (x.papel === "sindico" ? "Síndico" : `Morador${x.unidade ? ` · Apto ${esc(x.unidade)}` : ""}`);
    p.innerHTML = `
      <form class="card gs-convidar" data-convidar novalidate>
        <h2 class="card-h">Dar acesso a alguém</h2>
        <div class="gs-linha gs-linha-conv">
          <label class="field"><span>E-mail</span><input type="email" name="email" autocomplete="off" placeholder="pessoa@email.com" /></label>
          <label class="field"><span>Acesso</span><span class="select"><select name="papel"><option value="morador">Morador de uma unidade</option><option value="sindico">Síndico / administradora</option></select></span></label>
          <label class="field" data-campo-un><span>Unidade</span><span class="select"><select name="unidade"><option value="">Escolha…</option>${d.unidades.map((u) => `<option value="${u.id}">Apto ${esc(u.codigo)}</option>`).join("")}</select></span></label>
          <button type="submit" class="btn-sm btn-sm-solid">${icon("seta")}Convidar</button>
        </div>
        <p class="hint">Síndicos veem o prédio todo e gerenciam unidades, sensores e acessos. Moradores veem só a própria unidade.</p>
        <p class="form-erro" data-erro role="alert" hidden></p>
        <div data-res role="status"></div>
      </form>
      <section class="card card-table" aria-labelledby="gs-membros-h">
        <h2 class="card-h gs-h-tbl" id="gs-membros-h">Quem tem acesso</h2>
        ${membros.length ? `
        <table class="tbl gs-tbl">
          <thead><tr><th scope="col">Pessoa</th><th scope="col">Acesso</th><th scope="col">Último acesso</th><th scope="col"><span class="sr-only">Ações</span></th></tr></thead>
          <tbody>${membros.map((m) => `
            <tr><th scope="row">${esc(m.nome || m.email)}${m.nome ? `<span class="sub">${esc(m.email)}</span>` : ""}</th>
              <td data-k="Acesso">${papel(m)}</td>
              <td data-k="Último acesso">${m.ultimo_acesso ? haQuanto(new Date(m.ultimo_acesso)) : "nunca entrou"}</td>
              <td class="gs-td-acoes"><button type="button" class="btn-sm gs-btn-x" data-remover="${m.user_id}" data-nome="${esc(m.nome || m.email)}" aria-label="Remover acesso de ${esc(m.nome || m.email)}">${icon("x")}</button></td></tr>`).join("")}</tbody>
        </table>` : `<p class="empty">${icon("conta")}Ninguém entrou ainda.</p>`}
      </section>
      ${convites.length ? `
      <section class="card card-table" aria-labelledby="gs-conv-h">
        <h2 class="card-h gs-h-tbl" id="gs-conv-h">Convites aguardando</h2>
        <table class="tbl gs-tbl">
          <thead><tr><th scope="col">E-mail</th><th scope="col">Acesso</th><th scope="col">Vence</th><th scope="col"><span class="sr-only">Ações</span></th></tr></thead>
          <tbody>${convites.map((c) => `
            <tr><th scope="row">${esc(c.email)}</th><td data-k="Acesso">${papel(c)}</td><td data-k="Vence">${dataHora(c.expira_em)}</td>
              <td class="gs-td-acoes"><button type="button" class="btn-sm" data-reenviar="${c.id}">Novo link</button><button type="button" class="btn-sm gs-btn-x" data-cancelar="${c.id}" aria-label="Cancelar convite de ${esc(c.email)}">${icon("x")}</button></td></tr>
            <tr class="gs-res-linha" hidden data-res-de="${c.id}"><td colspan="4"></td></tr>`).join("")}</tbody>
        </table>
      </section>` : ""}`;

    const f = p.querySelector("[data-convidar]");
    const erro = f.querySelector("[data-erro]");
    const res = f.querySelector("[data-res]");
    const campoUn = f.querySelector("[data-campo-un]");
    f.papel.addEventListener("change", () => { campoUn.hidden = f.papel.value !== "morador"; });
    const ligarCopiar = (raiz) => raiz.querySelectorAll("[data-copiar]").forEach((b) => b.addEventListener("click", () => copiar(b.previousElementSibling.value, b.previousElementSibling)));

    async function convidar({ email, papelSel, unidade }) {
      const r = await chamarConvite({ acao: "criar", condominio_id: condId, email, papel: papelSel, unidade_id: unidade || null, origem: location.origin });
      mudou();
      return r;
    }
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = f.email.value.trim();
      const papelSel = f.papel.value, unidade = f.unidade.value;
      if (!EMAIL_OK.test(email)) { erro.textContent = "Digite um e-mail válido."; erro.hidden = false; return; }
      if (papelSel === "morador" && !unidade) { erro.textContent = "Escolha a unidade do morador."; erro.hidden = false; return; }
      erro.hidden = true;
      const btn = f.querySelector("[type=submit]"); btn.disabled = true;
      try {
        const r = await convidar({ email, papelSel, unidade });
        const html = resultadoConvite(r);
        await recarregar();
        const novo = alvo.querySelector("[data-convidar] [data-res]");
        novo.innerHTML = html; ligarCopiar(novo);
      } catch (err) { erro.textContent = err.message; erro.hidden = false; btn.disabled = false; }
    });
    p.querySelectorAll("[data-reenviar]").forEach((b) => b.addEventListener("click", async () => {
      const c = convites.find((x) => x.id === b.dataset.reenviar);
      b.disabled = true;
      try {
        const r = await convidar({ email: c.email, papelSel: c.papel, unidade: c.unidade_id });
        const linha = p.querySelector(`[data-res-de="${c.id}"]`);
        linha.hidden = false; linha.firstElementChild.innerHTML = resultadoConvite(r); ligarCopiar(linha);
        b.textContent = "Link novo gerado";
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
    p.querySelectorAll("[data-cancelar]").forEach((b) => b.addEventListener("click", async () => {
      try { await rpc("cancelar_convite", { p_convite: b.dataset.cancelar }); toast("Convite cancelado"); await recarregar(); }
      catch (err) { toast(err.message); }
    }));
    p.querySelectorAll("[data-remover]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`Remover o acesso de ${b.dataset.nome}? A pessoa deixa de ver este condomínio.`)) return;
      try { await rpc("remover_acesso", { p_condominio: condId, p_usuario: b.dataset.remover }); toast("Acesso removido"); mudou(); await recarregar(); }
      catch (err) { toast(err.message); }
    }));
  }

  // ---------------- Sensores ----------------
  function situacao(s) {
    if (s.ativo === false) return '<span class="chip chip-warn">Desativado</span>';
    if (!s.ultimo_contato) return '<span class="chip chip-warn">Aguardando 1º envio</span>';
    const min = (Date.now() - new Date(s.ultimo_contato)) / 60e3;
    return min < 120 ? '<span class="chip chip-ok">Online</span>' : '<span class="chip chip-crit">Sem sinal</span>';
  }
  function wifiTxt(cfg) {
    if (!cfg?.versao) return "";
    if (cfg.resultado === "ok") return `<span class="sub">Wi-Fi “${esc(cfg.wifi_ssid)}” aplicado</span>`;
    if (cfg.resultado === "falhou") return `<span class="sub txt-crit">Não conectou em “${esc(cfg.wifi_ssid)}”: confira a senha</span>`;
    return `<span class="sub txt-warn">Trocando para “${esc(cfg.wifi_ssid)}”… ${cfg.entregue_em ? "enviado ao aparelho" : "aguardando o próximo envio"}</span>`;
  }

  /** Versão do firmware e resultado da última atualização remota. */
  function fwTxt(s, cfg) {
    const ota = cfg?.estado_aparelho?.ota;
    const v = ota?.versao || String(s.firmware || "").replace(/^https-/, "");
    if (!v) return "";
    if (cfg?.ota_pedido_em) return `<span class="sub txt-warn">Firmware ${esc(v)} · procurando versão nova no próximo envio</span>`;
    if (ota?.resultado === "rollback" || ota?.resultado === "falha") return `<span class="sub txt-crit">Firmware ${esc(v)} · a atualização${ota.alvo ? ` para ${esc(ota.alvo)}` : ""} falhou</span>`;
    if (ota?.adiada) return `<span class="sub">Firmware ${esc(v)} · atualização adiada: ${esc(ota.adiada)}</span>`;
    return `<span class="sub">Firmware ${esc(v)}</span>`;
  }

  /** Estado da válvula de um sensor: sem válvula, aberta, fechada ou aguardando o aparelho. */
  function infoValvula(cfg) {
    const tem = Boolean(cfg && (cfg.valvula_estado || cfg.valvula_cmd));
    if (!tem) return { tem: false };
    const desejado = cfg.valvula_cmd || cfg.valvula_estado;
    const pendente = Boolean(cfg.valvula_cmd) && (cfg.valvula_versao_aplicada ?? 0) < cfg.valvula_versao;
    return { tem, desejado, pendente, estado: cfg.valvula_estado };
  }
  function valvulaHtml(v) {
    if (!v.tem) return '<span class="muted small">sem válvula</span>';
    if (v.pendente) return `<span class="chip chip-warn">${v.desejado === "fechada" ? "Fechando…" : "Abrindo…"}</span><span class="sub">aguardando o sensor (até 1 min)</span>`;
    return v.estado === "fechada" ? '<span class="chip chip-crit">Fechada</span>' : '<span class="chip chip-ok">Aberta</span>';
  }

  function sensores(p) {
    const ss = [...d.sensores].sort((a, b) => (a.tipo === "geral" ? -1 : b.tipo === "geral" ? 1 : String(nomeUnidade(a.unidade_id) ?? "").localeCompare(String(nomeUnidade(b.unidade_id) ?? ""), "pt-BR", { numeric: true })));
    const semSensor = d.unidades.filter((u) => !d.sensores.some((s) => s.unidade_id === u.id));
    const temGeral = d.sensores.some((s) => s.tipo === "geral");
    p.innerHTML = `
      <section class="card gs-parear" data-parear-card>
        <div class="card-head"><h2 class="card-h">Adicionar sensor</h2><span class="card-note">${semSensor.length} ${semSensor.length === 1 ? "unidade" : "unidades"} sem sensor</span></div>
        <form class="gs-linha gs-linha-par" data-parear novalidate>
          <label class="field"><span>Onde vai instalar</span><span class="select"><select name="lugar">
            ${semSensor.map((u) => `<option value="u:${u.id}">Apto ${esc(u.codigo)}</option>`).join("")}
            <option value="g:"${temGeral ? "" : ""}>Medidor geral (entrada do prédio)${temGeral ? " · trocar placa" : ""}</option>
            ${d.unidades.filter((u) => !semSensor.includes(u)).map((u) => `<option value="u:${u.id}">Apto ${esc(u.codigo)} · trocar placa</option>`).join("")}
          </select></span></label>
          <label class="field"><span>Litros por pulso</span><span class="input-suf"><input type="number" name="lpp" min="0.001" step="0.001" value="${semSensor.length ? 1 : 10}" /><span aria-hidden="true">L</span></span></label>
          <button type="submit" class="btn-sm btn-sm-solid">${icon("sensor")}Gerar código</button>
        </form>
        <div data-codigo></div>
      </section>
      <section class="card card-table" aria-label="Sensores instalados">
        ${ss.length ? `
        <table class="tbl gs-tbl">
          <thead><tr><th scope="col">Sensor</th><th scope="col">Onde</th><th scope="col">Situação</th><th scope="col">Último envio</th><th scope="col">Válvula</th><th scope="col"><span class="sr-only">Ações</span></th></tr></thead>
          <tbody>${ss.map((s) => `
            <tr data-s="${s.id}">
              <th scope="row"><code>${esc(s.serial)}</code>${fwTxt(s, d.configs.get(s.id))}${wifiTxt(d.configs.get(s.id))}</th>
              <td data-k="Onde">${s.tipo === "geral" ? "Medidor geral" : nomeUnidade(s.unidade_id) ? `Apto ${esc(nomeUnidade(s.unidade_id))}` : '<span class="txt-warn">Sem unidade</span>'}</td>
              <td data-k="Situação">${situacao(s)}</td>
              <td data-k="Último envio">${s.ultimo_contato ? haQuanto(new Date(s.ultimo_contato)) : "—"}${s.ultimo_rssi != null ? `<span class="sub">${s.ultimo_rssi} dBm</span>` : ""}</td>
              <td data-k="Válvula">${valvulaHtml(infoValvula(d.configs.get(s.id)))}</td>
              <td class="gs-td-acoes">${(() => {
                const v = infoValvula(d.configs.get(s.id));
                if (!v.tem) return "";
                const fechar = v.desejado !== "fechada";
                return `<button type="button" class="btn-sm ${fechar ? "gs-btn-fechar" : "btn-sm-solid"}" data-valvula="${fechar ? "fechada" : "aberta"}">${icon("gota")}${fechar ? "Fechar água" : "Abrir água"}</button>`;
              })()}${d.configs.get(s.id)?.estado_aparelho?.ota?.versao ? `<button type="button" class="btn-sm" data-fw ${d.configs.get(s.id).ota_pedido_em ? "disabled" : ""}>${icon("troca")}${d.configs.get(s.id).ota_pedido_em ? "Atualização pedida" : "Atualizar firmware"}</button>` : ""}<button type="button" class="btn-sm" data-wifi>${icon("wifi")}Wi-Fi</button><button type="button" class="btn-sm gs-btn-x" data-remover aria-label="Remover sensor ${esc(s.serial)}">${icon("x")}</button></td>
            </tr>
            <tr class="gs-res-linha" hidden data-wifi-de="${s.id}"><td colspan="6"></td></tr>`).join("")}</tbody>
        </table>` : `<p class="empty">${icon("sensor")}Nenhum sensor pareado ainda.</p>`}
      </section>`;

    const f = p.querySelector("[data-parear]");
    const caixa = p.querySelector("[data-codigo]");
    f.lugar.addEventListener("change", () => { f.lpp.value = f.lugar.value.startsWith("g:") ? 10 : 1; });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const [tipoC, uni] = f.lugar.value.split(":");
      const tipo = tipoC === "g" ? "geral" : "unidade";
      const btn = f.querySelector("button"); btn.disabled = true;
      try {
        const r = await rpc("gerar_codigo_pareamento", { p_condominio: condId, p_unidade: uni || null, p_tipo: tipo, p_litros_por_pulso: Number(f.lpp.value) || null });
        mostrarCodigo(caixa, r, { tipo, unidade: uni, rotulo: f.lugar.selectedOptions[0].textContent.replace(" · trocar placa", "") });
      } catch (err) { toast(err.message); }
      btn.disabled = false;
    });

    p.querySelectorAll("[data-s]").forEach((tr) => {
      const s = d.sensores.find((x) => x.id === tr.dataset.s);
      tr.querySelector("[data-remover]").addEventListener("click", async () => {
        if (!confirm(`Remover o sensor ${s.serial}? Se ele já mediu algo, só é desativado e o histórico fica guardado. Para trocar a placa, use “Adicionar sensor → trocar placa”.`)) return;
        try { const r = await rpc("remover_sensor", { p_sensor: s.id }); toast(r?.desativado ? "Sensor desativado; o histórico foi mantido" : "Sensor removido"); mudou(); await recarregar(); }
        catch (err) { toast(err.message); }
      });
      tr.querySelector("[data-valvula]")?.addEventListener("click", async (ev) => {
        const estado = ev.currentTarget.dataset.valvula;
        const onde = s.tipo === "geral" ? "do prédio inteiro (medidor geral)" : nomeUnidade(s.unidade_id) ? `do Apto ${nomeUnidade(s.unidade_id)}` : `do sensor ${s.serial}`;
        const pergunta = estado === "fechada"
          ? `Fechar a água ${onde}? A válvula fecha em até 1 minuto, quando o sensor fizer o próximo envio.`
          : `Abrir a água ${onde}? A válvula abre em até 1 minuto, quando o sensor fizer o próximo envio.`;
        if (!confirm(pergunta)) return;
        ev.currentTarget.disabled = true;
        try {
          await rpc("comandar_valvula", { p_sensor: s.id, p_estado: estado });
          toast(estado === "fechada" ? "Pedido de fechar enviado ao sensor" : "Pedido de abrir enviado ao sensor");
          mudou(); await recarregar();
          esperarValvula();
        } catch (err) { toast(err.message); ev.currentTarget.disabled = false; }
      });
      tr.querySelector("[data-fw]")?.addEventListener("click", async (ev) => {
        if (!confirm(`Atualizar o firmware do sensor ${s.serial}? No próximo envio (até 1 min) ele procura a versão nova publicada; se houver água correndo ou a válvula estiver fechada, espera e tenta de novo. Se já estiver na versão mais nova, nada muda.`)) return;
        ev.currentTarget.disabled = true;
        try { await rpc("pedir_atualizacao_firmware", { p_sensor: s.id }); toast("Pedido enviado ao sensor"); await recarregar(); }
        catch (err) { toast(err.message); ev.currentTarget.disabled = false; }
      });
      tr.querySelector("[data-wifi]").addEventListener("click", () => {
        const linha = p.querySelector(`[data-wifi-de="${s.id}"]`);
        if (!linha.hidden) { linha.hidden = true; return; }
        linha.hidden = false;
        linha.firstElementChild.innerHTML = `
          <form class="gs-linha gs-wifi" novalidate>
            <label class="field"><span>Nova rede (nome)</span><input name="ssid" maxlength="32" autocomplete="off" value="${esc(d.configs.get(s.id)?.wifi_ssid || "")}" /></label>
            <label class="field"><span>Senha do Wi-Fi</span><input name="senha" type="password" maxlength="63" autocomplete="new-password" /></label>
            <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid">Enviar ao sensor</button></span>
          </form>
          <p class="hint">O sensor recebe junto com o próximo envio (até 1 min), testa a rede nova e, se não conectar, volta para a atual. A senha é apagada daqui assim que ele confirma.</p>
          <p class="form-erro" role="alert" hidden></p>`;
        const fw = linha.querySelector("form"); const er = linha.querySelector(".form-erro");
        fw.ssid.focus();
        fw.addEventListener("submit", async (e) => {
          e.preventDefault();
          const senha = fw.senha.value;
          if (!fw.ssid.value) { er.textContent = "Informe o nome da rede."; er.hidden = false; return; }
          if (senha && (senha.length < 8 || senha.length > 63)) { er.textContent = "A senha do Wi-Fi tem de 8 a 63 caracteres (deixe vazia se a rede for aberta)."; er.hidden = false; return; }
          try { await rpc("alterar_wifi", { p_sensor: s.id, p_ssid: fw.ssid.value, p_senha: senha }); toast("Pedido enviado ao sensor"); await recarregar(); }
          catch (err) { er.textContent = err.message; er.hidden = false; }
        });
      });
    });
  }

  function esperarValvula() {
    clearInterval(pollVal);
    const ate = Date.now() + 3 * 60e3;
    pollVal = setInterval(async () => {
      if (!vivo || aba !== "sensores" || Date.now() > ate) { clearInterval(pollVal); return; }
      if (alvo.contains(document.activeElement) && document.activeElement.matches("input, textarea, select")) return;
      const { data } = await supa().from("sensor_config").select("sensor_id, valvula_cmd, valvula_versao, valvula_estado, valvula_versao_aplicada").in("sensor_id", d.sensores.map((x) => x.id));
      const aindaPendente = (data || []).some((c) => infoValvula(c).pendente);
      const mudouAlgo = (data || []).some((c) => {
        const ant = d.configs.get(c.sensor_id) || {};
        return ant.valvula_estado !== c.valvula_estado || ant.valvula_versao_aplicada !== c.valvula_versao_aplicada;
      });
      if (mudouAlgo) { await recarregar(); if (!aindaPendente) toast("O sensor confirmou a válvula"); }
      if (!aindaPendente) clearInterval(pollVal);
    }, 5000);
  }

  function mostrarCodigo(caixa, r, { tipo, unidade, rotulo }) {
    clearInterval(pollPar);
    const fim = new Date(r.expira_em).getTime();
    const antes = d.sensores.find((s) => (tipo === "geral" ? s.tipo === "geral" : s.unidade_id === unidade));
    const serialAntes = antes?.serial;
    caixa.innerHTML = `
      <div class="gs-codigo" role="status">
        <div class="gs-codigo-num"><span class="eyebrow">Código para ${esc(rotulo)}</span><strong aria-label="Código ${r.codigo.split("").join(" ")}">${r.codigo.slice(0, 3)}<span> </span>${r.codigo.slice(3)}</strong><span class="muted small" data-resta></span></div>
        <ol class="gs-passos">
          <li>Ligue o sensor. Se ele já foi usado antes, segure o botão <strong>BOOT</strong> por 5 segundos.</li>
          <li>No celular, conecte na rede Wi-Fi <strong>HidroMonitor-xxxx</strong>. A página de configuração abre sozinha (se não abrir, acesse <strong>192.168.4.1</strong>).</li>
          <li>Escolha o Wi-Fi do prédio, digite a senha e este código.</li>
          <li>Pronto: esta tela avisa quando o sensor se conectar.</li>
        </ol>
        <p class="gs-espera" data-espera>${icon("sensor")}<span>Aguardando o sensor…</span></p>
      </div>`;
    const resta = caixa.querySelector("[data-resta]");
    const tique = () => {
      const s = Math.max(0, Math.round((fim - Date.now()) / 1000));
      resta.textContent = s ? `vale por ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "venceu: gere outro";
      return s;
    };
    tique();
    let voltas = 0;
    pollPar = setInterval(async () => {
      if (!vivo || !caixa.isConnected) { clearInterval(pollPar); return; }
      if (!tique()) { clearInterval(pollPar); caixa.querySelector("[data-espera]").textContent = "O código venceu. Gere outro."; return; }
      if (++voltas % 5) return;   // consulta o banco a cada 5 s
      const { data } = await supa().from("sensores").select("serial, unidade_id, tipo").eq("condominio_id", condId);
      const agora = (data || []).find((s) => (tipo === "geral" ? s.tipo === "geral" : s.unidade_id === unidade));
      if (agora && agora.serial !== serialAntes) {
        clearInterval(pollPar);
        caixa.querySelector(".gs-codigo").classList.add("is-ok");
        caixa.querySelector("[data-espera]").innerHTML = `${icon("check")}<span>Sensor <code>${esc(agora.serial)}</code> pareado. Ele aparece como online após o primeiro envio (até 1 min).</span>`;
        mudou();
        setTimeout(() => recarregar(), 2500);
      }
    }, 1000);
  }

  (async () => {
    alvo.innerHTML = `<p class="boot" role="status">Carregando o condomínio…</p>`;
    try { await carregar(); desenhar(); }
    catch (e) { if (vivo) alvo.innerHTML = `<p class="form-erro">${esc(e.message)}</p>`; }
  })();

  return () => { vivo = false; clearInterval(pollPar); clearInterval(pollVal); };
}
