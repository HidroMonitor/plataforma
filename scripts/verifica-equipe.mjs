// Verificação da área da equipe e da gestão do condomínio sem tocar no banco
// real: as respostas do Supabase são simuladas pelo Playwright (page.route).
// Uso: com o painel rodando (preview → 4173):  npm run test:equipe
import { chromium } from "@playwright/test";

const BASE = (process.argv[2] || "http://localhost:4173") + "/app/";
const SUPA = "https://yqdpgohedxwzkghvjeca.supabase.co";
const FOTOS = process.env.FOTOS || null;
const USER = { id: "00000000-0000-0000-0000-0000000000e1", email: "equipe@hidromonitor.test", aud: "authenticated", role: "authenticated" };
const CID = "c0ffee00-0000-0000-0000-000000000001";

let ok = 0; const falhas = [];
const check = (c, m) => (c ? ok++ : falhas.push(m));
const b = await chromium.launch();

/** Banco falso, com estado, para o roteamento de pedidos. */
function bancoFalso() {
  const st = {
    chamadas: [],
    cond: { id: CID, nome: "Ed. Aurora", cidade: "Taquara", endereco: "", fechamento_dia: 5, conta_valor: 0, area_comum_pct: 10, criado_em: new Date().toISOString() },
    unidades: [{ id: "u1", codigo: "101", andar: 1, moradores: 2 }, { id: "u2", codigo: "102", andar: 1, moradores: 3 }],
    sensores: [{ id: "s1", serial: "HM-AABBCCDDEE01", tipo: "unidade", unidade_id: "u1", ultimo_contato: new Date().toISOString(), ultimo_rssi: -60 }],
    configs: [{ sensor_id: "s1", versao: 0, valvula_estado: "aberta", valvula_versao: 0, valvula_versao_aplicada: 0 }],
    membros: [{ user_id: "m1", nome: "Sílvia", email: "sin@x.com", papel: "sindico", unidade_id: null, unidade: null, ultimo_acesso: new Date().toISOString() }],
    convites: [],
    excluido: false,
  };
  return st;
}

