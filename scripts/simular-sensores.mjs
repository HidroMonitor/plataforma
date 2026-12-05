// Simula os ESP32 de um condomínio cadastrado, mandando pulsos para /api/pulsos
// exatamente como o firmware faria. Serve para testar sem hardware.
//
//   node scripts/simular-sensores.mjs cadastros/predio.chaves.json            (ao vivo, a cada 60 s)
//   node scripts/simular-sensores.mjs cadastros/predio.chaves.json --passado 48 (preenche as últimas 48 h e sai)
//   opções: --vazamento 202   (fluxo contínuo nessa unidade)   --api http://...   (outra URL)
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const arquivo = args.find((a) => !a.startsWith("--"));
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
if (!arquivo) { console.error("Uso: node scripts/simular-sensores.mjs cadastros/predio.chaves.json [--passado 48] [--vazamento 202]"); process.exit(1); }
const cfg = JSON.parse(readFileSync(arquivo, "utf8"));
const API = opt("api") || cfg.api;
const VAZA = opt("vazamento");
const HORAS_PASSADO = Number(opt("passado") || 0);

// perfil de uso por hora (mesmo formato dos dados de exemplo do painel)
const PERFIL = [0.6, 0.3, 0.2, 0.2, 0.3, 1.2, 4.2, 6.4, 4.8, 2.6, 2.1, 2.8, 4.4, 3.6, 2.2, 1.9, 2.3, 3.4, 5.2, 6.1, 4.6, 3.1, 2.0, 1.1];
const SOMA = PERFIL.reduce((a, b) => a + b, 0);
const mediaDia = (serial) => 250 + (parseInt(serial.replace(/\D/g, "").slice(-3) || "0", 10) * 37) % 450; // 250–700 L/dia

// Sorteio de Poisson (Knuth): quantos pulsos caem num minuto com média lambda.
function poisson(lambda) {
  const L = Math.exp(-lambda); let k = 0, p = 1;
  do { k++; p *= Math.random(); } while (p > L);
  return k - 1;
}

// Pulsos num minuto. Unidade: 1 L/pulso, média pela hora do dia.
// Medidor geral: 10 L/pulso, ~6% acima da soma (área comum); guarda a fração.
let sobraGeral = 0;
function pulsosNoMinuto(ap, data, litrosUnidades) {
  if (ap.tipo === "geral") {
    const litros = litrosUnidades * 1.06 + sobraGeral;
    const pulsos = Math.floor(litros / 10);
    sobraGeral = litros - pulsos * 10;
    return pulsos;
  }
  const esperado = (mediaDia(ap.serial) * PERFIL[data.getHours()]) / SOMA / 60;
  let l = poisson(esperado);
  if (VAZA && ap.serial.endsWith(`-${VAZA}`)) l += poisson(10 / 60); // ~10 L/h que nunca para
  return l;
}

async function enviar(ap, leituras) {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ap.chave}` },
    body: JSON.stringify({ serial: ap.serial, leituras, rssi: -55 - Math.round(Math.random() * 25), bateria: 80, firmware: "sim-1.0" }),
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) console.error(`${ap.serial}: ${r.status} ${corpo.erro || ""}`);
  return corpo;
}

function minutos(inicio, fim) {
  const lista = [];
  for (let t = inicio; t < fim; t += 60e3) lista.push(new Date(t));
  return lista;
}

async function rodada(desde, ate) {
  const mins = minutos(desde, ate);
  const porAp = new Map(cfg.aparelhos.map((a) => [a.serial, []]));
  for (const m of mins) {
    let soma = 0;
    for (const ap of cfg.aparelhos.filter((a) => a.tipo !== "geral")) {
      const p = pulsosNoMinuto(ap, m, 0); soma += p;
      porAp.get(ap.serial).push({ inicio: m.toISOString(), segundos: 60, pulsos: p });
    }
    for (const ap of cfg.aparelhos.filter((a) => a.tipo === "geral")) porAp.get(ap.serial).push({ inicio: m.toISOString(), segundos: 60, pulsos: pulsosNoMinuto(ap, m, soma) });
  }
  let novas = 0;
  for (const ap of cfg.aparelhos) {
    const l = porAp.get(ap.serial);
    for (let i = 0; i < l.length; i += 240) novas += (await enviar(ap, l.slice(i, i + 240))).novas || 0;
  }
  return novas;
}

const agora = new Date(); agora.setSeconds(0, 0);
if (HORAS_PASSADO > 0) {
  console.log(`Preenchendo ${HORAS_PASSADO} h para ${cfg.aparelhos.length} aparelhos em ${API}…`);
  const novas = await rodada(agora.getTime() - HORAS_PASSADO * 3600e3, agora.getTime());
  console.log(`Pronto: ${novas} leituras novas.`);
} else {
  console.log(`Simulando ${cfg.aparelhos.length} aparelhos ao vivo em ${API} (Ctrl+C para parar)…`);
  let ultimo = agora.getTime() - 60e3;
  const tique = async () => {
    const fim = Date.now() - (Date.now() % 60e3);
    if (fim > ultimo) { const n = await rodada(ultimo, fim); console.log(`${new Date().toLocaleTimeString("pt-BR")}: ${n} leituras novas`); ultimo = fim; }
  };
  await tique();
  setInterval(tique, 60e3);
}
