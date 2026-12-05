// Testa a migração da medição num Postgres embutido (PGlite), sem tocar no
// banco real. Imita o essencial do Supabase: schema auth, auth.uid() lendo o
// JWT, e os papéis anon / authenticated / service_role.
//
// Uso: npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const MIGRACAO = new URL("../../supabase/migrations/20261111200000_medicao.sql", import.meta.url);
const db = new PGlite({ extensions: { pgcrypto } });

let ok = 0;
const falhas = [];
const check = (cond, msg) => (cond ? ok++ : falhas.push(msg));
const sha = (s) => createHash("sha256").update(s).digest("hex");

// --- "Supabase" mínimo --------------------------------------------------------
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
    $$ SELECT jsonb_build_object('sub', current_setting('request.jwt.claim.sub', true)) $$;
  GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO anon, authenticated, service_role;
`);
await db.exec(readFileSync(MIGRACAO, "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261111210000_ajustes_seguranca.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../../supabase/migrations/20261112000000_entrada_aws_iot.sql", import.meta.url), "utf8"));
await db.exec(`GRANT USAGE ON SCHEMA extensions TO service_role, authenticated;`);

// sessão como um papel/usuário
async function como(papel, uid = "") {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '${uid}', false); SET ROLE ${papel};`);
}
async function admin() { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
const q = async (sql, params) => (await db.query(sql, params)).rows;
async function erro(sql, params) { try { await db.query(sql, params); return null; } catch (e) { return e.message; } }

// --- Dados ---------------------------------------------------------------------
const U = {
  sindico: "11111111-1111-1111-1111-111111111111",
  morador: "22222222-2222-2222-2222-222222222222",
  outroSindico: "33333333-3333-3333-3333-333333333333",
  equipe: "44444444-4444-4444-4444-444444444444",
};
await admin();
await db.exec(`INSERT INTO auth.users (id, email) VALUES
  ('${U.sindico}', 's@ex.com'), ('${U.morador}', 'm@ex.com'), ('${U.outroSindico}', 'o@ex.com'), ('${U.equipe}', 'e@ex.com');`);
const [c1] = await q(`INSERT INTO public.condominios (nome) VALUES ('Residencial Teste') RETURNING id`);
const [c2] = await q(`INSERT INTO public.condominios (nome) VALUES ('Outro Prédio') RETURNING id`);
const un = {};
for (const cod of ["101", "102", "201", "202"]) {
  const [r] = await q(`INSERT INTO public.unidades (condominio_id, codigo, andar, moradores) VALUES ($1, $2, $3, 2) RETURNING id`, [c1.id, cod, Number(cod[0])]);
  un[cod] = r.id;
}
const [unOutro] = await q(`INSERT INTO public.unidades (condominio_id, codigo) VALUES ($1, '901') RETURNING id`, [c2.id]);
await q(`INSERT INTO public.membros (user_id, condominio_id, papel) VALUES ($1, $2, 'sindico')`, [U.sindico, c1.id]);
await q(`INSERT INTO public.membros (user_id, condominio_id, papel, unidade_id) VALUES ($1, $2, 'morador', $3)`, [U.morador, c1.id, un["202"]]);
await q(`INSERT INTO public.membros (user_id, condominio_id, papel) VALUES ($1, $2, 'sindico')`, [U.outroSindico, c2.id]);
await q(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [U.equipe]);

const sens = {};
for (const cod of ["101", "102", "201", "202"]) {
  const [r] = await q(`INSERT INTO public.sensores (condominio_id, unidade_id, serial, ultimo_contato) VALUES ($1, $2, $3, now()) RETURNING id`,
    [c1.id, un[cod], `HM-${cod}`]);
  await q(`INSERT INTO public.sensor_chaves (sensor_id, chave_hash) VALUES ($1, $2)`, [r.id, sha(`chave-${cod}`)]);
  sens[cod] = r.id;
}
const [geral] = await q(`INSERT INTO public.sensores (condominio_id, tipo, serial, litros_por_pulso, ultimo_contato) VALUES ($1, 'geral', 'HM-GERAL', 10, now()) RETURNING id`, [c1.id]);
await q(`INSERT INTO public.sensor_chaves (sensor_id, chave_hash) VALUES ($1, $2)`, [geral.id, sha("chave-geral")]);
await q(`INSERT INTO public.sensores (condominio_id, unidade_id, serial, ultimo_contato) VALUES ($1, $2, 'HM-901', now())`, [c2.id, unOutro.id]);

// --- 1. Entrada de pulsos --------------------------------------------------------
await como("service_role");
const minuto = (iso, pulsos) => ({ inicio: iso, segundos: 60, pulsos });
const agoraHora = new Date(); agoraHora.setUTCMinutes(0, 0, 0);
const t0 = new Date(agoraHora.getTime() - 2 * 3600e3);
const lote = Array.from({ length: 5 }, (_, i) => minuto(new Date(t0.getTime() + i * 60e3).toISOString(), 3));

let [res] = await q(`SELECT public.registrar_pulsos('HM-101', 'errada', $1::jsonb) AS r`, [JSON.stringify(lote)]);
check(res.r.ok === false, "chave errada deveria ser recusada");
[res] = await q(`SELECT public.registrar_pulsos('NAO-EXISTE', 'x', $1::jsonb) AS r`, [JSON.stringify(lote)]);
check(res.r.ok === false, "serial inexistente deveria ser recusado");
[res] = await q(`SELECT public.registrar_pulsos('HM-101', 'chave-101', $1::jsonb, -61, 87, '1.4.2') AS r`, [JSON.stringify(lote)]);
check(res.r.ok === true && res.r.novas === 5, `primeiro envio: esperava 5 novas (${JSON.stringify(res.r)})`);
[res] = await q(`SELECT public.registrar_pulsos('HM-101', 'chave-101', $1::jsonb) AS r`, [JSON.stringify(lote)]);
check(res.r.novas === 0, "reenvio do mesmo lote não pode duplicar");
const [hora] = await q(`SELECT litros::float, pulsos, minutos_com_fluxo FROM public.consumo_hora WHERE sensor_id = $1`, [sens["101"]]);
check(hora && hora.litros === 15 && hora.pulsos === 15 && hora.minutos_com_fluxo === 5, `agregado por hora errado: ${JSON.stringify(hora)}`);
[res] = await q(`SELECT public.registrar_pulsos('HM-GERAL', 'chave-geral', $1::jsonb) AS r`, [JSON.stringify([minuto(t0.toISOString(), 2)])]);
const [hg] = await q(`SELECT litros::float FROM public.consumo_hora WHERE sensor_id = $1`, [geral.id]);
check(hg.litros === 20, "litros por pulso do medidor geral (10) não aplicado");
const futuro = new Date(Date.now() + 3600e3).toISOString();
[res] = await q(`SELECT public.registrar_pulsos('HM-102', 'chave-102', $1::jsonb) AS r`, [JSON.stringify([minuto(futuro, 4), { inicio: "lixo", pulsos: 2 }].slice(0, 1))]);
check(res.r.novas === 0, "leitura no futuro deveria ser ignorada");
const [sen101] = await q(`SELECT bateria, ultimo_rssi, firmware FROM public.sensores WHERE id = $1`, [sens["101"]]);
check(sen101.bateria === 87 && sen101.ultimo_rssi === -61 && sen101.firmware === "1.4.2", `dados do aparelho não atualizados: ${JSON.stringify(sen101)}`);
check((await erro(`SELECT public.registrar_pulsos('HM-101','chave-101','[]'::jsonb)`)) === null, "service_role deve poder registrar");
await como("authenticated", U.sindico);
check((await erro(`SELECT public.registrar_pulsos('HM-101','chave-101','[]'::jsonb)`)) !== null, "usuário logado não pode chamar registrar_pulsos");
await como("anon");
check((await erro(`SELECT * FROM public.unidades`)) !== null, "anon não pode ler nada");

// --- 2. Acesso por linha ------------------------------------------------------------
await como("authenticated", U.sindico);
check((await q(`SELECT * FROM public.unidades`)).length === 4, "síndico deve ver as 4 unidades do prédio");
check((await q(`SELECT * FROM public.condominios`)).length === 1, "síndico só vê o próprio condomínio");
check((await q(`SELECT * FROM public.sensores`)).length === 5, "síndico vê os 5 sensores do prédio");
check((await erro(`SELECT * FROM public.sensor_chaves`)) !== null, "ninguém logado pode ler as chaves dos aparelhos");
await q(`UPDATE public.condominios SET conta_valor = 4800 WHERE id = $1`, [c1.id]);
await como("authenticated", U.outroSindico);
await q(`UPDATE public.condominios SET conta_valor = 1 WHERE id = $1`, [c1.id]);
await admin();
check((await q(`SELECT conta_valor::float AS v FROM public.condominios WHERE id = $1`, [c1.id]))[0].v === 4800, "síndico de outro prédio não pode editar");

await como("authenticated", U.morador);
const vis = await q(`SELECT codigo FROM public.unidades`);
check(vis.length === 1 && vis[0].codigo === "202", `morador só vê a própria unidade (${JSON.stringify(vis)})`);
check((await q(`SELECT * FROM public.sensores`)).length === 1, "morador só vê o próprio sensor");
check((await q(`SELECT * FROM public.consumo_hora`)).length === 0, "morador não vê consumo dos vizinhos");
check((await q(`SELECT * FROM public.condominios`)).length === 1, "morador vê o próprio condomínio (conta e regras)");
await q(`UPDATE public.condominios SET conta_valor = 1 WHERE id = $1`, [c1.id]);
await admin();
check((await q(`SELECT conta_valor::float AS v FROM public.condominios WHERE id = $1`, [c1.id]))[0].v === 4800, "morador não pode editar o condomínio");

await como("authenticated", U.equipe);
check((await q(`SELECT * FROM public.condominios`)).length === 2, "equipe vê todos os condomínios");

// --- 3. Alertas -----------------------------------------------------------------------
await admin();
// madrugada de hoje no fuso do condomínio: 202 com fluxo 1h..6h; 201 só 2 horas
const [{ zero }] = await q(`SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS zero`);
const h = (n) => new Date(new Date(zero).getTime() + n * 3600e3).toISOString();
for (let n = 1; n <= 5; n++) await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 10, 10)`, [sens["202"], h(n)]);
for (let n = 1; n <= 2; n++) await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 8, 8)`, [sens["201"], h(n)]);
// 102: 23 dias normais (100 L/dia) e 7 dias com 300 L/dia, antes de hoje
for (let d = 30; d >= 1; d--) await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, $3, 1)`, [sens["102"], h(-24 * d + 12), d <= 7 ? 300 : 100]);
// geral: 1000 L hoje; unidades somam bem menos → perda
await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 1000, 100) ON CONFLICT (sensor_id, hora) DO UPDATE SET litros = 1000`, [geral.id, h(3)]);
// 101 sem sinal há 5 horas
await q(`UPDATE public.sensores SET ultimo_contato = now() - interval '5 hours', bateria = 9 WHERE id = $1`, [sens["101"]]);