async function abrir({ logado = true, daEquipe = true, largura = 1280, rota = "#/equipe", lista = [], st = bancoFalso() } = {}) {
  const ctx = await b.newContext({ viewport: { width: largura, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p._erros = []; p._st = st;
  p.on("pageerror", (e) => p._erros.push(e.message));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && p._erros.push(m.text()));
  p.on("dialog", (d) => d.accept());
  if (logado) {
    await p.addInitScript(([u]) => {
      localStorage.setItem("sb-yqdpgohedxwzkghvjeca-auth-token", JSON.stringify({
        access_token: "falso", refresh_token: "falso", token_type: "bearer", expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600, user: u,
      }));
    }, [USER]);
  }
  await p.route(`${SUPA}/**`, async (rota) => {
    const req = rota.request();
    const url = new URL(req.url());
    const objeto = (req.headers().accept || "").includes("vnd.pgrst.object");
    const json = (corpo, status = 200) => rota.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });
    const corpo = () => JSON.parse(req.postData() || "{}");
    const path = url.pathname;
    if (path.includes("/auth/v1/user")) return logado ? json(USER) : json({ message: "sem sessão" }, 401);
    if (path.endsWith("/rest/v1/equipe")) return daEquipe ? json({ user_id: USER.id }) : json({ code: "PGRST116", message: "0 rows" }, 406);
    if (path.endsWith("/rest/v1/condominios")) return st.excluido ? json(objeto ? null : []) : json(objeto ? st.cond : [st.cond]);
    if (path.endsWith("/rest/v1/unidades")) return json(st.unidades);
    if (path.endsWith("/rest/v1/sensores")) return json(st.sensores);
    if (path.endsWith("/rest/v1/sensor_config")) return json(st.configs);
    const rpc = path.match(/\/rpc\/(\w+)$/)?.[1];
    if (rpc) {
      const a = corpo(); st.chamadas.push([rpc, a]);
      if (rpc === "condominios_da_equipe") return json(lista);
      if (rpc === "cadastrar_condominio") return json({ condominio_id: CID, nome: a.p.nome, aparelhos: [], sindico_email: a.p.sindico.email.toLowerCase() || null, convite_token: a.p.sindico.email ? "tok_" + "x".repeat(40) : null });
      if (rpc === "acessos_condominio") return json({ membros: st.membros, convites: st.convites });
      if (rpc === "atualizar_condominio") { Object.assign(st.cond, a.p); return json(null); }
      if (rpc === "salvar_unidade") {
        if (st.unidades.some((u) => u.codigo === a.p_codigo.trim() && u.id !== a.p_unidade)) return json({ message: `Já existe a unidade ${a.p_codigo}.`, code: "23505" }, 409);
        if (a.p_unidade) Object.assign(st.unidades.find((u) => u.id === a.p_unidade), { codigo: a.p_codigo, andar: a.p_andar, moradores: a.p_moradores });
        else st.unidades.push({ id: "u" + (st.unidades.length + 1), codigo: a.p_codigo.trim(), andar: a.p_andar, moradores: a.p_moradores });
        return json("ok");
      }
      if (rpc === "excluir_unidade") { st.unidades = st.unidades.filter((u) => u.id !== a.p_unidade); return json(null); }
      if (rpc === "cancelar_convite") { st.convites = st.convites.filter((c) => c.id !== a.p_convite); return json(null); }
      if (rpc === "remover_acesso") { st.membros = st.membros.filter((m) => m.user_id !== a.p_usuario); return json(null); }
      if (rpc === "gerar_codigo_pareamento") return json({ codigo: "482913", expira_em: new Date(Date.now() + 30 * 60e3).toISOString() });
      if (rpc === "alterar_wifi") {
        const c = st.configs.find((x) => x.sensor_id === a.p_sensor) || (st.configs.push({ sensor_id: a.p_sensor }), st.configs[st.configs.length - 1]);
        Object.assign(c, { versao: 1, wifi_ssid: a.p_ssid, pedido_em: new Date().toISOString(), entregue_em: null, resultado: null });
        return json({ versao: 1 });
      }
      if (rpc === "comandar_valvula") {
        const c = st.configs.find((x) => x.sensor_id === a.p_sensor);
        c.valvula_cmd = a.p_estado; c.valvula_versao = (c.valvula_versao || 0) + 1;
        return json({ versao: c.valvula_versao, estado: a.p_estado });
      }
      if (rpc === "remover_sensor") { st.sensores = st.sensores.filter((s) => s.id !== a.p_sensor); return json(null); }
      if (rpc === "excluir_condominio") { st.excluido = true; return json(null); }
      return json({ message: "rpc inesperada " + rpc }, 400);
    }
    if (path.endsWith("/functions/v1/convite")) {
      const a = corpo(); st.chamadas.push(["convite", a]);
      if (a.acao === "criar") {
        st.convites = st.convites.filter((c) => c.email !== a.email);
        st.convites.push({ id: "cv" + st.convites.length, email: a.email, papel: a.papel, unidade_id: a.unidade_id, unidade: st.unidades.find((u) => u.id === a.unidade_id)?.codigo ?? null, expira_em: new Date(Date.now() + 7 * 864e5).toISOString() });
        return json({ ok: true, link: `${a.origem}/app/#/convite/tok_novo_${"y".repeat(30)}`, email: a.email, enviado: false });
      }
      return json({ ok: false, erro: "ação" }, 400);
    }
    return json([]);
  });
  await p.goto(BASE + rota);
  await p.waitForTimeout(500);
  return p;
}

const texto = (p) => p.evaluate(() => document.querySelector("main").innerText);
const semRolagemLateral = (p) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const foto = async (p, nome) => FOTOS && p.screenshot({ path: `${FOTOS}/${nome}.png`, fullPage: true });
const chamou = (p, nome) => p._st.chamadas.filter(([n]) => n === nome).map(([, a]) => a);

// 1) sem login / fora da equipe
let p = await abrir({ logado: false, rota: "#/equipe/c/" + CID });
check((await texto(p)).includes("Entre para cadastrar"), "sem login deveria pedir para entrar");
await p.click("[data-eq-entrar]"); await p.waitForTimeout(200);
check(p.url().endsWith("#/entrar") && (await p.evaluate(() => sessionStorage.getItem("hm-voltar"))) === "#/equipe/c/" + CID, "entrar lembra a página de volta");
await p.context().close();
p = await abrir({ daEquipe: false });
check((await texto(p)).includes("Sem permissão"), "fora da equipe vê 'Sem permissão'");
await p.context().close();

