// Gestão do condomínio, acessos, convites, pareamento e Wi-Fi pelo app,
// no Postgres embutido (PGlite) com as migrações reais.
// Uso: npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));
const mig = (n) => readFileSync(new URL(`../../supabase/migrations/${n}`, import.meta.url), "utf8");

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, last_sign_in_at timestamptz);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
`);
for (const n of ["20261111200000_medicao.sql", "20261111210000_ajustes_seguranca.sql", "20261112000000_entrada_aws_iot.sql",
  "20261112100000_cadastro_condominios.sql", "20261113000000_gestao_e_pareamento.sql",
  "20261114000000_entrada_https_servidor.sql", "20261116000000_valvula.sql", "20261118000000_alertas_sem_ignorar.sql", "20261210000000_whatsapp_telefone.sql", "20261219000000_correcoes_auditoria_rodada1.sql"]) await db.exec(mig(n));

const EQ = "00000000-0000-0000-0000-0000000000e1";
const SIN = "00000000-0000-0000-0000-0000000000b2";
const MOR = "00000000-0000-0000-0000-0000000000c3";
const ESTRANHO = "00000000-0000-0000-0000-0000000000d4";
await db.query(`INSERT INTO auth.users VALUES ($1,'eq@hm.com',now()), ($2,'sin@x.com',now()), ($3,'mor@x.com',NULL), ($4,'zzz@x.com',NULL)`, [EQ, SIN, MOR, ESTRANHO]);
await db.query(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [EQ]);

async function como(uid, sql, params = [], papel = null) {
  await db.exec(`SET request.jwt.claim.sub = '${uid}'`);
  if (papel) await db.exec(`SET ROLE ${papel}`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; RESET request.jwt.claim.sub`); }
}
const um = async (uid, sql, params) => (await como(uid, sql, params)).rows[0]?.r;
const falha = async (fn, trecho) => { try { await fn(); return false; } catch (e) { return !trecho || String(e.message).includes(trecho); } };
const conta = async (sql, p = []) => (await db.query(sql, p)).rows[0].n;

// cadastro simples: sem sensores
const cad = await um(EQ, `SELECT public.cadastrar_condominio($1::jsonb) AS r`, [JSON.stringify({
  nome: "Ed. Aurora", cidade: "Taquara", unidades: [{ codigo: "101", andar: 1 }, { codigo: "102", andar: 1 }, { codigo: "201", andar: 2 }],
  sindico: { email: "sin@x.com" },
})]);
const C = cad.condominio_id;
check(cad.aparelhos.length === 0 && await conta(`SELECT count(*)::int n FROM public.sensores`) === 0, "cadastro novo não cria sensores");
const legado = await um(EQ, `SELECT public.cadastrar_condominio($1::jsonb) AS r`, [JSON.stringify({ nome: "Legado", gerar_sensores: true, medidor_geral: { ativo: true }, unidades: [{ codigo: "1" }] })]);
check(legado.aparelhos.length === 2, "gerar_sensores=true ainda cria sensores + geral");

// aceitar convite (como a Edge Function faz, com service_role)
let ac = (await db.query(`SELECT public.aceitar_convite($1, $2, 'Sílvia') AS r`, [cad.convite_token, SIN])).rows[0].r;
check(ac.ok && ac.papel === "sindico", `síndico aceitou o convite (${JSON.stringify(ac)})`);
ac = (await db.query(`SELECT public.aceitar_convite($1, $2) AS r`, [cad.convite_token, SIN])).rows[0].r;
check(!ac.ok && ac.erro.includes("já foi usado"), "convite não vale duas vezes");

// editar condomínio
await como(SIN, `SELECT public.atualizar_condominio($1, '{"nome":"Edifício Aurora","conta_valor":2100}'::jsonb)`, [C]);
const [cond] = (await db.query(`SELECT nome, conta_valor, cidade FROM public.condominios WHERE id = $1`, [C])).rows;
check(cond.nome === "Edifício Aurora" && Number(cond.conta_valor) === 2100 && cond.cidade === "Taquara", "síndico edita o condomínio sem apagar o resto");
check(await falha(() => como(ESTRANHO, `SELECT public.atualizar_condominio($1, '{"nome":"x"}'::jsonb)`, [C]), "permissão"), "estranho não edita");

