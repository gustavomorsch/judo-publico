# Decisão: Envio assistido pelo WhatsApp do dono (COM.2)

- **Data:** 2026-12-17
- **Card:** COM.2 (`t_a47ad646`), bloco `comunicacao`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** Dados pessoais (telefone e texto de mensagem), migrations (`0112` e `0113`), RLS, fluxo LGPD do titular e link externo (`https://wa.me/...`).
- **Relacionadas:** COM.1 (`2026-12-14-modelos-de-mensagem.md`), DOC.3 (`2026-12-02-pendencias-de-aceite.md`), DIN.13 (`2026-12-14-contas-a-pagar.md`), PES.2 (`2026-11-27-responsaveis-e-familia.md`).

## 1. Contexto

O card COM.2 implementa a feature COM-01: permitir que o dono envie 20 mensagens personalizadas em até 3 minutos usando o próprio WhatsApp, sem digitar uma por uma. Outros blocos (como DIN.15, lembretes de pagamento) passam a preparar mensagens pelo serviço `comunicacao.prepararMensagem`, que resolve o texto a partir dos modelos do COM.1, garante idempotência por chave no espaço e recusa destinatários sem telefone.

## 2. Opções avaliadas e escolhas

### 2.1 Papel mínimo e RLS de `public.mensagens`

- **Escolha: `dono` (e `rahz`) na API, na tela e na RLS, com zero linhas para `equipe`.**
  - Motivo: o DIN.15 vai preparar lembretes de cobrança nesta mesma fila, e a regra de negócio (PR-11) proíbe que a equipe veja dados financeiros. Aplicar `privado.papel_atual() IN ('dono', 'rahz')` na RLS de `mensagens` e numa política restritiva para eventos `comunicacao.mensagem_*` em `public.eventos` garante defesa em profundidade no banco.
  - `app_sistema` fica sem privilégios em `mensagens` neste card (privilégio mínimo); quando DIN.15 criar a rotina diária de lembretes, receberá `SELECT` e `INSERT` restritos ao espaço ativo naquele card.
  - `DELETE` e `TRUNCATE` são revogados de `app_usuario`; a remoção de dados pessoais acontece apenas pelo fluxo LGPD (`privado.apagar_dados_titular_bloco`).

### 2.2 Bloco `comunicacao` fora de `BLOCOS`

- **Escolha: manter a decisão do COM.1**, com as rotas de `/api/comunicacao/mensagens` e `/api/demo/mensagens/preparar` classificadas em `CLASSIFICACAO_ROTAS` sob `bloco: 'nucleo'` e `papelMinimo: 'dono'`.
  - No fluxo LGPD (`src/servidor/dados-titular.ts`), `comunicacao` entra em `BLOCOS_TITULAR` e é exportado sempre que `nucleo` está ligado, evitando omitir mensagens pessoais na exportação do titular.

### 2.3 "Desfazer" por 10 segundos e fila sem sinal (`src/web/fila/`)

- **Opções avaliadas:**
  - **Opção A (escolhida): gravar `enviada` na hora no servidor (`POST /api/comunicacao/mensagens/:id/enviar`, com `keepalive: true`) e reverter via `POST /api/comunicacao/mensagens/:id/desfazer` durante a janela de 10 segundos.**
  - **Opção B:** segurar o envio no navegador por 10 segundos em `setTimeout` e só gravar no banco depois do prazo.
- **Motivos da escolha:**
  1. Ao tocar em "Enviar", o celular troca imediatamente da PWA para o aplicativo WhatsApp (`https://wa.me/...`). Em Safari iOS e Chrome Android, abas em segundo plano têm timers suspensos; atrasar o `POST` em 10 segundos correria risco real de perder a marcação de enviada quando o dono troca de app ou fecha a tela.
  2. Gravar na hora com `keepalive: true` garante consistência no banco mesmo numa sequência rápida de 20 envios; o botão "Desfazer" fica visível por 10 segundos (e continua acessível numa barra compacta mesmo após avançar para "Próxima" antes do fim dos 10s). O servidor aceita o desfazer com 5 segundos de tolerância de latência sobre os 10 segundos (15 segundos totais em `enviada_em`) e recusa com `409` após o prazo.
  3. **Sobre `src/web/fila/` (sem sinal):** não usamos a fila IndexedDB para mensagens. O guia da stack limita o modo sem sinal à chamada e observação, a regra de segurança proíbe gravar telefone ou dados pessoais no IndexedDB, e abrir o WhatsApp para envio já depende de conectividade no celular.

### 2.4 Fluxo sequencial "Enviar" e "Próxima" sem bloqueio de pop-up

- O botão "Enviar" é um link real `<a href="https://wa.me/..." target="_blank" rel="noopener noreferrer">` que atualiza o parâmetro `?text=` ao vivo enquanto o dono ajusta o texto na tela (reaproveitando `gerarLinkWhatsApp` de `src/lib/organizacoes.ts`).
- Ao clicar em "Enviar", o navegador abre o WhatsApp no mesmo gesto do usuário (sem bloqueio de pop-up no Safari iOS) e dispara `POST /api/comunicacao/mensagens/:id/enviar` (salvando o texto ajustado na mesma requisição, se alterado).
- O cartão muda no lugar para "Marcada como enviada", exibindo "Próxima" (que abre imediatamente a mensagem seguinte da fila sem voltar à lista) e "Desfazer" por 10 segundos.

