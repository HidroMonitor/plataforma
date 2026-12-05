// Seção Válvulas (#/s/valvulas): todas as válvulas de interrupção do prédio,
// com o estado de cada uma e o botão de abrir/fechar a água.
//
// Real: lê sensor_config (o que a placa informou e o que foi pedido) e grava
// pela função comandar_valvula; a placa obedece no próximo envio (até 1 min) e
// confirma no seguinte. Demonstração: tudo em memória, confirma em segundos.
import * as D from "../data.js";
import { supa } from "../supabase.js";
import { esc, icon, toast, haQuanto } from "../util.js";
import { cabecalho, kpi, card } from "./ui.js";

// estado das válvulas na demonstração (por serial)
const demo = new Map();
function estadoDemo() {
  if (!demo.size) {
    for (const s of D.sensores) {
      if (s.status === "offline") continue;   // sensor sem sinal: nunca informou válvula
      demo.set(s.id, { valvula_estado: s.unidade === "202" ? "fechada" : "aberta", valvula_cmd: null, valvula_versao: 0, valvula_versao_aplicada: 0, valvula_relatada_em: new Date() });
    }
  }
  return demo;
}

/** Junta cada sensor com a configuração da válvula dele. */
async function carregar() {
  if (D.modo === "demo") {
    const m = estadoDemo();
    return D.sensores.map((s) => ({ s, cfg: m.has(s.id) ? { ...m.get(s.id) } : null }));
  }
  const ids = D.sensores.map((s) => s.uuid).filter(Boolean);
  const { data, error } = ids.length
    ? await supa().from("sensor_config").select("sensor_id, valvula_cmd, valvula_versao, valvula_pedido_em, valvula_estado, valvula_versao_aplicada, valvula_relatada_em").in("sensor_id", ids)
    : { data: [], error: null };
  if (error) throw new Error(error.message);
  const por = new Map((data || []).map((c) => [c.sensor_id, c]));
  return D.sensores.map((s) => ({ s, cfg: por.get(s.uuid) || null }));
}

export function info(cfg) {
  const tem = Boolean(cfg && (cfg.valvula_estado || cfg.valvula_cmd));
  if (!tem) return { tem: false };
  const desejado = cfg.valvula_cmd || cfg.valvula_estado;
  const pendente = Boolean(cfg.valvula_cmd) && (cfg.valvula_versao_aplicada ?? 0) < cfg.valvula_versao;
  return { tem, desejado, pendente, estado: cfg.valvula_estado || "aberta", relatada: cfg.valvula_relatada_em ? new Date(cfg.valvula_relatada_em) : null };
}

async function comandar(item, novo) {
  if (D.modo === "demo") {
    const c = estadoDemo().get(item.s.id);
    c.valvula_cmd = novo; c.valvula_versao += 1;
    const versao = c.valvula_versao;
    setTimeout(() => { c.valvula_estado = novo; c.valvula_versao_aplicada = versao; c.valvula_relatada_em = new Date(); }, 4000);
    return;
  }
  const { error } = await supa().rpc("comandar_valvula", { p_sensor: item.s.uuid, p_estado: novo });
  if (error) throw new Error(error.message);
}

const estadoHtml = (v) => v.pendente
  ? `<span class="chip chip-warn">${v.desejado === "fechada" ? "Fechando…" : "Abrindo…"}</span>`
  : v.estado === "fechada" ? '<span class="chip chip-crit">Fechada</span>' : '<span class="chip chip-ok">Aberta</span>';

function cartao(item) {
  const v = info(item.cfg);
  const fechar = v.desejado !== "fechada";
  const nota = v.pendente
    ? "Aguardando o sensor (até 1 min)"
    : v.relatada ? `Confirmado pelo sensor ${haQuanto(v.relatada)}` : "Estado informado pelo sensor";
  return `
  <article class="valv ${v.estado === "fechada" && !v.pendente ? "is-fechada" : ""}" data-valv="${esc(item.s.id)}">
    <div class="valv-top">
      <span class="valv-ic">${icon("valvula")}</span>
      <div class="valv-nome"><h3>${esc(item.s.nome)}</h3><span class="valv-serial">${esc(item.s.id)}</span></div>
      ${estadoHtml(v)}
    </div>
    <p class="valv-nota">${nota}${item.s.status === "offline" ? ' · <span class="txt-warn">sensor sem sinal</span>' : ""}</p>
    <button type="button" class="btn-sm ${fechar ? "gs-btn-fechar" : "btn-sm-solid"} valv-btn" data-cmd="${fechar ? "fechada" : "aberta"}">
      ${icon("gota")}${fechar ? "Fechar água" : "Abrir água"}
    </button>
  </article>`;
}

