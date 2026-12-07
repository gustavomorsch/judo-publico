# Decisão: Atrasos e acordos (DIN.9)

- **Data:** 2026-12-07
- **Card:** DIN.9 (`t_27d5d1dc`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migrations (`0099`, `0100` e `0101`), alteração aditiva de `public.cobranca_itens`, nova tabela `public.acordos` com RLS por papel (`privado.pode_ver_dinheiro()`), função estreita `privado.cobranca_tem_acordo(uuid)` para `app_sistema`, dados do titular (LGPD) e rotas `/api/cobrancas/atrasos` e `/api/cobrancas/:id/acordos` restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.8 (`2026-12-06-mensalidades-do-mes.md`), DIN.5 (`2026-12-07-plano-na-ficha.md`), NUC.11 (tela Hoje sem atrasos).

## 1. Contexto e objetivo

Implementa a feature DIN-06: na tela `/cobrancas/atrasos` (acessível apenas ao dono e ligada a partir de `/cobrancas`), o dono acompanha quem está em atraso, quanto deve e há quanto tempo (uma linha por responsável, do maior atraso para o menor) e registra o combinado em três modalidades de acordo (nova data, desconto e parcelamento), mantendo o histórico de cada cobrança sem constrangimento. Seguindo NUC-11, a tela Hoje não exibe nenhuma informação de atraso nem para o dono.

## 2. Decisões tomadas

### 2.1 Regra de atraso e fuso horário do espaço

- **Critério de atraso:** entra na lista toda cobrança do espaço ativo com `situacao IN ('aberta', 'parcial')`, `vencimento < hojeEspaco` e saldo em aberto maior que zero. Cobranças `paga` e `cancelada` nunca entram.
- **Fuso do espaço:** `hojeEspaco` é sempre calculado no banco pelo fuso configurado em `public.espacos.fuso` (padrão `America/Sao_Paulo`) via `obterHojeEFusoNoEspaco`, nunca pelo relógio UTC do servidor nem com data fixa. Um instante na madrugada UTC (por exemplo `2026-12-11T01:30:00Z`) continua sendo `2026-12-10` em `America/Sao_Paulo`, e uma cobrança com vencimento em `2026-12-10` só entra em atraso após a virada do dia no fuso do espaço.
- **Valor em atraso e dias:** o saldo de cada cobrança é `valor_total_centavos - sum(recebimentos com desfeito_em is null)`. Por responsável, somam-se os saldos das cobranças em atraso e calcula-se `diasAtrasoMaisAntigo = hojeEspaco - menor vencimento em atraso`. A lista é ordenada de forma decrescente por `diasAtrasoMaisAntigo` (desempate por maior saldo e nome).
- **Pagador removido (LGPD):** caso exista cobrança em atraso com `pagador_id IS NULL`, ela é agrupada numa linha própria exibida como `"Responsável removido"`, sem nome pessoal.
- **Sem N+1 na leitura:** nomes de pagadores são resolvidos em lote via `listarNomesPessoasNoBanco` e dependentes vinculados às assinaturas dos itens via `listarPessoasDosVinculosNoBanco` (exportadas pelo `index.ts` de `pessoas`).

### 2.2 Coluna `cobranca_id` em `public.acordos` (além do texto original do card)

- O texto resumido do card listava `(id, espaco_id, pagador_id, tipo, detalhes, criado_por, criado_em)`.
- Acrescentamos `cobranca_id uuid NOT NULL` com chave estrangeira composta `acordos_espaco_cobranca_fk (espaco_id, cobranca_id) -> public.cobrancas(espaco_id, id) ON DELETE RESTRICT`, índice `acordos_espaco_cobranca_criado_idx` e `atualizado_em` (padrão de datas do `AGENTS.md`).
- **Motivo:** o histórico de acordos é consultado e validado por cobrança (`GET /api/cobrancas/:id/acordos` e `POST /api/cobrancas/:id/acordos`), garantindo integridade referencial no banco e leitura indexada sem varrer `jsonb`.
- `tipo` possui `CHECK (tipo IS NOT NULL AND tipo IN ('nova_data', 'desconto', 'parcelamento'))` e `detalhes` (`jsonb NOT NULL`) guarda apenas datas ISO, valores em centavos, IDs e códigos fechados de motivo, sem texto livre nem dado pessoal.
- **RLS e privilégios (`0100_rls_e_gatilhos_acordos.sql`):** `app_usuario` recebe apenas `SELECT, INSERT` com `espaco_id = app.espaco_id AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro()`, sem `UPDATE`, `DELETE` nem `TRUNCATE` (histórico imutável), e gatilho `privado.impedir_troca_de_espaco()`. `app_sistema`, `app_auth` e `app_publico` têm zero privilégios na tabela.

### 2.3 Tipos de item `'ajuste'` e `'parcela'` em `public.cobranca_itens` (`0099`)

- Migration `0099_dinheiro_acordos_e_itens_ajuste_parcela.sql` acrescenta de forma retrocompatível:
  - `tipo text NOT NULL DEFAULT 'regular'` com `CHECK (tipo IS NOT NULL AND tipo IN ('regular', 'ajuste', 'parcela'))`;
  - `motivo_ajuste text` (anulável, obrigatório apenas em `tipo = 'ajuste'` com lista fechada `'negociacao'`, `'cortesia'`, `'correcao'`, `'outro'`);
  - `competencia` passa a aceitar `NULL` para itens de ajuste e parcela.
- **Por que `'ajuste'` e `'parcela'` exigem `assinatura_id IS NULL` e `competencia IS NULL`:**
  - Desde a DIN.7 (`0093`), existe o índice único parcial `cobranca_itens_espaco_assinatura_competencia_uidx` sobre `(espaco_id, assinatura_id, competencia) WHERE assinatura_id IS NOT NULL` para garantir idempotência mensal da geração automática.
  - Um item de ajuste negativo (`valor_centavos` entre `-100000000` e `-1`) ou uma parcela positiva (`valor_centavos` entre `1` e `1000000000`) não representa uma nova competência de assinatura; ao manter `assinatura_id = NULL` e `competencia = NULL`, nunca colide com o índice único parcial e preserva o item `'regular'` original intacto.
- **Piso no desconto:** o serviço e os gatilhos adiados (`privado.conferir_total_cobranca` e `privado.conferir_recebimentos_cobranca`) exigem que `valor_total_centavos` permaneça igual à soma dos itens, nunca abaixo de `1` centavo e nunca abaixo da soma dos recebimentos ativos (`desfeito_em IS NULL`). Quando o desconto iguala o saldo restante de uma cobrança parcial, a situação é recalculada automaticamente para `'paga'`.

### 2.4 Por que parcelamento com recebimento parcial é recusado

- Um parcelamento cancela a cobrança original com `motivo_cancelamento = 'acordo'` e cria de 2 a 12 cobranças novas com datas crescentes a partir de hoje (o resto da divisão inteira em centavos vai na primeira parcela, por exemplo `1000` em `3` resulta em `334`, `333` e `333`).
- Como o banco impede (tanto no serviço quanto no gatilho `privado.conferir_recebimentos_cobranca`) cancelar uma cobrança que possui recebimento ativo (`desfeito_em IS NULL`), parcelar diretamente uma cobrança `parcial` deixaria o recebimento vinculado a uma cobrança cancelada ou exigiria estorno automático fora do escopo.
- Por isso, quando a cobrança já possui recebimento ativo, o serviço recusa com `409 CONFLICT` e a mensagem `"Registre o acordo depois de desfazer o recebimento ou use nova data"`. Se o recebimento manual foi lançado no mesmo dia, o dono pode desfazê-lo em `/cobrancas` e então parcelar normalmente; caso contrário, pode combinar uma nova data ou desconto sobre o saldo.

### 2.5 Proteção da geração diária (DIN.7) com acordos, ajustes e parcelamentos

- **Competência parcelada nunca é recobrada:** ao parcelar, a cobrança original é marcada como `situacao = 'cancelada'` (`motivo_cancelamento = 'acordo'`), mas seus itens `'regular'` permanecem em `public.cobranca_itens` com `(espaco_id, assinatura_id, competencia)`. Assim, tanto o filtro SQL `pularJaCobradas` quanto a checagem `jaExistentes` e o índice único parcial da DIN.7 impedem que a rotina diária `dinheiro.gerar_cobrancas` gere novamente aquela competência.
- **Cobrança com acordo ou item não regular nunca recebe novos itens agrupados:** em `buscarCobrancaElegivelParaAgruparNoBanco` (`src/blocos/dinheiro/cobrancas.ts`), acrescentamos duas guardas:
  - ausência de acordo na cobrança, conferida por `NOT privado.cobranca_tem_acordo(cobrancas.id)` no modo `sistema` (`STABLE SECURITY DEFINER`, `SET search_path = ''`, `EXECUTE` concedido exclusivamente a `app_sistema`, sem conceder `SELECT` em `public.acordos`) e por `NOT EXISTS` direto em `public.acordos` no modo `usuario`;
  - ausência de itens com `tipo <> 'regular'` na cobrança (impedindo misturar mensalidade nova em cobrança com ajuste ou parcela).

### 2.6 LGPD: o que apaga e o que mantém (`0101_dados_titular_acordos.sql` e `dados-titular.ts`)

- **Prévia e resumo:** `'acordos'` foi incluído em `privado.fixar_pedido_titular`, `privado.previa_titular` e `ROTULOS_CONTAGENS_TITULAR`. A trava existente de exclusão (`"Primeiro resolva as cobranças em aberto"`) continua bloqueando enquanto houver cobrança `aberta` ou `parcial` do titular.
- **Exportação:** `src/blocos/dinheiro/dados-titular.ts` inclui a coleção `acordos` vinculados ao titular (como pagador ou pelas cobranças ligadas a seus vínculos).
- **Exclusão:** em `privado.apagar_dados_titular_bloco` (`WHEN 'dinheiro'`), `public.acordos` **não é apagada** (preservando o histórico financeiro e contábil, exatamente como `cobrancas`, `cobranca_itens` e `recebimentos`); apenas desliga-se `acordos.pagador_id = NULL`, removendo a ligação pessoal com o titular excluído antes da remoção do cadastro em `public.pessoas`.

### 2.7 Rotas, autorização, eventos, Sentry e Hoje

- Rotas em `src/blocos/dinheiro/rotas.ts` (papel mínimo `dono`, `CLASSIFICACAO_ROTAS` em `src/servidor/autorizacao.ts`, segmentos `'atrasos'` e `'acordos'` em `src/lib/sanitizar-sentry.ts`):
  - `GET /api/cobrancas/atrasos` (registrada antes das rotas `/:id/...` para nunca ser capturada por parâmetro);
  - `GET /api/cobrancas/:id/acordos`;
  - `POST /api/cobrancas/:id/acordos`.
- Evento `dinheiro.acordo_registrado` gravado na mesma transação pelo serviço, levando somente IDs, datas, valores em centavos, situações e códigos fechados (nunca nomes nem texto livre).
- Tela Hoje (NUC-11): nenhum encaixe do bloco `dinheiro` foi adicionado ao Hoje; teste em `src/encaixes/hoje.test.ts` comprova que, mesmo com cobranças vencidas no banco, `GET /api/hoje` do dono não retorna nenhum dado de atraso ou cobrança vencida.

## 3. Seed de demonstração

Em `scripts/seed/tipos.ts` e `scripts/seed/dinheiro.ts`, mantendo intactas todas as cobranças do mês atual usadas pela DIN.8 (`Previsto R$ 462,00 · Recebido R$ 280,00 · Em aberto R$ 182,00`) e todas as contas de `carlaA`, `maeA`, `filhoA1`, `filhoA2` e `pessoaA1` usadas pelos testes da DIN.6/LGPD:
- **Espaço A (`pessoaA2`, Marina Exemplo):**
  - `cobrancaAtrasoAntigoA`: cobrança aberta de R$ 324,00 com vencimento no mês anterior (`inicio_mes - 12 dias`, garantidamente em atraso em qualquer dia do ano) e histórico inicial de `acordoNovaDataA` (`nova_data`);
  - `cobrancaParceladaOriginalA` (R$ 200,00, cancelada por `acordo`), `cobrancaParcelaA1` e `cobrancaParcelaA2` (R$ 100,00 cada, com itens `tipo = 'parcela'` vencendo nos dois meses seguintes) e `acordoParcelamentoA` (`parcelamento`).
- **Espaço B (`pessoaB1`):**
  - `acordoNovaDataB` ligado a `cobrancaPagaB`, garantindo cobertura do motor de isolamento em `public.acordos` nos dois espaços.

## 4. Fora do escopo

- Cálculo de juros e multa por atraso.
- Aviso automático de atraso ao responsável (DIN.15 e DIN.17).
- Acordos em cobranças já enviadas ao provedor de pagamento (INT.1 a INT.3).

## 5. Decisões para o Gustavo

1. **Coluna `cobranca_id` em `public.acordos`:** incluída além das colunas citadas no resumo do card para ligar o histórico diretamente à cobrança com FK composta e índice, sem depender de busca em `jsonb`.
2. **Item `'parcela'` separado de `'ajuste'` e `'regular'`:** ambos (`'ajuste'` e `'parcela'`) exigem `assinatura_id IS NULL` e `competencia IS NULL`, evitando colisão com o índice único parcial de competência da DIN.7 e preservando a idempotência da geração diária.
3. **Parcelamento com recebimento parcial recusado (`409`):** exige desfazer o recebimento antes (quando manual do mesmo dia) ou usar nova data/desconto, mantendo a invariante de não cancelar cobrança com recebimento ativo.
4. **Lista de acordos recentes na tela `/cobrancas/atrasos`:** como nova data futura e parcelamento removem a cobrança da lista de atrasos, incluímos a seção `"Acordos recentes"` e o painel `"Histórico de acordos"` no topo da tela para o dono consultar o histórico inclusive de cobranças canceladas por acordo ou reagendadas.
5. **LGPD em `public.acordos`:** preserva o histórico financeiro desligando apenas `pagador_id = NULL` após todas as cobranças em aberto serem resolvidas, seguindo a mesma política adotada na DIN.6.