// unidades
const u301 = await um(SIN, `SELECT public.salvar_unidade($1, NULL, '301', 3, 2) AS r`, [C]);
check(Boolean(u301), "síndico adiciona unidade");
check(await falha(() => como(SIN, `SELECT public.salvar_unidade($1, NULL, '301', 3, 2)`, [C]), "Já existe"), "unidade repetida barrada");
await como(SIN, `SELECT public.salvar_unidade($1, $2, '302', 3, 4)`, [C, u301]);
check((await db.query(`SELECT codigo, moradores FROM public.unidades WHERE id = $1`, [u301])).rows[0].codigo === "302", "síndico edita unidade");
const [u101] = (await db.query(`SELECT id FROM public.unidades WHERE condominio_id = $1 AND codigo = '101'`, [C])).rows;

// convites e acessos
const conv = await um(SIN, `SELECT public.criar_convite($1, 'Mor@X.com', 'morador', $2) AS r`, [C, u101.id]);
check(conv.token && conv.email === "mor@x.com" && conv.unidade === "101", "síndico convida morador");
check(await falha(() => como(SIN, `SELECT public.criar_convite($1, 'a@b.com', 'morador', NULL)`, [C]), "unidade"), "morador sem unidade barrado");
const conv2 = await um(SIN, `SELECT public.criar_convite($1, 'adm@x.com', 'sindico', NULL) AS r`, [C]);
check(conv2.papel === "sindico", "síndico convida outro síndico (administradora)");
await um(SIN, `SELECT public.criar_convite($1, 'adm@x.com', 'sindico', NULL) AS r`, [C]);
check(await conta(`SELECT count(*)::int n FROM public.convites WHERE email = 'adm@x.com' AND aceito_em IS NULL`) === 1, "reenviar substitui o convite pendente");
check(await falha(() => como(MOR, `SELECT public.criar_convite($1, 'a@b.com', 'morador', $2)`, [C, u101.id]), "síndico"), "quem não é síndico não convida");
(await db.query(`SELECT public.aceitar_convite($1, $2) AS r`, [conv.token, MOR]));
check(await falha(() => como(SIN, `SELECT public.criar_convite($1, 'mor@x.com', 'morador', $2)`, [C, u101.id]), "já tem"), "não convida quem já tem o acesso");

let acessos = await um(SIN, `SELECT public.acessos_condominio($1) AS r`, [C]);
check(acessos.membros.length === 2 && acessos.convites.length === 1, `acessos: 2 membros + 1 convite (${acessos.membros.length}/${acessos.convites.length})`);
check(acessos.membros.find((m) => m.papel === "morador")?.unidade === "101", "acesso mostra a unidade do morador");
check(await falha(() => como(MOR, `SELECT public.acessos_condominio($1)`, [C])), "morador não vê a lista de acessos");
await como(SIN, `SELECT public.cancelar_convite($1)`, [acessos.convites[0].id]);
check(await conta(`SELECT count(*)::int n FROM public.convites WHERE email = 'adm@x.com'`) === 0, "síndico cancela convite");
check(await falha(() => como(SIN, `SELECT public.remover_acesso($1, $2)`, [C, SIN]), "próprio"), "não remove o próprio acesso");
await como(SIN, `SELECT public.remover_acesso($1, $2)`, [C, MOR]);
check(await conta(`SELECT count(*)::int n FROM public.membros WHERE user_id = $1`, [MOR]) === 0, "síndico remove acesso do morador");
await db.query(`UPDATE public.membros SET telefone = '+5541999998888' WHERE user_id = $1`, [SIN]);
check(await falha(() => db.query(`UPDATE public.membros SET telefone = '41999998888' WHERE user_id = $1`, [SIN]), "telefone"), "telefone sem +55 é recusado");