// 2) cadastro simplificado (sem sensores) → vai para a página do condomínio
for (const largura of [375, 1280]) {
  p = await abrir({ largura, rota: "#/equipe/novo" });
  await p.waitForSelector("[data-form]");
  check(!(await p.locator("[name=prefixo_serial], [name=litros_por_pulso]").count()), `${largura}: cadastro não pede mais dados de sensor`);
  await p.click("[data-form] [type=submit]");
  check((await p.locator("[data-erro]").innerText()).includes("nome"), `${largura}: valida antes de enviar`);
  await p.fill("[name=nome]", "Residencial Primavera");
  await p.click("[data-gerar]");
  check(await p.locator(".eq-un").count() === 12, `${largura}: gerou 12 unidades`);
  await p.fill("[name=email]", "Sindico@Exemplo.com");
  check(await semRolagemLateral(p), `${largura}: formulário sem rolagem lateral`);
  await foto(p, `eq-form-${largura}`);
  await p.click("[data-form] [type=submit]");
  await p.waitForSelector("[data-gestao] [role=tablist]");
  const cad = chamou(p, "cadastrar_condominio")[0]?.p;
  check(cad && cad.unidades.length === 12 && !("gerar_sensores" in cad), `${largura}: payload do cadastro sem sensores`);
  const conv = chamou(p, "convite")[0];
  check(conv?.acao === "criar" && conv.papel === "sindico" && conv.email === "sindico@exemplo.com", `${largura}: convite do síndico pela Edge Function`);
  check(p.url().includes(`#/equipe/c/${CID}/dados`), `${largura}: foi para a página do condomínio (${p.url()})`);
  check(await p.locator(".gs-aviso input").inputValue().then((v) => v.includes("/app/#/convite/tok_novo_")), `${largura}: aviso com link do convite`);
  check(!p._erros.length, `${largura}: erros no console: ${p._erros.join(" | ")}`);
  await p.context().close();
}

