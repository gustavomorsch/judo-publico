# Decisão: Plano de cada aluno (DIN.4)

- **Data:** 2026-12-05
- **Card:** DIN.4 (`t_7ceb91db`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migration (`0085`, `0086`, `0087`, `0088` e `0089`), RLS por papel (`privado.pode_ver_dinheiro()` para `app_usuario` e isolamento por espaço ativo para `app_sistema`), escuta de eventos entre blocos, dados do titular (LGPD) e rotas de demonstração restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`), DIN.2 (`2026-12-05-descontos-e-bolsas.md`), DIN.3 (`2026-12-05-tela-de-planos.md`), PES.2 (`2026-11-27-responsaveis-e-familia.md`), PES.3 (`2026-11-27-vinculo-como-periodo.md`), PR-11 e PR-12 confirmadas em 05/12/2026.

## 1. Contexto e objetivo

Implementa a camada de dados, serviços, rotina de escuta de eventos e rotas de demonstração da feature DIN-02: para cada vínculo de pessoa, o sistema registra qual oferta vigora, o valor combinado gravado na data (preço vigente com o desconto aplicado), quem paga, quem recebe (o espaço ou uma organização parceira), o dia de vencimento e o saldo inicial de créditos. Um reajuste posterior do plano nunca muda o valor combinado de uma assinatura já gravada.

## 2. Decisões tomadas

### 2.1 Modelo de dados de `public.assinaturas` e FKs sem importar tabelas de outros blocos

- Criamos `criarTabelaAssinaturas(refs?)` em `src/blocos/dinheiro/esquema.ts` e ligamos as FKs compostas externas (`vinculos`, `pessoas`, `organizacoes`) exclusivamente em `src/servidor/esquema.ts` (padrão da PES.3). O bloco `dinheiro` nunca importa tabelas do bloco `pessoas`.
- `public.assinaturas` (`drizzle/0085_dinheiro_assinaturas.sql`):
  - Colunas: `id` (UUIDv7 PK), `espaco_id`, `vinculo_id`, `oferta_id`, `desconto_id` (opcional), `valor_combinado_centavos`, `pagador_id`, `recebedor` (`'espaco'` ou `'organizacao'`), `organizacao_recebedora_id` (opcional), `dia_vencimento` (`smallint`, `1..28`), `creditos_saldo` (`integer`, preenchido com `ofertas.creditos` nas ofertas de tipo `'creditos'` e nulo nas demais), `inicio_em` (`date` inclusivo), `fim_em` (`date` exclusivo, primeiro dia sem a assinatura, igual a `vinculos.fim_em`), `criado_em`, `atualizado_em`.
  - Chave única composta: `UNIQUE (espaco_id, id)`.
  - No máximo uma assinatura aberta por vínculo: índice único parcial `assinaturas_espaco_vinculo_aberta_uidx` em `(espaco_id, vinculo_id) WHERE fim_em IS NULL`.
  - FKs compostas (`ON DELETE RESTRICT`): `(espaco_id, vinculo_id) -> vinculos`, `(espaco_id, oferta_id) -> ofertas`, `(espaco_id, desconto_id) -> descontos`, `(espaco_id, pagador_id) -> pessoas`, `(espaco_id, organizacao_recebedora_id) -> organizacoes`, além de `espaco_id -> espacos(id)`.
  - CHECKs com `IS NOT NULL` explícito nos obrigatórios: `assinaturas_recebedor_valido`, `assinaturas_recebedor_organizacao_valida` (`organizacao_recebedora_id` obrigatória se e somente se `recebedor = 'organizacao'`), `assinaturas_dia_vencimento_valido` (`1..28`), `assinaturas_valor_combinado_valido` (`0..100000000`), `assinaturas_creditos_saldo_valido` (`null` ou `>= 0`) e `assinaturas_periodo_valido` (`fim_em is null or fim_em >= inicio_em`).
  - Índices de leitura: `(espaco_id, vinculo_id, inicio_em DESC, criado_em DESC, id DESC)`, `(espaco_id, recebedor, inicio_em, fim_em)`, `(espaco_id, pagador_id)` e `(espaco_id, oferta_id, fim_em)`.
  - Índice auxiliar em `public.eventos`: `eventos_espaco_tipo_ocorrido_idx (espaco_id, tipo, ocorrido_em, id)` para a consulta filtrada por tipo da rotina entre blocos.

### 2.2 Pagador padrão e fronteira limpa com `pessoas`

- Adicionamos em `src/blocos/pessoas/` e exportamos via `src/blocos/pessoas/index.ts` as consultas somente leitura na transação: `obterResponsavelFinanceiroNoBanco`, `obterVinculoNoBanco`, `pessoaExisteNoBanco` e `organizacaoExisteNoBanco`.
- Em `criarAssinatura`, quando `pagadorId` é omitido ou `null`, o serviço consulta `obterResponsavelFinanceiroNoBanco(tx, espacoId, vinculo.pessoaId)`. Se não houver responsável marcado como `financeiro = true`, recusa com `400 VALIDATION_FAILED` e mensagem exata `"Marque um responsável financeiro"`.
- Um pagador informado explicitamente precisa existir no espaço ativo (validado no serviço e garantido pela FK composta). Mantém a decisão de 05/12 da PR-12: um pagador por vínculo, sem rateio.

### 2.3 Escuta dos eventos de vínculo (`pessoas.vinculo_encerrado` e `pessoas.grupo_trocado`)

- **Por que rotina agendada em vez de enfileirar tarefa no pedido:** `app_usuario` tem apenas `SELECT` em `public.tarefas` (migration `0010`), e conceder `INSERT` a `app_usuario` ampliaria privilégios sem necessidade. Mantivemos intactas as permissões de `app_usuario` e a fila de tarefas do `nucleo`.
- **Desenho adotado:**
  - `src/blocos/nucleo/eventos.ts` exporta `listarEventosPorTiposNoBanco(tx, espacoId, tipos, { desde, depois, limite })` (somente leitura, filtra `ocorrido_em >= desde` usando o índice `eventos_espaco_tipo_ocorrido_idx`, ordem cronológica `ocorrido_em ASC, id ASC`, paginado por cursor).
  - `src/blocos/dinheiro/rotinas.ts` define a rotina horária `dinheiro.sincronizar_assinaturas_vinculos` (`bloco: 'dinheiro'`, `quando: 'hora'`), registrada em `src/rotinas/index.ts` e na allowlist `TIPOS_TAREFA_PERMITIDOS` do Sentry (`src/lib/sanitizar-sentry.ts`).
  - O executor roda sob `app_sistema` na transação do espaço ativo, repassa `agora` e lê `pessoas.vinculo_encerrado` e `pessoas.grupo_trocado` dentro da janela deslizante de 35 dias (`JANELA_DIAS_EVENTOS_VINCULO = 35`) em ordem cronológica, executando `sincronizarAssinaturasPorEventosVinculoNoBanco`:
    1. Em `pessoas.vinculo_encerrado`: se houver assinatura aberta (`fim_em IS NULL`) no `vinculoId` do evento, grava `fim_em = max(fimEmEvento, inicio_em)` e registra `dinheiro.assinatura_encerrada`. Assinaturas já encerradas nunca são reescritas.
    2. Em `pessoas.grupo_trocado`: se houver assinatura aberta no vínculo antigo, encerra-a na data da troca e, se o vínculo novo ainda não possuir assinatura, abre outra no vínculo novo copiando integralmente oferta, desconto, `valor_combinado_centavos` já gravado (sem recalcular preço), pagador, recebedor, organização recebedora, dia de vencimento e `creditos_saldo`, registrando os dois eventos na mesma transação.
  - Se o limite de páginas (`MAX_PAGINAS_EVENTOS_SINCRONIZACAO = 20`) for atingido dentro da janela, a função marca `truncado = true` e emite aviso operacional estruturado via `console.warn` sem dado pessoal (`rota: 'agendador'`, `codigo: 'SINCRONIZACAO_ASSINATURAS_LIMITE_PAGINAS'`, `espacoId` e `eventosAvaliados`).
  - A execução é idempotente: rodar duas ou mais vezes sobre a mesma janela não altera nada nem gera eventos repetidos.
  - **Limitação conhecida (decisão):** `reabrirVinculo` cria um novo vínculo com evento `pessoas.vinculo_aberto`, mas não reabre nem recria assinatura automaticamente. O dono define o plano do novo vínculo quando reabrir.

### 2.4 RLS e permissões mínimas (`drizzle/0086_rls_assinaturas.sql`)

- `app_usuario`: `GRANT SELECT, INSERT, UPDATE` (sem `DELETE` nem `TRUNCATE`), com políticas usando exclusivamente `espaco_id = app.espaco_id`, `privado.e_membro(espaco_id)` e `privado.pode_ver_dinheiro()` (nunca `privado.papel_atual()`). Equipe recebe zero linhas em leitura e falha com `42501` em inserção direta.
- `app_sistema`: `GRANT SELECT, INSERT, UPDATE` (sem `DELETE` nem `TRUNCATE`), com políticas próprias restritas a `espaco_id = app.espaco_id` (`SELECT` e `UPDATE` para encerrar assinaturas e `INSERT` para transferir a assinatura em `pessoas.grupo_trocado`).
- `app_auth` e `app_publico`: zero privilégios em `public.assinaturas`.
- Gatilhos `assinaturas_espaco_fixo` (`privado.impedir_troca_de_espaco`) e `assinaturas_atualizado_em` (`privado.definir_atualizado_em`).
- **Dados do titular (LGPD, `drizzle/0087_dados_titular_assinaturas.sql`, `drizzle/0088_assinaturas_pagador_anulavel_encerrada.sql` e `drizzle/0089_dados_titular_pagador_assinaturas.sql`):** atualizamos `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco` (no mesmo padrão de `0074_dados_titular_alocacoes.sql`) e adicionamos `src/blocos/dinheiro/dados-titular.ts` registrado antes de `pessoas` em `src/servidor/dados-titular.ts`. A `0088` e a `0089` impedem a exclusão de pagador com assinatura aberta ou vigente de outro aluno (`"Primeiro troque o pagador das assinaturas"`) e desligam apenas `pagador_id = NULL` em assinaturas já encerradas de outra pessoa, sem apagar assinatura alheia.

### 2.5 Consulta de assinaturas a cobrar, troca de plano e rotas de demonstração

- `listarAssinaturasACobrar` e `listarAssinaturasACobrarNoBanco(tx, espacoId, dataReferencia)` (exportadas em `src/blocos/dinheiro/index.ts` para o DIN.7) retornam apenas assinaturas com `recebedor = 'espaco'` vigentes na data (`inicio_em <= dataReferencia AND (fim_em IS NULL OR fim_em > dataReferencia)`). Assinaturas com organização parceira como recebedora ficam sempre de fora.
- `trocarPlanoAssinatura` encerra a assinatura aberta e cria a nova na mesma transação (recalculando preço vigente na data e novo desconto, preservando pagador/recebedor/dia quando omitidos).
- Rotas de demonstração em `/api/demo/assinaturas` (somente `desenvolvimento` e `teste`, com guarda em `app.ts` e `CLASSIFICACAO_ROTAS`, `{ bloco: 'dinheiro', papelMinimo: 'dono' }`), permitindo criar, trocar plano, sincronizar eventos de vínculo sob `app_sistema`, listar assinaturas a cobrar e consultar o histórico por vínculo.

## 3. Seed de demonstração

`scripts/seed/dinheiro.ts` (`semearDepois`) semeia de forma idempotente:
- Espaço A ("Judô Exemplo"): assinatura de Gabriel (`Mensal Sede`, R$ 180,00, recebedor espaço), assinatura de Davi (`Mensal Sede` + `Irmão 10%`, R$ 162,00, recebedor espaço) e assinatura de Ana (`Mensal Sede`, R$ 180,00, recebedor `Colégio X`). O vínculo de Bento (`vinculoA4`) fica livre para o roteiro de demonstração.
- Espaço B ("Judô Filial Demo"): assinatura de Sofia (`Mensal Filial`, R$ 160,00, recebedor espaço), garantindo a cobertura do motor de isolamento nos dois espaços.

## 4. Fora do escopo

- Tela de plano na matrícula e na ficha (DIN.5).
- Consumo de créditos pela presença.
- Contador `assinaturasAtivas` na tela de planos `/ofertas` (fica para o DIN.5).
- Reabertura automática de assinatura em `reabrirVinculo`.

## 5. Decisões para o Gustavo

### 5.1 Janela de 35 dias na sincronização de eventos de vínculo
- `sincronizarAssinaturasPorEventosVinculoNoBanco` passa `desde = agora - 35 dias` (`JANELA_DIAS_EVENTOS_VINCULO = 35`) para `listarEventosPorTiposNoBanco`, filtrando `ocorrido_em >= desde` com uso do índice `eventos_espaco_tipo_ocorrido_idx`.
- **Motivo da escolha:** 35 dias cobre uma parada prolongada do agendador (mais de um mês completo) mantendo a execução horária limitada ao volume recente em vez de crescer com todo o histórico do espaço. Como a rotina é idempotente, reler a janela recente não gera efeitos colaterais nem eventos duplicados.
- **Sinalização de truncamento:** se o limite de 20 páginas (`10.000` eventos) for atingido dentro da própria janela de 35 dias, a rotina não descarta o restante em silêncio: marca `truncado: true` e grava um aviso estruturado (`console.warn`, código `SINCRONIZACAO_ASSINATURAS_LIMITE_PAGINAS`) contendo apenas `espacoId` e `eventosAvaliados`, sem dado pessoal.

### 5.2 Exclusão LGPD de titular que foi pagador de assinaturas de outra pessoa
- Criamos migrations novas (`0088_assinaturas_pagador_anulavel_encerrada.sql` e `0089_dados_titular_pagador_assinaturas.sql`) sem editar a `0087`, mantendo compatibilidade caso a `0087` já tenha sido aplicada na versão de teste do PR.
- **Assinaturas abertas ou vigentes de outra pessoa (`fim_em IS NULL OR fim_em > dia`):** `privado.previa_titular` bloqueia a exclusão com o impedimento `"Primeiro troque o pagador das assinaturas"`, inclusive quando o pagador não tem vínculo familiar em `public.relacoes`. Isso impede que outro aluno fique sem cobrança em silêncio.
- **Assinaturas já encerradas de outra pessoa (`fim_em IS NOT NULL AND fim_em <= dia`):** optamos por **desligar o pagador (`pagador_id = NULL`)** na exclusão LGPD em vez de apagar a assinatura alheia ou bloquear para sempre a exclusão do ex-pagador.
  - **Motivo:** preserva intacto o histórico financeiro do outro aluno (sem apagar registro alheio), atende ao direito de eliminação do titular que pediu exclusão (remove a referência ao ex-pagador sem bloqueio eterno) e não cria coluna nova.
  - **Invariante mantida no banco:** a migration `0088` torna `pagador_id` anulável apenas sob a restrição `CHECK assinaturas_pagador_obrigatorio_aberta (fim_em is not null or pagador_id is not null)`, garantindo que nenhuma assinatura aberta exista sem pagador.
  - **Assinaturas do próprio titular:** continuam sendo apagadas por completo junto com os vínculos do próprio titular.
