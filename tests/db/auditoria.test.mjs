// Reteste da auditoria (rodada 1): HM03, HM05, HM06, HM07, HM13 e HM14 no Postgres embutido (PGlite),
// com todas as migrações reais e dados fictícios.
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

const q = async (s, p) => (await db.query(s, p)).rows;
const como = async (uid, sql, p = []) => {
  await db.exec(`SET request.jwt.claim.sub = '${uid}'; SET ROLE authenticated`);
  try { return (await db.query(sql, p)).rows; } finally { await db.exec(`RESET ROLE; RESET request.jwt.claim.sub`); }
};
const erro = async (f) => { try { await f(); return null; } catch (e) { return String(e.message); } };
const id = (n) => `00000000-0000-0000-0000-0000000000${n}`;
const EQ = id("e1"), SA = id("a1"), SA2 = id("a2"), SB = id("b1"), MOR = id("c1");
await db.query(`INSERT INTO auth.users VALUES ($1,'eq@hm.test',now()),($2,'sa@a.test',now()),($3,'sa2@a.test',now()),($4,'sb@b.test',now()),($5,'m@a.test',now())`, [EQ, SA, SA2, SB, MOR]);
await db.query(`INSERT INTO public.equipe (user_id) VALUES ($1)`, [EQ]);
const [A] = await q(`INSERT INTO public.condominios (nome) VALUES ('Cond A') RETURNING id`);
const [B] = await q(`INSERT INTO public.condominios (nome) VALUES ('Cond B') RETURNING id`);
const mk = async (c, cod) => (await q(`INSERT INTO public.unidades (condominio_id, codigo) VALUES ($1,$2) RETURNING id`, [c, cod]))[0].id;
const uA1 = await mk(A.id, "A1"), uB1 = await mk(B.id, "B1"), uB2 = await mk(B.id, "B2");
await q(`INSERT INTO public.membros (user_id, condominio_id, papel) VALUES ($1,$2,'sindico'),($3,$2,'sindico'),($4,$5,'sindico')`, [SA, A.id, SA2, SB, B.id]);
await q(`INSERT INTO public.membros (user_id, condominio_id, papel, unidade_id) VALUES ($1,$2,'morador',$3)`, [MOR, A.id, uA1]);

const lote = (pulsos, min = 10) => JSON.stringify([{ inicio: new Date(Date.now() - min * 60e3).toISOString(), segundos: 60, pulsos }]);
async function parear(cond, un, sind, mac) {
  const [c] = await como(sind, `SELECT public.gerar_codigo_pareamento($1,$2) AS r`, [cond, un]);
  return (await q(`SELECT public.parear_dispositivo_chave($1,$2) AS r`, [c.r.codigo, mac]))[0].r;
}
const env = async (serial, chave, l) => (await q(`SELECT public.registrar_pulsos($1,$2,$3::jsonb) AS r`, [serial, chave, l]))[0].r;
const litrosVistos = async (uid) => Number((await como(uid, `SELECT coalesce(sum(litros),0)::float AS l FROM public.consumo_hora`))[0].l);