export function valvulas() {
  return {
    titulo: "Válvulas",
    html: `
    ${cabecalho({ titulo: "Válvulas", sub: "Abra ou feche a água de cada unidade. O sensor obedece em até 1 minuto e confirma no envio seguinte." })}
    <div data-valvulas><p class="boot" role="status">Carregando as válvulas…</p></div>`,
    montar(root) {
      const alvo = root.querySelector("[data-valvulas]");
      let vivo = true, espera = 0, lista = [];

      async function desenhar() {
        try { lista = await carregar(); } catch (e) { if (vivo) alvo.innerHTML = `<p class="form-erro">${esc(e.message)}</p>`; return; }
        if (!vivo) return;
        const com = lista.filter((x) => info(x.cfg).tem);
        const sem = lista.filter((x) => !info(x.cfg).tem);
        const n = (f) => com.filter((x) => f(info(x.cfg))).length;
        const pendentes = n((v) => v.pendente);
        alvo.innerHTML = `
          <div class="kpis kpis-3">
            ${kpi({ k: "Abertas", valor: String(n((v) => !v.pendente && v.estado !== "fechada")), un: `de ${com.length}`, ic: "gota" })}
            ${kpi({ k: "Fechadas", valor: String(n((v) => !v.pendente && v.estado === "fechada")), tom: n((v) => !v.pendente && v.estado === "fechada") ? "kpi-warn" : "", ic: "valvula" })}
            ${kpi({ k: "Aguardando o sensor", valor: String(pendentes), tom: pendentes ? "kpi-warn" : "", ic: "sensor" })}
          </div>
          ${com.length
            ? `<section class="valv-grid" aria-label="Válvulas instaladas">${com.map(cartao).join("")}</section>`
            : card({ corpo: `<p class="empty">${icon("valvula")}Nenhum sensor informou válvula ainda.</p>
                <p class="muted small">A válvula aparece aqui sozinha quando a placa, com o firmware 1.3 ou mais novo e a válvula ligada no borne A4, faz o primeiro envio.</p>` })}
          ${sem.length ? `
          <details class="valv-sem card">
            <summary>Sensores sem válvula <span class="count">${sem.length}</span></summary>
            <ul>${sem.map((x) => `<li>${esc(x.s.nome)} <span class="valv-serial">${esc(x.s.id)}</span></li>`).join("")}</ul>
          </details>` : ""}`;

        alvo.querySelectorAll("[data-valv]").forEach((el) => {
          const item = lista.find((x) => x.s.id === el.dataset.valv);
          el.querySelector("[data-cmd]").addEventListener("click", async (ev) => {
            const novo = ev.currentTarget.dataset.cmd;
            const onde = item.s.unidade ? `do ${item.s.nome}` : "do prédio inteiro (medidor geral)";
            if (!confirm(novo === "fechada"
              ? `Fechar a água ${onde}? A válvula fecha em até 1 minuto.`
              : `Abrir a água ${onde}? A válvula abre em até 1 minuto.`)) return;
            ev.currentTarget.disabled = true;
            try {
              await comandar(item, novo);
              toast(novo === "fechada" ? "Pedido de fechar enviado ao sensor" : "Pedido de abrir enviado ao sensor");
              await desenhar();
              acompanhar();
            } catch (e) { toast(e.message); ev.currentTarget.disabled = false; }
          });
        });
        if (pendentes) acompanhar();
      }

      // acompanha até o sensor confirmar (sem redesenhar no meio de um clique)
      function acompanhar() {
        clearInterval(espera);
        const ate = Date.now() + 3 * 60e3;
        espera = setInterval(async () => {
          if (!vivo || Date.now() > ate) { clearInterval(espera); return; }
          const antes = lista.filter((x) => info(x.cfg).pendente).length;
          const novos = await carregar().catch(() => null);
          if (!novos || !vivo) return;
          const depois = novos.filter((x) => info(x.cfg).pendente).length;
          if (depois !== antes || novos.some((x, i) => (x.cfg?.valvula_estado) !== (lista[i]?.cfg?.valvula_estado))) {
            clearInterval(espera);
            await desenhar();
            if (depois < antes) toast("O sensor confirmou a válvula");
          }
        }, D.modo === "demo" ? 1500 : 5000);
      }

      desenhar();
      return () => { vivo = false; clearInterval(espera); };
    },
  };
}

