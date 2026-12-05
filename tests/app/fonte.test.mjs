// Testa montarDados(): linhas como o Supabase devolve → formato das telas.
// Uso: npm run test:fonte
import { montarDados } from "../../src/app/fonte.js";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));

const agora = new Date(2026, 10, 11, 18, 30); // 11/nov 18:30, horário local
const local = (d, h, min = 0) => new Date(2026, 10, d, h, min).toISOString();
const dia = (d) => `2026-11-${String(d).padStart(2, "0")}`;

const condominio = { id: "c1", nome: "Residencial Teste", endereco: "Rua A", fechamento_dia: 5, fuso: "America/Sao_Paulo", conta_valor: "3000.00", area_comum_pct: "10.00",
  regras: { fluxo_continuo_horas: 4, acima_padrao_pct: 60, sem_sinal_horas: 2, perda_pct: 7, canais: { email: false }, silencio_noturno: true } };
const unidades = [
  { id: "u101", codigo: "101", andar: 1, moradores: 2 },
  { id: "u102", codigo: "102", andar: 1, moradores: 3 },
  { id: "u201", codigo: "201", andar: 2, moradores: 1 },
];
const sensores = [
  { id: "s101", tipo: "unidade", unidade_id: "u101", serial: "HM-101", litros_por_pulso: "1", ultimo_contato: local(11, 18, 29), ultimo_rssi: -60, bateria: 80, firmware: "1.0.0", criado_em: local(1, 0) },
  { id: "s201", tipo: "unidade", unidade_id: "u201", serial: "HM-201", litros_por_pulso: "1", ultimo_contato: local(11, 18, 20), ultimo_rssi: -90, bateria: null, firmware: null, criado_em: local(1, 0) },
  { id: "sG", tipo: "geral", unidade_id: null, serial: "HM-G", litros_por_pulso: "10", ultimo_contato: local(11, 12, 0), ultimo_rssi: -55, bateria: null, criado_em: local(1, 0) },
];
const horas = [
  { sensor_id: "s101", hora: local(10, 23), litros: "50" },      // ontem: ignora
  { sensor_id: "s101", hora: local(11, 1), litros: "10" },
  { sensor_id: "s101", hora: local(11, 2), litros: "12.4" },
  { sensor_id: "s101", hora: local(11, 18), litros: "5" },
  { sensor_id: "s201", hora: local(11, 7), litros: "20" },
  { sensor_id: "sG", hora: local(11, 7), litros: "60" },
];
const dias = [
  { sensor_id: "s101", dia: dia(11), litros: "27.4" },
  { sensor_id: "s101", dia: dia(1), litros: "200" },
  { sensor_id: "s201", dia: dia(11), litros: "20" },
  { sensor_id: "s101", dia: "2026-08-15", litros: "1000" },        // histórico (agosto)
  { sensor_id: "sG", dia: dia(11), litros: "60" },
];
const alertas = [
  { id: "a1", tipo: "vazamento", gravidade: "critico", status: "aberto", unidade_id: "u101", titulo: "Fluxo contínuo há 4 horas", detalhe: "…", impacto: "…", criado_em: local(11, 7), resolvido_em: null },
  { id: "a2", tipo: "offline", gravidade: "aviso", status: "aberto", unidade_id: null, titulo: "Sensor sem sinal", detalhe: "…", impacto: null, criado_em: local(11, 15), resolvido_em: null },
  { id: "a3", tipo: "acima", gravidade: "aviso", status: "resolvido", unidade_id: "u201", titulo: "Acima", detalhe: "…", impacto: null, criado_em: local(5, 10), resolvido_em: local(6, 10) },
];
const membros = [{ nome: "Ana", email: "ana@ex.com", papel: "morador", unidade_id: "u101" }, { nome: null, email: "s@ex.com", papel: "sindico", unidade_id: null }];

