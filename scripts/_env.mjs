// Carrega o .env da raiz do projeto para os scripts de linha de comando
// (sem dependência extra). Variáveis já definidas no ambiente têm prioridade.
import { readFileSync, existsSync } from "node:fs";

const arquivo = new URL("../.env", import.meta.url);
if (existsSync(arquivo)) {
  for (const linha of readFileSync(arquivo, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export function exigir(...nomes) {
  const faltando = nomes.filter((n) => !process.env[n]);
  if (faltando.length) {
    console.error(`Faltam no .env: ${faltando.join(", ")}`);
    process.exit(1);
  }
}
