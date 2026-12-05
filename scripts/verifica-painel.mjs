// Verificação do painel (/app): 13 rotas × 5 larguras (overflow, um h1, alvos de toque,
// links, erros de console/rede) + interações (menu pelo teclado, alertas, rateio,
// busca, configurações, troca de perfil, sair) + movimento reduzido.
// Uso: npm run build && npm run preview (porta 4173) e, em outro terminal, npm run test:painel
import { chromium } from "@playwright/test";
const BASE = "http://localhost:4173/app/";
const ROTAS = { sindico: ["s","s/unidades","s/unidades/202","s/unidades/403","s/alertas","s/rateio","s/sensores","s/sensores/HM-GERAL","s/sensores/HM-0403","s/config"], morador: ["m","m/alertas","m/conta"] };
const b = await chromium.launch();
const falhas = []; let ok = 0;
const check = (cond, msg) => { if (cond) ok++; else falhas.push(msg); };

async function abrir(ctx, perfil, rota) {
  const p = await ctx.newPage();
  p._erros = [];
  p.on("pageerror", (e) => p._erros.push(e.message));
  p.on("console", (m) => m.type() === "error" && p._erros.push(m.text()));
  p.on("response", (r) => r.status() >= 400 && p._erros.push(`${r.status()} ${r.url()}`));
  await p.addInitScript((perfil) => { if (!sessionStorage.getItem("x")) { localStorage.setItem("hm-painel-v1", JSON.stringify({ perfil })); sessionStorage.setItem("x", "1"); } }, perfil);
  await p.goto(BASE + "#/" + rota); await p.waitForTimeout(150);
  return p;
}

// 1) todas as rotas em 5 larguras
for (const w of [320, 375, 768, 1024, 1440]) {
  const ctx = await b.newContext({ viewport: { width: w, height: 800 } });
  for (const [perfil, rotas] of Object.entries(ROTAS)) for (const r of rotas) {
    const p = await abrir(ctx, perfil, r);
    const info = await p.evaluate(() => {
      const cw = document.documentElement.clientWidth;
      const fora = [...document.querySelectorAll("body *")].filter((el) => { const rc = el.getBoundingClientRect(); return rc.width && rc.right > cw + 1 && !el.closest(".card-table,.seg-tabs,.sr-only,.wave"); }).slice(0, 3).map((el) => el.tagName + "." + el.className);
      // as camadas das ondas têm 200% de largura de propósito e ficam cortadas pela .wave
      const rolaLado = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const h1 = document.querySelectorAll("h1").length;
      const pequenos = [...document.querySelectorAll("a, button, input, select")].filter((el) => { const rc = el.getBoundingClientRect(); return rc.width && rc.height && (rc.height < 24 || rc.width < 24) && !el.closest(".sr-only") && el.type !== "range"; }).map((el) => (el.textContent || el.name || el.type).trim().slice(0, 20));
      const hrefVazio = document.querySelectorAll('a[href="#"], a:not([href])').length;
      return { fora, rolaLado, h1, pequenos, hrefVazio, url: location.hash };
    });
    check(info.url === "#/" + r, `${w} ${r}: redirecionou para ${info.url}`);
    check(!info.fora.length, `${w} ${r}: overflow ${info.fora.join(", ")}`);
    check(info.rolaLado <= 0, `${w} ${r}: rolagem lateral de ${info.rolaLado}px`);
    check(info.h1 === 1, `${w} ${r}: ${info.h1} h1`);
    check(!info.pequenos.length, `${w} ${r}: alvos < 24px: ${info.pequenos.join(" | ")}`);
    check(!info.hrefVazio, `${w} ${r}: link sem destino`);
    check(!p._erros.length, `${w} ${r}: erros ${p._erros.join(" ; ")}`);
    await p.close();
  }
  await ctx.close();
}

