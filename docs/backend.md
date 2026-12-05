# Backend do HidroMonitor

```
ESP32 (pulsos/min) ──HTTPS──▶ /api/pulsos ──▶ Supabase: registrar_pulsos()
                                                 leituras → consumo_hora
pg_cron (a cada 10 min) ──▶ rodar_ciclo_alertas() ──▶ avaliar_alertas()
        └─ alerta novo ──pg_net──▶ /api/notificar ──▶ e-mail (Resend)
Painel /app ──supabase-js + RLS──▶ tabelas e funções (tempo real em consumo_hora/alertas)
Síndico/equipe ──▶ Edge Function "convite" (Supabase) ──▶ e-mail com link (ou link para copiar) ──▶ aceitar (cria a conta)
```

## Banco (`supabase/migrations/20261111200000_medicao.sql`)
| Tabela | O que guarda |
|---|---|
| `condominios` | nome, fuso, dia de fechamento, valor da conta, % da área comum, `regras` dos alertas |
| `unidades` | apartamentos (código, andar, moradores) |
| `membros` | quem acessa qual condomínio: `sindico` ou `morador` (com a unidade) |
| `equipe` | equipe HidroMonitor (vê tudo, cadastra) |
| `convites` | convites por e-mail (só o hash do token) |
| `sensores` | um por hidrômetro + o medidor geral (`tipo = 'geral'`) |
| `sensor_chaves` | hash da chave de cada aparelho — nenhum usuário lê |
| `leituras` | contagem bruta por minuto (chave sensor+início: reenvio não duplica) |
| `consumo_hora` | litros por hora — o que o painel e os alertas leem |
| `alertas` / `notificacoes` | alertas (no máximo um aberto por tipo e alvo) e e-mails enviados |

Acesso (RLS): o síndico vê o próprio condomínio inteiro; o morador vê só a própria unidade, o sensor dela, os alertas dela e números agregados do prédio (`resumo_predio`). O papel `anon` não tem permissão em nada.

### Alertas (`avaliar_alertas`)
- **Vazamento** (crítico): consumo em N horas seguidas da madrugada (0h–6h, fuso do condomínio). N = `regras.fluxo_continuo_horas`.
- **Acima do padrão**: média dos últimos 7 dias X% acima da média dos 23 anteriores (precisa de 14 dias de histórico).
- **Sem sinal**: sensor sem contato há mais de `regras.sem_sinal_horas`. Fecha sozinho quando o sensor volta.
- **Perda**: medidor geral `regras.perda_pct`% acima da soma das unidades no dia.

## Instalação

1. **Login e vínculo** (uma vez):
   ```bash
   npx supabase login
   npx supabase link --project-ref yqdpgohedxwzkghvjeca
   ```
2. **Aplicar a migração:** `npx supabase db push`
3. **Extensões:** no painel do Supabase, Database → Extensions, confirme `pg_cron` e `pg_net` ligadas. A migração tenta ativar e agendar sozinha; se não tiver permissão, ative por lá e rode no SQL Editor:
   ```sql
   SELECT cron.schedule('hidromonitor-alertas', '*/10 * * * *', 'SELECT public.rodar_ciclo_alertas()');
   ```
4. **Segredos no Vault** (SQL Editor), para o banco chamar `/api/notificar`:
   ```sql
   SELECT vault.create_secret('https://hidromonitor.vercel.app', 'hm_app_url');
   SELECT vault.create_secret('<o mesmo valor de NOTIFICAR_SEGREDO>', 'hm_notificar_segredo');
   ```
5. **Variáveis no Vercel:** todas as do `.env.example`. Depois, um novo deploy.
6. **Cadastrar um condomínio:** pelo painel, em `/app/#/equipe` (só contas da tabela `equipe`). Unidades, acessos e sensores ficam em cada condomínio; os sensores entram pelo pareamento (veja `docs/esp32-pareamento.md`). O script `npm run cadastrar` continua existindo para cadastros em lote com chaves HTTPS.
7. **Testar sem hardware:** `npm run simular -- cadastros/meu-predio.chaves.json --passado 48`.

## Testes
- `npm run test:db` — a migração num Postgres embutido (PGlite): entrada de pulsos, regras de acesso por papel e os quatro alertas.
- `npm run test:api` — validação e segurança das funções em `api/`; `/api/pulsos` ponta a ponta até o banco.

## Painel (/app) ligado ao banco
- `src/app/supabase.js`: cliente do navegador (chave *publishable*; sem as variáveis `VITE_SUPABASE_*` o painel funciona só em demonstração).
- `src/app/fonte.js`: `buscarReal()` lê o que a RLS libera para o usuário e `montarDados()` converte para o mesmo formato da demonstração (`data.js`). As telas não sabem de onde vêm os dados.
- `src/app/store.js`: as ações gravam no banco no modo real: status de alerta (`mudar_status_alerta`), valor da conta e área comum, regras e dados do prédio.
- Login por e-mail e senha, "esqueci a senha" (link volta para `/app/` com PKCE), tela de convite `#/convite/<token>` e "sem acesso".
- Tempo real: mudanças em `consumo_hora`, `alertas` e `sensores` redesenham o painel (em lote, a cada ~4 s).
- Na tela da unidade, o síndico vê quem tem acesso e convida moradores por e-mail.
- `npm run test:fonte` testa a conversão com linhas simuladas do banco.

## Colocar no ar (checklist)
1. Vercel → Settings → Environment Variables: todas as do `.env.example`, inclusive `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` (precisam estar lá **antes** do build).
2. Supabase → Authentication → URL Configuration: *Site URL* `https://hidromonitor.vercel.app` e, em *Redirect URLs*, `https://hidromonitor.vercel.app/app/`.
3. Vault (passo 4 da instalação) com `hm_app_url` e `hm_notificar_segredo`.
4. Cadastrar o condomínio (passo 6) e abrir o link do convite do síndico.
