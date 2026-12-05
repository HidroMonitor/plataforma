import { admin, json, erro, corpoJson, sha256 } from "../_lib/servidor.js";

/**
 * POST /api/convites/aceitar — o convidado cria a senha.
 *   { "token": "...", "senha": "...", "nome": "Maria" }
 * Se já existe conta com o e-mail do convite, só liga ao condomínio (a senha
 * antiga continua valendo). Depois disso a pessoa entra com e-mail e senha.
 */
export async function POST(request) {
  const corpo = await corpoJson(request, 8 * 1024);
  const token = String(corpo?.token || "");
  const senha = String(corpo?.senha || "");
  const nome = String(corpo?.nome || "").trim().slice(0, 80) || null;
  if (token.length < 20) return erro(400, "convite inválido");

  const db = admin();
  const { data: conv } = await db.from("convites").select("*").eq("token_hash", sha256(token)).maybeSingle();
  if (!conv) return erro(404, "convite não encontrado");
  if (conv.aceito_em) return erro(410, "este convite já foi usado");
  if (new Date(conv.expira_em) < new Date()) return erro(410, "este convite expirou; peça outro ao síndico");

  let { data: userId } = await db.rpc("usuario_por_email", { p_email: conv.email });
  const existente = Boolean(userId);
  if (!existente) {
    if (senha.length < 8) return erro(400, "a senha precisa de pelo menos 8 caracteres");
    const { data, error } = await db.auth.admin.createUser({ email: conv.email, password: senha, email_confirm: true, user_metadata: { nome } });
    if (error) { console.error("[aceitar] criar conta", error); return erro(500, "não foi possível criar a conta"); }
    userId = data.user.id;
  }

  const { error: e2 } = await db.from("membros").upsert(
    { user_id: userId, condominio_id: conv.condominio_id, papel: conv.papel, unidade_id: conv.unidade_id, nome, email: conv.email },
    { onConflict: "user_id,condominio_id" },
  );
  if (e2) { console.error("[aceitar] membro", e2); return erro(500, "não foi possível liberar o acesso"); }
  await db.from("convites").update({ aceito_em: new Date().toISOString() }).eq("id", conv.id);
  return json({ ok: true, email: conv.email, existente });
}