await como("service_role");
const agoraTeste = new Date(Math.max(Date.now(), new Date(h(7)).getTime())).toISOString();
const criados = await q(`SELECT * FROM public.avaliar_alertas($1::timestamptz)`, [agoraTeste]);
await admin();
const al = await q(`SELECT a.tipo, a.gravidade, u.codigo, a.titulo FROM public.alertas a LEFT JOIN public.unidades u ON u.id = a.unidade_id WHERE a.condominio_id = $1 ORDER BY a.tipo, u.codigo`, [c1.id]);
const tem = (tipo, cod) => al.some((a) => a.tipo === tipo && (cod === undefined || a.codigo === cod));
check(tem("vazamento", "202"), `vazamento do 202 não detectado (${JSON.stringify(al)})`);
check(!tem("vazamento", "201"), "201 (só 2 horas) não deveria virar vazamento");
check(al.find((a) => a.tipo === "vazamento")?.gravidade === "critico", "vazamento deve ser crítico");
check(tem("acima", "102"), "consumo acima do padrão do 102 não detectado");
check(tem("offline", "101"), "sensor sem sinal do 101 não detectado");
check(tem("perda"), "perda no medidor geral não detectada");
check(criados.length === al.length, "avaliar_alertas deve devolver os ids criados");
await como("service_role");
const denovo = await q(`SELECT * FROM public.avaliar_alertas($1::timestamptz)`, [agoraTeste]);
check(denovo.length === 0, "rodar de novo não pode duplicar alertas");

