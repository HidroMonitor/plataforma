// Assinatura: preço (R$ 15 + R$ 5 por unidade além da 1ª), códigos de meses grátis e permissões.
// Uso: npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";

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

const EQ = "00000000-0000-0000-0000-0000000000e1", SIN = "00000000-0000-0000-0000-0000000000b2", OUTRO = "00000000-0000-0000-0000-0000000000b3";
await db.query(`INSERT INTO auth.users VALUES ($1,'eq@hm.com',now()), ($2,'sin@x.com',now()), ($3,'outro@x.com',now())`, [EQ, SIN, OUTRO]);
await db.query(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [EQ]);
const [c] = (await db.query(`INSERT INTO public.condominios (nome) VALUES ('Aurora') RETURNING id`)).rows;
const [c2] = (await db.query(`INSERT INTO public.condominios (nome) VALUES ('Brisa') RETURNING id`)).rows;
await db.query(`INSERT INTO public.membros (user_id, condominio_id, papel) VALUES ($1, $2, 'sindico'), ($3, $4, 'sindico')`, [SIN, c.id, OUTRO, c2.id]);

async function como(uid, sql, params = []) {
  await db.exec(`SET request.jwt.claim.sub = '${uid}'; SET ROLE authenticated`);
  try { return (await db.query(sql, params)).rows[0]?.r; } finally { await db.exec(`RESET ROLE; RESET request.jwt.claim.sub`); }
}
const erro = async (fn) => { try { await fn(); return ""; } catch (e) { return String(e.message); } };
const situacao = (uid, id) => como(uid, `SELECT public.situacao_assinatura($1) AS r`, [id]);
const valor = async (id) => Number((await db.query(`SELECT privado.valor_mensal($1) AS v`, [id])).rows[0].v);

// preço
check(await valor(c.id) === 15, "0 unidades deveria custar 15");
await db.query(`INSERT INTO public.unidades (condominio_id, codigo) VALUES ($1,'101')`, [c.id]);
check(await valor(c.id) === 15, "1 unidade deveria custar 15");
await db.query(`INSERT INTO public.unidades (condominio_id, codigo) VALUES ($1,'102'), ($1,'103'), ($1,'104')`, [c.id]);
check(await valor(c.id) === 30, "4 unidades deveriam custar 15 + 5×3 = 30");

// sem plano: painel bloqueado
let s = await situacao(SIN, c.id);
check(s.liberado === false && s.status === "sem_plano" && s.valor_mensal === 30 && s.unidades === 4, `situação inicial errada: ${JSON.stringify(s)}`);
check(/Sem acesso/.test(await erro(() => situacao(OUTRO, c.id))), "síndico de outro condomínio não pode ver a situação");
check((await situacao(EQ, c.id)).status === "sem_plano", "equipe pode ver a situação");

// códigos
check(/equipe/.test(await erro(() => como(SIN, `SELECT public.criar_codigos_gratis(3, 1) AS r`))), "síndico não pode criar código");
check(/1 a 24/.test(await erro(() => como(EQ, `SELECT public.criar_codigos_gratis(0, 1) AS r`))), "0 meses deveria ser recusado");
check(/1 a 50/.test(await erro(() => como(EQ, `SELECT public.criar_codigos_gratis(3, 51) AS r`))), "51 códigos deveria ser recusado");
const codigos = await como(EQ, `SELECT public.criar_codigos_gratis(3, 2) AS r`);
check(codigos.length === 2 && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(codigos[0]) && codigos[0] !== codigos[1], `formato do código: ${codigos}`);

check(/Código inválido/.test(await erro(() => como(SIN, `SELECT public.resgatar_codigo($1, 'NAO-EXISTE') AS r`, [c.id]))), "código inexistente deveria falhar");
check(/síndico/.test(await erro(() => como(OUTRO, `SELECT public.resgatar_codigo($1, $2) AS r`, [c.id, codigos[0]]))), "outro síndico não pode usar o código neste condomínio");
const r1 = await como(SIN, `SELECT public.resgatar_codigo($1, $2) AS r`, [c.id, " " + codigos[0].toLowerCase() + " "]);
check(r1.meses === 3, "código (minúsculo, com espaços) deveria valer 3 meses");
s = await situacao(SIN, c.id);
check(s.liberado === true && s.gratis_ate === r1.gratis_ate, `depois do código deveria liberar: ${JSON.stringify(s)}`);
check(/já usado/.test(await erro(() => como(SIN, `SELECT public.resgatar_codigo($1, $2) AS r`, [c.id, codigos[0]]))), "código usado de novo deveria falhar");
// segundo código soma ao fim do período grátis atual
const r2 = await como(SIN, `SELECT public.resgatar_codigo($1, $2) AS r`, [c.id, codigos[1]]);
const esperado = (await db.query(`SELECT ($1::date + interval '3 months')::date::text AS d`, [r1.gratis_ate])).rows[0].d;
check(r2.gratis_ate === esperado, `segundo código deveria somar: ${r2.gratis_ate} ≠ ${esperado}`);

// grátis vencido sem pagamento = bloqueado; pagamento ativo = liberado
await db.query(`UPDATE public.assinaturas SET gratis_ate = current_date - 5 WHERE condominio_id = $1`, [c.id]);
check((await situacao(SIN, c.id)).liberado === false, "grátis vencido deveria bloquear");
await db.query(`UPDATE public.assinaturas SET status = 'ativa' WHERE condominio_id = $1`, [c.id]);
check((await situacao(SIN, c.id)).liberado === true, "assinatura ativa deveria liberar");
await db.query(`UPDATE public.assinaturas SET status = 'inadimplente' WHERE condominio_id = $1`, [c.id]);
check((await situacao(SIN, c.id)).liberado === false, "inadimplente deveria bloquear");

// o navegador não escreve direto nem chama o preço
check(/denied|row-level/.test(await erro(() => como(SIN, `UPDATE public.assinaturas SET status = 'ativa' RETURNING 1 AS r`))), "síndico não pode gravar em assinaturas");
check(/denied/.test(await erro(() => como(SIN, `SELECT public.valor_mensal($1) AS r`, [c.id]))), "síndico não deveria chamar valor_mensal");
check(/denied/.test(await erro(() => como(SIN, `SELECT privado.valor_mensal($1) AS r`, [c.id]))), "síndico não deveria chamar privado.valor_mensal");

console.log(`assinatura: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log("  ✗", f);
process.exit(falhas.length ? 1 : 0);
