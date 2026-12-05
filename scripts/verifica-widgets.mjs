// Widgets personalizáveis: opção, arrastar (mouse), tamanho, teclado, remover, adicionar,
// persistência e restaurar. Uso: npm run preview (porta 4173) e npm run test:painel.
// Passe uma pasta como argumento para salvar prints.
import { chromium } from "@playwright/test";
const out = process.argv[2];
const b = await chromium.launch();
const erros = [];
const ordem = (p) => p.$$eval("[data-grid] > [data-w]", (els) => els.map((e) => e.dataset.w).join(","));

for (const [nome, vp, perfil, rota] of [["desk", { width: 1440, height: 900 }, "sindico", "s"], ["mob", { width: 390, height: 844 }, "sindico", "s"], ["deskm", { width: 1440, height: 900 }, "morador", "m"]]) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: nome === "mob" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => erros.push(`${nome}: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && erros.push(`${nome}: ${m.text()}`));
  await p.addInitScript((perfil) => { if (!sessionStorage.x) { localStorage.setItem("hm-painel-v1", JSON.stringify({ perfil })); sessionStorage.x = 1; } }, perfil);
  await p.goto(`http://localhost:4173/app/#/${rota}`); await p.waitForTimeout(300);
  if (out) await p.screenshot({ path: `${out}/${nome}-normal.png`, fullPage: nome !== "mob" });
  if (nome === "deskm") { await ctx.close(); continue; }

  // opção de widget: período 7 dias
  await p.click('[data-w="consumo"] [data-val="7"]'); await p.waitForTimeout(150);
  const titulo = await p.textContent('[data-w="consumo"] .w-h');
  if (!titulo.includes("7 dias")) erros.push(`${nome}: opção 7 dias não mudou o título (${titulo})`);

  // personalizar
  await p.click("[data-personalizar]"); await p.waitForTimeout(150);
  if (out) await p.screenshot({ path: `${out}/${nome}-editando.png`, fullPage: nome !== "mob" });

  // arrastar "mapa" para antes de "hoje"
  const antes = await ordem(p);
  const quem = nome === "mob" ? "mes" : "mapa";
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(100);
  const h = await p.locator(`[data-w="${quem}"] [data-handle]`).boundingBox();
  const alvo = await p.locator('[data-w="hoje"]').boundingBox();
  await p.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await p.mouse.down();
  await p.mouse.move(alvo.x + 10, alvo.y + alvo.height / 2, { steps: 25 });
  await p.waitForTimeout(500);
  await p.mouse.up(); await p.waitForTimeout(300);
  const depois = await ordem(p);
  if (!depois.startsWith(quem)) erros.push(`${nome}: arrastar não moveu (antes ${antes} / depois ${depois})`);

  // tamanho G no consumo
  await p.click('[data-w="consumo"] [data-tam="4"]'); await p.waitForTimeout(300);
  if (!(await p.getAttribute('[data-w="consumo"]', "class")).includes("w-4")) erros.push(`${nome}: tamanho G não aplicou`);

  // teclado: puxador do consumo, seta para cima
  const posAntes = (await ordem(p)).split(",").indexOf("consumo");
  await p.focus('[data-w="consumo"] [data-handle]'); await p.keyboard.press("ArrowUp"); await p.waitForTimeout(200);
  const posDepois = (await ordem(p)).split(",").indexOf("consumo");
  if (posDepois !== posAntes - 1) erros.push(`${nome}: seta não moveu (${posAntes} → ${posDepois})`);

  // remover e adicionar de volta
  await p.click('[data-w="medidor"] [data-remover]'); await p.waitForTimeout(300);
  if (await p.$('[data-grid] [data-w="medidor"]')) erros.push(`${nome}: remover não tirou o widget`);
  await p.click('[data-add="sensores"]'); await p.waitForTimeout(300);
  if (!(await p.$('[data-grid] [data-w="sensores"]'))) erros.push(`${nome}: adicionar não colocou o widget`);
  if (out) await p.screenshot({ path: `${out}/${nome}-mexido.png`, fullPage: nome !== "mob" });

  // concluir e recarregar: layout persiste
  await p.click("[data-concluir]");
  const salvo = await ordem(p);
  await p.reload(); await p.waitForTimeout(300);
  if ((await ordem(p)) !== salvo) erros.push(`${nome}: layout não persistiu após recarregar`);
  if (!(await p.textContent('[data-w="consumo"] .w-h')).includes("7 dias")) erros.push(`${nome}: opção não persistiu`);
  if (await p.isVisible("[data-toolbar]")) erros.push(`${nome}: barra de edição continuou aberta`);

  // restaurar padrão
  await p.click("[data-personalizar]"); await p.click("[data-restaurar]"); await p.waitForTimeout(300);
  if ((await ordem(p)) !== "hoje,mes,custo,nAlertas,consumo,mapa,alertas,ranking,medidor") erros.push(`${nome}: restaurar não voltou ao padrão (${await ordem(p)})`);
  await ctx.close();
}
await b.close();
console.log(erros.length ? erros.join("\n") : "widgets: tudo certo");
