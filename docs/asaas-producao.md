# Passar a cobrança do Asaas sandbox para o Asaas real

Roteiro para virar a chave **depois** de validar tudo no sandbox. Nenhum segredo vai neste arquivo: chaves e tokens ficam só na Vercel e no `.env.local` (fora do git).

Estado em 18/12/2026: a cobrança está na branch `cobranca-asaas` e validada no sandbox (assinar, pagar, webhook → "Ativa", cancelar, reassinar). Ainda não está na `main`.

## Como a cobrança funciona

- Preço: **R$ 15 por condomínio + R$ 5 por unidade a partir da 2ª** (1 unidade incluída). A regra mora numa função só do banco, `privado.valor_mensal`. Mudar preço = nova migração (a de 18/12 `20261218100000_preco_5_por_unidade.sql` trocou R$ 3 por R$ 5).
- Assinatura mensal no Asaas com forma de pagamento livre (`UNDEFINED`): o síndico escolhe Pix, boleto ou cartão na fatura do Asaas.
- Código de meses grátis: a equipe gera em `#/equipe/codigos`; uso único; o síndico digita em Configurações → Assinatura. A 1ª cobrança vence depois dos meses grátis.
- Painel do síndico fica só na tela de Assinatura enquanto não houver plano ativo nem meses grátis. Morador e equipe não são bloqueados.
- O webhook (`/api/asaas-webhook`) é quem muda o status: pagou → `ativa`; venceu sem pagar → `inadimplente`; assinatura removida → `cancelada`.
- O valor no Asaas só é reajustado quando o síndico abre a tela de Assinatura (não há rotina automática).

## Antes de começar

- [ ] A conta de **produção** do Asaas (app.asaas.com, não o sandbox) está aprovada, com dados da empresa e conta bancária. Sem isso ela não emite cobranças.
- [ ] A migração `20261218000000_assinaturas.sql` já está aplicada no banco (foi, em 18/12/2026). Confirme: `supabase_migrations.schema_migrations` tem a versão `20261218000000`.
- [ ] Decidir quem recebe o dinheiro e a nota fiscal (fora do escopo do código).

## Passo a passo

### 1. Chave de API de produção
1. Entre em **app.asaas.com** → Integrações → Chaves de API → **Gerar chave de API**.
2. Dê um nome (ex.: `hidromonitor-producao`), deixe **saque via API desligado** e avance.
3. Digite o código SMS que chega no celular da conta (no sandbox o código é `000000`; na produção é real).
4. A chave aparece **uma única vez**. Copie direto para a Vercel (passo 2); não cole em chat, e-mail nem arquivo versionado.

### 2. Variáveis na Vercel (projeto `hidromonitor-plataforma`, ambiente **Production**)
Settings → Environment Variables. Marque as três como **Sensitive**:

| Variável | Valor |
|---|---|
| `ASAAS_API_KEY` | a chave de produção do passo 1 |
| `ASAAS_URL` | `https://api.asaas.com/v3` |
| `ASAAS_WEBHOOK_TOKEN` | um token **novo**, diferente do de teste (32+ caracteres aleatórios; serve o botão "Gerar Token" do Asaas) |

Deixe `ASAAS_URL` fora do ambiente Preview: o preview continua no sandbox por padrão.

### 3. Webhook de produção no Asaas
No Asaas de produção: Integrações → Webhooks → **Adicionar Webhook**.
- **URL:** `https://www.hidromonitor.com.br/api/asaas-webhook` (a landing repassa `/api/*` à plataforma). Não precisa do `x-vercel-protection-bypass`: ele só existia por causa do preview.
- **Token de autenticação:** o `ASAAS_WEBHOOK_TOKEN` do passo 2.
- **Versão da API:** v3. **Tipo de envio:** Não sequencial. **Fila de sincronização:** ativada.
- **E-mail de falha:** o da equipe.
- **Eventos (só estes):** `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`, `SUBSCRIPTION_INACTIVATED`, `SUBSCRIPTION_DELETED`.

### 4. Publicar o código
1. Confirme que as variáveis do passo 2 estão salvas **antes** do merge.
2. Faça o merge da branch `cobranca-asaas` na `main` (pull request no GitHub). O push na `main` publica sozinho na Vercel.
3. Se as variáveis foram criadas depois do último deploy, peça **Redeploy** de Production: variável nova só vale em deploy novo.
4. Rode `npm run test:db` e `npm run test:api` na `main` antes do merge e anote o resultado.

### 5. Primeiro teste real (baixo risco)
1. Em `#/equipe/codigos`, gere um código de 12 meses e use-o num condomínio seu: o painel deve liberar e mostrar "Grátis até <data>".
2. Num condomínio de teste seu, assine com um CPF/CNPJ real seu e **pague de verdade** a 1ª cobrança (R$ 15; R$ 18 com 2 unidades).
3. Confira: o painel vira **Ativa** em ~10 s; no Asaas, Integrações → Logs de Webhooks mostra o evento com status **200**.
4. Cancele em seguida se não quiser manter a cobrança mensal (botão "Cancelar assinatura"), e estorne o valor de teste no Asaas se quiser.

### 6. Limpeza
- [ ] Revogar no Asaas **sandbox** a chave `claude-testes-local` (Integrações → Chaves de API).
- [ ] Apagar na Vercel o **Protection Bypass for Automation** usado pelo webhook de preview (Settings → Deployment Protection) e, se não houver mais testes, o webhook do sandbox.
- [ ] Atualizar `contexto/` (`04-plataforma.md`, `06-pendencias.md`, `07-historico.md`) dizendo que a cobrança está em produção.

## Se algo der errado

| Sintoma | Provável causa | O que fazer |
|---|---|---|
| Webhook "Interrompido" ou 0 entregas | URL errada, token diferente, ou Deployment Protection | Conferir URL, token igual ao da Vercel e Redeploy |
| Webhook com 401 | `ASAAS_WEBHOOK_TOKEN` da Vercel ≠ token do Asaas | Igualar os dois e fazer Redeploy |
| Paga e o painel não vira "Ativa" | Webhook não chegou ou evento não marcado | Ver Logs de Webhooks no Asaas; reenviar o evento |
| Erro "chave de API inválida" | Chave de sandbox com `ASAAS_URL` de produção (ou o contrário) | Chave e URL têm que ser do mesmo ambiente |
| Valor da cobrança diferente do plano | Unidades mudaram depois de assinar | O síndico abre Configurações → Assinatura (sincroniza); a cobrança aberta é atualizada |
| Síndico preso na tela de Assinatura | Sem plano e sem código | Gerar código em `#/equipe/codigos` ou conferir o status em `assinaturas` |
| Erro 500 do Asaas logo após criar a assinatura | Instabilidade passageira do sandbox | O código repete 1× consultas e alterações; criar assinatura se repete pelo botão |

## Voltar atrás (rollback)
1. Remova o webhook de produção no Asaas (ou desative-o).
2. Na Vercel, reverta o deploy de Production para o anterior (Deployments → o anterior → Promote to Production). A migração do banco pode ficar: as tabelas novas não são usadas pelo painel antigo.
3. Assinaturas já criadas no Asaas real continuam cobrando: cancele-as no painel do Asaas.

## Limites conhecidos
- Código grátis sem limite de tentativas (10 caracteres aleatórios).
- Valor só reajusta ao abrir a tela de Assinatura.
- "Inadimplente" tem teste automático, mas não foi forçado ao vivo no sandbox (o Asaas recusa cobrança com vencimento passado).
- O código grátis ainda não foi testado ao vivo no preview (falta código no banco ou login da equipe).
