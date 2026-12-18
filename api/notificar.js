import { admin, json, erro, corpoJson, bearer, mesmoSegredo, appUrl } from "./_lib/servidor.js";
import { enviarEmail, layoutEmail } from "./_lib/email.js";

/**
 * POST /api/notificar — chamado pelo banco (pg_net) quando nascem alertas.
 *   Authorization: Bearer <NOTIFICAR_SEGREDO>   { "alertas": ["uuid", ...] }
 *
 * Para cada alerta ainda não notificado: e-mail para o(s) síndico(s) do
 * condomínio e, se o alerta é de uma unidade, para os moradores dela.
 * Respeita regras.canais.email do condomínio. Tudo fica em `notificacoes`.
 */
export async function POST(request) {
  if (!mesmoSegredo(bearer(request), process.env.NOTIFICAR_SEGREDO)) return erro(401, "não autorizado");
  const corpo = await corpoJson(request);
  const ids = Array.isArray(corpo?.alertas) ? corpo.alertas.filter((x) => typeof x === "string").slice(0, 100) : [];
  if (!ids.length) return erro(400, "informe alertas: [ids]");

  const db = admin();
  const { data: alertas, error } = await db
    .from("alertas")
    .select("id, condominio_id, unidade_id, tipo, titulo, detalhe, impacto, notificado_em, condominios(nome, regras), unidades(codigo)")
    .in("id", ids)
    .is("notificado_em", null);
  if (error) { console.error("[notificar]", error); return erro(500, "falha ao ler alertas"); }

  const resultado = [];
  for (const a of alertas) {
    const canais = a.condominios?.regras?.canais || {};
    if (canais.email === false) {
      await db.from("alertas").update({ notificado_em: new Date().toISOString() }).eq("id", a.id);
      resultado.push({ id: a.id, enviados: 0, motivo: "e-mail desligado nas regras" });
      continue;
    }
    // síndicos do condomínio + moradores da unidade do alerta
    let consulta = db.from("membros").select("email, papel, unidade_id, valido_ate").eq("condominio_id", a.condominio_id).not("email", "is", null);
    const { data: membros } = await consulta;
    const agora = Date.now();
    const vigente = (m) => !m.valido_ate || new Date(m.valido_ate).getTime() > agora;
    const destinos = (membros || []).filter((m) => vigente(m) && (m.papel === "sindico" || (a.unidade_id && m.unidade_id === a.unidade_id)));

    let enviados = 0;
    for (const m of destinos) {
      const ehSindico = m.papel === "sindico";
      const onde = a.unidades?.codigo ? `Apto ${a.unidades.codigo}` : "Prédio";
      const link = `${appUrl()}/app/#/${ehSindico ? "s" : "m"}/alertas`;
      const r = await enviarEmail({
        para: m.email,
        assunto: `${a.titulo} · ${onde} · ${a.condominios?.nome ?? "HidroMonitor"}`,
        texto: `${a.titulo} (${onde})\n\n${a.detalhe}\n${a.impacto ? `\n${a.impacto}\n` : ""}\nVer no painel: ${link}`,
        html: layoutEmail({ titulo: `${a.titulo} · ${onde}`, paragrafos: [a.detalhe, a.impacto].filter(Boolean), botao: { href: link, texto: "Ver no painel" } }),
      });
      await db.from("notificacoes").insert({ alerta_id: a.id, canal: "email", destino: m.email, erro: r.enviado ? null : r.erro });
      if (r.enviado) enviados++;
    }
    await db.from("alertas").update({ notificado_em: new Date().toISOString() }).eq("id", a.id);
    resultado.push({ id: a.id, enviados, destinos: destinos.length });
  }
  return json({ ok: true, alertas: resultado });
}