// sensor volta → alerta de sem sinal fecha sozinho
await q(`SELECT public.registrar_pulsos('HM-101', 'chave-101', $1::jsonb)`, [JSON.stringify([minuto(new Date(Date.now() - 60e3).toISOString(), 1)])]);
await admin();
const [off] = await q(`SELECT status FROM public.alertas WHERE tipo = 'offline' AND sensor_id = $1`, [sens["101"]]);
check(off.status === "resolvido", "alerta de sem sinal deveria fechar quando o sensor volta");

// quem vê e quem muda
await como("authenticated", U.morador);
const meus = await q(`SELECT tipo FROM public.alertas`);
check(meus.length === 1 && meus[0].tipo === "vazamento", `morador só vê alertas da própria unidade (${JSON.stringify(meus)})`);
const [vaz] = await q(`SELECT id FROM public.alertas WHERE tipo = 'vazamento'`);
check((await erro(`SELECT public.mudar_status_alerta($1, 'resolvido')`, [vaz.id])) !== null, "morador não pode mudar status");
await como("authenticated", U.outroSindico);
check((await erro(`SELECT public.mudar_status_alerta($1, 'resolvido')`, [vaz.id])) !== null, "síndico de outro prédio não pode mudar status");
await como("authenticated", U.sindico);
check((await erro(`SELECT public.mudar_status_alerta($1, 'reconhecido')`, [vaz.id])) === null, "síndico deve poder mudar status");
await admin();
check((await q(`SELECT status FROM public.alertas WHERE id = $1`, [vaz.id]))[0].status === "reconhecido", "status não mudou");

