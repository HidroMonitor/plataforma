// Cadastra um condomínio completo: unidades, sensores (com as chaves dos
// aparelhos) e o convite do síndico. Uso da equipe HidroMonitor.
//
//   node scripts/cadastrar-condominio.mjs cadastros/meu-predio.json
//
// O JSON (veja cadastros/exemplo.json):
//   { "nome": "...", "endereco": "...", "cidade": "Taquara",
//     "fechamento_dia": 5, "conta_valor": 3480, "area_comum_pct": 10,
//     "medidor_geral": { "litros_por_pulso": 10 },
//     "unidades": [{ "codigo": "101", "andar": 1, "moradores": 2 }, ...],
//     "sindico": { "email": "sindico@exemplo.com" } }
//
// Saída: cadastros/<arquivo>.chaves.json com serial + chave de cada aparelho
// (é o que vai no firmware). As chaves aparecem só uma vez: o banco guarda o
// hash. Esse arquivo está no .gitignore — guarde em lugar seguro.
import "./_env.mjs";
import { exigir } from "./_env.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

exigir("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
const arquivo = process.argv[2];
if (!arquivo) { console.error("Uso: node scripts/cadastrar-condominio.mjs cadastros/predio.json"); process.exit(1); }
const cfg = JSON.parse(readFileSync(arquivo, "utf8"));
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const sha = (s) => createHash("sha256").update(s).digest("hex");
const app = (process.env.APP_URL || "https://hidromonitor.vercel.app").replace(/\/$/, "");
const falha = (msg, e) => { console.error(msg, e?.message || e || ""); process.exit(1); };

const { data: cond, error: e1 } = await db.from("condominios").insert({
  nome: cfg.nome, endereco: cfg.endereco ?? null, cidade: cfg.cidade ?? null,
  fechamento_dia: cfg.fechamento_dia ?? 5, conta_valor: cfg.conta_valor ?? 0, area_comum_pct: cfg.area_comum_pct ?? 10,
}).select().single();
if (e1) falha("Erro ao criar o condomínio:", e1);
console.log(`Condomínio criado: ${cond.nome} (${cond.id})`);

const { data: unidades, error: e2 } = await db.from("unidades")
  .insert(cfg.unidades.map((u) => ({ condominio_id: cond.id, codigo: String(u.codigo), andar: u.andar ?? null, moradores: u.moradores ?? 1 })))
  .select();
if (e2) falha("Erro ao criar unidades:", e2);
console.log(`${unidades.length} unidades`);

const prefixo = (cfg.prefixo_serial || "HM").replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
const aparelhos = [];
const novos = unidades.map((u) => ({ condominio_id: cond.id, unidade_id: u.id, tipo: "unidade", serial: `${prefixo}-${cond.id.slice(0, 4)}-${u.codigo}`.replace(/[^A-Za-z0-9_-]/g, ""), local: u.andar ? `${u.andar}º andar` : null, litros_por_pulso: cfg.litros_por_pulso ?? 1 }));
if (cfg.medidor_geral) novos.push({ condominio_id: cond.id, unidade_id: null, tipo: "geral", serial: `${prefixo}-${cond.id.slice(0, 4)}-GERAL`, local: "Entrada do prédio", litros_por_pulso: cfg.medidor_geral.litros_por_pulso ?? 10 });
const { data: sensores, error: e3 } = await db.from("sensores").insert(novos).select("id, serial, tipo");
if (e3) falha("Erro ao criar sensores:", e3);
const chaves = sensores.map((s) => ({ sensor_id: s.id, chave: randomBytes(24).toString("base64url") }));
const { error: e4 } = await db.from("sensor_chaves").insert(chaves.map((c) => ({ sensor_id: c.sensor_id, chave_hash: sha(c.chave) })));
if (e4) falha("Erro ao gravar as chaves:", e4);
for (const s of sensores) aparelhos.push({ serial: s.serial, tipo: s.tipo, chave: chaves.find((c) => c.sensor_id === s.id).chave });
console.log(`${sensores.length} sensores`);

let linkSindico = null;
if (cfg.sindico?.email) {
  const token = randomBytes(32).toString("base64url");
  const { error: e5 } = await db.from("convites").insert({ condominio_id: cond.id, papel: "sindico", email: cfg.sindico.email.toLowerCase(), token_hash: sha(token) });
  if (e5) falha("Erro ao criar o convite do síndico:", e5);
  linkSindico = `${app}/app/#/convite/${token}`;
}

const saida = arquivo.replace(/\.json$/i, "") + ".chaves.json";
writeFileSync(saida, JSON.stringify({ condominio: cond.id, nome: cond.nome, api: `${app}/api/pulsos`, aparelhos }, null, 2));
console.log(`\nChaves dos aparelhos salvas em ${saida} (guarde em lugar seguro; não vão para o git).`);
if (linkSindico) console.log(`Convite do síndico (vale 7 dias): ${linkSindico}`);