## 3. Modelo de dados e contratos

- **Tabela `public.mensagens` (migration `0112_comunicacao_mensagens.sql`):**
  - Colunas: `id`, `espaco_id`, `pessoa_id`, `telefone`, `modelo_chave`, `texto_final`, `origem_bloco`, `origem_id`, `canal` (`whatsapp_assistido`), `situacao` (`preparada` ou `enviada`), `chave_idempotencia`, `preparada_em`, `enviada_em`, `criado_em`, `atualizado_em`.
  - Restrições: `UNIQUE (espaco_id, id)`, `UNIQUE (espaco_id, chave_idempotencia)`, FK para `espacos(id)`, FK composta `(espaco_id, pessoa_id)` para `pessoas(espaco_id, id)`, índices por `(espaco_id, situacao, preparada_em, id)`, `(espaco_id, origem_bloco, situacao, preparada_em, id)` e `(espaco_id, pessoa_id)`, e `CHECK` com `NOT NULL` em `canal`, `situacao` e consistência entre `situacao` e `enviada_em`.
- **RLS, gatilhos e LGPD (migration `0113_rls_mensagens.sql`):**
  - RLS habilitada, `GRANT SELECT, INSERT, UPDATE` apenas para `app_usuario` (`dono` e `rahz`), gatilhos `impedir_troca_de_espaco` e `definir_atualizado_em`, política restritiva para eventos `comunicacao.mensagem_*`, e inclusão de `mensagens` em `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco` (`WHEN 'comunicacao'`).
- **Serviço (`src/blocos/comunicacao/mensagens.ts`, exportado em `index.ts`):**
  - `prepararMensagem` e `prepararMensagemNoBanco({ pessoaId, modelo, variaveis, origem, chave })`: valida entrada, exige telefone devolvendo `"Sem telefone: <nome>"` (nunca gravado em log ou Sentry), reaproveita `obterTextoModeloNoBanco` e as variáveis obrigatórias do COM.1, insere com `ON CONFLICT (espaco_id, chave_idempotencia) DO NOTHING` e devolve a linha existente sem duplicar.
  - `listarMensagens`, `atualizarTextoMensagem`, `marcarMensagemEnviada`, `desfazerEnvioMensagem` e `prepararMensagensTesteDemo`.
- **Rotas API (`src/blocos/comunicacao/rotas-mensagens.ts`):**
  - `GET /api/comunicacao/mensagens` (aceita `situacao`, `origem`, `limite`), `PATCH /api/comunicacao/mensagens/:id`, `POST /api/comunicacao/mensagens/:id/enviar`, `POST /api/comunicacao/mensagens/:id/desfazer`.
  - `POST /api/demo/mensagens/preparar`: somente em `desenvolvimento` e `teste` (`404` em produção), prepara 5 mensagens de teste usando o serviço real.
- **Tela (`src/web/mensagens-enviar.tsx`, rota `/mensagens`):**
  - Carregada via `React.lazy`, restrita a `dono`, suporta filtro `?origem=` (pronto para DIN.15), exibe os quatro estados (carregando, erro com "Tentar de novo", vazio e sucesso) e funciona sem rolagem horizontal em 375 px.

## 4. Decisões para o Gustavo

1. **Papel mínimo `dono` na tela, rotas e RLS de `mensagens` (e eventos `comunicacao.mensagem_*`):** restringimos `equipe` (zero linhas no banco e 403 na API) porque DIN.15 preparará lembretes de pagamento nesta mesma tabela.
2. **Bloco `comunicacao` mantido fora de `BLOCOS` (sob `nucleo`):** seguimos o precedente do COM.1; no fluxo LGPD, `comunicacao` é sempre exportado quando `nucleo` está ligado.
3. **"Desfazer" grava `enviada` na hora e reverte em até 10 segundos (com 5s de tolerância de rede no servidor), sem usar `src/web/fila/`:** protege contra perda de estado ao alternar para o WhatsApp no celular e respeita a regra de não gravar telefone/texto pessoal no IndexedDB.
4. **Atualização do teste `dados-titular.test.ts` (CA1):** incluímos `'comunicacao'` nas chaves esperadas de `exportado.blocos` nos dois cenários do CA1, pois o bloco passou a guardar dados pessoais de titulares e precisa constar na exportação LGPD sempre que `nucleo` estiver ativo.
5. **Dependências novas:** nenhuma.

## 5. Fora do escopo

- Envio automático pela API oficial do WhatsApp (COM.4, V2).
- Recebimento e resposta dentro do sistema (o dono responde no próprio WhatsApp).
- Rotina automática de lembretes de cobrança (DIN.15).