// --- 4. Números do prédio para o morador ---------------------------------------------------
await como("authenticated", U.morador);
const [{ r: resumo }] = await q(`SELECT public.resumo_predio($1) AS r`, [c1.id]);
check(Number(resumo.unidades) === 4 && Number(resumo.moradores) === 8 && Number(resumo.litros) > 0, `resumo do prédio errado: ${JSON.stringify(resumo)}`);
check((await erro(`SELECT public.resumo_predio($1)`, [c2.id])) !== null, "morador não pode ver resumo de outro prédio");

// visão por dia
await como("authenticated", U.sindico);
check((await q(`SELECT * FROM public.vw_consumo_dia`)).length > 0, "síndico deve ler consumo por dia");
await como("authenticated", U.morador);
const diasMor = await q(`SELECT DISTINCT sensor_id FROM public.vw_consumo_dia`);
check(diasMor.length <= 1 && diasMor.every((d) => d.sensor_id === sens["202"]), "morador só vê o próprio consumo por dia");

// entrada pela AWS IoT: sem chave (o certificado autentica), só o servidor chama
await como("service_role");
const minutoIot = new Date(Math.floor(Date.now() / 60e3) * 60e3 - 30 * 60e3).toISOString();
let [iot] = await q(`SELECT public.registrar_pulsos_iot('HM-201', $1::jsonb, -70, 55, 'aws-1.0') AS r`, [JSON.stringify([{ inicio: minutoIot, segundos: 60, pulsos: 9 }])]);
check(iot.r.ok === true && iot.r.novas === 1, `registrar_pulsos_iot deveria gravar (${JSON.stringify(iot.r)})`);
[iot] = await q(`SELECT public.registrar_pulsos_iot('HM-201', $1::jsonb) AS r`, [JSON.stringify([{ inicio: minutoIot, segundos: 60, pulsos: 9 }])]);
check(iot.r.novas === 0, "reenvio pela AWS não pode duplicar");
[iot] = await q(`SELECT public.registrar_pulsos_iot('NAO-EXISTE', '[]'::jsonb) AS r`);
check(iot.r.ok === false, "serial não cadastrado deve ser recusado");
await admin();
const [s201] = await q(`SELECT firmware, bateria FROM public.sensores WHERE id = $1`, [sens["201"]]);
check(s201.firmware === "aws-1.0" && s201.bateria === 55, "dados do aparelho pela AWS não atualizados");
await como("authenticated", U.sindico);
check((await erro(`SELECT public.registrar_pulsos_iot('HM-201', '[]'::jsonb)`)) !== null, "usuário logado não pode chamar registrar_pulsos_iot");
check((await erro(`SELECT privado.gravar_leituras($1, '[]'::jsonb)`, [sens["201"]])) !== null, "usuário logado não pode chamar a gravação interna");
await como("anon");
check((await erro(`SELECT public.registrar_pulsos_iot('HM-201', '[]'::jsonb)`)) !== null, "anon não pode chamar registrar_pulsos_iot");

// funções auxiliares não podem ser chamadas pela API pública (schema privado)
await como("anon");
check((await erro(`SELECT privado.sou_sindico($1)`, [c1.id])) !== null, "anon não pode chamar as funções auxiliares");
check((await erro(`SELECT public.sou_sindico($1)`, [c1.id])) !== null, "auxiliares não devem existir mais em public");

// ciclo agendado sem pg_net: só avalia, sem erro
await como("service_role");
check((await erro(`SELECT public.rodar_ciclo_alertas()`)) === null, "rodar_ciclo_alertas não deve falhar sem pg_net");

await db.close();
console.log(`banco: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
