// Telas públicas: entrar, aceitar convite, nova senha e "sem acesso".
// Com o Supabase configurado, o formulário entra de verdade; os botões de
// demonstração continuam disponíveis para quem só quer conhecer o painel.
import { estado, salvar } from "../store.js";
import { icon, esc, toast } from "../util.js";
import { supa, supabaseConfigurado, chamarConvite } from "../supabase.js";

const entrou = () => window.dispatchEvent(new Event("hm:entrou"));

const MENSAGENS = {
  "Invalid login credentials": "E-mail ou senha incorretos.",
  "Email not confirmed": "Confirme o seu e-mail antes de entrar.",
};
const traduz = (m) => MENSAGENS[m] || "Não foi possível entrar agora. Tente de novo em instantes.";

function marca() {
  return `<a class="brand" href="/" aria-label="HidroMonitor, voltar ao site">
    <img src="/img/logo-mark.webp" width="44" height="44" alt="" />
    <span class="wordmark"><span class="w-hidro">Hidro</span><span class="w-monitor">Monitor</span></span>
  </a>`;
}
function arte() {
  return `<figure class="login-art" aria-hidden="true">
    <img src="/models/hidrometro-cima.webp" width="1200" height="1200" alt="" />
    <figcaption>Cada pulso do hidrômetro vira um número no painel.</figcaption>
    <div class="wave wave-foot login-wave" data-wave="fill"></div>
  </figure>`;
}

