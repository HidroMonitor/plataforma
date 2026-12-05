// Busca os dados reais no Supabase e monta no MESMO formato da demonstração
// (data.js), para as telas não precisarem saber de onde vêm.
//
//   buscarReal()   → consulta o banco (respeitando a RLS do usuário logado)
//   montarDados()  → função pura: linhas do banco → formato das telas (testável)
import { supa } from "./supabase.js";

export class SemAcesso extends Error {}

const DIA_MS = 86400e3;
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const chaveDia = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const meiaNoite = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const num = (v) => (v == null ? 0 : Number(v));

// O PostgREST devolve no máximo 1000 linhas por pedido: busca em páginas.
async function todas(montarConsulta) {
  const linhas = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await montarConsulta().range(de, de + 999);
    if (error) throw new Error(error.message);
    linhas.push(...data);
    if (data.length < 1000) return linhas;
  }
}
const unica = async (consulta) => { const { data, error } = await consulta; if (error) throw new Error(error.message); return data; };

/** Lê tudo o que o painel precisa para o usuário logado. */
export async function buscarReal() {
  const s = supa();
  const { data: { user } } = await s.auth.getUser();
  if (!user) throw new SemAcesso("Sessão expirada. Entre de novo.");

  const membros = await unica(s.from("membros").select("condominio_id, papel, unidade_id").eq("user_id", user.id));
  const equipe = await unica(s.from("equipe").select("user_id").eq("user_id", user.id).maybeSingle());
  let vinculo = membros.find((m) => m.papel === "sindico") || membros[0];
  if (!vinculo && equipe) {
    const [c] = await unica(s.from("condominios").select("id").order("criado_em").limit(1));
    if (c) vinculo = { condominio_id: c.id, papel: "sindico", unidade_id: null };
  }
  if (!vinculo) {
    const e = new SemAcesso("Sua conta ainda não está ligada a nenhum condomínio. Peça um convite ao síndico.");
    e.equipe = Boolean(equipe);
    throw e;
  }
  const condId = vinculo.condominio_id;

  const agora = new Date();
  const inicioDias = new Date(meiaNoite(agora).getTime() - 185 * DIA_MS);
  const condominio = await unica(s.from("condominios").select("*").eq("id", condId).single());
  const unidades = await unica(s.from("unidades").select("*").eq("condominio_id", condId).order("codigo"));
  const sensores = await unica(s.from("sensores").select("*").eq("condominio_id", condId));
  const ids = sensores.map((x) => x.id);
  const [horas, dias, alertas, resumo, equipeMembros] = await Promise.all([
    ids.length ? todas(() => s.from("consumo_hora").select("sensor_id, hora, litros").in("sensor_id", ids).gte("hora", meiaNoite(agora).toISOString())) : [],
    ids.length ? todas(() => s.from("vw_consumo_dia").select("sensor_id, dia, litros").in("sensor_id", ids).gte("dia", chaveDia(inicioDias))) : [],
    unica(s.from("alertas").select("*").eq("condominio_id", condId)
      .or(`status.neq.resolvido,criado_em.gte.${new Date(agora.getTime() - 30 * DIA_MS).toISOString()}`)
      .order("criado_em", { ascending: false })),
    unica(s.rpc("resumo_predio", { p_condominio: condId })),
    vinculo.papel === "sindico" ? unica(s.from("membros").select("nome, email, papel, unidade_id").eq("condominio_id", condId)) : [],
  ]);

  return {
    perfil: vinculo.papel,
    condominioId: condId,
    equipe: Boolean(equipe),
    dados: montarDados({ agora, condominio, unidades, sensores, horas, dias, alertas, resumo, membros: equipeMembros, minhaUnidadeId: vinculo.unidade_id }),
  };
}

