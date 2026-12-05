// Testa as funções do Vercel (api/) sem rede: o cliente do Supabase é trocado
// por um falso. Em /api/pulsos o falso repassa a chamada ao Postgres embutido
// com a migração real, então é ponta a ponta da validação até o banco.
//
// Uso: npm run test:api
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));
const sha = (s) => createHash("sha256").update(s).digest("hex");

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
`);
await db.exec(readFileSync(new URL("../../supabase/migrations/20261111200000_medicao.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261111210000_ajustes_seguranca.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261112000000_entrada_aws_iot.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261112100000_cadastro_condominios.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261113000000_gestao_e_pareamento.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261114000000_entrada_https_servidor.sql", import.meta.url), "utf8"));
const [c] = (await db.query(`INSERT INTO public.condominios (nome) VALUES ('Teste') RETURNING id`)).rows;
const [u] = (await db.query(`INSERT INTO public.unidades (condominio_id, codigo) VALUES ($1, '202') RETURNING id`, [c.id])).rows;
const [s] = (await db.query(`INSERT INTO public.sensores (condominio_id, unidade_id, serial) VALUES ($1, $2, 'HM-T-202') RETURNING id`, [c.id, u.id])).rows;
await db.query(`INSERT INTO public.sensor_chaves (sensor_id, chave_hash) VALUES ($1, $2)`, [s.id, sha("segredo-do-aparelho")]);

// falso Supabase: rpc vai para o PGlite; auth.getUser recusa tudo (sem login)
globalThis.__hmAdmin = {
  async rpc(nome, p) {
    if (nome !== "registrar_pulsos") return { data: null, error: { message: "rpc inesperada" } };
    const r = await db.query(`SELECT public.registrar_pulsos($1, $2, $3::jsonb, $4, $5, $6) AS r`,
      [p.p_serial, p.p_chave, JSON.stringify(p.p_leituras), p.p_rssi, p.p_bateria, p.p_firmware]);
    return { data: r.rows[0].r, error: null };
  },
  auth: { async getUser() { return { data: { user: null }, error: { message: "jwt inválido" } }; } },
  from() { throw new Error("não deveria consultar tabelas neste teste"); },
};
process.env.NOTIFICAR_SEGREDO = "segredo-do-banco-com-tamanho-ok";

const { POST: pulsos } = await import("../../api/pulsos.js");
const { POST: notificar } = await import("../../api/notificar.js");
const { POST: convidar, GET: verConvite } = await import("../../api/convites.js");

const req = (corpo, cab = {}) => new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json", ...cab }, body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) });
const minuto = (desloc, pulsos) => ({ inicio: new Date(Math.floor(Date.now() / 60e3) * 60e3 - desloc * 60e3).toISOString(), segundos: 60, pulsos });
const lote = [minuto(3, 4), minuto(2, 0), minuto(1, 6)];
const auth = { authorization: "Bearer segredo-do-aparelho" };

// /api/pulsos
let r = await pulsos(req({ serial: "HM-T-202", leituras: lote }));
check(r.status === 401, `sem chave deveria dar 401 (deu ${r.status})`);
r = await pulsos(req({ serial: "HM-T-202", leituras: lote }, { authorization: "Bearer errada" }));
check(r.status === 401, `chave errada deveria dar 401 (deu ${r.status})`);
r = await pulsos(req("isto não é json", auth));
check(r.status === 400, "JSON inválido deveria dar 400");
r = await pulsos(req({ serial: "x y", leituras: lote }, auth));
check(r.status === 400, "serial com espaço deveria dar 400");
r = await pulsos(req({ serial: "HM-T-202", leituras: [] }, auth));
check(r.status === 400, "lista vazia deveria dar 400");
r = await pulsos(req({ serial: "HM-T-202", leituras: Array.from({ length: 241 }, (_, i) => minuto(i + 1, 1)) }, auth));
check(r.status === 400, "mais de 240 leituras deveria dar 400");
r = await pulsos(req({ serial: "HM-T-202", leituras: lote, rssi: -60, bateria: 90, firmware: "1.0.0" }, auth));
let corpo = await r.json();
check(r.status === 200 && corpo.novas === 3 && corpo.proximo_envio_s === 60, `envio válido: ${r.status} ${JSON.stringify(corpo)}`);
r = await pulsos(req({ serial: "HM-T-202", leituras: lote }, auth));
corpo = await r.json();
check(corpo.novas === 0, "reenvio não pode duplicar");
const [tot] = (await db.query(`SELECT sum(litros)::float AS l FROM public.consumo_hora WHERE sensor_id = $1`, [s.id])).rows;
check(tot.l === 10, `litros gravados errados: ${tot.l}`);
r = await pulsos(req({ serial: "HM-T-202", leituras: lote, bateria: "muito" }, auth));
check(r.status === 200, "campo opcional inválido (bateria texto) deve ser ignorado, não quebrar");

// /api/notificar: só com o segredo do banco
r = await notificar(req({ alertas: ["x"] }));
check(r.status === 401, "notificar sem segredo deveria dar 401");
r = await notificar(req({ alertas: ["x"] }, { authorization: "Bearer outro-segredo-qualquer-de-tamanho" }));
check(r.status === 401, "notificar com segredo errado deveria dar 401");
r = await notificar(req({}, { authorization: `Bearer ${process.env.NOTIFICAR_SEGREDO}` }));
check(r.status === 400, "notificar sem lista deveria dar 400");

// /api/convites: exige login
r = await convidar(req({ email: "a@b.com", unidade_id: u.id }));
check(r.status === 401, "convidar sem login deveria dar 401");
r = await convidar(req({ email: "a@b.com", unidade_id: u.id }, { authorization: "Bearer jwt-falso" }));
check(r.status === 401, "convidar com JWT inválido deveria dar 401");
r = await verConvite(new Request("http://x/api/convites?token=curto"));
check(r.status === 400, "token curto deveria dar 400");

await db.close();
console.log(`apis: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
