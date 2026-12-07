# Decisão: Cobranças avulsas (DIN.10)

- **Data:** 2026-12-07
- **Card:** DIN.10 (`t_646073a2`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Dinheiro, migration aditiva (`0102_dinheiro_cobranca_avulsa.sql`) com FK composta (`espaco_id`, `oferta_id`) e colunas de referência (`referencia_tipo`, `referencia_id`), rota real `POST /api/cobrancas/avulsas` restrita a `dono` e `rahz`.
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`), DIN.3 (`2026-12-05-tela-de-planos.md`), DIN.5 (`2026-12-07-plano-na-ficha.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.8 (`2026-12-06-mensalidades-do-mes.md`), DIN.9 (`2026-12-07-atrasos-e-acordos.md`), PR-10.

## 1. Contexto e objetivo

Implementa a feature DIN-07: taxas de matrícula, exame de graduação, uniformes e outros lançamentos pontuais passam a ser cobrados pela mesma infraestrutura de cobranças das mensalidades, com criação na ficha (`SecaoPlano`) e em Mensalidades (`/cobrancas`), marca visual `"Avulsa"`, baixa rápida e desfazer (DIN.8), lista de atrasos e acordos (DIN.9).

## 2. Decisões tomadas

### 2.1 Tipo de item `'avulsa'` sem competência nem assinatura (`drizzle/0102_dinheiro_cobranca_avulsa.sql`)

- A migration `0102_dinheiro_cobranca_avulsa.sql` é estritamente aditiva e retrocompatível (não edita a `0099`).
- Inclui `'avulsa'` no conjunto `TIPOS_ITEM_COBRANCA` e atualiza os três CHECKs de `public.cobranca_itens` (`cobranca_itens_tipo_valido`, `cobranca_itens_competencia_primeiro_dia` e `cobranca_itens_valor_valido`), preservando exatamente as regras de `'regular'`, `'ajuste'` e `'parcela'` da DIN.9 e acrescentando para `'avulsa'`:
  - `assinatura_id IS NULL`
  - `competencia IS NULL`
  - `motivo_ajuste IS NULL`
  - `valor_centavos IS NOT NULL AND valor_centavos BETWEEN 1 AND 100000000`
- **Por que não usa competência nem assinatura:** cobrança avulsa não pertence a nenhum plano recorrente nem a um mês de competência; manter `assinatura_id` e `competencia` nulos garante que nunca ocupe o índice único parcial `cobranca_itens_espaco_assinatura_competencia_uidx` da DIN.7 nem interfira na rotina diária de geração de mensalidades.
- Em `buscarCobrancaElegivelParaAgruparNoBanco` (`src/blocos/dinheiro/cobrancas.ts`), a guarda `somenteItensRegulares` (`ci.tipo <> 'regular'`) já impede que a rotina diária `dinheiro.gerar_cobrancas` agrupe mensalidades em uma cobrança avulsa, mesmo quando pagador e vencimento coincidem.

### 2.2 Colunas `oferta_id`, `referencia_tipo` e `referencia_id` em `public.cobranca_itens`

- **`oferta_id` (`uuid`, opcional):** ligação com a oferta avulsa do catálogo (`public.ofertas`), com FK composta `cobranca_itens_espaco_oferta_fk (espaco_id, oferta_id) -> public.ofertas(espaco_id, id) ON DELETE RESTRICT`, índice parcial `cobranca_itens_espaco_oferta_idx` e CHECK `cobranca_itens_oferta_somente_avulsa` (`oferta_id IS NULL OR tipo = 'avulsa'`). No serviço, se `ofertaId` vier preenchido, valida que a oferta pertence ao espaço ativo, tem `tipo = 'avulsa'` e `ativa = true`; caso contrário retorna `400 VALIDATION_FAILED`.
- **`referencia_tipo` (`text`, opcional) e `referencia_id` (`uuid`, opcional):** criadas já nesta migration para preparar a ligação com inscrições em eventos da V3 (DIN.18), com índice parcial `cobranca_itens_espaco_referencia_idx` e CHECK `cobranca_itens_referencia_valida` exigindo ambos nulos ou ambos preenchidos, `tipo = 'avulsa'` e `referencia_tipo IS NOT NULL AND referencia_tipo IN ('inscricao_evento')` (lembrando que `CHECK (col IN (...))` aceita `NULL`, por isso `IS NOT NULL` explícito).
- **Por que `referencia_*` fica vazia até o DIN.18:** nesta entrega nenhum serviço nem rota aceita ou grava `referencia_tipo` ou `referencia_id` (esquema Zod `.strict()` recusa esses campos); elas existem apenas no schema do banco com os CHECKs testados em PGlite.

### 2.3 Categoria adiada para o DIN.12

- O contexto original do card menciona "categoria correspondente", porém a tabela de categorias pertence ao card DIN.12, ainda não implementado.
- Não criamos tabela ou coluna de categoria neste card; a ligação com o catálogo é feita por `oferta_id`, e a associação com categorias financeiras entra no DIN.12.

### 2.4 Preço vigente sugerido e editável

- A sugestão de descrição e valor a partir de uma oferta avulsa do catálogo reutiliza `obterPrecoVigente` (`src/blocos/dinheiro/servico.ts`) e `resolverPrecoVigente` (`src/lib/dinheiro.ts`, via `resolverSugestaoOfertaAvulsa`), sempre considerando a data de vencimento escolhida.
- Na tela (`src/web/cobranca-avulsa-form.tsx`), ao escolher uma oferta avulsa (carregada por `GET /api/ofertas?data=<vencimento>` filtrando `ativa` e `tipo === 'avulsa'`), descrição e valor vigente são preenchidos automaticamente. O dono pode editar livremente descrição e valor antes de salvar; o servidor grava exatamente os valores validados enviados no corpo.
- Quando a oferta selecionada não possui preço vigente na data de vencimento, a tela mantém o campo de valor vazio e exibe `"Valor não informado"`.
- Se o valor não for informado ou for zero, tanto o formulário quanto o serviço `criarCobrancaAvulsa` recusam com `"Informe o valor"` (`400 VALIDATION_FAILED`).

### 2.5 Vencimento no passado permitido

- `esquemaCriarCobrancaAvulsa` aceita qualquer data ISO válida (`AAAA-MM-DD`), inclusive no passado, porque o dono pode lançar uma cobrança avulsa referente a algo já vencido.
- Cobranças avulsas com vencimento anterior a hoje no fuso do espaço nascem corretamente com `emAtraso = true`, entram na lista `/cobrancas/atrasos` e aceitam acordos (nova data, desconto e parcelamento) da DIN.9 sem alteração no fluxo.

### 2.6 Serviço, rota, autorização, eventos, Sentry e LGPD

- **Serviço:** `criarCobrancaAvulsa` e `criarCobrancaAvulsaNoBanco` em `src/blocos/dinheiro/cobrancas.ts`, sem alterar o comportamento de `criarCobrancaNoBanco` para cobranças regulares. Pagador inexistente ou de outro espaço retorna `404 NOT_FOUND`.
- **Rota:** `POST /api/cobrancas/avulsas` em `criarRotasCobrancas` (`src/blocos/dinheiro/rotas.ts`), registrada antes de qualquer rota com `:id`, com `exigirPapel('dono')` e classificada em `CLASSIFICACAO_ROTAS` (`{ bloco: 'dinheiro', papelMinimo: 'dono' }`). Equipe recebe `403`.
- **Sentry:** segmento `'avulsas'` incluído em `SEGMENTOS_ROTA_PERMITIDOS` (`src/lib/sanitizar-sentry.ts`).
- **Evento:** grava `dinheiro.cobranca_criada` na mesma transação apenas com IDs, vencimento, valor em centavos, situação, `tipo: 'avulsa'`, `ofertaId` e `quantidadeItens: 1`, nunca incluindo descrição (texto livre) nem nome pessoal.
- **LGPD:** `oferta_id`, `referencia_tipo` e `referencia_id` não guardam dados pessoais nem referenciam `pessoas`. Conferido com teste real que `privado.previa_titular` bloqueia exclusão enquanto há cobrança avulsa em aberto (`"Primeiro resolva as cobranças em aberto"`), `exportarTitular` inclui o item avulso e `privado.apagar_dados_titular_bloco` desliga `cobrancas.pagador_id = NULL` preservando o item avulso após quitação ou cancelamento, sem exigir nova migration de função LGPD.

### 2.7 Telas (`/cobrancas` e ficha)

- Criamos o componente reutilizável `FormularioCobrancaAvulsa` em `src/web/cobranca-avulsa-form.tsx` (importando apenas de `@/components/ui/`, `@/lib/` e `./`), com os quatro estados (carregando, erro com `"Tentar de novo"`, vazio e sucesso) e zero rolagem horizontal em 375 px.
- Em `/cobrancas` (`src/web/cobrancas.tsx`): botão `"Nova cobrança avulsa"` no topo (com seletor de pagador e filtro por nome via `GET /api/pessoas/lista?situacao=todos`), marca `"Avulsa"` nas linhas com item `tipo === 'avulsa'` e baixa rápida/desfazer pela mesma interface da DIN.8.
- Na ficha (`src/web/ficha-plano.tsx`, `SecaoPlano`): botão `"Nova cobrança avulsa"` visível apenas para `pode('dono')` com bloco `dinheiro` ligado, pré-selecionando o responsável financeiro da pessoa (ou a própria pessoa quando adulta sem responsável financeiro). Equipe não vê a seção nem o botão.

## 3. Seed de demonstração

- A oferta avulsa `"Taxa de exame"` (`DEMO_IDS.ofertaAvulsaA`) com preço vigente de R$ 120,00 (`DEMO_IDS.precoAvulsaA1`) já existia em `scripts/seed/dinheiro.ts` e foi mantida.
- Acrescentamos em `scripts/seed/tipos.ts` e `scripts/seed/dinheiro.ts` a cobrança avulsa `"Judogi"` de R$ 120,00 em aberto (`DEMO_IDS.cobrancaAvulsaA` e `DEMO_IDS.cobrancaItemAvulsaA`, `tipo: 'avulsa'`, pagador `DEMO_IDS.pessoaA2`), com vencimento no próximo mês (`inicio_mes + 1 month + 14 days`), preservando intacto o resumo do mês atual usado pela DIN.8 (`Previsto R$ 462,00 · Recebido R$ 280,00 · Em aberto R$ 182,00`), a lista de atrasos da DIN.9 e as contas de `carlaA`, `maeA` e `pessoaA1`.

## 4. Fora do escopo

- Ligação com inscrição em evento (`referencia_tipo = 'inscricao_evento'` gravada pelo módulo de eventos, DIN.18 na V3).
- Categorias financeiras (DIN.12).
- Venda de produto com controle de estoque.

## 5. Decisões para o Gustavo

1. **Categoria adiada para o DIN.12:** não criamos tabela/coluna de categoria neste card; a ligação com o catálogo é por `oferta_id`, e a categoria entra no DIN.12.
2. **Colunas `referencia_tipo` e `referencia_id` vazias nesta entrega:** criadas na migration `0102` com índice parcial e CHECK fechado (`'inscricao_evento'`, ambos ou nenhum, somente `tipo = 'avulsa'`), recusadas na API atual até o DIN.18.
3. **Vencimento da cobrança avulsa `"Judogi"` no seed:** colocado no mês seguinte (como as parcelas do DIN.9) para não alterar o resumo do mês atual verificado pelos testes da DIN.8 nem entrar em atraso na DIN.9.
4. **Preço vigente na data de vencimento:** ao escolher uma oferta avulsa, o formulário consulta `/api/ofertas?data=<vencimento>` e atualiza o valor sugerido caso a data de vencimento mude antes de o dono editar o valor à mão; oferta sem preço vigente deixa o campo vazio com `"Valor não informado"`.
