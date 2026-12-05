// Testa public.cadastrar_condominio e public.condominios_da_equipe no Postgres
// embutido (PGlite), com as migrações reais.
//
// Uso: npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const mig = (n) => readFileSync(new URL(`../../supabase/migrations/${n}`, import.meta.url), "utf8");

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
`);
for (const n of ["20261111200000_medicao.sql", "20261111210000_ajustes_seguranca.sql", "20261112000000_entrada_aws_iot.sql", "20261112100000_cadastro_condominios.sql"]) await db.exec(mig(n));

const EQUIPE = "00000000-0000-0000-0000-0000000000e1";
const OUTRO = "00000000-0000-0000-0000-0000000000a2";
await db.query(`INSERT INTO auth.users VALUES ($1, 'equipe@hm.com'), ($2, 'outro@x.com')`, [EQUIPE, OUTRO]);
await db.query(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [EQUIPE]);

const comoUsuario = async (uid, sql, params = []) => {
  await db.exec(`SET request.jwt.claim.sub = '${uid}'`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET request.jwt.claim.sub`); }
};
const cadastrar = (uid, p) => comoUsuario(uid, `SELECT public.cadastrar_condominio($1::jsonb) AS r`, [JSON.stringify(p)]).then((r) => r.rows[0].r);
const falhaCom = async (fn, trecho) => { try { await fn(); return false; } catch (e) { return !trecho || String(e.message).includes(trecho); } };

const base = {
  nome: "Residencial Teste", cidade: "Taquara", fechamento_dia: 10, conta_valor: 2500, area_comum_pct: 12,
  prefixo_serial: "HM", litros_por_pulso: 1, medidor_geral: { ativo: true, litros_por_pulso: 10 },
  unidades: [{ codigo: "101", andar: 1, moradores: 2 }, { codigo: "102", andar: 1, moradores: 3 }, { codigo: "201", andar: 2, moradores: 1 }],
  sindico: { email: "Sindico@Exemplo.com" },
};

// permissão
check(await falhaCom(() => cadastrar(OUTRO, base), "equipe"), "quem não é da equipe não pode cadastrar");
check(await falhaCom(() => cadastrar("", base)), "sem login não pode cadastrar");
check(await falhaCom(() => comoUsuario(OUTRO, `SELECT * FROM public.condominios_da_equipe()`), "equipe"), "lista só para a equipe");

// validação (nada pode sobrar no banco depois de um erro)
check(await falhaCom(() => cadastrar(EQUIPE, { ...base, nome: "  " }), "nome"), "nome vazio recusado");
check(await falhaCom(() => cadastrar(EQUIPE, { ...base, unidades: [] }), "unidades"), "sem unidades recusado");
check(await falhaCom(() => cadastrar(EQUIPE, { ...base, unidades: [{ codigo: "1" }, { codigo: "1" }] }), "duas vezes"), "unidade repetida recusada");
check(await falhaCom(() => cadastrar(EQUIPE, { ...base, sindico: { email: "sem-arroba" } }), "E-mail"), "e-mail inválido recusado");
const [{ n: sobrou }] = (await db.query(`SELECT count(*)::int AS n FROM public.condominios`)).rows;
check(sobrou === 0, `erro não pode deixar condomínio pela metade (sobrou ${sobrou})`);

// cadastro válido
const r = await cadastrar(EQUIPE, base);
check(r.nome === "Residencial Teste" && r.condominio_id, "retorna id e nome");
check(r.aparelhos.length === 4, `3 unidades + geral = 4 aparelhos (veio ${r.aparelhos.length})`);
const geral = r.aparelhos.find((a) => a.tipo === "geral");
check(geral && geral.serial.endsWith("-GERAL"), "medidor geral criado");
const a101 = r.aparelhos.find((a) => a.unidade === "101");
check(/^HM-[0-9a-f]{4}-101$/.test(a101.serial), `serial no formato HM-xxxx-101 (${a101.serial})`);
check(/^[A-Za-z0-9_-]{32}$/.test(a101.chave), `chave base64url de 24 bytes (${a101.chave})`);
const [k] = (await db.query(`SELECT k.chave_hash FROM public.sensor_chaves k JOIN public.sensores s ON s.id = k.sensor_id WHERE s.serial = $1`, [a101.serial])).rows;
check(k.chave_hash === sha(a101.chave), "banco guarda só o hash da chave");
const [cond] = (await db.query(`SELECT * FROM public.condominios WHERE id = $1`, [r.condominio_id])).rows;
check(cond.fechamento_dia === 10 && Number(cond.conta_valor) === 2500 && Number(cond.area_comum_pct) === 12, "dados da conta gravados");
const [conv] = (await db.query(`SELECT * FROM public.convites WHERE condominio_id = $1`, [r.condominio_id])).rows;
check(conv.email === "sindico@exemplo.com" && conv.papel === "sindico", "convite do síndico em minúsculas");
check(conv.token_hash === sha(r.convite_token) && conv.criado_por === EQUIPE, "convite guarda hash do token e quem criou");

// a chave gerada funciona no caminho HTTPS (registrar_pulsos)
const inicio = new Date(Math.floor(Date.now() / 60e3) * 60e3 - 120e3).toISOString();
const [g] = (await db.query(`SELECT public.registrar_pulsos($1, $2, $3::jsonb, NULL, NULL, NULL) AS r`, [a101.serial, a101.chave, JSON.stringify([{ inicio, segundos: 60, pulsos: 4 }])])).rows;
check(g.r.ok === true && g.r.novas === 1, `chave do cadastro aceita pelo registrar_pulsos (${JSON.stringify(g.r)})`);

// sem medidor geral e sem síndico
const r2 = await cadastrar(EQUIPE, { nome: "Casa Simples", medidor_geral: { ativo: false }, unidades: [{ codigo: "A" }] });
check(r2.aparelhos.length === 1 && r2.convite_token === null, "sem geral e sem síndico");

// lista da equipe
const lista = (await comoUsuario(EQUIPE, `SELECT * FROM public.condominios_da_equipe()`)).rows;
const l1 = lista.find((x) => x.id === r.condominio_id);
check(lista.length === 2 && Number(l1.unidades) === 3 && Number(l1.sensores) === 4 && Number(l1.convites_pendentes) === 1, `lista com contagens (${JSON.stringify(l1)})`);

await db.close();
console.log(`cadastro: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
