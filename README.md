# HidroMonitor — Plataforma Web & Website

Repositório da **plataforma web** (painel do síndico e do morador), **APIs serverless**, **schema/migrations Supabase** e **landing page** do HidroMonitor.

---

## Estrutura do Repositório

```text
plataforma/
├── app/                     # Entrada HTML da plataforma (/app/)
├── src/
│   ├── app/                 # Código da plataforma (SPA modular em JS)
│   │   ├── views/           # Telas: login, síndico, morador, gestão, equipe, válvulas
│   │   ├── charts.js        # Gráficos SVG (barras, anel, sparkline, proporção)
│   │   ├── widgets.js       # Grade de widgets configuráveis do painel
│   │   ├── store.js         # Estado da aplicação, rateio e regras de alertas
│   │   ├── supabase.js      # Cliente Supabase (browser) e chamadas de convite
│   │   └── data.js / util.js / fonte.js / main.js / app.css
│   ├── tokens.css           # Design tokens compartilhados (cores, tipografia, espaçamento)
│   ├── waves.css / waves.js # Efeito visual compartilhado entre app e landing
├── landing/                 # Website / Landing page (/landing/, reescrita para / no Vercel)
│   ├── index.html
│   ├── main.js / sections.js / motion.js / pose.js
│   ├── meter3d.js / gpu-worker.js # Cena 3D interativa (Three.js + WebGL worker)
│   └── styles.css
├── api/                     # Funções Serverless (Vercel)
│   ├── _lib/                # Helpers server-side (Supabase admin, e-mail, funil)
│   ├── convites.js          # Listagem/criação de convites
│   ├── convites/aceitar.js  # Aceite de convite e vínculo de usuário
│   ├── funil.js             # Captação de leads da landing
│   ├── sugestao.js          # Envio de sugestões (/sugestao)
│   ├── notificar.js         # Disparo de alertas via Resend (chamado pelo pg_net)
│   └── pulsos.js            # Endpoint de ingestão de medições
├── supabase/
│   ├── config.toml          # Configuração do projeto Supabase
│   ├── functions/convite/   # Edge Function para fluxo de convites
│   └── migrations/          # Histórico SQL (medições, condomínios, RLS, válvulas, alertas, OTA)
├── public/                  # Assets estáticos servidos na raiz (ícones, .glb, .webp, /sugestao/)
├── scripts/                 # Scripts operacionais e verificações automatizadas
├── tests/                   # Suítes de teste (db com PGlite, api, app e landing Playwright)
├── vite.config.js           # Build multi-entrada: /landing/ e /app/
├── vercel.json              # Configuração de build/output e rewrite / -> /landing/index.html
└── .env.example             # Modelo de variáveis de ambiente
```

---

## Plataforma (`/app/`)

A plataforma é uma SPA em JavaScript modular sem framework pesado, construída com **Vite** e integrada ao **Supabase** (Auth + Postgres com Row Level Security + Realtime/RPCs). A navegação interna usa rotas por hash (`#/login`, `#/sindico`, `#/morador`, `#/gestao`, `#/equipe`, `#/valvulas`).

### Módulos principais (`src/app/`)
- **Autenticação e Convites (`views/login.js`, `views/equipe.js`, `supabase.js`):** login via Supabase Auth e onboarding de síndicos, equipe e moradores por links de convite (`api/convites*` e `supabase/functions/convite`).
- **Painel do Síndico (`views/sindico.js`):** visão consolidada do condomínio, consumo por unidade, fechamento de conta e **rateio de área comum**, histórico e tratamento de alertas de vazamento.
- **Painel do Morador (`views/morador.js`):** consumo diário/mensal da unidade em litros e $\text{m}^3$, projeção de conta, proporção de uso e alertas individuais.
- **Gestão e Pareamento (`views/gestao.js`):** cadastro e administração de unidades, medidores e pareamento de dispositivos.
- **Controle de Válvulas (`views/valvulas.js`):** acompanhamento e comando de abertura/fechamento de válvulas associadas às unidades.
- **Estado, Gráficos e Widgets (`store.js`, `charts.js`, `widgets.js`):** cálculos de rateio (`area_comum_pct`), agregações de consumo, gráficos SVG leves e cards reordenáveis/configuráveis.

---

## APIs Serverless (`api/`) e Banco (`supabase/`)

- **Banco de Dados (`supabase/migrations/`):** define tabelas de condomínios, unidades, medidores, leituras/medições, alertas, válvulas, convites, funil de sugestões e políticas RLS para isolar os dados por condomínio e unidade.
- **Notificações (`api/notificar.js`):** endpoint protegido por segredo compartilhado (`NOTIFICAR_SEGREDO`) acionado pelo banco (`pg_net`) para envio de e-mails transacionais via **Resend**.
- **APIs da Plataforma (`api/convites*.js`, `api/pulsos.js`):** operam com `SUPABASE_SERVICE_ROLE_KEY` apenas no servidor (`api/_lib/servidor.js`).

---

## Landing Page (`/landing/`)

A landing page institucional e o funil de captação ficam isolados em `landing/`, compartilhando apenas `src/tokens.css`, `src/waves.css` e `src/waves.js` com a plataforma:
- **Rota no build:** `/landing/` (no **Vercel**, `vercel.json` faz rewrite de `/` para `/landing/index.html`).
- **Experiência 3D:** `meter3d.js` carrega `/models/hidrometro.glb` apenas quando `gpu-worker.js` detecta aceleração WebGL por hardware; caso contrário, utiliza fallback em imagens `.webp`.
- **Página de sugestão:** `public/sugestao/index.html` integrada com `api/sugestao.js`.

---

## Desenvolvimento Local e Testes

### 1. Variáveis de ambiente
Copie `.env.example` para `.env` e preencha as credenciais do Supabase e (opcionalmente) Resend:
```bash
cp .env.example .env
```

### 2. Instalação e execução
```bash
npm ci
npm run dev
```
- Plataforma: `http://localhost:5173/app/`
- Landing page: `http://localhost:5173/landing/`

### 3. Build e verificações
```bash
npm run build        # Gera dist/landing/ e dist/app/
npm run preview      # Sobe preview local na porta 4173
npm run test:db      # Testes de migrations/regras SQL em PGlite
npm run test:api     # Testes dos endpoints em api/
npm run test:fonte   # Testes de fonte de dados do app
npm run test:painel  # Verificações de painel, widgets e toque
npm test             # Build + testes E2E da landing (Playwright)
```