// pareamento
check(await falha(() => como(MOR, `SELECT public.gerar_codigo_pareamento($1, $2)`, [C, u101.id])), "morador não gera código");
const cod = await um(SIN, `SELECT public.gerar_codigo_pareamento($1, $2) AS r`, [C, u101.id]);
check(/^\d{6}$/.test(cod.codigo), `código de 6 dígitos (${cod.codigo})`);
check(await falha(() => como(SIN, `SELECT public.parear_dispositivo($1, 'AA:BB:CC:DD:EE:01')`, [cod.codigo], "authenticated")), "parear não é para usuário logado");
let par = (await db.query(`SELECT public.parear_dispositivo('000000', 'AABBCCDDEE01') AS r`)).rows[0].r;
check(!par.ok, "código errado recusado");
par = (await db.query(`SELECT public.parear_dispositivo($1, 'aa:bb:cc:dd:ee:01') AS r`, [cod.codigo])).rows[0].r;
check(par.ok && par.serial === "HM-AABBCCDDEE01", `pareou e criou HM-AABBCCDDEE01 (${JSON.stringify(par)})`);
par = (await db.query(`SELECT public.parear_dispositivo($1, 'AABBCCDDEE02') AS r`, [cod.codigo])).rows[0].r;
check(!par.ok, "código não vale duas vezes");
const [s1] = (await db.query(`SELECT * FROM public.sensores WHERE serial = 'HM-AABBCCDDEE01'`)).rows;
check(s1.unidade_id === u101.id && s1.local === "1º andar", "sensor ligado à unidade 101");

