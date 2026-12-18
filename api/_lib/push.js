/**
 * Envia notificações push para celulares Android/iOS via Expo Push Service.
 * Gratuito e sem dependência externa (usa fetch nativo do Node 22).
 */
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export async function enviarPush({ token, titulo, corpo, dados = {}, critico = false }) {
  try {
    const r = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        "accept-encoding": "gzip, deflate",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        to: token,
        title: titulo,
        body: corpo,
        data: dados,
        sound: "default",
        priority: critico ? "high" : "default",
        channelId: "alertas-criticos",
      }),
    });
    const j = await r.json().catch(() => ({}));
    const item = Array.isArray(j.data) ? j.data[0] : j.data;
    if (!r.ok || item?.status === "error") {
      return {
        enviado: false,
        erro: item?.message || `HTTP ${r.status}`,
        invalido: item?.details?.error === "DeviceNotRegistered",
      };
    }
    return { enviado: true, erro: null, invalido: false };
  } catch (e) {
    return { enviado: false, erro: e?.message || "falha de rede", invalido: false };
  }
}