// ---- HM07: placa não leva o histórico para outro lugar ----
const p1 = await parear(A.id, uA1, SA, "AABBCCDDEE01");
check(p1.ok, "pareamento normal funciona");
await env("HM-AABBCCDDEE01", p1.chave, lote(50));
let r = await parear(B.id, uB1, SB, "AABBCCDDEE01");
check(r.ok === false && /outro lugar/.test(r.erro), `placa com sensor ativo não vai para unidade livre de outro condomínio (${JSON.stringify(r)})`);
check(await litrosVistos(SB) === 0 && await litrosVistos(SA) === 50, "B não vê o consumo de A e A mantém o histórico");
const p2 = await parear(B.id, uB2, SB, "AABBCCDDEE02");
r = await parear(B.id, uB2, SB, "AABBCCDDEE01");
check(r.ok === false, "placa com sensor ativo não vai para unidade ocupada (sem erro de banco)");
const pTroca = await parear(A.id, uA1, SA, "AABBCCDDEE05");
check(pTroca.ok && (await q(`SELECT count(*)::int n FROM public.leituras l JOIN public.sensores s ON s.id=l.sensor_id WHERE s.unidade_id=$1`, [uA1]))[0].n === 1, "troca de placa na mesma unidade preserva o histórico");
// HM06: desativa o sensor de A1
const [sA1] = await q(`SELECT id FROM public.sensores WHERE unidade_id=$1`, [uA1]);
const rem = (await como(SA, `SELECT public.remover_sensor($1) AS r`, [sA1.id]))[0].r;
check(rem.desativado === true, "sensor com histórico é desativado e não apagado");
check((await q(`SELECT count(*)::int n FROM public.leituras WHERE sensor_id=$1`, [sA1.id]))[0].n === 1, "leituras continuam depois de desativar");
check((await q(`SELECT count(*)::int n FROM public.sensor_chaves WHERE sensor_id=$1`, [sA1.id]))[0].n === 0, "chave do sensor desativado foi apagada");
r = await env("HM-AABBCCDDEE05", pTroca.chave, lote(5, 20));
check(r.ok === false && /inválidos/.test(r.erro), `placa desativada não grava (${JSON.stringify(r)})`);
r = (await q(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE05', $1::jsonb) AS r`, [lote(5, 21)]))[0].r;
check(r.ok === false && /desativado/.test(r.erro), "o caminho legado por serial também recusa sensor desativado");
await q(`INSERT INTO public.sensor_config (sensor_id, versao, wifi_ssid, wifi_senha) VALUES ($1, 1, 'rede', 'segredo123') ON CONFLICT (sensor_id) DO UPDATE SET versao = 1, wifi_senha = 'segredo123'`, [sA1.id]);
await como(SA, `SELECT public.remover_sensor($1)`, [sA1.id]);
check((await q(`SELECT wifi_senha FROM public.sensor_config WHERE sensor_id=$1`, [sA1.id]))[0].wifi_senha === null, "desativar apaga a senha de Wi-Fi pendente");
await q(`INSERT INTO public.alertas (condominio_id, unidade_id, sensor_id, tipo, gravidade, titulo, detalhe) VALUES ($1, $2, $3, 'offline', 'aviso', 't', 'd')`, [A.id, uA1, sA1.id]);
await como(SA, `SELECT public.remover_sensor($1)`, [sA1.id]);
check((await q(`SELECT count(*)::int n FROM public.alertas WHERE sensor_id=$1 AND status <> 'resolvido'`, [sA1.id]))[0].n === 0, "desativar fecha os alertas abertos do sensor");
r = (await q(`SELECT public.registrar_pulsos_iot('HM-AABBCCDDEE05', $1::jsonb) AS r`, [lote(5, 23)]))[0].r;
check(r.ok === false && !("config" in r), "sensor desativado não devolve config de Wi-Fi pelo caminho legado");
r = await env("HM-AABBCCDDEE02", p2.chave, lote(7, 22));
check(r.ok === true && r.novas === 1, "outra placa válida continua operando");
check(await litrosVistos(SA) === 50, "histórico do sensor desativado continua visível ao síndico de A");
const nOff = (await q(`SELECT count(*)::int n FROM public.avaliar_alertas(now() + interval '30 days') x JOIN public.alertas a ON a.id = x.x WHERE a.sensor_id = $1`, [sA1.id]))[0].n;
check(nOff === 0, "sensor desativado não gera alerta de sem sinal");
// HM07: reaproveitar a placa do sensor desativado em outra unidade
r = await parear(B.id, uB1, SB, "AABBCCDDEE05");
check(r.ok === true, `placa de sensor desativado pode ir para outra unidade (${JSON.stringify(r)})`);
check(await litrosVistos(SA) === 50 && await litrosVistos(SB) === 7, "A mantém o histórico e B só vê o que mediu depois");
check((await q(`SELECT serial FROM public.sensores WHERE id=$1`, [sA1.id]))[0].serial.includes("_old_"), "sensor antigo foi arquivado com outro nome");
const pNova = await parear(A.id, uA1, SA, "AABBCCDDEE06");
check(pNova.ok && (await q(`SELECT ativo FROM public.sensores WHERE id=$1`, [sA1.id]))[0].ativo === true, "nova placa reativa o sensor da unidade");
check(/histórico/.test(String(await erro(() => como(SA, `SELECT public.excluir_unidade($1)`, [uA1])))), "unidade com histórico não é excluída");
const uVazia = await mk(A.id, "A9");
check(await erro(() => como(SA, `SELECT public.excluir_unidade($1)`, [uVazia])) === null, "unidade sem histórico é excluída");

// ---- HM13: rejeitadas guardadas, lote não trava ----
const T0 = Math.floor(Date.now() / 60e3) * 60e3;   // minutos alinhados, como o firmware envia
const t = (m) => new Date(T0 - m * 60e3).toISOString();
const ruim = JSON.stringify([
  { inicio: t(30), segundos: 60, pulsos: 100001 }, { inicio: t(31), segundos: 60, pulsos: -3 }, { inicio: t(32), segundos: 0, pulsos: 4 },
  { inicio: new Date(Date.now() - 9 * 864e5).toISOString(), segundos: 60, pulsos: 4 },
  { inicio: t(33), segundos: 60, pulsos: "abc" }, { inicio: t(34), segundos: 60, pulsos: 1.5 }, { inicio: "lixo", pulsos: 2 },
  { inicio: t(35), segundos: 60, pulsos: 3 }, { inicio: t(36), segundos: 60, pulsos: 0 },
]);
r = await env("HM-AABBCCDDEE06", pNova.chave, ruim);
check(r.ok === true && r.novas === 2 && r.rejeitadas === 7, `lote misto: 2 boas e 7 rejeitadas (${JSON.stringify(r)})`);
const rej = await como(SA, `SELECT motivo FROM public.leituras_rejeitadas ORDER BY id`);
check(rej.length === 7 && rej.some((x) => /7 dias/.test(x.motivo)) && rej.some((x) => /inteiro/.test(x.motivo)), `rejeitadas guardadas com motivo (${JSON.stringify(rej.map((x) => x.motivo))})`);
check((await como(SB, `SELECT * FROM public.leituras_rejeitadas`)).length === 0, "síndico de outro condomínio não vê as rejeitadas");
check((await q(`SELECT count(*)::int n FROM public.leituras WHERE sensor_id=$1 AND pulsos=0`, [sA1.id]))[0].n === 1, "consumo zero válido continua registrado");

// ---- HM12: conflito e sobreposição ficam visíveis, reenvio idêntico continua inofensivo ----
const base = Date.now() - 50 * 60e3;
const um1 = (ms, pulsos, seg = 60) => JSON.stringify([{ inicio: new Date(ms).toISOString(), segundos: seg, pulsos }]);
await env("HM-AABBCCDDEE06", pNova.chave, um1(base, 5));
r = await env("HM-AABBCCDDEE06", pNova.chave, um1(base, 5));
check(r.novas === 0 && r.rejeitadas === 0, "reenvio idêntico: 0 novas e nada rejeitado");
r = await env("HM-AABBCCDDEE06", pNova.chave, um1(base, 9));
check(r.novas === 0 && r.rejeitadas === 1, "mesmo início com valor diferente é rejeitado e guardado");
r = await env("HM-AABBCCDDEE06", pNova.chave, um1(base + 30e3, 5));
check(r.novas === 0 && r.rejeitadas === 1, "janela sobreposta é rejeitada e guardada");
r = await env("HM-AABBCCDDEE06", pNova.chave, um1(base + 60e3, 5));
check(r.novas === 1, "minuto seguinte (sem sobrepor) entra normalmente");
check((await q(`SELECT count(*)::int n FROM public.leituras_rejeitadas WHERE motivo IN ('mesmo início com valor diferente','janela sobreposta a outra leitura')`))[0].n === 2, "os dois motivos ficam registrados");
const b2 = Date.now() - 80 * 60e3;
const dois = (a, b) => JSON.stringify([{ inicio: new Date(a[0]).toISOString(), segundos: 60, pulsos: a[1] }, { inicio: new Date(b[0]).toISOString(), segundos: b[2] ?? 60, pulsos: b[1] }]);
r = await env("HM-AABBCCDDEE06", pNova.chave, dois([b2, 5], [b2 + 30e3, 5]));
check(r.novas === 1 && r.rejeitadas === 1, `janela sobreposta no mesmo envio: 1 entra e 1 rejeitada (${JSON.stringify(r)})`);
r = await env("HM-AABBCCDDEE06", pNova.chave, dois([b2 - 120e3, 5], [b2 - 120e3, 9]));
check(r.novas === 1 && r.rejeitadas === 1, `mesmo início com valores diferentes no mesmo envio: 1 entra e 1 rejeitada (${JSON.stringify(r)})`);
r = await env("HM-AABBCCDDEE06", pNova.chave, dois([b2 - 240e3, 5], [b2 - 240e3, 5]));
check(r.novas === 1 && r.rejeitadas === 0, `repetida idêntica no mesmo envio conta uma vez (${JSON.stringify(r)})`);
const inundacao = JSON.stringify(Array.from({ length: 60 }, (_, k) => ({ inicio: new Date(Date.now() - (200 + k) * 60e3).toISOString(), segundos: 60, pulsos: -1 })));
const antesRej = (await q(`SELECT count(*)::int n FROM public.leituras_rejeitadas`))[0].n;
r = await env("HM-AABBCCDDEE06", pNova.chave, inundacao);
check(r.rejeitadas === 60 && (await q(`SELECT count(*)::int n FROM public.leituras_rejeitadas`))[0].n - antesRej === 20, "guarda no máximo 20 rejeitadas por envio e conta todas");

// ---- HM14: ciclo fechado gravado e leitura tardia registrada (datas fixas, sem depender do dia de hoje) ----
await q(`UPDATE public.condominios SET fechamento_dia = 5 WHERE id = $1`, [A.id]);
await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, '2027-02-10 13:00+00', 40, 40), ($1, '2027-03-20 13:00+00', 99, 99)`, [sA1.id]);
const agoraFixo = "2027-03-10 12:00:00-03";
const [{ n: fechou }] = await q(`SELECT privado.fechar_ciclos($1::timestamptz) AS n`, [agoraFixo]);
const ciclo = (await como(SA, `SELECT litros::float AS l, por_unidade, inicio::text AS ini, fim::text AS fim FROM public.ciclos_fechados WHERE condominio_id = $1`, [A.id]))[0];
check(fechou === 1 && ciclo && ciclo.l === 40 && ciclo.por_unidade.A1 === 40 && ciclo.ini === "2027-02-06" && ciclo.fim === "2027-03-05", `ciclo 06/02 a 05/03 gravado com 40 L na A1 (${JSON.stringify(ciclo)})`);
check((await q(`SELECT privado.fechar_ciclos($1::timestamptz) AS n`, [agoraFixo]))[0].n === 0, "fechar de novo não duplica");
await q(`UPDATE public.condominios SET fechamento_dia = 20 WHERE id = $1`, [A.id]);
check((await q(`SELECT privado.fechar_ciclos('2027-03-25 12:00:00-03'::timestamptz) AS n`))[0].n === 0, "mudar o dia de fechamento não cria ciclo sobreposto");
check((await q(`SELECT count(*)::int n FROM public.ciclos_fechados WHERE condominio_id = $1`, [B.id]))[0].n === 0, "condomínio sem consumo não ganha ciclo de zero");
// leitura tardia dentro de um ciclo já fechado (ciclo inserido direto para cair na janela de 7 dias do relógio real)
await q(`INSERT INTO public.ciclos_fechados (condominio_id, inicio, fim, litros, por_unidade) VALUES ($1, current_date - 30, current_date - 2, 0, '{}')`, [A.id]);
r = await env("HM-AABBCCDDEE06", pNova.chave, JSON.stringify([{ inicio: t(3 * 24 * 60 + 5), segundos: 60, pulsos: 9 }]));
const aj = await como(SA, `SELECT litros::float AS l FROM public.ajustes_ciclo WHERE condominio_id=$1`, [A.id]);
check(r.novas === 1 && aj.length === 1 && aj[0].l === 9, `leitura tardia de ciclo fechado vira ajuste visível (${JSON.stringify(r)} ${JSON.stringify(aj)})`);
check((await como(SB, `SELECT * FROM public.ciclos_fechados`)).every((c) => c.condominio_id === B.id) && (await como(MOR, `SELECT * FROM public.ciclos_fechados`)).length === 0, "ciclo fechado só para síndico do próprio condomínio");
const rodou = await erro(() => q(`SELECT public.rodar_ciclo_alertas()`));
check(rodou === null, `rodar_ciclo_alertas não cai por causa dos ciclos (${rodou})`);

// ---- HM03: mandato ----
check((await como(SA2, `SELECT * FROM public.unidades`)).length > 0, "síndico sem prazo vê o condomínio");
await q(`UPDATE public.membros SET valido_ate = now() - interval '1 minute' WHERE user_id=$1`, [SA2]);
check((await como(SA2, `SELECT * FROM public.unidades`)).length === 0 && (await como(SA2, `SELECT * FROM public.sensores`)).length === 0, "mandato vencido perde a leitura do condomínio");
check(await erro(() => como(SA2, `SELECT public.criar_convite($1,'x@y.com','sindico',NULL)`, [A.id])) !== null, "mandato vencido não convida");
check(await erro(() => como(SA2, `SELECT public.alterar_wifi($1,'rede','12345678')`, [sA1.id])) !== null, "mandato vencido não administra");
check((await como(SA2, `SELECT * FROM public.unidades`)).length === 0, "nova sessão continua sem acesso");
const cv = (await como(SA, `SELECT public.criar_convite($1,'novo@a.test','sindico',NULL) AS r`, [A.id]))[0].r;
const [cvl] = await q(`SELECT valido_ate FROM public.convites WHERE email='novo@a.test'`);
check(cvl.valido_ate && new Date(cvl.valido_ate) > new Date(Date.now() + 700 * 864e5), "convite de síndico por síndico vem com mandato de 2 anos");
const NOVO = id("f1"); await q(`INSERT INTO auth.users VALUES ($1,'novo@a.test',now())`, [NOVO]);
await q(`SELECT public.aceitar_convite($1,$2,'Novo')`, [cv.token, NOVO]);
check((await q(`SELECT valido_ate FROM public.membros WHERE user_id=$1`, [NOVO]))[0].valido_ate !== null, "mandato do convite é gravado no membro");
check(await erro(() => como(SA, `SELECT public.definir_mandato($1,$2,NULL)`, [A.id, NOVO])) !== null, "síndico comum não tira o prazo");
check(await erro(() => como(SA, `SELECT public.definir_mandato($1,$2,now() + interval '1 year')`, [A.id, SA])) !== null, "síndico não mexe no próprio mandato");
await como(SA, `SELECT public.definir_mandato($1,$2,now() - interval '1 day')`, [A.id, NOVO]);
check((await como(NOVO, `SELECT * FROM public.unidades`)).length === 0, "síndico encerra o mandato de outro");
await como(EQ, `SELECT public.definir_mandato($1,$2,NULL)`, [A.id, NOVO]);
check((await como(NOVO, `SELECT * FROM public.unidades`)).length > 0, "equipe devolve o mandato sem prazo");
check((await como(MOR, `SELECT * FROM public.unidades`)).length === 1, "morador não é afetado");
const msg = async (f) => String(await erro(f));
check(/2 anos/.test(await msg(() => como(SA, `SELECT public.definir_mandato($1,$2,'9999-12-31')`, [A.id, NOVO]))), "síndico comum não passa de 2 anos");
// convite criado por síndico que depois perde o mandato não vale
check(await erro(() => como(SA2, `SELECT public.criar_convite($1,'aliado@a.test','sindico',NULL) AS r`, [A.id])) !== null, "(preparação) síndico vencido não cria convite");
await q(`UPDATE public.membros SET valido_ate = now() + interval '1 day' WHERE user_id=$1`, [SA2]);
const cv3 = (await como(SA2, `SELECT public.criar_convite($1,'aliado@a.test','sindico',NULL) AS r`, [A.id]))[0].r;
await q(`UPDATE public.membros SET valido_ate = now() - interval '1 minute' WHERE user_id=$1`, [SA2]);
const ALIADO = id("f2"); await q(`INSERT INTO auth.users VALUES ($1,'aliado@a.test',now())`, [ALIADO]);
r = (await q(`SELECT public.aceitar_convite($1,$2,'Aliado') AS r`, [cv3.token, ALIADO]))[0].r;
check(r.ok === false && /já não é síndico/.test(r.erro), `convite de quem perdeu o mandato é recusado (${JSON.stringify(r)})`);
// síndico vencido volta por convite de síndico vigente e o prazo conta da aceitação
const cv4 = (await como(SA, `SELECT public.criar_convite($1,'sa2@a.test','sindico',NULL) AS r`, [A.id]))[0].r;
await q(`SELECT public.aceitar_convite($1,$2,'Sa2')`, [cv4.token, SA2]);
const [renov] = await q(`SELECT valido_ate FROM public.membros WHERE user_id=$1`, [SA2]);
check(renov.valido_ate && new Date(renov.valido_ate) > new Date(Date.now() + 700 * 864e5) && (await como(SA2, `SELECT * FROM public.unidades`)).length > 0, "síndico vencido é renovado por convite");
// funções para as APIs
const pa = async (u, c, m) => (await q(`SELECT public.pode_administrar($1,$2,$3) AS r`, [u, c, m]))[0].r;
await q(`UPDATE public.membros SET valido_ate = now() - interval '1 minute' WHERE user_id=$1`, [SA2]);
check(await pa(SA, A.id, "sindico") === true && await pa(SA2, A.id, "sindico") === false && await pa(SA, B.id, "sindico") === false, "pode_administrar: síndico vigente sim, vencido e de outro condomínio não");
check(await pa(MOR, A.id, "qualquer") === false && await pa(SA, A.id, "equipe") === false && await pa(EQ, A.id, "equipe") === true && await pa(EQ, A.id, "sindico") === false, "pode_administrar: morador não e os modos separam equipe de síndico");
check(await erro(() => como(SA, `SELECT public.pode_administrar($1,$2,'sindico')`, [SA, A.id])) !== null, "usuário logado não chama pode_administrar");

// ---- HM05: equipe só com chamado ----
check((await como(EQ, `SELECT * FROM public.condominios`)).length === 2, "padrão: equipe continua vendo tudo (acesso_total)");
await q(`UPDATE public.equipe SET acesso_total = false WHERE user_id=$1`, [EQ]);
check(/chamado/.test(await msg(() => como(EQ, `SELECT public.excluir_condominio($1,'Cond B')`, [B.id]))), "sem chamado a equipe não exclui condomínio");
check((await como(EQ, `SELECT * FROM public.condominios`)).length === 0 && (await como(EQ, `SELECT * FROM public.consumo_hora`)).length === 0, "sem chamado a equipe não vê condomínio nem consumo");
check((await como(EQ, `SELECT * FROM public.condominios_da_equipe()`)).length === 2, "a lista da equipe (só contagens) continua");
check(await erro(() => como(EQ, `SELECT public.abrir_acesso_suporte($1,'x',2)`, [A.id])) !== null, "chamado exige motivo");
check(await erro(() => como(SA, `SELECT public.abrir_acesso_suporte($1,'tentando abrir',2)`, [A.id])) !== null, "síndico não abre chamado de equipe");
const ch = (await como(EQ, `SELECT public.abrir_acesso_suporte($1,'Troca de placa do 101',2) AS r`, [A.id]))[0].r;
check((await como(EQ, `SELECT * FROM public.condominios`)).length === 1 && (await como(EQ, `SELECT * FROM public.unidades`)).every((u) => u.condominio_id === A.id), "com chamado vê só o condomínio do chamado");
check(await pa(EQ, A.id, "equipe") === true && await pa(EQ, B.id, "equipe") === false, "pode_administrar segue o chamado aberto");
const trilha = await como(SA, `SELECT motivo FROM public.acessos_suporte`);
check(trilha.length === 1 && trilha[0].motivo.includes("placa") && (await como(SB, `SELECT * FROM public.acessos_suporte`)).length === 0, "síndico vê a trilha do próprio condomínio e só dele");
await como(EQ, `SELECT public.encerrar_acesso_suporte($1)`, [ch]);
check((await como(EQ, `SELECT * FROM public.condominios`)).length === 0, "chamado encerrado fecha o acesso");
const ch2 = (await como(EQ, `SELECT public.abrir_acesso_suporte($1,'Chamado vencido',1) AS r`, [A.id]))[0].r;
await q(`UPDATE public.acessos_suporte SET expira_em = now() - interval '1 minute' WHERE id=$1`, [ch2]);
check((await como(EQ, `SELECT * FROM public.condominios`)).length === 0, "chamado vencido fecha o acesso");

// ---- HM15: perda não dispara com sensor de unidade sem sinal ----
await q(`UPDATE public.equipe SET acesso_total = true WHERE user_id=$1`, [EQ]);
const [gB] = await q(`INSERT INTO public.sensores (condominio_id, tipo, serial, litros_por_pulso) VALUES ($1,'geral','HM-GERAL-B',10) RETURNING id`, [B.id]);
const [{ ini }] = await q(`SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS ini`);
const agoraAl = new Date(new Date(ini).getTime() + 7 * 3600e3).toISOString();
await q(`INSERT INTO public.consumo_hora (sensor_id, hora, litros, pulsos) VALUES ($1, $2, 1000, 100)`, [gB.id, new Date(new Date(ini).getTime() + 3600e3).toISOString()]);
await q(`UPDATE public.sensores SET ultimo_contato = $2::timestamptz - interval '5 hours' WHERE condominio_id = $1 AND tipo = 'unidade'`, [B.id, agoraAl]);
await q(`UPDATE public.sensores SET ultimo_contato = $2::timestamptz WHERE id = $1`, [gB.id, agoraAl]);
await q(`SELECT public.avaliar_alertas($1::timestamptz)`, [agoraAl]);
check((await q(`SELECT count(*)::int n FROM public.alertas WHERE condominio_id=$1 AND tipo='perda'`, [B.id]))[0].n === 0, "com sensor de unidade sem sinal não abre alerta de perda");
await q(`UPDATE public.sensores SET ultimo_contato = $2::timestamptz WHERE condominio_id = $1`, [B.id, agoraAl]);
await q(`SELECT public.avaliar_alertas($1::timestamptz)`, [agoraAl]);
check((await q(`SELECT count(*)::int n FROM public.alertas WHERE condominio_id=$1 AND tipo='perda'`, [B.id]))[0].n === 1, "com todos online o alerta de perda abre");

await db.close();
console.log(`auditoria: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