// grava leituras pela AWS e depois troca a placa: histórico continua
const min = (d) => new Date(Math.floor(Date.now() / 60e3) * 60e3 - d * 60e3).toISOString();
let r = (await db.query(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE01', $1::jsonb) AS r`, [JSON.stringify([{ inicio: min(5), segundos: 60, pulsos: 7 }])])).rows[0].r;
check(r.ok && r.novas === 1 && !r.config, "leitura gravada, sem config pendente");
const cod2 = await um(SIN, `SELECT public.gerar_codigo_pareamento($1, $2) AS r`, [C, u101.id]);
par = (await db.query(`SELECT public.parear_dispositivo($1, 'AABBCCDDEE09') AS r`, [cod2.codigo])).rows[0].r;
const [s1b] = (await db.query(`SELECT id, serial FROM public.sensores WHERE unidade_id = $1`, [u101.id])).rows;
check(par.ok && s1b.id === s1.id && s1b.serial === "HM-AABBCCDDEE09", "troca de placa mantém o mesmo sensor");
check(await conta(`SELECT count(*)::int n FROM public.leituras WHERE sensor_id = $1`, [s1.id]) === 1, "histórico preservado na troca");

// medidor geral
const codG = await um(SIN, `SELECT public.gerar_codigo_pareamento($1, NULL, 'geral') AS r`, [C]);
par = (await db.query(`SELECT public.parear_dispositivo($1, 'AABBCCDDEE0A') AS r`, [codG.codigo])).rows[0].r;
const [g] = (await db.query(`SELECT tipo, litros_por_pulso, unidade_id FROM public.sensores WHERE serial = 'HM-AABBCCDDEE0A'`)).rows;
check(par.ok && g.tipo === "geral" && Number(g.litros_por_pulso) === 10 && g.unidade_id === null, "medidor geral pareado com 10 L/pulso");

// Wi-Fi pelo app
check(await falha(() => como(SIN, `SELECT public.alterar_wifi($1, 'Rede', '123')`, [s1.id]), "8 a 63"), "senha curta de Wi-Fi barrada");
const w = await um(SIN, `SELECT public.alterar_wifi($1, 'Rede Nova', 'senha-forte-1') AS r`, [s1.id]);
check(w.versao === 1, "pedido de Wi-Fi versão 1");
check(await falha(() => como(SIN, `SELECT wifi_senha FROM public.sensor_config`, [], "authenticated")), "painel não lê a senha do Wi-Fi");
const vis = await como(SIN, `SELECT versao, wifi_ssid, resultado FROM public.sensor_config WHERE sensor_id = $1`, [s1.id], "authenticated");
check(vis.rows[0]?.wifi_ssid === "Rede Nova", "painel vê a rede pedida");
r = (await db.query(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE09', $1::jsonb, NULL, NULL, NULL, 0) AS r`, [JSON.stringify([{ inicio: min(4), segundos: 60, pulsos: 1 }])])).rows[0].r;
check(r.config?.versao === 1 && r.config.wifi_ssid === "Rede Nova" && r.config.wifi_senha === "senha-forte-1", "config pendente vai na resposta do envio");
r = (await db.query(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE09', $1::jsonb, NULL, NULL, NULL, 1, 'ok') AS r`, [JSON.stringify([{ inicio: min(3), segundos: 60, pulsos: 1 }])])).rows[0].r;
const [cfg] = (await db.query(`SELECT * FROM public.sensor_config WHERE sensor_id = $1`, [s1.id])).rows;
check(!r.config && cfg.resultado === "ok" && cfg.wifi_senha === null, "aparelho confirmou: resultado ok e senha apagada");
await como(SIN, `SELECT public.alterar_wifi($1, 'Outra', 'senha-errada-9')`, [s1.id]);
r = (await db.query(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE09', $1::jsonb, NULL, NULL, NULL, 2, 'falhou') AS r`, [JSON.stringify([{ inicio: min(2), segundos: 60, pulsos: 1 }])])).rows[0].r;
const [cfg2] = (await db.query(`SELECT * FROM public.sensor_config WHERE sensor_id = $1`, [s1.id])).rows;
check(cfg2.versao === 2 && cfg2.resultado === "falhou" && cfg2.wifi_senha === null && !r.config, "falha registrada, senha apagada, não reenvia");

// válvula: só síndico/equipe comandam; morador e estranho não
check(await falha(() => como(MOR, `SELECT public.comandar_valvula($1, 'fechada')`, [s1.id])), "morador não comanda a válvula");
check(await falha(() => como(SIN, `SELECT public.comandar_valvula($1, 'meio')`, [s1.id]), "inválido"), "estado de válvula inválido recusado");
let vc = await um(SIN, `SELECT public.comandar_valvula($1, 'fechada') AS r`, [s1.id]);
check(vc.versao === 1 && vc.estado === "fechada", "síndico manda fechar (versão 1)");
vc = await um(SIN, `SELECT public.comandar_valvula($1, 'aberta') AS r`, [s1.id]);
check(vc.versao === 2, "novo comando incrementa a versão");
const vis2 = await como(SIN, `SELECT valvula_cmd, valvula_versao FROM public.sensor_config WHERE sensor_id = $1`, [s1.id], "authenticated");
check(vis2.rows[0]?.valvula_cmd === "aberta", "painel vê o comando da válvula");

// alertas não podem ser ignorados: só "Estou vendo"; quem fecha é o sistema quando o problema acaba
const AG = new Date(Math.floor(Date.now() / 3600e3) * 3600e3 + 20 * 60e3).toISOString();   // hh:20 da hora atual
const hr = (n) => new Date(new Date(AG).getTime() - n * 3600e3 - 20 * 60e3).toISOString();  // início da hora -n
await db.query(`UPDATE public.sensores SET ultimo_contato = $2 WHERE id = $1`, [s1.id, AG]);
const [alv] = (await db.query(`INSERT INTO public.alertas (condominio_id, sensor_id, tipo, gravidade, titulo, detalhe, criado_em)
  VALUES ($1, $2, 'vazamento', 'critico', 'Fluxo contínuo', 'teste', $3) RETURNING id`, [C, s1.id, hr(4)])).rows;
check(await falha(() => como(SIN, `SELECT public.mudar_status_alerta($1, 'resolvido')`, [alv.id]), "não podem ser fechados"), "síndico não fecha alerta na mão");
check(!await falha(() => como(SIN, `SELECT public.mudar_status_alerta($1, 'reconhecido')`, [alv.id])), "síndico marca 'Estou vendo'");
check(await falha(() => como(MOR, `SELECT public.mudar_status_alerta($1, 'reconhecido')`, [alv.id]), "permissão"), "morador não muda status");
// água ainda correndo nas 2 últimas horas → continua aberto
for (const n of [1, 2]) await db.query(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 30, 30) ON CONFLICT (sensor_id, hora) DO UPDATE SET litros = 30, pulsos = 30`, [s1.id, hr(n)]);
await db.query(`SELECT privado.encerrar_alertas($1::timestamptz)`, [AG]);
let [stA] = (await db.query(`SELECT status, dados FROM public.alertas WHERE id = $1`, [alv.id])).rows;
check(stA.status === "reconhecido", `vazamento com água correndo não fecha (${stA.status})`);
// uma hora sem consumo → o sistema fecha
// hora sem nenhum dado não é "fluxo parou" (o sensor pode estar sem sinal): o alerta continua aberto
await db.query(`DELETE FROM public.consumo_hora WHERE sensor_id = $1 AND hora = $2`, [s1.id, hr(1)]);
await db.query(`SELECT privado.encerrar_alertas($1::timestamptz)`, [AG]);
check((await db.query(`SELECT status FROM public.alertas WHERE id = $1`, [alv.id])).rows[0].status === "reconhecido", "hora sem dado não fecha o vazamento");
// o sensor manda minutos com zero pulso quando a água para: a hora existe com 0 L
await db.query(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 0, 0)`, [s1.id, hr(1)]);
await db.query(`SELECT privado.encerrar_alertas($1::timestamptz)`, [AG]);
[stA] = (await db.query(`SELECT status, dados, resolvido_em FROM public.alertas WHERE id = $1`, [alv.id])).rows;
check(stA.status === "resolvido" && stA.dados.fechado_por === "sistema" && stA.resolvido_em, `vazamento fecha sozinho quando o fluxo para (${JSON.stringify(stA)})`);
check(!await falha(() => como(SIN, `SELECT public.mudar_status_alerta($1, 'reconhecido')`, [alv.id])), "'Estou vendo' em alerta fechado não dá erro");
check((await db.query(`SELECT status FROM public.alertas WHERE id = $1`, [alv.id])).rows[0].status === "resolvido", "'Estou vendo' não reabre alerta fechado");
// alerta novo (menos de 1 h) não fecha, mesmo sem consumo
const [alN] = (await db.query(`INSERT INTO public.alertas (condominio_id, sensor_id, tipo, gravidade, titulo, detalhe, criado_em)
  VALUES ($1, $2, 'vazamento', 'critico', 'Fluxo', 't', $3) RETURNING id`, [C, s1.id, new Date(new Date(AG).getTime() - 10 * 60e3).toISOString()])).rows;
await db.query(`SELECT privado.encerrar_alertas($1::timestamptz)`, [AG]);
check((await db.query(`SELECT status FROM public.alertas WHERE id = $1`, [alN.id])).rows[0].status === "aberto", "alerta recém-aberto não fecha antes de 1 h");
check(await falha(() => como(SIN, `SELECT privado.encerrar_alertas()`, [], "authenticated")), "usuário não chama encerrar_alertas");
check(!await falha(() => db.query(`SELECT public.rodar_ciclo_alertas()`)), "ciclo agendado roda com o encerramento");

// remover sensor, excluir unidade, excluir condomínio
await como(SIN, `SELECT public.remover_sensor($1)`, [s1.id]);
check(await conta(`SELECT count(*)::int n FROM public.sensores WHERE id = $1 AND NOT ativo`, [s1.id]) === 1
  && await conta(`SELECT count(*)::int n FROM public.leituras WHERE sensor_id = $1`, [s1.id]) > 0, "sensor com histórico é só desativado e as leituras ficam");
await como(SIN, `SELECT public.excluir_unidade($1)`, [u301]);
check(await conta(`SELECT count(*)::int n FROM public.unidades WHERE id = $1`, [u301]) === 0, "síndico exclui unidade");
check(await falha(() => como(SIN, `SELECT public.excluir_condominio($1, 'Edifício Aurora')`, [C]), "equipe"), "síndico não exclui condomínio");
check(await falha(() => como(EQ, `SELECT public.excluir_condominio($1, 'Aurora')`, [C]), "nome exato"), "exclusão exige o nome exato");
await como(EQ, `SELECT public.excluir_condominio($1, ' edifício aurora ')`, [C]);
check(await conta(`SELECT count(*)::int n FROM public.condominios WHERE id = $1`, [C]) === 0, "equipe exclui condomínio");
check(await conta(`SELECT count(*)::int n FROM public.sensores WHERE condominio_id = $1`, [C]) === 0, "exclusão leva sensores junto");

await db.close();
console.log(`gestao: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