// 3) gestão: dados, unidades, acessos, sensores, excluir
for (const largura of [375, 1280]) {
  p = await abrir({ largura, rota: `#/equipe/c/${CID}` });
  await p.waitForSelector("[data-dados]");
  check(await p.locator("h1").count() === 1, `${largura}: um h1`);
  await p.fill("[data-dados] [name=nome]", "Edifício Aurora");
  await p.fill("[data-dados] [name=conta_valor]", "2100");
  await p.click("[data-dados] [type=submit]"); await p.waitForTimeout(300);
  const at = chamou(p, "atualizar_condominio")[0];
  check(at?.p.nome === "Edifício Aurora" && at.p.conta_valor === 2100, `${largura}: salvou dados`);
  check((await p.locator("[data-nome]").innerText()) === "Edifício Aurora", `${largura}: título atualizado`);
  await foto(p, `gs-dados-${largura}`);

  // unidades
  await p.click("#gs-aba-unidades");
  check(p.url().endsWith("/unidades"), `${largura}: aba vai para a URL`);
  await p.fill("[data-nova] [name=codigo]", "101"); await p.click("[data-nova] [type=submit]"); await p.waitForTimeout(200);
  check((await p.locator("[data-nova] [data-erro]").innerText()).includes("Já existe"), `${largura}: unidade repetida barrada pelo banco`);
  await p.fill("[data-nova] [name=codigo]", "201"); await p.fill("[data-nova] [name=andar]", "2"); await p.click("[data-nova] [type=submit]"); await p.waitForTimeout(300);
  check(await p.locator("[data-u]").count() === 3, `${largura}: unidade adicionada`);
  await p.locator("[data-u]").first().locator("[data-editar]").click();
  await p.fill(".gs-editar [name=moradores]", "4"); await p.click(".gs-editar [type=submit]"); await p.waitForTimeout(300);
  check(p._st.unidades[0].moradores === 4, `${largura}: unidade editada`);
  await p.locator("[data-u]").last().locator("[data-excluir]").click(); await p.waitForTimeout(300);
  check(await p.locator("[data-u]").count() === 2, `${largura}: unidade excluída`);
  check(await semRolagemLateral(p) || largura < 700, `${largura}: unidades sem rolagem lateral`);

  // acessos
  await p.click("#gs-aba-acessos");
  await p.fill("[data-convidar] [name=email]", "mor@x.com");
  await p.click("[data-convidar] [type=submit]");
  check((await p.locator("[data-convidar] [data-erro]").innerText()).includes("unidade"), `${largura}: morador exige unidade`);
  await p.selectOption("[data-convidar] [name=unidade]", "u2");
  await p.click("[data-convidar] [type=submit]"); await p.waitForTimeout(400);
  check((await p.locator("[data-convidar] [data-res] input").inputValue()).includes("tok_novo_"), `${largura}: convite de morador com link`);
  check(await p.locator("[data-cancelar]").count() === 1, `${largura}: convite aparece em 'aguardando'`);
  await p.selectOption("[data-convidar] [name=papel]", "sindico");
  check(await p.locator("[data-campo-un]").isHidden(), `${largura}: síndico não pede unidade`);
  await p.locator("[data-reenviar]").click(); await p.waitForTimeout(300);
  check((await p.locator(".gs-res-linha:not([hidden]) input").inputValue()).includes("tok_novo_"), `${largura}: novo link gerado`);
  await p.locator("[data-cancelar]").click(); await p.waitForTimeout(300);
  check(p._st.convites.length === 0, `${largura}: convite cancelado`);
  await foto(p, `gs-acessos-${largura}`);

  // sensores: pareamento e Wi-Fi
  await p.click("#gs-aba-sensores");
  check(await p.locator("[data-parear] [name=lugar] option").first().textContent() === "Apto 102", `${largura}: primeira opção é a unidade sem sensor`);
  await p.click("[data-parear] [type=submit]"); await p.waitForTimeout(300);
  check((await p.locator(".gs-codigo-num strong").innerText()).replace(/\s/g, "") === "482913", `${largura}: código de pareamento na tela`);
  check(chamou(p, "gerar_codigo_pareamento")[0]?.p_unidade === "u2", `${largura}: código para a unidade certa`);
  // o sensor aparece no banco → a tela avisa
  p._st.sensores.push({ id: "s2", serial: "HM-AABBCCDDEE02", tipo: "unidade", unidade_id: "u2", ultimo_contato: null });
  await p.waitForSelector(".gs-codigo.is-ok", { timeout: 8000 }).catch(() => {});
  check(await p.locator(".gs-codigo.is-ok").count() === 1, `${largura}: detecta o pareamento`);
  await foto(p, `gs-sensores-${largura}`);
  await p.waitForTimeout(2800);
  await p.locator("[data-s]").first().locator("[data-wifi]").click();
  await p.fill(".gs-wifi [name=ssid]", "Rede Nova"); await p.fill(".gs-wifi [name=senha]", "123");
  await p.click(".gs-wifi [type=submit]");
  check((await p.locator(".gs-res-linha:not([hidden]) .form-erro").innerText()).includes("8 a 63"), `${largura}: senha de Wi-Fi curta barrada`);
  await p.fill(".gs-wifi [name=senha]", "senha-forte-1"); await p.click(".gs-wifi [type=submit]"); await p.waitForTimeout(400);
  check((await texto(p)).includes("Trocando para “Rede Nova”"), `${largura}: status da troca de Wi-Fi`);

  // válvula: aparece só no sensor que tem, fecha com confirmação e mostra "Fechando…"
  check(await p.locator("[data-valvula]").count() === 1, `${largura}: botão de válvula só no sensor com válvula`);
  check((await p.locator("[data-valvula]").innerText()).includes("Fechar água"), `${largura}: válvula aberta oferece "Fechar água"`);
  await p.click("[data-valvula]"); await p.waitForTimeout(500);
  const cmd = chamou(p, "comandar_valvula")[0];
  check(cmd?.p_sensor === "s1" && cmd.p_estado === "fechada", `${largura}: pediu para fechar a válvula do sensor certo`);
  check((await texto(p)).includes("Fechando…"), `${largura}: mostra "Fechando…" até o sensor confirmar`);
  check((await p.locator("[data-valvula]").innerText()).includes("Abrir água"), `${largura}: depois do pedido o botão vira "Abrir água"`);
  // o sensor confirma → a tela atualiza sozinha
  Object.assign(p._st.configs[0], { valvula_estado: "fechada", valvula_versao_aplicada: 1 });
  await p.waitForFunction(() => document.body.innerText.includes("Fechada"), null, { timeout: 9000 }).catch(() => {});
  check((await texto(p)).includes("Fechada") && !(await texto(p)).includes("Fechando…"), `${largura}: confirmação do sensor aparece sozinha`);
  check(await semRolagemLateral(p) || largura < 700, `${largura}: sensores sem rolagem lateral`);

  // excluir
  await p.click("#gs-aba-dados");
  check(await p.locator("[data-excluir] button").isDisabled(), `${largura}: excluir começa desligado`);
  await p.fill("[data-excluir] [name=conf]", "edifício aurora");
  await p.click("[data-excluir] button"); await p.waitForTimeout(500);
  check(p._st.excluido && p.url().endsWith("#/equipe"), `${largura}: excluiu e voltou para a lista`);
  check(!p._erros.length, `${largura}: erros no console: ${p._erros.join(" | ")}`);
  await p.context().close();
}

// 4) lista
p = await abrir({ lista: [{ id: CID, nome: "Ed. Aurora", cidade: "Taquara", criado_em: new Date().toISOString(), unidades: 12, sensores: 3, sindicos: 0, convites_pendentes: 1 }] });
check((await texto(p)).includes("Convite enviado"), "lista mostra status do síndico");
await p.click(`a[href="#/equipe/c/${CID}"]`); await p.waitForSelector("[data-dados]");
check(true, "abre o condomínio pela lista");
await p.context().close();

await b.close();
console.log(`equipe: ${ok} ok, ${falhas.length} falhas`);
for (const f of falhas) console.log(" - " + f);
process.exit(falhas.length ? 1 : 0);