export function login() {
  const real = supabaseConfigurado();
  return {
    titulo: "Entrar",
    html: `
    <main id="conteudo" class="login" tabindex="-1">
      <section class="login-card" aria-labelledby="login-title">
        ${marca()}
        <h1 id="login-title" class="login-h"><span>Entre no</span> <span>seu painel.</span></h1>
        <p class="muted">Síndicos veem o prédio inteiro. Moradores veem o consumo da própria unidade.</p>

        <form class="form" data-login novalidate>
          <label class="field"><span>E-mail</span><input type="email" name="email" autocomplete="email" required placeholder="voce@email.com" ${real ? "" : "disabled"} /></label>
          <label class="field"><span>Senha</span><input type="password" name="senha" autocomplete="current-password" required placeholder="••••••••" ${real ? "" : "disabled"} /></label>
          <p class="form-erro" data-erro role="alert" hidden></p>
          <button class="btn btn-block" type="submit" ${real ? "" : 'disabled aria-describedby="login-aviso"'}>Entrar ${icon("seta", "ic arrow")}</button>
          ${real
            ? `<button type="button" class="link-btn" data-esqueci>Esqueci minha senha</button>`
            : `<p id="login-aviso" class="hint">O acesso com e-mail ainda não está configurado neste endereço. Use a demonstração.</p>`}
        </form>

        <div class="demo-pick" role="group" aria-labelledby="demo-title">
          <p id="demo-title" class="eyebrow">Ou conheça com dados de exemplo</p>
          <button type="button" class="pick" data-perfil="sindico">
            ${icon("unidades")}<span><strong>Entrar como síndico</strong><small>Residencial Exemplo · 12 unidades</small></span>${icon("seta", "ic arrow")}
          </button>
          <button type="button" class="pick" data-perfil="morador">
            ${icon("gota")}<span><strong>Entrar como morador</strong><small>Apto 202 · com um alerta aberto</small></span>${icon("seta", "ic arrow")}
          </button>
        </div>
      </section>
      ${arte()}
    </main>`,
    montar(root) {
      root.querySelectorAll("[data-perfil]").forEach((b) =>
        b.addEventListener("click", () => {
          estado.perfil = b.dataset.perfil;
          salvar();
          try { localStorage.setItem("hm-modo", "demo"); } catch { /* sem armazenamento */ }
          location.hash = estado.perfil === "sindico" ? "#/s" : "#/m";
        }));
      const form = root.querySelector("[data-login]");
      const erro = root.querySelector("[data-erro]");
      const mostrarErro = (m) => { erro.textContent = m; erro.hidden = !m; };
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!real) return;
        const email = form.email.value.trim(), senha = form.senha.value;
        if (!email || !senha) { mostrarErro("Preencha e-mail e senha."); return; }
        const btn = form.querySelector("[type=submit]");
        btn.disabled = true; mostrarErro("");
        const { error } = await supa().auth.signInWithPassword({ email, password: senha });
        btn.disabled = false;
        if (error) { mostrarErro(traduz(error.message)); return; }
        entrou();
      });
      root.querySelector("[data-esqueci]")?.addEventListener("click", async () => {
        const email = form.email.value.trim();
        if (!email) { mostrarErro("Digite o seu e-mail acima e clique de novo em “Esqueci minha senha”."); form.email.focus(); return; }
        const { error } = await supa().auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/app/` });
        mostrarErro("");
        toast(error ? "Não foi possível enviar agora. Tente em instantes." : "Se houver uma conta com esse e-mail, chega um link para criar uma senha nova.");
      });
    },
  };
}

/** #/convite/<token>: a pessoa convidada cria a senha. */
export function convite(token) {
  return {
    titulo: "Aceitar convite",
    html: `
    <main id="conteudo" class="login" tabindex="-1">
      <section class="login-card" aria-labelledby="conv-title">
        ${marca()}
        <h1 id="conv-title" class="login-h"><span>Seu acesso ao</span> <span>painel de água.</span></h1>
        <div data-estado><p class="muted" role="status">Conferindo o convite…</p></div>
      </section>
      ${arte()}
    </main>`,
    montar(root) {
      const caixa = root.querySelector("[data-estado]");
      const falha = (m) => { caixa.innerHTML = `<p class="form-erro" role="alert">${esc(m)}</p><p><a class="link-btn" href="#/entrar">Ir para a tela de entrar</a></p>`; };
      if (!supabaseConfigurado()) { falha("O acesso ainda não está configurado neste endereço."); return; }
      chamarConvite({ acao: "ver", token })
        .catch((e) => ({ erroMsg: e.message }))
        .then((j) => {
          if (j.erroMsg) return falha(j.erroMsg.charAt(0).toUpperCase() + j.erroMsg.slice(1) + ".");
          const onde = j.unidade ? `Apto ${j.unidade} · ${j.condominio}` : j.condominio;
          caixa.innerHTML = `
            <p class="muted">Convite para <strong>${esc(onde)}</strong>, como ${j.papel === "sindico" ? "síndico" : "morador"}.</p>
            <form class="form" data-aceitar novalidate>
              <label class="field"><span>E-mail</span><input type="email" value="${esc(j.email)}" disabled /></label>
              <label class="field"><span>Seu nome</span><input type="text" name="nome" autocomplete="name" maxlength="80" /></label>
              <label class="field"><span>${j.conta_existente ? "Sua senha atual" : "Crie uma senha"}</span><input type="password" name="senha" autocomplete="${j.conta_existente ? "current-password" : "new-password"}" minlength="8" required /></label>
              <p class="hint">${j.conta_existente ? "Você já tem conta com esse e-mail: use a senha de sempre. O novo acesso é somado ao que você já tem." : "Pelo menos 8 caracteres."}</p>
              <p class="form-erro" data-erro role="alert" hidden></p>
              <button class="btn btn-block" type="submit">Entrar no painel ${icon("seta", "ic arrow")}</button>
            </form>`;
          const f = caixa.querySelector("[data-aceitar]");
          const erro = caixa.querySelector("[data-erro]");
          f.addEventListener("submit", async (e) => {
            e.preventDefault();
            const senha = f.senha.value;
            if (senha.length < 8) { erro.textContent = "A senha precisa de pelo menos 8 caracteres."; erro.hidden = false; return; }
            const btn = f.querySelector("[type=submit]"); btn.disabled = true; erro.hidden = true;
            let resp;
            try { resp = await chamarConvite({ acao: "aceitar", token, senha, nome: f.nome.value }); }
            catch (err) { btn.disabled = false; erro.textContent = err.message || "Não foi possível aceitar o convite."; erro.hidden = false; return; }
            const { error } = await supa().auth.signInWithPassword({ email: resp.email, password: senha });
            if (error) {
              btn.disabled = false;
              erro.textContent = resp.existente ? "Acesso liberado. Entre com a senha que você já usa." : "Conta criada, mas não foi possível entrar agora. Use a tela de entrar.";
              erro.hidden = false; return;
            }
            history.replaceState(null, "", location.pathname + location.search); // tira o token da barra de endereço
            entrou();
          });
        })
        .catch(() => falha("Não foi possível conferir o convite agora. Tente de novo em instantes."));
    },
  };
}

/** #/nova-senha: depois do link de "esqueci minha senha". */
export function novaSenha() {
  return {
    titulo: "Nova senha",
    html: `
    <main id="conteudo" class="login" tabindex="-1">
      <section class="login-card" aria-labelledby="ns-title">
        ${marca()}
        <h1 id="ns-title" class="login-h"><span>Crie uma</span> <span>senha nova.</span></h1>
        <form class="form" data-nova novalidate>
          <label class="field"><span>Senha nova</span><input type="password" name="senha" autocomplete="new-password" minlength="8" required /></label>
          <p class="form-erro" data-erro role="alert" hidden></p>
          <button class="btn btn-block" type="submit">Salvar e entrar ${icon("seta", "ic arrow")}</button>
        </form>
      </section>
      ${arte()}
    </main>`,
    montar(root) {
      const f = root.querySelector("[data-nova]");
      const erro = root.querySelector("[data-erro]");
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!supabaseConfigurado()) return;
        if (f.senha.value.length < 8) { erro.textContent = "A senha precisa de pelo menos 8 caracteres."; erro.hidden = false; return; }
        const { error } = await supa().auth.updateUser({ password: f.senha.value });
        if (error) { erro.textContent = "O link expirou. Peça outro em “Esqueci minha senha”."; erro.hidden = false; return; }
        toast("Senha alterada.");
        entrou();
      });
    },
  };
}

/** Logado, mas sem condomínio ligado à conta. */
export function semAcesso() {
  return {
    titulo: "Sem acesso",
    html: `
    <main id="conteudo" class="login" tabindex="-1">
      <section class="login-card" aria-labelledby="sa-title">
        ${marca()}
        <h1 id="sa-title" class="login-h"><span>Quase lá.</span></h1>
        <p class="muted">${esc(semAcesso.motivo || "Sua conta ainda não está ligada a nenhum condomínio. Peça um convite ao síndico.")}</p>
        <button type="button" class="btn" data-sair-sa>Sair e voltar</button>
      </section>
      ${arte()}
    </main>`,
    montar(root) {
      root.querySelector("[data-sair-sa]").addEventListener("click", async () => {
        if (supabaseConfigurado()) await supa().auth.signOut().catch(() => {});
        estado.perfil = null; salvar();
        location.hash = "#/entrar";
      });
    },
  };
}