/** Linhas do banco → formato de data.js. Pura: não acessa rede nem relógio (recebe `agora`). */
export function montarDados({ agora, condominio, unidades, sensores, horas, dias, alertas, resumo, membros = [], minhaUnidadeId = null }) {
  const H = agora.getHours();
  const hoje0 = meiaNoite(agora);
  const codigoDe = new Map(unidades.map((u) => [u.id, u.codigo]));
  const regras = condominio.regras || {};
  const semSinalH = num(regras.sem_sinal_horas) || 2;

  // consumo por sensor
  const horasPor = new Map();
  for (const r of horas) {
    const d = new Date(r.hora);
    if (d < hoje0) continue;
    const arr = horasPor.get(r.sensor_id) || Array(H + 1).fill(0);
    const h = d.getHours();
    if (h <= H) arr[h] += num(r.litros);
    horasPor.set(r.sensor_id, arr);
  }
  const diasPor = new Map(); // sensor → Map(diaISO → litros)
  for (const r of dias) {
    const m = diasPor.get(r.sensor_id) || new Map();
    m.set(r.dia, (m.get(r.dia) || 0) + num(r.litros));
    diasPor.set(r.sensor_id, m);
  }
  const ultimos30 = Array.from({ length: 30 }, (_, i) => new Date(hoje0.getTime() - (29 - i) * DIA_MS));
  const serieDias = (sensorId) => ultimos30.map((data) => ({ data, litros: Math.round(diasPor.get(sensorId)?.get(chaveDia(data)) || 0) }));
  const serieHoras = (sensorId) => (horasPor.get(sensorId) || Array(H + 1).fill(0)).map((l) => Math.round(l));

  // alertas → status de cada unidade
  const alertasFmt = alertas.map((a) => ({
    id: a.id, tipo: a.tipo, gravidade: a.gravidade, status: a.status,
    unidade: a.unidade_id ? codigoDe.get(a.unidade_id) ?? null : null,
    titulo: a.titulo, detalhe: a.detalhe, impacto: a.impacto,
    criado: new Date(a.criado_em), resolvido: a.resolvido_em ? new Date(a.resolvido_em) : undefined,
  }));
  const prioridade = { vazamento: 3, acima: 2, offline: 1 };
  const statusUnidade = (codigo) => alertasFmt
    .filter((a) => a.unidade === codigo && a.status !== "resolvido" && prioridade[a.tipo])
    .sort((x, y) => prioridade[y.tipo] - prioridade[x.tipo])[0]?.tipo ?? "ok";

  const sensorDaUnidade = new Map(sensores.filter((x) => x.unidade_id).map((x) => [x.unidade_id, x]));
  const unidadesFmt = unidades.map((u) => {
    const sen = sensorDaUnidade.get(u.id);
    const hs = sen ? serieHoras(sen.id) : Array(H + 1).fill(0);
    const ds = sen ? serieDias(sen.id) : ultimos30.map((data) => ({ data, litros: 0 }));
    const base = ds.slice(0, 23);
    return {
      id: u.codigo, uuid: u.id, andar: u.andar ?? 0, moradores: u.moradores,
      horas: hs, dias: ds,
      hoje: hs.reduce((a, b) => a + b, 0),
      mes: ds.reduce((a, b) => a + b.litros, 0),
      media30: Math.round(base.reduce((a, b) => a + b.litros, 0) / base.length),
      status: statusUnidade(u.codigo),
    };
  });

  const horasPredio = Array.from({ length: H + 1 }, (_, h) => unidadesFmt.reduce((a, u) => a + (u.horas[h] ?? 0), 0));
  const diasPredio = ultimos30.map((data, i) => ({ data, litros: unidadesFmt.reduce((a, u) => a + (u.dias[i].litros ?? 0), 0) }));
  const totalHoje = horasPredio.reduce((a, b) => a + b, 0);
  const totalMes = diasPredio.reduce((a, b) => a + b.litros, 0);

  const sGeral = sensores.find((x) => x.tipo === "geral");
  const geral = sGeral
    ? { hoje: serieHoras(sGeral.id).reduce((a, b) => a + b, 0), mes: serieDias(sGeral.id).reduce((a, b) => a + b.litros, 0), existe: true }
    : { hoje: totalHoje, mes: totalMes, existe: false };

  const sensoresFmt = [...sensores].sort((a, b) => (a.tipo === "geral" ? -1 : b.tipo === "geral" ? 1 : (codigoDe.get(a.unidade_id) || "").localeCompare(codigoDe.get(b.unidade_id) || "")))
    .map((x) => {
      const contato = x.ultimo_contato ? new Date(x.ultimo_contato) : null;
      const offline = !contato || agora - contato > semSinalH * 3600e3;
      const litrosHoje = serieHoras(x.id).reduce((a, b) => a + b, 0);
      return {
        id: x.serial, uuid: x.id,
        nome: x.tipo === "geral" ? "Medidor geral" : `Apto ${codigoDe.get(x.unidade_id) ?? "?"}`,
        unidade: x.unidade_id ? codigoDe.get(x.unidade_id) : undefined,
        local: x.local || (x.tipo === "geral" ? "Entrada do prédio" : "—"),
        status: offline ? "offline" : x.ultimo_rssi != null && x.ultimo_rssi < -85 ? "fraco" : "online",
        ultimoPulso: contato || new Date(x.criado_em), semContato: !contato,
        sinal: x.ultimo_rssi, bateria: x.bateria,
        alimentacao: x.bateria == null ? "Rede elétrica" : "Bateria",
        firmware: x.firmware || "—",
        litrosPorPulso: num(x.litros_por_pulso) || 1,
        pulsosHoje: Math.round(litrosHoje / (num(x.litros_por_pulso) || 1)),
      };
    });

  // histórico mensal do prédio (soma das unidades), últimos 6 meses
  const porMes = new Map();
  for (const x of sensores.filter((s) => s.tipo === "unidade")) {
    for (const [dia, l] of diasPor.get(x.id) || []) porMes.set(dia.slice(0, 7), (porMes.get(dia.slice(0, 7)) || 0) + l);
  }
  const contaValor = num(condominio.conta_valor);
  const precoM3 = totalMes > 0 ? contaValor / (totalMes / 1000) : 0;
  const historico = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(agora.getFullYear(), agora.getMonth() - 5 + i, 1);
    const m3 = Math.round(((porMes.get(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`) || 0) / 1000) * 10) / 10;
    return { mes: MESES[d.getMonth()], ano: d.getFullYear(), m3, conta: Math.round(m3 * precoM3 * 100) / 100 };
  });

  const minhaUnidade = minhaUnidadeId ? codigoDe.get(minhaUnidadeId) : unidadesFmt[0]?.id;
  return {
    agora,
    predio: { id: condominio.id, nome: condominio.nome, endereco: condominio.endereco || "", fechamentoDia: condominio.fechamento_dia, litrosPorPulso: 1, fuso: condominio.fuso },
    unidades: unidadesFmt, horasPredio, diasPredio, geral, totalHoje, totalMes,
    sensores: sensoresFmt, alertas: alertasFmt, historico,
    conta: { valor: contaValor, areaComumPct: num(condominio.area_comum_pct) },
    regras: {
      fluxoContinuoHoras: num(regras.fluxo_continuo_horas) || 3,
      acimaPadraoPct: num(regras.acima_padrao_pct) || 50,
      semSinalHoras: semSinalH,
      perdaPct: num(regras.perda_pct) || 5,
      canais: { painel: true, whatsapp: false, email: regras.canais?.email !== false },
      horarioSilencio: Boolean(regras.silencio_noturno),
    },
    MINHA_UNIDADE: minhaUnidade,
    // síndico vê todas as unidades: usa os próprios totais (o rateio fecha exato);
    // morador só vê a dele: usa o resumo agregado do banco
    resumo: !minhaUnidadeId ? {
      unidades: unidadesFmt.length,
      moradores: unidadesFmt.reduce((a, u) => a + u.moradores, 0),
      litros: totalMes,
      menorPorMorador: unidadesFmt.length ? Math.min(...unidadesFmt.map((u) => u.mes / u.moradores)) : 0,
    } : {
      unidades: num(resumo?.unidades) || unidadesFmt.length,
      moradores: num(resumo?.moradores) || unidadesFmt.reduce((a, u) => a + u.moradores, 0),
      litros: resumo?.litros != null ? num(resumo.litros) : totalMes,
      menorPorMorador: resumo?.menor_por_morador != null ? num(resumo.menor_por_morador) : 0,
    },
    membros: membros.map((m) => ({ nome: m.nome, email: m.email, papel: m.papel, unidade: m.unidade_id ? codigoDe.get(m.unidade_id) : null })),
  };
}
