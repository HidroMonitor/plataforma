import { admin, json, erro, corpoJson, bearer } from "./_lib/servidor.js";

/**
 * POST /api/pulsos — entrada dos sensores (ESP32).
 *
 *   Authorization: Bearer <chave do aparelho>
 *   { "serial": "HM-0202",
 *     "leituras": [{ "inicio": "2026-11-11T18:00:00Z", "segundos": 60, "pulsos": 7 }, ...],
 *     "rssi": -63, "bateria": 88, "firmware": "1.0.0" }
 *
 * Reenviar o mesmo minuto não duplica (o banco ignora pela chave sensor+início).
 * Resposta: { ok, recebidas, novas, proximo_envio_s }. 401 = serial ou chave errados.
 */
const INTERVALO_S = 60;

export async function POST(request) {
  const chave = bearer(request);
  const corpo = await corpoJson(request);
  if (!chave) return erro(401, "falta a chave do aparelho (Authorization: Bearer ...)");
  if (!corpo) return erro(400, "corpo JSON inválido ou grande demais");

  const { serial, leituras, rssi, bateria, firmware } = corpo;
  if (typeof serial !== "string" || !/^[A-Za-z0-9_-]{3,40}$/.test(serial)) return erro(400, "serial inválido");
  if (!Array.isArray(leituras) || leituras.length === 0) return erro(400, "leituras deve ser uma lista com ao menos um item");
  if (leituras.length > 240) return erro(400, "no máximo 240 leituras por envio");

  const inteiro = (v) => (Number.isInteger(v) ? v : null);
  const { data, error } = await admin().rpc("registrar_pulsos", {
    p_serial: serial,
    p_chave: chave,
    p_leituras: leituras,
    p_rssi: inteiro(rssi),
    p_bateria: inteiro(bateria),
    p_firmware: typeof firmware === "string" ? firmware.slice(0, 40) : null,
  });
  if (error) {
    console.error("[pulsos] falha no banco", error);
    return erro(500, "falha ao registrar; tente de novo no próximo envio");
  }
  if (!data?.ok) return erro(401, data?.erro || "sensor ou chave inválidos");
  return json({ ok: true, recebidas: data.recebidas, novas: data.novas, proximo_envio_s: INTERVALO_S });
}
