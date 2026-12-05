// Dados que as telas leem. Duas fontes, mesmo formato:
//   - demonstração: gerarDemo(), determinística (mesma semente, mesmos números)
//   - banco real: fonte.js busca no Supabase e chama aplicar(dados, "real")
// As telas importam este módulo como `* as D` e leem D.unidades etc. na hora
// de desenhar, então trocar a fonte não exige mudar as telas.
//
// Modelo:
//   predio      → um condomínio
//   unidades    → apartamentos, cada um com um sensor de pulso no hidrômetro
//   sensores    → um por unidade + o medidor geral da entrada do prédio
//   horas[]     → litros por hora, hoje (0h até a hora atual)
//   dias[]      → litros por dia, últimos 30 dias
//   alertas     → vazamento, consumo acima do padrão, sensor sem sinal, perda

function semente(n) {
  // mulberry32: pequeno e suficiente para dados de exemplo
  return () => {
    n |= 0; n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gerarDemo() {
  const rnd = semente(13312016);
  const entre = (a, b) => a + (b - a) * rnd();

  // Perfil de uso de um apartamento ao longo do dia (peso relativo por hora).
  const PERFIL = [0.6, 0.3, 0.2, 0.2, 0.3, 1.2, 4.2, 6.4, 4.8, 2.6, 2.1, 2.8, 4.4, 3.6, 2.2, 1.9, 2.3, 3.4, 5.2, 6.1, 4.6, 3.1, 2.0, 1.1];
  const SOMA_PERFIL = PERFIL.reduce((a, b) => a + b, 0);

  const agora = new Date();
  const HORA = agora.getHours();

  const predio = {
    id: "res-exemplo",
    nome: "Residencial Exemplo",
    endereco: "Endereço de exemplo · Taquara, RS",
    fechamentoDia: 5,
    litrosPorPulso: 1,
  };

  const IDS = ["101", "102", "103", "201", "202", "203", "301", "302", "303", "401", "402", "403"];
  // litros por dia médios de cada apartamento (moradores diferentes, rotinas diferentes)
  const MEDIA_DIA = { "101": 310, "102": 640, "103": 420, "201": 470, "202": 210, "203": 380, "301": 560, "302": 330, "303": 450, "401": 290, "402": 720, "403": 360 };
  const MORADORES = { "101": 2, "102": 5, "103": 3, "201": 3, "202": 1, "203": 3, "301": 4, "302": 2, "303": 3, "401": 2, "402": 5, "403": 2 };

  // Situações que a demonstração precisa mostrar:
  const VAZANDO = "202";      // fluxo contínuo de madrugada
  const ACIMA = "102";        // consumo bem acima do próprio padrão
  const OFFLINE = "403";      // sensor parou de enviar pulsos
  const SINAL_FRACO = "301";

  function horasDe(id) {
    const media = MEDIA_DIA[id];
    const horas = [];
    for (let h = 0; h <= HORA; h++) {
      let l = (media * PERFIL[h]) / SOMA_PERFIL * entre(0.7, 1.3);
      if (id === VAZANDO) l += 9 + entre(0, 2);           // ~10 L/h que nunca para
      if (id === ACIMA && h >= 6) l *= 1.75;
      if (id === OFFLINE && h >= Math.max(0, HORA - 5)) l = null; // sem dados nas últimas horas
      horas.push(l === null ? null : Math.round(l));
    }
    return horas;
  }

  function diasDe(id) {
    const media = MEDIA_DIA[id];
    const dias = [];
    for (let d = 29; d >= 0; d--) {
      const data = new Date(agora); data.setHours(0, 0, 0, 0); data.setDate(data.getDate() - d);
      const fimDeSemana = [0, 6].includes(data.getDay());
      let l = media * entre(0.8, 1.2) * (fimDeSemana ? 1.15 : 1);
      if (id === VAZANDO && d <= 3) l += 240;              // vazamento começou há 4 dias
      if (id === ACIMA && d <= 6) l *= 1.7;
      if (id === OFFLINE && d === 0) l = null;
      dias.push({ data, litros: l === null ? null : Math.round(l) });
    }
    return dias;
  }

  const unidades = IDS.map((id) => {
    const horas = horasDe(id);
    const dias = diasDe(id);
    const hoje = horas.reduce((a, b) => a + (b ?? 0), 0);
    const mes = dias.reduce((a, b) => a + (b.litros ?? 0), 0);
    const media30 = Math.round(dias.slice(0, 23).reduce((a, b) => a + (b.litros ?? 0), 0) / 23);
    return {
      id,
      andar: Number(id[0]),
      moradores: MORADORES[id],
      horas, dias, hoje, mes, media30,
      status: id === VAZANDO ? "vazamento" : id === ACIMA ? "acima" : id === OFFLINE ? "offline" : "ok",
    };
  });


  // Prédio = soma das unidades. O medidor geral da entrada mede um pouco mais:
  // a diferença é água que não passou por nenhum apartamento (área comum, perdas).
  const horasPredio = Array.from({ length: HORA + 1 }, (_, h) =>
    unidades.reduce((a, u) => a + (u.horas[h] ?? 0), 0));
  const diasPredio = unidades[0].dias.map((d, i) => ({
    data: d.data,
    litros: unidades.reduce((a, u) => a + (u.dias[i].litros ?? 0), 0),
  }));
  const geral = {
    hoje: Math.round(horasPredio.reduce((a, b) => a + b, 0) * 1.068),
    mes: Math.round(diasPredio.reduce((a, b) => a + b.litros, 0) * 1.054),
  };
  const totalHoje = horasPredio.reduce((a, b) => a + b, 0);
  const totalMes = diasPredio.reduce((a, b) => a + b.litros, 0);

  const minutosAtras = (m) => new Date(agora.getTime() - m * 60000);

  const sensores = [
    {
      id: "HM-GERAL", nome: "Medidor geral", local: "Entrada do prédio · casa de máquinas",
      status: "online", ultimoPulso: minutosAtras(0.2), sinal: -61, bateria: null, alimentacao: "Rede elétrica",
      firmware: "1.4.2", litrosPorPulso: 10, pulsosHoje: Math.round(geral.hoje / 10),
    },
    ...unidades.map((u) => {
      const offline = u.id === OFFLINE;
      const fraco = u.id === SINAL_FRACO;
      return {
        id: `HM-${u.id.padStart(4, "0")}`, nome: `Apto ${u.id}`, unidade: u.id,
        local: `${u.andar}º andar · shaft do corredor`,
        status: offline ? "offline" : fraco ? "fraco" : "online",
        ultimoPulso: offline ? minutosAtras(5 * 60 + 12) : minutosAtras(entre(0.1, 14)),
        sinal: offline ? null : fraco ? -88 : Math.round(entre(-74, -55)),
        bateria: offline ? 9 : Math.round(entre(58, 98)),
        alimentacao: "Bateria",
        firmware: u.id === "203" ? "1.3.9" : "1.4.2",
        litrosPorPulso: 1,
        pulsosHoje: u.hoje,
      };
    }),
  ];

  const alertas = [
    {
      id: "a1", tipo: "vazamento", gravidade: "critico", unidade: VAZANDO, status: "aberto",
      titulo: "Fluxo contínuo há 6 horas",
      detalhe: "Entre 1h e 7h o consumo nunca chegou a zero (média de 10 L/h). Pode ser descarga ou torneira vazando.",
      criado: minutosAtras(Math.max(30, (HORA - 7) * 60 + 4)),
      impacto: "≈ 240 L por dia · R$ 4,80/dia na conta do prédio",
    },
    {
      id: "a2", tipo: "acima", gravidade: "aviso", unidade: ACIMA, status: "aberto",
      titulo: "Consumo 75% acima do padrão",
      detalhe: "Nos últimos 7 dias o Apto 102 usou bem mais que a própria média dos 30 dias anteriores.",
      criado: minutosAtras(26 * 60),
      impacto: "+ 470 L por dia em relação à média",
    },
    {
      id: "a3", tipo: "offline", gravidade: "aviso", unidade: OFFLINE, status: "reconhecido",
      titulo: "Sensor sem sinal há 5 horas",
      detalhe: "O sensor HM-0403 parou de enviar pulsos. A bateria estava em 9% na última leitura.",
      criado: minutosAtras(5 * 60 + 12),
      impacto: "Consumo do Apto 403 sem registro desde então",
    },
    {
      id: "a4", tipo: "perda", gravidade: "aviso", unidade: null, status: "aberto",
      titulo: "Medidor geral 6,8% acima da soma das unidades",
      detalhe: "Hoje entrou mais água no prédio do que passou pelos apartamentos. A diferença pode ser uso da área comum ou vazamento na tubulação.",
      criado: minutosAtras(90),
      impacto: `${Math.round((geral.hoje - totalHoje))} L hoje sem unidade de origem`,
    },
    {
      id: "a5", tipo: "vazamento", gravidade: "critico", unidade: "303", status: "resolvido",
      titulo: "Fluxo contínuo de madrugada",
      detalhe: "Descarga com vedação gasta. Trocada pelo morador no dia seguinte.",
      criado: minutosAtras(9 * 24 * 60), resolvido: minutosAtras(8 * 24 * 60),
      impacto: "≈ 1,9 m³ evitados até o fim do mês",
    },
  ];

  // Histórico mensal do prédio (para o rateio e para a conta do morador)
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const historico = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(agora.getFullYear(), agora.getMonth() - 5 + i, 1);
    const m3 = i === 5 ? totalMes / 1000 : Math.round(entre(138, 168) * 10) / 10;
    return { mes: MESES[d.getMonth()], ano: d.getFullYear(), m3, conta: Math.round(m3 * entre(19.2, 20.6) * 100) / 100 };
  });

  const conta = {
    // valor da fatura da concessionária deste ciclo (o síndico pode editar)
    valor: 3480,
    areaComumPct: 10,
  };

  // Configurações padrão dos alertas
  const regras = {
    fluxoContinuoHoras: 3,
    acimaPadraoPct: 50,
    semSinalHoras: 2,
    perdaPct: 5,
    canais: { painel: true, whatsapp: true, email: false },
    horarioSilencio: false,
  };

  // Perfil usado no modo morador desta demonstração
  const MINHA_UNIDADE = VAZANDO;

  const resumo = {
    unidades: unidades.length,
    moradores: unidades.reduce((a, u) => a + u.moradores, 0),
    litros: totalMes,
    menorPorMorador: Math.min(...unidades.map((u) => u.mes / u.moradores)),
  };
  return { agora, predio, unidades, horasPredio, diasPredio, geral, totalHoje, totalMes, sensores, alertas, historico, conta, regras, MINHA_UNIDADE, resumo, membros: [] };
}

// ---- Estado atual (live bindings: quem importa enxerga a troca) ----
export let modo = "demo";
export let agora, predio, unidades, horasPredio, diasPredio, geral, totalHoje, totalMes,
  sensores, alertas, historico, conta, regras, MINHA_UNIDADE, resumo, membros;

export const unidade = (id) => unidades.find((u) => u.id === id);

/** Troca a fonte dos dados. `d` tem o mesmo formato de gerarDemo(). */
export function aplicar(d, m) {
  modo = m;
  ({ agora, predio, unidades, horasPredio, diasPredio, geral, totalHoje, totalMes,
    sensores, alertas, historico, conta, regras, MINHA_UNIDADE, resumo, membros } = d);
}

export function usarDemo() { aplicar(gerarDemo(), "demo"); }

usarDemo();
