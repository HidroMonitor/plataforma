// Assinatura do condomínio (síndico): código de meses grátis ou assinatura mensal no Asaas.
import { supa } from "../supabase.js";
import { estado } from "../store.js";
import { esc, toast } from "../util.js";
import { cabecalho, card } from "./ui.js";

/** Situação lida ao entrar. Começa liberada: se a leitura falhar, o painel não trava ninguém. */
export const assin = { liberado: true };

export async function carregarAssinatura() {
  const { data, error } = await supa().rpc("situacao_assinatura", { p_condominio: estado.condominioId });
  if (error) { console.error("[assinatura]", error.message); assin.liberado = true; return null; }
  Object.assign(assin, data);
  return data;
}

async function api(acao, extra = {}) {
  const { data: { session } } = await supa().auth.getSession();
  const r = await fetch("/api/assinatura", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session?.access_token}` },
    body: JSON.stringify({ acao, condominio_id: estado.condominioId, ...extra }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.erro || "Não foi possível agora. Tente de novo.");
  return d;
}

const reais = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dia = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR");
const ROTULO = {
  sem_plano: ["", "Sem assinatura"], aguardando: ["chip-warn", "Aguardando o 1º pagamento"], ativa: ["chip-ok", "Ativa"],
  inadimplente: ["chip-crit", "Pagamento em atraso"], cancelada: ["", "Cancelada"],
};

export function assinatura() {
  return {
    titulo: "Assinatura",
    html: `
    ${cabecalho({ titulo: "Assinatura", sub: "R$ 15 por mês por condomínio, mais R$ 3 por unidade a partir da 2ª.", voltar: { href: "#/s/config", txt: "Configurações" } })}
    <div class="assin" data-assin><p class="boot" role="status">Carregando…</p></div>`,
    montar(root) {
      const alvo = root.querySelector("[data-assin]");
      let vivo = true;
      const erro = (m) => { const e = alvo.querySelector(".form-erro"); if (e) { e.textContent = m; e.hidden = !m; } };

      async function desenhar() {
        const s = await carregarAssinatura();
        if (!vivo) return;
        if (!s) { alvo.innerHTML = `<p class="form-erro">Não foi possível ler a assinatura agora. Recarregue a página.</p>`; return; }
        let d = { link: null };
        if (s.assinada) d = await api("situacao").catch(() => d); // ajusta preço/vencimento e traz o link da cobrança aberta
        if (!vivo) return;
        const [cls, txt] = ROTULO[s.status] || ["", s.status];
        const gratis = s.gratis_ate && s.gratis_ate >= new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
        alvo.innerHTML = `
          ${!s.liberado ? `<div class="callout"><p>Seu painel está bloqueado até ativar o plano. Use um código ou assine abaixo.</p></div>` : ""}
          ${card({
            titulo: "Seu plano",
            corpo: `<div class="assin-corpo">
              <p><span class="chip ${cls}">${esc(txt)}</span>${gratis ? ` <span class="chip chip-ok">Grátis até ${dia(s.gratis_ate)}</span>` : ""}</p>
              <p><strong>${reais(s.valor_mensal)}</strong> por mês · ${s.unidades} ${s.unidades === 1 ? "unidade" : "unidades"}</p>
              ${d.link ? `<p><a class="btn" href="${esc(d.link)}" target="_blank" rel="noopener">Ver cobrança e pagar (Pix, boleto ou cartão)</a></p>` : ""}
              ${s.assinada ? `<p><button type="button" class="btn-sm" data-cancelar>Cancelar assinatura</button></p>` : ""}</div>`,
          })}
          ${card({
            titulo: "Tenho um código",
            corpo: `
              <form class="fw-form" data-codigo novalidate>
                <label class="field"><span>Código de meses grátis</span><input type="text" name="codigo" autocomplete="off" autocapitalize="characters" placeholder="XXXXX-XXXXX" /></label>
                <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid">Usar código</button></span>
              </form>`,
          })}
          ${s.assinada ? "" : card({
            titulo: "Assinar",
            corpo: `
              <form class="fw-form" data-assinar novalidate>
                <p class="muted">${gratis ? `A 1ª cobrança vence depois do período grátis.` : "A 1ª cobrança vence hoje."} Você escolhe Pix, boleto ou cartão na página do Asaas.</p>
                <label class="field"><span>CPF ou CNPJ de quem paga</span><input type="text" name="doc" inputmode="numeric" autocomplete="off" /></label>
                <span class="gs-btns"><button type="submit" class="btn-sm btn-sm-solid">Assinar por ${reais(s.valor_mensal)}/mês</button></span>
              </form>`,
          })}
          <p class="form-erro" role="alert" hidden></p>`;

        alvo.querySelector("[data-codigo]")?.addEventListener("submit", async (e) => {
          e.preventDefault(); erro("");
          const { data, error } = await supa().rpc("resgatar_codigo", { p_condominio: estado.condominioId, p_codigo: e.target.codigo.value });
          if (error) { erro(error.message); return; }
          toast(`${data.meses} ${data.meses === 1 ? "mês grátis" : "meses grátis"} ativado${data.meses === 1 ? "" : "s"}`);
          await desenhar();
          if (!s.liberado) location.hash = "#/s"; // estava bloqueado: volta ao painel
        });
        alvo.querySelector("[data-assinar]")?.addEventListener("submit", async (e) => {
          e.preventDefault(); erro("");
          const b = e.target.querySelector("button"); b.disabled = true;
          try { const r = await api("assinar", { cpf_cnpj: e.target.doc.value }); toast("Assinatura criada"); if (r.link) window.open(r.link, "_blank", "noopener"); await desenhar(); }
          catch (err) { erro(err.message); b.disabled = false; }
        });
        alvo.querySelector("[data-cancelar]")?.addEventListener("click", async () => {
          if (!confirm("Cancelar a assinatura? O painel fica bloqueado, a menos que ainda tenha meses grátis.")) return;
          try { await api("cancelar"); toast("Assinatura cancelada"); await desenhar(); } catch (err) { erro(err.message); }
        });
      }
      desenhar();
      return () => { vivo = false; };
    },
  };
}
