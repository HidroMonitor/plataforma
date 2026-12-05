// Envio de e-mail pela API do Resend (https://resend.com). Sem chave
// configurada, não envia e devolve { enviado: false } — quem chamou decide o
// que fazer (ex.: o convite devolve o link para o síndico copiar).
import { esc } from "./servidor.js";

export const emailConfigurado = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_REMETENTE);

export async function enviarEmail({ para, assunto, texto, html }) {
  if (!emailConfigurado()) return { enviado: false, erro: "e-mail não configurado (RESEND_API_KEY / EMAIL_REMETENTE)" };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_REMETENTE, to: [para], subject: assunto, text: texto, html }),
    });
    if (!r.ok) return { enviado: false, erro: `Resend ${r.status}: ${(await r.text()).slice(0, 200)}` };
    return { enviado: true };
  } catch (e) {
    return { enviado: false, erro: String(e?.message || e).slice(0, 200) };
  }
}

/** Layout simples e legível em qualquer cliente de e-mail, nas cores da marca. */
export function layoutEmail({ titulo, paragrafos, botao }) {
  const ps = paragrafos.map((p) => `<p style="margin:0 0 14px;font:16px/1.55 Arial,sans-serif;color:#0f2440">${esc(p)}</p>`).join("");
  const btn = botao
    ? `<p style="margin:22px 0 0"><a href="${esc(botao.href)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#5b9bff;color:#00142b;font:600 15px Arial,sans-serif;text-decoration:none">${esc(botao.texto)}</a></p>`
    : "";
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#e8effb;padding:24px">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px">
    <tr><td style="padding:28px 28px 8px;font:700 20px Arial,sans-serif;color:#1e4fa6">Hidro<span style="color:#008bcc">Monitor</span></td></tr>
    <tr><td style="padding:8px 28px 28px">
      <h1 style="margin:0 0 14px;font:700 22px/1.25 Arial,sans-serif;color:#0f2440">${esc(titulo)}</h1>
      ${ps}${btn}
    </td></tr>
  </table>
  <p style="max-width:560px;margin:14px auto 0;font:12px Arial,sans-serif;color:#3d4f68;text-align:center">Você recebe este e-mail porque tem acesso ao painel HidroMonitor do seu condomínio.</p>
</body></html>`;
}