// 2) interações
const ctx = await b.newContext({ viewport: { width: 375, height: 800 } });
let p = await abrir(ctx, "sindico", "s");
// menu pelo teclado
await p.focus("[data-menu]"); await p.keyboard.press("Enter");
check(await p.evaluate(() => !document.querySelector("#menu-mais").hidden && document.querySelector("#menu-mais").contains(document.activeElement)), "menu: foco não entrou ao abrir");
for (let i = 0; i < 6; i++) await p.keyboard.press("Tab");
check(await p.evaluate(() => document.querySelector(".topbar").contains(document.activeElement)), "menu: foco escapou com Tab");
await p.keyboard.press("Escape");
check(await p.evaluate(() => document.querySelector("#menu-mais").hidden && document.activeElement.matches("[data-menu]") && document.querySelector("[data-menu]").getAttribute("aria-expanded") === "false"), "menu: Esc não fechou/devolveu foco");
await p.click("[data-menu]"); await p.waitForTimeout(50); await p.mouse.click(12, 700);
check(await p.evaluate(() => document.querySelector("#menu-mais").hidden), "menu: clique fora não fechou");
// alertas não podem ser ignorados: só "Estou vendo", e o alerta continua na lista
await p.goto(BASE + "#/s/alertas"); await p.waitForTimeout(100);
const antes = await p.locator(".alert-item").count();
check(await p.locator('[data-acao="resolvido"], [data-acao="ignorado"]').count() === 0, "alerta: ainda há botão de fechar/ignorar");
const vendo = await p.locator('[data-acao="reconhecido"]').count();
await p.locator('[data-acao="reconhecido"]').first().click(); await p.waitForTimeout(100);
check(await p.locator(".alert-item").count() === antes, "alerta: 'Estou vendo' tirou o alerta da lista");
check((await p.locator("#toast").textContent()).includes("continua aqui"), "alerta: sem aviso de que continua aberto");
await p.reload(); await p.waitForTimeout(100);
check(await p.locator('[data-acao="reconhecido"]').count() === vendo - 1 && await p.locator(".alert-item").count() === antes, "alerta: 'Estou vendo' não persistiu");
await p.goto(BASE + "#/s"); await p.waitForTimeout(100);
check(await p.locator(".faixa-alerta").count() === 1 && await p.locator(".faixa-alerta button").count() === 0, "faixa de alerta ausente ou dispensável");
// rateio recalcula
await p.goto(BASE + "#/s/rateio"); await p.waitForTimeout(100);
const t1 = await p.locator("[data-linhas] tr:first-child .td-strong").textContent();
await p.fill('input[name="valor"]', "6960"); await p.waitForTimeout(100);
const t2 = await p.locator("[data-linhas] tr:first-child .td-strong").textContent();
const n = (s) => parseFloat(s.replace(/[^\d,]/g, "").replace(",", "."));
check(Math.abs(n(t2) / n(t1) - 2) < 0.01, `rateio: dobrar a conta não dobrou a parte (${t1} → ${t2})`);
// busca de unidades
await p.goto(BASE + "#/s/unidades"); await p.waitForTimeout(100);
await p.fill("[data-busca-input]", "20"); await p.waitForTimeout(50);
check(await p.locator("tbody tr:not([hidden])").count() === 3, "unidades: busca '20' não deu 3 aptos");
await p.fill("[data-busca-input]", "999"); await p.waitForTimeout(50);
check(await p.locator("[data-sem-resultado]").isVisible(), "unidades: sem aviso de nenhum resultado");
// config persiste
await p.goto(BASE + "#/s/config"); await p.waitForTimeout(100);
await p.fill('input[name="fluxoContinuoHoras"]', "5"); await p.click('button[type="submit"]');
await p.goto(BASE + "#/s/alertas"); await p.reload(); await p.waitForTimeout(100);
check((await p.locator(".rules").textContent()).includes("5 h"), "config: regra não persistiu");
// trocar perfil
await p.click("[data-menu]"); await p.locator("#menu-mais [data-trocar]").click(); await p.waitForTimeout(100);
check(p.url().endsWith("#/m"), `trocar perfil: foi para ${p.url()}`);
await p.goto(BASE + "#/s"); await p.waitForTimeout(100);
check(p.url().endsWith("#/m"), "morador conseguiu abrir tela do síndico");
// sair
await p.click("[data-menu]"); await p.locator("#menu-mais [data-sair]").click(); await p.waitForTimeout(100);
check(p.url().endsWith("#/entrar"), "sair: não voltou para entrar");
await p.goto(BASE + "#/m/conta"); await p.waitForTimeout(100);
check(p.url().endsWith("#/entrar"), "sem login abriu tela interna");
await ctx.close();

// 3) movimento reduzido: "ao vivo" não muda número
const rctx = await b.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
p = await abrir(rctx, "sindico", "s");
const v1 = await p.locator("[data-live]").first().textContent(); await p.waitForTimeout(3500);
check(v1 === await p.locator("[data-live]").first().textContent(), "reduzido: contador ao vivo mexeu");
await rctx.close();
const mctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
p = await abrir(mctx, "sindico", "s");
const w1 = await p.locator("[data-live]").first().textContent(); await p.waitForTimeout(12500);
check(w1 !== await p.locator("[data-live]").first().textContent(), "ao vivo: contador não subiu");
await mctx.close();

await b.close();
console.log(`OK: ${ok}  FALHAS: ${falhas.length}`); for (const f of [...new Set(falhas)].slice(0, 40)) console.log(" - " + f);
