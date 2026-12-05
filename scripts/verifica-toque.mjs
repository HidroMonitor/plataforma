// Arrastar widget com toque real (eventos de toque pelo protocolo do Chrome).
import { chromium } from "@playwright/test";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const p = await ctx.newPage();
await p.addInitScript(() => localStorage.setItem("hm-painel-v1", JSON.stringify({ perfil: "sindico" })));
await p.goto("http://localhost:4173/app/#/s"); await p.waitForTimeout(300);
await p.click("[data-personalizar]"); await p.evaluate(() => document.querySelector("[data-grid]").scrollIntoView({ block: "start" })); await p.waitForTimeout(200);
const ordem = () => p.$$eval("[data-grid] > [data-w]", (els) => els.map((e) => e.dataset.w).join(","));
const cdp = await ctx.newCDPSession(p);
const h = await p.locator('[data-w="mes"] [data-handle]').boundingBox();
const alvo = await p.locator('[data-w="hoje"]').boundingBox();
const toque = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
const sx = h.x + h.width / 2, sy = h.y + h.height / 2, ex = alvo.x + 12, ey = alvo.y + alvo.height / 4;  // longe do meio: o meio decide antes/depois
const antes = await ordem();
const scrollAntes = await p.evaluate(() => scrollY);
await toque("touchStart", sx, sy);
for (let i = 1; i <= 20; i++) { await toque("touchMove", sx + ((ex - sx) * i) / 20, sy + ((ey - sy) * i) / 20); await p.waitForTimeout(25); }
await p.waitForTimeout(500);
await toque("touchEnd");
await p.waitForTimeout(300);
const depois = await ordem();
console.log("antes ", antes, "\ndepois", depois, "\nrolou a página durante o arrasto:", (await p.evaluate(() => scrollY)) !== scrollAntes);
console.log(depois.startsWith("mes") ? "toque: OK" : "toque: FALHOU");
await b.close();
