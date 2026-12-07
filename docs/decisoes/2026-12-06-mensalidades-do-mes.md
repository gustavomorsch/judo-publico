# Decisão: Mensalidades do mês e baixa rápida (DIN.8)

- **Data:** 2026-12-06
- **Card:** DIN.8 (`t_a8cadf6c`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migrations (`0097` e `0098`), GRANT UPDATE restrito por coluna em `public.recebimentos`, RLS por papel (`privado.pode_ver_dinheiro()`), gatilho de imutabilidade e desfazer recebimento manual, rotas reais `/api/cobrancas` restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.3 (`2026-12-05-tela-de-planos.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.5 (ficha, futura), DIN.9 (atrasos e acordos, futura), PR-11 confirmada em 05/12/2026.

## 1. Contexto e objetivo

Implementa a feature DIN-04: a tela `/cobrancas` (exibida pelo dicionário como "Mensalidades" no pacote de artes marciais) permite ao dono ver quem pagou e quem falta no mês selecionado, acompanhar o resumo financeiro no topo ("Previsto ... · Recebido ... · Em aberto ...") e registrar um pagamento manual (cheio ou parcial) em 2 toques, podendo desfazer um recebimento manual registrado no mesmo dia.

## 2. Decisões tomadas

### 2.1 Desfazer recebimento sem conceder DELETE (`drizzle/0097_recebimentos_desfazer.sql` e `drizzle/0098_rls_e_gatilhos_desfazer_recebimento.sql`)

- **Colunas e integridade (`0097`):** acrescentamos `desfeito_em timestamptz` e `desfeito_por uuid` em `public.recebimentos`, com FK composta `recebimentos_espaco_desfeito_por_fk (espaco_id, desfeito_por) -> public.membros(espaco_id, usuario_id) ON DELETE RESTRICT` e restrição `CHECK (recebimentos_desfeito_consistente)` exigindo que os dois campos andem juntos e só sejam preenchidos quando `origem = 'manual'`.
- **Privilégio mínimo por coluna e RLS (`0098`):**
  - Nenhum `DELETE` nem `TRUNCATE` foi concedido.
  - `app_usuario` recebe `GRANT UPDATE (desfeito_em, desfeito_por, atualizado_em) ON TABLE public.recebimentos` (nunca `UPDATE` na tabela toda) e política `recebimentos_update` seguindo exatamente o padrão da 0091 (`espaco_id = app.espaco_id AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro()`).
  - `app_sistema`, `app_auth` e `app_publico` continuam com zero privilégios em `public.recebimentos`.
- **Gatilho `BEFORE UPDATE` (`privado.validar_desfazer_recebimento()`):** garante que nenhuma outra coluna de `public.recebimentos` possa ser alterada (mesmo por papéis privilegiados), que um recebimento já desfeito nunca volte atrás nem seja editado novamente, que somente `origem = 'manual'` possa ser desfeito e que, para `app_usuario`, `desfeito_por` seja igual a `app.usuario_id` da sessão.
- **Regra de "registrado hoje":** avaliada no serviço comparando `criado_em` convertido para o fuso do espaço (`obterDiaIsoNoFuso(criadoEm, fuso)`) com `hojeEspaco` (`obterHojeEFusoNoEspaco`). Recebimento de outro dia ou com `origem = 'provedor'` é recusado com `409 CONFLICT` e mensagem clara.
- **Consistência em todas as contas:**
  - `montarCobrancaDetalhada`, `registrarRecebimentoNoBanco` e `desfazerRecebimentoNoBanco` somam exclusivamente recebimentos ativos (`desfeito_em IS NULL`).
  - `obterTotalEmAbertoNoBanco` filtra `r.desfeito_em IS NULL` na CTE de recebimentos.
  - `cancelarCobranca` considera apenas recebimentos ativos: após desfazer o único recebimento de uma cobrança, ela volta a poder ser cancelada.
  - `privado.conferir_recebimentos_cobranca()` foi atualizada com `CREATE OR REPLACE` para ignorar `r.desfeito_em IS NULL` (tanto no teto da soma quanto na regra de cobrança cancelada), e o gatilho adiado `recebimentos_conferir_cobranca` foi recriado incluindo `UPDATE OF ..., desfeito_em`.
  - **Geração (DIN.7):** `privado.cobranca_tem_recebimento(uuid)` (e a consulta equivalente no modo `usuario` em `buscarCobrancaElegivelParaAgruparNoBanco`) passou a filtrar `r.desfeito_em IS NULL`, de modo que uma cobrança que voltou para `aberta` após desfazer um recebimento lançado por engano volta a ser elegível para agrupamento na rotina.
  - **LGPD:** `dadosDaPessoa` continua exportando todos os recebimentos (incluindo as colunas de desfazer), e `privado.previa_titular` / `apagar_dados_titular_bloco` continuam consistentes porque olham `cobrancas.situacao` (ao desfazer, a cobrança volta para `aberta`/`parcial` e bloqueia exclusão até resolução).
- **Concorrência e histórico:** `desfazerRecebimentoNoBanco` trava a linha da cobrança com `SELECT ... FOR UPDATE`, atualiza o recebimento, recalcula a situação da cobrança e registra o evento `dinheiro.recebimento_desfeito` na mesma transação, levando apenas IDs, valores em centavos, forma, origem e situações.

### 2.2 Regra do mês, rotas reais `/api/cobrancas` e fronteira entre blocos

- **Regra do mês:** cobranças do espaço com `vencimento` dentro do mês selecionado (`vencimento >= AAAA-MM-01 AND vencimento < primeiro dia do mês seguinte`), excluindo `situacao = 'cancelada'`.
  - **Previsto:** soma de `valor_total_centavos` dessas cobranças.
  - **Recebido:** soma dos recebimentos ativos (`desfeito_em IS NULL`) dessas cobranças.
  - **Em aberto:** `Previsto - Recebido` (sempre fecha exato).
  - O resumo do topo é sempre calculado sobre o mês inteiro, mesmo quando o filtro `em_aberto` ou `pagos` está ativo.
- **Rotas reais (`criarRotasCobrancas` em `src/blocos/dinheiro/rotas.ts`, montadas em `/api/cobrancas`):**
  - `GET /api/cobrancas?mes=AAAA-MM&filtro=todos|em_aberto|pagos`
  - `POST /api/cobrancas/:id/recebimentos`
  - `POST /api/cobrancas/:id/recebimentos/:recebimentoId/desfazer`
  - Todas declaradas em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`) com `{ bloco: 'dinheiro', papelMinimo: 'dono' }` e com `exigirPapel('dono')` na rota. Segmentos `cobrancas`, `recebimentos` e `desfazer` já constam na allowlist de `src/lib/sanitizar-sentry.ts`.
  - Lista limitada a `LIMITE_LISTA_COBRANCAS_MES = 500` linhas por mês, com sinalização `truncado: true` caso haja mais registros.
- **Fronteira `dinheiro` -> `pessoas` sem N+1:** o bloco `dinheiro` não importa tabelas de `pessoas`. Adicionamos e exportamos em `src/blocos/pessoas/index.ts` duas funções em lote:
  - `listarNomesPessoasNoBanco(tx, espacoId, pessoasIds)` para os pagadores;
  - `listarPessoasDosVinculosNoBanco(tx, espacoId, vinculosIds)` para resolver os clientes ligados às assinaturas dos itens em uma única consulta.

### 2.3 Dicionário de termos e tela `/cobrancas`

- **Termo novo no dicionário:** adicionamos a chave `'cobranca'` em `TERMOS_CHAVE` (`src/pacotes/tipos.ts`), `ROTULOS_GENERICOS_TERMO` (`src/lib/dicionario.ts`, `"Cobrança"`) e no pacote `artes-marciais` (`src/pacotes/artes-marciais/index.ts`, `{ singular: 'mensalidade', plural: 'mensalidades', genero: 'f' }`). O menu e o título da tela usam exclusivamente `t('cobranca', ...)`.
- **Tela `src/web/cobrancas.tsx`:** carregamento tardio (`lazy`) em `src/web/rotas.tsx` com `ConteudoComEspaco papelMinimo="dono"` e `GuardaBloco bloco="dinheiro"`, registrada em `REGISTRO_BLOCOS.dinheiro.rotas` (`papelMinimo: 'dono'`). Importa apenas de `@/components/ui/`, `@/lib/dinheiro`, `./espacos-api` e `./use-termos`.
- **Baixa rápida em 2 toques:** tocar em `"Pago"` abre confirmação inline pré-preenchida com o saldo em aberto e forma `"Pix"`; confirmar grava e invalida `['cobrancas-mes', espaco.id]`. Valor editável para baixa parcial; valores acima do saldo recebem erro do servidor diretamente no campo, preservando o valor digitado.
- **Sem fila offline:** gravações de pagamento e desfazer não entram na fila offline; sem rede, a tela exibe erro claro e não grava nada.
- **Quatro estados e 375 px:** carregando (esqueleto `aria-busy`), erro (`role="alert"` com `"Tentar de novo"`, nunca lista vazia), vazio (contextual para mês ou filtro) e sucesso; zero rolagem horizontal em 375 px e apenas tokens do tema.

### 2.4 Encaixe preparado para a seção "Plano e pagamento" da ficha (DIN.5)

- A seção "Plano e pagamento" da ficha pertence ao card DIN.5, ainda não implementado.
- Em vez de criar a seção aqui fora de ordem, exportamos `obterSituacaoCobrancasMesPessoa` e `obterSituacaoCobrancasMesPessoaNoBanco` em `src/blocos/dinheiro/index.ts`, devolvendo a situação consolidada do mês (`sem_cobranca`, `pago`, `parcial`, `em_aberto`, `em_atraso`), valores e lista de cobranças da pessoa (como cliente pelas assinaturas ou como pagador) para consumo direto no DIN.5.

## 3. Seed de demonstração

Em `scripts/seed/dinheiro.ts`, preservando exatamente o conjunto de cobranças da DIN.6 e mantendo `(assinaturaA1/A2, competenciaAtual)` livres para a geração de irmãos da DIN.7, ajustamos o cálculo dos vencimentos do espaço A ("Judô Exemplo") para ficarem garantidos dentro do mês atual em qualquer dia do ano (`greatest(inicio_mes, ...)` e `least(fim_mes, hoje + 5)`), e fixamos `criadoEm` nos recebimentos antigos do seed (`hoje - 20 dias` e `ontem`). Assim, a escola de demonstração exibe no mês atual uma cobrança paga (R$ 180,00), uma parcial (R$ 100,00 de R$ 162,00, faltam R$ 62,00) e uma em aberto (R$ 120,00), além da cancelada (fora da lista e do resumo).

## 4. Fora do escopo

- Atrasos consolidados por responsável e acordos (DIN.9).
- Pix, boleto e link de pagamento pelo provedor (DIN.16).
- Seção "Plano e pagamento" na ficha do aluno (DIN.5).

## 5. Decisões para o Gustavo

1. **Regra do mês:** cobranças com vencimento dentro do mês selecionado, excluindo canceladas; `Previsto` = soma dos totais, `Recebido` = soma dos recebimentos não desfeitos dessas cobranças e `Em aberto = Previsto - Recebido`, fechando sempre a conta do topo.
2. **Desfazer recebimento:** sem `DELETE`; usa `desfeito_em` e `desfeito_por` com `GRANT UPDATE` restrito às três colunas (`desfeito_em`, `desfeito_por`, `atualizado_em`), RLS `privado.pode_ver_dinheiro()`, gatilho impedindo qualquer outra alteração ou reversão e trava `FOR UPDATE` na cobrança. Só vale para recebimento manual cujo `criado_em` cai no dia de hoje no fuso do espaço.
3. **Recebimento desfeito na geração (DIN.7):** `privado.cobranca_tem_recebimento` e a busca de agrupamento ignoram recebimentos desfeitos (`desfeito_em IS NULL`), tratando uma cobrança revertida para `aberta` como apta a receber novos itens agrupados no mesmo vencimento.
4. **Seção "Plano e pagamento" da ficha (DIN.5):** não foi criada neste card por pertencer ao DIN.5; deixamos `obterSituacaoCobrancasMesPessoa` e `obterSituacaoCobrancasMesPessoaNoBanco` exportadas em `src/blocos/dinheiro/index.ts` e testadas.
5. **Termo novo do dicionário (`cobranca`):** incluído em `TERMOS_CHAVE` (20 termos) com padrão `"mensalidade"` / `"mensalidades"` (feminino) no pacote `artes-marciais`, e rótulo genérico `"Cobrança"` em Configurações > Nomes.
6. **Limite da lista mensal:** `LIMITE_LISTA_COBRANCAS_MES = 500` cobranças por mês, com aviso de truncamento quando excedido.
