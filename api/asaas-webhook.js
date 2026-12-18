import { admin, json, erro, corpoJson, mesmoSegredo } from "./_lib/servidor.js";

/**
 * POST /api/asaas-webhook — o Asaas avisa pagamentos e cancelamentos.
 *   Header asaas-access-token = ASAAS_WEBHOOK_TOKEN (o mesmo cadastrado no webhook do Asaas)
 * Pagou → ativa · venceu sem pagar → inadimplente · assinatura removida → cancelada.
 * Eventos repetidos não fazem mal: cada um só grava o estado final.
 */
const STATUS = {
  PAYMENT_CONFIRMED: "ativa",
  PAYMENT_RECEIVED: "ativa",
  PAYMENT_OVERDUE: "inadimplente",
  SUBSCRIPTION_DELETED: "cancelada",
  SUBSCRIPTION_INACTIVATED: "cancelada",
};

export async function POST(request) {
  if (!mesmoSegredo(request.headers.get("asaas-access-token"), process.env.ASAAS_WEBHOOK_TOKEN)) return erro(401, "não autorizado");
  const corpo = await corpoJson(request);
  const status = STATUS[corpo?.event];
  if (!status) return json({ ok: true, ignorado: true }); // evento que não muda nada (200 para o Asaas não pausar a fila)
  const subId = corpo.payment?.subscription || corpo.subscription?.id;
  if (!subId) return json({ ok: true, ignorado: true });

  const { data, error } = await admin().from("assinaturas")
    .update({ status, atualizado_em: new Date().toISOString() })
    .eq("asaas_subscription_id", subId).select("condominio_id");
  if (error) { console.error("[asaas-webhook]", error); return erro(500, "falha ao gravar"); }
  return json({ ok: true, atualizadas: data.length });
}
