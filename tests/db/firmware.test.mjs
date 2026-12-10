// Firmware publicado pelo painel: validação do binário, permissões e "atualizar todas".
// Uso: npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, last_sign_in_at timestamptz);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
`);
const pasta = new URL("../../supabase/migrations/", import.meta.url);
for (const n of readdirSync(pasta).filter((f) => f >= "20261111200000" && f.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(n, pasta), "utf8"));

const EQ = "00000000-0000-0000-0000-0000000000e1";
const SIN = "00000000-0000-0000-0000-0000000000b2";
await db.query(`INSERT INTO auth.users VALUES ($1,'eq@hm.com',now()), ($2,'sin@x.com',now())`, [EQ, SIN]);
await db.query(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [EQ]);
const [c] = (await db.query(`INSERT INTO public.condominios (nome) VALUES ('Aurora') RETURNING id`)).rows;
await db.query(`INSERT INTO public.membros (user_id, condominio_id, papel) VALUES ($1, $2, 'sindico')`, [SIN, c.id]);
await db.query(`INSERT INTO public.sensores (condominio_id, serial, firmware, tipo) VALUES ($1, 'HM-A', 'https-1.4.0', 'geral'), ($1, 'HM-B', 'https-1.3.1', 'geral')`, [c.id]);

async function como(uid, sql, params = []) {
  await db.exec(`SET request.jwt.claim.sub = '${uid}'; SET ROLE authenticated`);
  try { return (await db.query(sql, params)).rows[0]?.r; } finally { await db.exec(`RESET ROLE; RESET request.jwt.claim.sub`); }
}
const erro = async (fn) => { try { await fn(); return ""; } catch (e) { return String(e.message); } };
// binário de app falso: 0xE9, a versão como o firmware grava ("https-X.Y.Z\0") e bytes quaisquer
const bin = (versao, { cab = 0xe9, tam = 4000, extra = "" } = {}) => {
  const b = Buffer.alloc(tam, 0x5c); b[0] = cab;
  Buffer.from(`HidroMonitor\0https-${versao}\0${extra}`, "latin1").copy(b, 100);
  for (let i = 400; i < tam; i += 7) b[i] = (i * 31) & 0xff;
  return b;
};
const pub = (uid, b, todos = true) => como(uid, `SELECT public.publicar_firmware($1, $2) AS r`, [b.toString("base64"), todos]);

check((await erro(() => pub(SIN, bin("1.4.1")))).includes("equipe"), "síndico não publica firmware");
check((await erro(() => pub(EQ, bin("1.4.1", { cab: 0x00 })))).includes(".ino.bin"), "recusa o que não é app do ESP32");
check((await erro(() => pub(EQ, bin("1.4.1", { tam: 1966081 })))).includes("não cabe"), "recusa binário maior que a partição");
check((await erro(() => pub(EQ, Buffer.alloc(4000, 0xe9)))).includes("versão"), "recusa binário sem versão");
check((await erro(() => pub(EQ, bin("1.4.1", { extra: "https-9.9.9\0" })))).includes("versão"), "recusa binário com duas versões");
check((await erro(() => como(EQ, `SELECT public.publicar_firmware('%%% não é base64', true) AS r`))).includes("ilegível"), "recusa base64 inválido");

const b1 = bin("1.4.1");
let r = await pub(EQ, b1, false);
check(r.ok && r.versao === "1.4.1" && r.sha256 === createHash("sha256").update(b1).digest("hex") && r.tamanho === 4000 && r.placas_avisadas === 0, `publica 1.4.1 e calcula o SHA-256 (${JSON.stringify(r)})`);
check((await erro(() => pub(EQ, bin("1.4.1")))).includes("não é maior"), "recusa a mesma versão");
check((await erro(() => pub(EQ, bin("1.3.9")))).includes("não é maior"), "recusa versão menor");
r = await pub(EQ, bin("1.10.0"));
check(r.versao === "1.10.0" && r.placas_avisadas === 2, `1.10.0 > 1.4.1 (número, não texto) e avisa as 2 placas (${JSON.stringify(r)})`);
const pedidos = (await db.query(`SELECT count(*)::int n FROM public.sensor_config WHERE ota_pedido_em IS NOT NULL`)).rows[0].n;
check(pedidos === 2, "as 2 placas ficaram com pedido de atualizar");

// leitura: só a equipe pelo painel, só o servidor no manifesto/binário
check((await erro(() => como(SIN, `SELECT count(*) r FROM public.firmware_versoes`))).includes("permission"), "ninguém lê a tabela direto");
check((await erro(() => como(SIN, `SELECT public.firmware_painel() r`))).includes("equipe"), "síndico não vê o painel de firmware");
check((await erro(() => como(EQ, `SELECT public.firmware_publicado() r`))).includes("permission"), "manifesto é só do servidor");
check((await erro(() => como(SIN, `SELECT public.pedir_atualizacao_todos() r`))).includes("equipe"), "síndico não atualiza todas");
const p = await como(EQ, `SELECT public.firmware_painel() r`);
check(p.versoes.map((v) => v.versao).join() === "1.10.0,1.4.1" && p.placas.length === 2 && p.placas.every((x) => x.pedido_em) && !("binario" in p.versoes[0]), `painel lista versões e placas (${JSON.stringify(p.versoes.map((v) => v.versao))})`);
const [m] = (await db.query(`SELECT public.firmware_publicado() m`)).rows;
check(m.m.versao === "1.10.0" && m.m.arquivo === "hidromonitor-https-1.10.0.bin", `manifesto aponta a mais nova (${JSON.stringify(m.m)})`);
const [b64] = (await db.query(`SELECT public.firmware_binario('1.4.1') b`)).rows;
check(Buffer.from(b64.b, "base64").equals(b1), "binário volta idêntico");

await db.close();
console.log(`firmware: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
