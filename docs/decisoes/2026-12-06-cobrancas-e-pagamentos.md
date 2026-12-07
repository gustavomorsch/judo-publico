# Decisão: Cobranças e pagamentos (DIN.6)

- **Data:** 2026-12-06
- **Card:** DIN.6 (`t_a630862d`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migrations (`0090`, `0091` e `0092`), RLS por papel (`privado.pode_ver_dinheiro()` para `app_usuario` e zero privilégios para `app_sistema`, `app_auth` e `app_publico`), gatilhos adiados de integridade financeira, dados do titular (LGPD) e rotas de demonstração restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`), DIN.2 (`2026-12-05-descontos-e-bolsas.md`), DIN.4 (`2026-12-05-plano-de-cada-aluno.md`), NUC.14 (`2026-11-30-dados-do-titular.md`), PR-11 e PR-12 confirmadas em 05/12/2026.

## 1. Contexto e objetivo

Implementa a base de dados, serviços, eventos, regras LGPD e rotas de demonstração de DIN-03 e DIN-04: cada cobrança devida e cada recebimento ficam registrados em centavos inteiros com o valor do dia, a situação (`aberta`, `parcial`, `paga`, `cancelada`) é sempre recalculada pelo serviço a partir dos recebimentos, o estado do provedor (`criada`, `confirmada`, `recebida`) permanece separado da situação e o atraso é sempre calculado na leitura no fuso do espaço, nunca gravado à mão.

## 2. Decisões tomadas

### 2.1 Modelo de dados (`drizzle/0090_dinheiro_cobrancas_e_pagamentos.sql`) e fronteira entre blocos

- Seguindo o padrão da DIN.4 (`criarTabelaAssinaturas`), criamos `criarTabelaCobrancas(refs?)`, `criarTabelaCobrancaItens(refs?)` e `criarTabelaRecebimentos(refs?)` em `src/blocos/dinheiro/esquema.ts` e ligamos a FK composta externa para `pessoas` exclusivamente em `src/servidor/esquema.ts`. A FK composta `recebimentos (espaco_id, registrado_por) -> membros (espaco_id, usuario_id)` usa `membros` importado de `../nucleo/index.ts` (padrão da `presenca`). O bloco `dinheiro` não importa tabelas de `pessoas`.
- **`public.cobrancas`:**
  - Colunas: `id` (UUIDv7 PK), `espaco_id`, `pagador_id` (obrigatório em `aberta` e `parcial`; anulável apenas em `paga` e `cancelada` para exclusão LGPD), `vencimento` (`date`), `valor_total_centavos` (`integer`, `1..1000000000`), `situacao` (`'aberta'`, `'parcial'`, `'paga'`, `'cancelada'`), `estado_provedor` (nulo ou `'criada'`, `'confirmada'`, `'recebida'`), `id_externo` (opcional, `1..120`, índice único parcial `(espaco_id, id_externo) WHERE id_externo IS NOT NULL`), `link_pagamento` (opcional, `1..500`), `motivo_cancelamento` (lista fechada, obrigatório se e somente se `situacao = 'cancelada'`), `criado_em`, `atualizado_em`.
  - Chave composta `UNIQUE (espaco_id, id)`, FKs compostas (`ON DELETE RESTRICT`) e índices de leitura `(espaco_id, situacao, vencimento, id)`, `(espaco_id, pagador_id, vencimento DESC, id DESC)` e `(espaco_id, vencimento DESC, id DESC)`.
- **`public.cobranca_itens`:**
  - Colunas: `id` (UUIDv7 PK), `espaco_id`, `cobranca_id`, `assinatura_id` (opcional, preparando cobranças avulsas da DIN.10 e permitindo desligamento em exclusão LGPD), `descricao` (`1..200`, sem espaços nas pontas), `competencia` (`date`, sempre primeiro dia do mês garantido por `CHECK (competencia is not null and extract(day from competencia) = 1)`), `valor_centavos` (`1..100000000`), `criado_em`, `atualizado_em`.
  - Chave composta `UNIQUE (espaco_id, id)` e FKs compostas `(espaco_id, cobranca_id) -> cobrancas` e `(espaco_id, assinatura_id) -> assinaturas` (`ON DELETE RESTRICT`).
  - Nenhuma unicidade por `(assinatura_id, competencia)` foi adicionada aqui para não engessar cancelamento seguido de reemissão nem pacotes de créditos; a idempotência da rotina mensal fica para a DIN.7.
- **`public.recebimentos`:**
  - Colunas: `id` (UUIDv7 PK), `espaco_id`, `cobranca_id`, `recebido_em` (`timestamptz`), `valor_centavos` (`1..1000000000`), `taxa_centavos` (`0..100000000`, default `0`), `forma` (`pix`, `dinheiro`, `cartao`, `transferencia`, `boleto`), `origem` (`manual`, `provedor`), `registrado_por` (obrigatório se e somente se `origem = 'manual'`, nulo quando `origem = 'provedor'`), `criado_em`, `atualizado_em`.
  - Chave composta `UNIQUE (espaco_id, id)` e FKs compostas `(espaco_id, cobranca_id) -> cobrancas` e `(espaco_id, registrado_por) -> membros(espaco_id, usuario_id)` (`ON DELETE RESTRICT`).

### 2.2 Invariantes garantidas no banco (`drizzle/0091_rls_e_gatilhos_cobrancas.sql`)

- **Total igual à soma dos itens:** criamos a função `privado.conferir_total_cobranca()` (`SECURITY DEFINER`, `SET search_path = ''`, sem `EXECUTE` para papéis do app) ligada a gatilhos adiados (`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`) em `cobrancas` (`AFTER INSERT OR UPDATE OF valor_total_centavos`) e `cobranca_itens` (`AFTER INSERT OR UPDATE OF cobranca_id, valor_centavos OR DELETE`). No fim da transação, exige ao menos 1 item e `sum(valor_centavos) = valor_total_centavos`, recusando divergências com SQLSTATE `23514`.
- **Teto de recebimentos e bloqueio em cancelada:** criamos `privado.conferir_recebimentos_cobranca()` (também `DEFERRABLE INITIALLY DEFERRED` em `recebimentos` e `cobrancas`) garantindo que a soma dos recebimentos nunca ultrapasse `valor_total_centavos` e que nenhuma cobrança cancelada possua recebimentos (`23514`).
- **Imutabilidade de itens e recebimentos:** `app_usuario` recebe apenas `SELECT, INSERT` em `cobranca_itens` e `recebimentos` (e `SELECT, INSERT, UPDATE` em `cobrancas`), sem `DELETE` nem `TRUNCATE` em nenhuma das três tabelas. Além disso, `privado.impedir_troca_vinculo_item_cobranca()` (`BEFORE UPDATE ON cobranca_itens`) impede alterar `cobranca_id` ou reatribuir `assinatura_id` para outra assinatura, permitindo apenas desligar `assinatura_id = NULL` em operações privilegiadas (LGPD).
- **Mesmo pagador nos itens com assinatura:** `criarCobrancaNoBanco` confere que toda `assinatura_id` informada pertence ao espaço ativo e tem `assinatura.pagador_id = cobranca.pagador_id`. Isso permite juntar mensalidades de irmãos do mesmo pagador na mesma cobrança e recusa ligar assinatura de outro pagador (`400 VALIDATION_FAILED`).

### 2.3 Situação, concorrência, cancelamento e atraso (`src/blocos/dinheiro/cobrancas.ts`)

- **Situação recalculada:** `situacao` nunca é aceita em entrada de rota (schemas `.strict()`). Toda criação nasce `'aberta'`. A cada recebimento, o serviço soma os recebimentos e recalcula com `calcularSituacaoCobranca` (`0 -> aberta`, `0 < soma < total -> parcial`, `soma = total -> paga`).
- **Concorrência em recebimentos:** `registrarRecebimentoNoBanco` trava a linha da cobrança com `SELECT ... FOR UPDATE` antes de somar recebimentos existentes e validar o saldo. Como o dono tem `UPDATE` em `cobrancas`, a trava funciona sem conflito com a RLS e serializa dois pagamentos simultâneos na mesma cobrança. Se o valor exceder o saldo, recusa com `400 VALIDATION_FAILED` e mensagem `"O valor passa do que falta pagar: R$ XX,XX"`. Recebimento em cobrança `paga` ou `cancelada` recebe `409 CONFLICT`.
- **Cancelamento:** exige `motivo` da lista fechada `MOTIVOS_CANCELAMENTO_COBRANCA`, recusa cobrança já cancelada, paga ou com qualquer recebimento parcial (`409 CONFLICT`), atualiza `situacao = 'cancelada'` e `motivo_cancelamento`, e grava o evento `dinheiro.cobranca_cancelada` na mesma transação.
- **Atraso calculado na leitura:** reutiliza `obterHojeNoEspaco` de `src/blocos/dinheiro/servico.ts` (fuso do espaço, nunca relógio do servidor). `diasAtraso = hoje - vencimento` quando `vencimento < hoje`, `saldoCentavos > 0` e `situacao <> 'cancelada'`; caso contrário `0`. `estado_provedor` não altera `situacao`, `saldoCentavos` nem `diasAtraso`.
- **Leitura de total em aberto para a DIN.8:** `obterTotalEmAberto` e `obterTotalEmAbertoNoBanco` (exportados em `src/blocos/dinheiro/index.ts`) calculam `quantidadeEmAberto`, `totalEmAbertoCentavos`, `quantidadeEmAtraso` e `totalEmAtrasoCentavos` por espaço ou por `pagadorId`, excluindo sempre cobranças canceladas e pagas.

### 2.4 RLS, privilégios mínimos e eventos

- Todas as políticas de `app_usuario` nas três tabelas usam exclusivamente `espaco_id = app.espaco_id`, `privado.e_membro(espaco_id)` e `privado.pode_ver_dinheiro()`, nunca `privado.papel_atual()`. Equipe recebe zero linhas em leitura e `42501` em inserção direta.
- `app_sistema`, `app_auth` e `app_publico` recebem zero privilégios nas três tabelas (conferido em `tests/isolamento/papeis-sistema.test.ts` e `tests/isolamento/dinheiro.test.ts`). A DIN.7 e a INT solicitarão os grants estreitos necessários quando chegarem.
- Eventos gravados na mesma transação (`dinheiro.cobranca_criada`, `dinheiro.recebimento_registrado`, `dinheiro.cobranca_cancelada`) levam apenas IDs, valores em centavos, situação e motivo fechado, sem nome, descrição ou texto livre.

### 2.5 Dados do titular (LGPD, `drizzle/0092_dados_titular_cobrancas.sql`)

- Atualizamos `privado.fixar_pedido_titular`, `privado.previa_titular`, `privado.apagar_dados_titular_bloco`, `src/blocos/dinheiro/dados-titular.ts` e `src/lib/dados-titular.ts`.
- **Exportação:** `dadosDaPessoa` inclui `cobrancas`, `cobranca_itens` e `recebimentos` vinculados ao titular (como pagador ou pelas assinaturas de seus vínculos).
- **Impedimento de exclusão:** se existir qualquer cobrança `aberta` ou `parcial` em que o titular é pagador ou que tenha item ligado a assinatura de vínculo do titular, `privado.previa_titular` bloqueia com `"Primeiro resolva as cobranças em aberto"` (`409 CONFLICT`).
- **Exclusão quando tudo está pago ou cancelado:** preserva o registro financeiro intacto (sem apagar cobranças, itens ou recebimentos), desligando apenas `cobrancas.pagador_id = NULL` (nas pagas/canceladas) e `cobranca_itens.assinatura_id = NULL` (nos itens ligados às assinaturas dos vínculos do titular antes de apagar as assinaturas).

### 2.6 Rotas de demonstração (`/api/demo/cobrancas`)

- Montadas em `src/servidor/app.ts` com guarda de ambiente (`desenvolvimento` e `teste`, `404` em produção) e declaradas em `CLASSIFICACAO_ROTAS` (`{ bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] }`), com os novos segmentos `'cobrancas'`, `'recebimentos'` e `'em-aberto'` na allowlist do Sentry (`src/lib/sanitizar-sentry.ts`):
  - `GET /api/demo/cobrancas` (filtros `pagadorId`, `situacao`, `somenteEmAtraso`)
  - `GET /api/demo/cobrancas/em-aberto` (filtro `pagadorId`)
  - `GET /api/demo/cobrancas/:id`
  - `POST /api/demo/cobrancas`
  - `POST /api/demo/cobrancas/:id/recebimentos`
  - `POST /api/demo/cobrancas/:id/cancelar`

## 3. Seed de demonstração

`scripts/seed/dinheiro.ts` (`semearDepois`) semeia de forma idempotente, com datas calculadas a partir de `agora` no fuso `America/Sao_Paulo`:
- **Espaço A ("Judô Exemplo"):**
  - `cobrancaPagaA`: paga (R$ 180,00, `maeA`, `assinaturaA1`, recebimento Pix de R$ 180,00).
  - `cobrancaParcialA`: parcial (R$ 162,00, `carlaA`, vencimento futuro, recebimento Pix de R$ 100,00, saldo R$ 62,00).
  - `cobrancaAtrasoA`: aberta em atraso (R$ 120,00, `carlaA`, vencimento 9 dias antes do seed, sem recebimento).
  - `cobrancaCanceladaA`: cancelada (R$ 162,00, `maeA`, `assinaturaA2`, motivo `duplicada`).
- **Espaço B ("Judô Filial Demo"):**
  - `cobrancaPagaB`: paga (R$ 160,00, `pessoaB1`, `assinaturaB1`, recebimento Pix de R$ 160,00), garantindo cobertura do motor de isolamento nas três tabelas nos dois espaços.

## 4. Fora do escopo

- Geração mensal automática e idempotência por `(assinatura, competência)` (DIN.7).
- Tela `/cobrancas` e desfazer recebimento manual do dia (DIN.8).
- Atrasos, acordos e parcelamentos (DIN.9).
- Cobranças avulsas na tela e colunas de referência para eventos (DIN.10).
- Provedor de pagamento, webhooks e baixa automática com `origem = 'provedor'` (INT.1 a INT.3).

## 5. Decisões para o Gustavo

### 5.1 Listas fechadas adotadas (`forma`, `origem` e `motivo_cancelamento`)
- `forma` de recebimento: `pix`, `dinheiro`, `cartao`, `transferencia`, `boleto`.
- `origem` de recebimento: `manual`, `provedor` (na rota/serviço de usuário manual, `origem` é sempre `'manual'` e `registrado_por` vem do contexto autenticado).
- `motivo_cancelamento`: `erro_lancamento`, `duplicada`, `isencao`, `acordo`, `encerramento`, `outro` (lista fechada para poder registrar o motivo no histórico de eventos sem texto livre).

### 5.2 Cancelamento de cobrança com recebimento parcial
- Decidimos recusar o cancelamento de cobranças `paga` e também `parcial` (qualquer cobrança que já possua recebimento) com `409 CONFLICT`, tanto no serviço quanto no gatilho do banco (`privado.conferir_recebimentos_cobranca()`), pois ainda não existe fluxo de estorno nem desfazer recebimento (previsto a partir da DIN.8).

### 5.3 LGPD do pagador e guarda de histórico financeiro
- Optamos por **bloquear** a exclusão enquanto houver cobrança `aberta` ou `parcial` (`"Primeiro resolva as cobranças em aberto"`) e, nas `paga` e `cancelada`, **preservar** os registros em `cobrancas`, `cobranca_itens` e `recebimentos` desligando apenas `cobrancas.pagador_id = NULL` e `cobranca_itens.assinatura_id = NULL`.
- **Motivo:** evita apagar registros financeiros sujeitos a prazo legal de guarda/conferência contábil, ao mesmo tempo em que remove a ligação com o titular excluído (seguindo o mesmo espírito da seção 5.2 da DIN.4). Caso Gustavo prefira outra política de retenção ou anonimização de descrições de itens, pode ser ajustado antes de usuários reais.

### 5.4 Fronteira para DIN.7 e INT.1 a INT.3
- `app_sistema` ficou sem nenhum privilégio nas três tabelas neste card; DIN.7 concederá os privilégios mínimos necessários para a rotina diária de geração, e INT.3 para baixa automática via webhook (`registrarRecebimentoNoBanco` já aceita `origem: 'provedor'` com `registradoPor = null` para reaproveitamento futuro).
- Em `criarCobranca`, validamos que toda `assinaturaId` informada tem o mesmo `pagadorId` da cobrança, mas não bloqueamos `recebedor = 'organizacao'` no nível de `criarCobranca` (o filtro de `recebedor = 'espaco'` é da rotina automática da DIN.7).