// ---- visão do síndico ----
const D = montarDados({ agora, condominio, unidades, sensores, horas, dias, alertas, resumo: { unidades: 99 }, membros });
const u101 = D.unidades.find((u) => u.id === "101");
const u102 = D.unidades.find((u) => u.id === "102");
check(D.unidades.length === 3 && u101.uuid === "u101", "unidades mapeadas pelo código");
check(u101.horas.length === 19, `horas de hoje até 18h (19 posições), veio ${u101.horas.length}`);
check(u101.horas[1] === 10 && u101.horas[2] === 12 && u101.horas[18] === 5 && u101.hoje === 27, `horas da 101 erradas: ${u101.horas.join(",")} = ${u101.hoje}`);
check(u101.dias.length === 30 && u101.dias[29].litros === 27 && u101.mes === 227, `dias/mês da 101 errados: mes ${u101.mes}`);
check(u101.status === "vazamento", "alerta aberto de vazamento deve marcar a unidade");
check(u102.hoje === 0 && u102.mes === 0 && u102.status === "ok", "unidade sem sensor: zeros e status ok");
check(D.unidades.find((u) => u.id === "201").status === "ok", "alerta resolvido não marca a unidade");
check(D.totalHoje === 47 && D.horasPredio[7] === 20, `soma do prédio errada: ${D.totalHoje}`);
check(D.geral.existe === true && D.geral.hoje === 60, `medidor geral errado: ${JSON.stringify(D.geral)}`);
check(D.sensores[0].id === "HM-G" && D.sensores[0].nome === "Medidor geral", "medidor geral vem primeiro");
check(D.sensores.find((x) => x.id === "HM-G").status === "offline", "geral sem contato há 6 h (regra 2 h) deve estar sem sinal");
check(D.sensores.find((x) => x.id === "HM-201").status === "fraco", "RSSI -90 deve ser sinal fraco");
check(D.sensores.find((x) => x.id === "HM-101").status === "online", "101 deve estar online");
check(D.sensores.find((x) => x.id === "HM-G").pulsosHoje === 6, "pulsos do geral = litros / 10");
check(D.alertas.find((a) => a.id === "a1").unidade === "101" && D.alertas.find((a) => a.id === "a2").unidade === null, "unidade dos alertas pelo código");
check(D.alertas[0].criado instanceof Date, "datas dos alertas viram Date");
check(D.historico.length === 6 && D.historico[5].mes === "nov" && D.historico[2].mes === "ago" && D.historico[2].m3 === 1, `histórico mensal errado: ${JSON.stringify(D.historico.map((h) => [h.mes, h.m3]))}`);
check(D.conta.valor === 3000 && D.conta.areaComumPct === 10, "conta do condomínio");
check(D.regras.fluxoContinuoHoras === 4 && D.regras.acimaPadraoPct === 60 && D.regras.canais.email === false && D.regras.horarioSilencio === true, "regras traduzidas");
check(D.resumo.unidades === 3 && D.resumo.litros === D.totalMes, "síndico: resumo vem dos próprios totais (rateio fecha exato)");
check(D.membros.length === 2 && D.membros[0].unidade === "101", "membros com o código da unidade");
check(D.predio.nome === "Residencial Teste" && D.predio.fechamentoDia === 5, "dados do prédio");

// ---- visão do morador (RLS: só a própria unidade e o próprio sensor) ----
const M = montarDados({ agora, condominio, unidades: [unidades[0]], sensores: [sensores[0]], horas: horas.filter((h) => h.sensor_id === "s101"), dias: dias.filter((d) => d.sensor_id === "s101"), alertas: [alertas[0]],
  resumo: { unidades: 12, moradores: 30, litros: 150000, litros_por_morador: 5000, menor_por_morador: 2100 }, minhaUnidadeId: "u101" });
check(M.MINHA_UNIDADE === "101", "morador: unidade dele");
check(M.resumo.unidades === 12 && M.resumo.litros === 150000 && M.resumo.menorPorMorador === 2100, "morador: números do prédio vêm do resumo agregado");
check(M.geral.existe === false, "morador não vê o medidor geral");

// ---- prédio vazio (recém-cadastrado, sem leituras) ----
const V = montarDados({ agora, condominio: { ...condominio, regras: {} }, unidades, sensores: [], horas: [], dias: [], alertas: [], resumo: null });
check(V.totalHoje === 0 && V.totalMes === 0 && V.sensores.length === 0, "prédio sem sensores não quebra");
check(V.regras.fluxoContinuoHoras === 3 && V.regras.semSinalHoras === 2, "regras vazias usam o padrão");
check(Number.isFinite(V.resumo.menorPorMorador), "resumo sem consumo continua numérico");

console.log(`fonte: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
