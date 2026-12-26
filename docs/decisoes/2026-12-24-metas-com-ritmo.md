# Decisão: Metas com ritmo (GES.4)

- **Data:** 2026-12-24 (revisada e integrada na `main` em 2026-12-25)
- **Card:** GES.4 (`t_b7b1a63b`), bloco `gestao`, tela `/metas` e integração no `/painel/clientes` (CA3)
- **Status:** Integrado sobre `origin/main` (`0a42028`), aguardando revisão final local
- **Superfície sensível:** Migration, RLS e papel (metas podem incluir indicadores financeiros, PR-11)
- **Relacionadas:** GES.1 (`2026-12-12-catalogo-de-indicadores.md`), GES.2 (`2026-12-19-painel-financeiro.md`), GES.3 (`painel-clientes`), GES.5 (indicadores explicados), GES.6 (resumo da semana).

## 1. Objetivo

Permitir que o dono defina metas ligadas aos indicadores do catálogo (GES.1 e GES.3), acompanhe em `/metas` se está no ritmo ou abaixo do ritmo (respeitando o sentido `subir` ou `descer`), veja o realizado contra a meta no painel de clientes (`/painel/clientes`, Critério 3) e exponha o serviço reutilizável para cartões explicados (GES.5) e resumo da semana (GES.6).

## 2. Decisões técnicas

### 2.1 Tabela `public.metas` e coluna `valor_inicial`

- **Escolha:** criar `public.metas` (migration `0131_gestao_metas.sql`, regenerada sobre `0130` sem tocar `0121` a `0130`) com as colunas do card (`id`, `espaco_id`, `indicador_id`, `inicio`, `fim`, `valor_alvo`, `criado_por`, `criado_em`) acrescidas de `valor_inicial` (inteiro anulável), `ativa` (booleano, padrão `true`) e `atualizado_em` (mantida por gatilho `privado.definir_atualizado_em()`). Índice único parcial `metas_espaco_indicador_ativa_uidx` em `(espaco_id, indicador_id) WHERE ativa = true`.
- **Por quê `valor_inicial`:** indicadores financeiros de posição como `dinheiro.em_atraso` e `gestao.clientes_ativos_em_dia` não possuem histórico retroativo de quitação (conforme registrado na GES.1). Sem salvar o ponto de partida na criação da meta, não é possível medir a velocidade real de queda do atraso ao longo dos meses (Critério 4). O campo é anulável porque indicadores percentuais (como `presenca.frequencia_media`) devolvem `null` quando não há base no período da criação.
- **Por quê `ativa` sem `DELETE`:** segue o padrão de `ofertas`, `descontos`, `regras_periodo` e `pausas`. Encerrar uma meta grava `ativa = false` e registra o evento `gestao.meta_encerrada`, preservando o histórico e mantendo `DELETE` e `TRUNCATE` negados (`42501`) para `app_usuario`. O índice único parcial garante no máximo uma meta ativa por indicador no espaço, eliminando ambiguidade quando GES.3, GES.5 e GES.6 consultam a meta de um indicador.

### 2.2 Definição de ritmo por natureza de indicador (sem piso e sem arredondamento prévio)

A meta nunca recalcula o indicador fora do catálogo: sempre chama `indicador.calcular(contexto, periodo)` do catálogo da GES.1/GES.3. Dos 10 indicadores do catálogo atual, 8 aceitam meta (classificados em três naturezas) e 2 ficam fora das metas neste card (`pessoas.saidas` e `retencao.em_risco`, ver seção 4):

| Natureza | Indicadores do catálogo | Unidade de ritmo | Regra de ritmo |
| --- | --- | --- | --- |
| `posicao` (estoque no dia) | `pessoas.clientes_ativos`, `gestao.clientes_ativos_em_dia`, `dinheiro.em_atraso` | Por mês (`30` dias) quando restam 30 dias ou mais; por semana (`7` dias) quando restam menos de 30 dias | Compara `avanço / dias decorridos` contra `faltam / dias restantes` sem piso e sem arredondamento prévio (multiplicação cruzada exata com `BigInt`). No dia da criação (`diasDecorridos === 0`), se o alvo ainda não foi atingido e o prazo é futuro, mostra o selo neutro `Começou hoje` (`situacao: 'comecou_hoje'`); se o alvo já estiver atingido, vale `Meta atingida`; se o prazo terminar no mesmo dia com falta, vale `Abaixo do ritmo`. No texto, necessário e atual aparecem com até 1 casa decimal (em reais, centavos), limpando ruído de ponto flutuante (`toFixed(6)`): arredondamento comum em `no_ritmo`, e necessário para cima (`teto`) com atual para baixo (`piso`) em `abaixo_do_ritmo`. |
| `fluxo_mensal` (acumulado no mês) | `dinheiro.recebido`, `pessoas.entradas` | Por semana (`7` dias), contando desde o dia 1º do mês | Como `dinheiro.recebido` e `pessoas.entradas` zeram todo mês, prazos fora do mesmo mês de início são recusados na criação e na edição (`400 VALIDATION_FAILED`) com mensagem usando o nome do indicador resolvido pelo dicionário (`mensagemPrazoFluxoMensal`). Mesmo quando a meta é criada no meio do mês (ex.: dia 20), o tempo decorrido conta a partir do dia 1º do mês (`diasDecorridos = dia - 1 + 1`), coerente com o acumulado já realizado no mês. |
| `percentual` (taxa de 0% a 100%) | `presenca.frequencia_media`, `presenca.compromissos_com_presenca`, `dinheiro.pagos_ate_vencimento` | Pontos percentuais (`p.p.`) por mês (ou por semana abaixo de 30 dias) | Mesma comparação exata e mesma regra de dia da criação (`comecou_hoje`) e arredondamento direcional de `posicao`, com validação de alvo inteiro entre `0` e `100` e tratamento de `valorAtual === null` como `sem_dados`. |

### 2.3 Avaliação após o prazo (`hoje > fim`), corte na data final, cache por período e histórico retroativo

- Quando `hoje > meta.fim`, `montarPeriodoParaDataReferencia(meta.fim)` monta o corte exato no prazo da meta: `inicio = YYYY-MM-01`, `fim = dataReferencia`, `proximoMes = somarDiasIso(dataReferencia, 1)` e `dataReferencia = meta.fim`. Metas em curso (`hoje <= meta.fim`) e `indicadoresDisponiveis` seguem usando `periodoAtual` sem alteração.
- Com esse corte, fatos ocorridos depois do prazo (recebimentos posteriores em `dinheiro.recebido` ou compromissos posteriores em `presenca.compromissos_com_presenca` e `presenca.frequencia_media`) não alteram uma meta já vencida.
- Em `dinheiro.pagos_ate_vencimento` (`src/blocos/dinheiro/indicadores.ts`), o indicador continua olhando as cobranças do mês inteiro passando `obterProximoMesIso(periodo.mes)`, e `obterContagemPagosAteVencimentoNoBanco` (`src/blocos/dinheiro/cobrancas.ts`) conta como paga no prazo apenas cobranças com `quitado_em_local <= dataReferencia` nos dois filtros. Assim, cobranças com vencimento posterior ao prazo pagas adiantadas até o prazo contam igualmente no último dia e após o prazo, cobranças pagas depois do prazo não mudam a meta vencida, e o painel de mês fechado mantém o mesmo resultado.
- A chave do cache intra-transação inclui todo o recorte do período (`indicadorId:mes:inicio:fim:proximoMes:dataReferencia`), evitando colisão entre metas vencidas no meio do mês, metas de mês anterior e o valor corrente exibido em `indicadoresDisponiveis`.
- Para indicadores que não guardam foto retroativa de quitação (`dinheiro.em_atraso` e `gestao.clientes_ativos_em_dia`, conforme GES.1), o DTO marca `semHistoricoNoPrazo: true` quando `hoje > fim` e o texto avisa explicitamente que o indicador não guarda histórico da data final.

### 2.4 Conversão de moeda e crescimento líquido vs matrículas

- **Conversão de moeda:** o formulário de `/metas` usa exclusivamente `interpretarValorReaisParaCentavos` e `formatarCentavosParaInputReais` de `src/lib/dinheiro.ts`, evitando interpretações erradas de separador de milhar (`"4.500"` -> `R$ 4.500,00`, `"10.000"` -> `R$ 10.000,00`, `"4.500,00"` -> `R$ 4.500,00`).
- **Crescimento líquido vs matrículas:** o bloco `pessoas` (`src/blocos/pessoas/index.ts`) não expõe contagem de entradas do mês nesta etapa (entradas e saídas entram no GES.3) e o indicador `pessoas.clientes_ativos` mede saldo líquido de ativos (entradas menos saídas). A conta mede crescimento líquido por período, com texto coerente usando o nome do indicador resolvido pelo dicionário `t()`.

### 2.5 Integração no painel de clientes (Critério 3)

- Com o GES.3 na `main`, `obterPainelClientes` (`src/blocos/gestao/painel-clientes.ts`) chama `obterRealizadoContraMetasNoBanco` **na mesma transação** do painel, filtrando pelos indicadores que aparecem na tela (`pessoas.clientes_ativos`, `pessoas.entradas` e, quando `frequenciaDisponivel`, `presenca.frequencia_media`), sempre restrito a `dono` e `rahz` (`equipe` recebe `403`).
- Em `/painel/clientes` (`src/web/painel-clientes.tsx`), quando `dados.metas` tem itens, a seção `Metas` exibe o realizado contra a meta com selo, prazo, link para `/metas` e o aviso de ausência de histórico retroativo sempre que `semHistoricoNoPrazo` for verdadeiro. Sem metas ativas, nada muda na tela.

### 2.6 Segurança, RLS e autorização

- Rotas `GET /api/metas`, `POST /api/metas` e `PATCH /api/metas/:id` registradas em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`) sob `{ bloco: 'nucleo', papelMinimo: 'dono' }`, reforçadas por `exigirPapel('dono')` na rota, conferência de papel no serviço e `Cache-Control: no-store`.
- Migration `0132_rls_metas.sql`: RLS em `public.metas` para `app_usuario` exigindo `espaco_id`, `privado.e_membro(espaco_id)` e `privado.papel_atual() IN ('dono', 'rahz')` em `SELECT`, `INSERT` (fixando também `criado_por = app.usuario_id`) e `UPDATE`. Sem privilégios para `app_sistema`, `app_auth` ou `app_publico` (GES.6 concederá leitura a `app_sistema` quando necessário).
- Política `RESTRICTIVE` `eventos_ges4_leitura_restrita` em `public.eventos` impede `equipe` de ler eventos `gestao.meta_criada`, `gestao.meta_atualizada` e `gestao.meta_encerrada`.
- Gatilhos `metas_espaco_fixo` (`privado.impedir_troca_de_espaco()`) e `metas_atualizado_em` (`privado.definir_atualizado_em()`).
- Segmento `'metas'` adicionado à allowlist `SEGMENTOS_ROTA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts`.

### 2.7 Tela `/metas` e seed de demonstração

- Rota `/metas` registrada em `REGISTRO_BLOCOS.nucleo` (`src/web/blocos.tsx`) com `papelMinimo: 'dono'` e carregada sob demanda via `React.lazy` em `src/web/rotas.tsx`.
- Quatro estados explícitos: carregando (esqueleto), erro (`role="alert"` com `"Tentar de novo"`), vazio (mensagem e formulário de criação imediata) e sucesso.
- Sem rolagem horizontal em 375 px, alvos de toque de no mínimo 44 px (`min-h-11`), validação por campo com foco no primeiro erro, proteção contra clique duplo e confirmação inline para encerrar (sem `window.confirm`).
- `scripts/seed/gestao.ts` semeia, com datas relativas a `agora` no fuso `America/Sao_Paulo`, uma meta abaixo do ritmo (`pessoas.clientes_ativos`) e uma meta no ritmo (`dinheiro.em_atraso`) no espaço A, além de uma meta ativa no espaço B para os testes de isolamento.

## 3. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: Dono cria meta "220 alunos ativos até 31/03/2027" e cartão mostra quanto falta por mês | `src/lib/metas.test.ts`, `src/blocos/gestao/metas.test.ts`, `src/web/metas.test.tsx` e `e2e/metas.spec.ts` |
| CA2: Com 4 no mês e 6 necessários, cartão mostra "Abaixo do ritmo" | `src/lib/metas.test.ts`, `src/blocos/gestao/metas.test.ts` e `src/web/metas.test.tsx` |
| CA3: Painel de clientes (`/painel/clientes`) mostra o realizado contra a meta dos indicadores com meta na mesma transação, sem alterar a tela quando não há meta, com aviso se `semHistoricoNoPrazo` for verdadeiro e 403 para equipe | `src/blocos/gestao/painel-clientes.test.ts`, `src/web/painel-clientes.test.tsx`, `e2e/painel-clientes.spec.ts` e `src/blocos/gestao/metas.test.ts` |
| CA4: Meta de "em atraso" (sentido descer) mostra "No ritmo" quando cai na velocidade necessária | `src/lib/metas.test.ts`, `src/blocos/gestao/metas.test.ts` (com recebimentos reais em PGlite), `src/web/metas.test.tsx` e `e2e/metas.spec.ts` |
| Correções da revisão (rodadas 1 e 2: moeda, ritmo exato, arredondamento direcional sem ruído com varredura, selo neutro `Começou hoje` nos três casos do dia da criação, `dinheiro.recebido` no mesmo mês, corte exato de meta vencida no dia 20 sem impacto de fatos posteriores e preservação do painel de mês fechado) | `src/lib/metas.test.ts`, `src/blocos/gestao/metas.test.ts`, `src/web/metas.test.tsx` e `e2e/metas.spec.ts` |
| Isolamento e segurança: 4 usuários, equipe 403 e 0 linhas na RLS | `src/blocos/gestao/metas.test.ts`, `src/servidor/autorizacao.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` e `e2e/metas.spec.ts` |

## 4. Decisões para o Gustavo

1. **Coluna `valor_inicial` na tabela `metas`:** acrescentada além das colunas listadas no card para registrar o valor do indicador na criação da meta, indispensável para medir a velocidade de queda de `dinheiro.em_atraso` (sem histórico retroativo na GES.1).
2. **Crescimento líquido em `pessoas.clientes_ativos` e fluxo mensal em `pessoas.entradas`:** `pessoas.clientes_ativos` mede saldo líquido (entradas menos saídas) com texto explícito de crescimento líquido; com o GES.3 na `main`, `pessoas.entradas` também está disponível como meta de `fluxo_mensal` dentro do mês, com o nome resolvido pelo dicionário do espaço.
3. **`dinheiro.recebido` e `pessoas.entradas` restritos ao mesmo mês:** como os dois indicadores zeram todo dia 1º, prazos fora do mês de início são recusados (`400`) usando o nome do indicador escolhido até haver regra definida para metas plurimensais de fluxo.
4. **Indicadores `pessoas.saidas` e `retencao.em_risco` fora das metas neste card:** não aparecem na lista de escolha (`indicadoresDisponiveis`) e a API recusa criação com `400`. `pessoas.saidas` é um teto/limite máximo no mês, que exige uma conta própria (diferente de meta de queda de estoque); `retencao.em_risco` guarda apenas o retrato do dia, sem histórico retroativo para medir evolução ou fechamento no prazo.
5. **Ritmo exato sem piso, arredondamento direcional no texto e selo neutro `Começou hoje`:** a classificação compara `avanço / dias decorridos` com `faltam / dias restantes` sem arredondamento prévio; no texto, necessário e atual aparecem com até 1 casa decimal (centavos em reais), limpando ruído de ponto flutuante (`toFixed(6)`), com arredondamento comum em `no_ritmo` e necessário para cima / atual para baixo em `abaixo_do_ritmo`. No dia da criação de metas de posição e percentual com prazo futuro e alvo ainda não atingido, o selo é `Começou hoje` (`comecou_hoje`).
6. **Uma meta ativa por indicador por espaço (`ativa = false` ao encerrar):** evita ambiguidade no painel de clientes (GES.3), nos cartões explicados (GES.5) e no resumo da semana (GES.6), preservando o histórico sem `DELETE`.
7. **Sem privilégios de `app_sistema` em `metas` neste card:** seguindo privilégio mínimo, o acesso somente leitura de `app_sistema` entra no GES.6 (resumo da semana).
8. **Migrations regeneradas como `0131` e `0132` sobre `origin/main` (`0a42028`):** preservam integralmente `0121` a `0130` e aplicam o mesmo SQL aprovado no SHA `41b3712`.
9. **Dependências novas:** nenhuma.

## 5. Fora do escopo

- Metas de teto mensal (`pessoas.saidas`) e de indicadores sem histórico diário (`retencao.em_risco`).
- Cartões explicados com alavancas e próxima ação (GES.5).
- Resumo da semana (GES.6).
- Plano para bater a meta (GES.7, V3).

## 6. Verificação local (integração sobre `origin/main` `0a42028`)

Base: `origin/main` (`0a420284b4673659cde74543362cdde58e12375a`). Todos os comandos abaixo rodaram no Mac em `/Users/gustavomorsch/Projects/judo-wt/ges4` via `mise exec --`, com os tempos limite padrão:

| Comando | Resultado |
| --- | --- |
| `pnpm db:gerar` | Passou (`No schema changes, nothing to migrate`) |
| `pnpm typecheck` | Passou (0 erros) |
| `pnpm lint` | Passou (0 erros, 0 avisos) |
| `pnpm checar:termos` | Passou (0 erros, 0 avisos) |
| `pnpm checar:tabelas` | Passou (52 tabelas verificadas no schema `public`) |
| `pnpm test --maxWorkers=2` | Passou com tempos padrão (213 arquivos, 1.397 testes aprovados em 305s) |
| `pnpm test:isolamento` | Passou com tempos padrão (27 arquivos, 122 testes aprovados em 38,4s) |
| `pnpm build` | Passou (`metas` 1,83 KB + 5,03 KB gzip; `painel-clientes` 4,16 KB gzip) |
| `pnpm tamanho` | Passou (208,62 KB gzip, teto de 250 KB) |
| `pnpm exec playwright test e2e/metas.spec.ts e2e/painel-clientes.spec.ts` | Passou (2 testes aprovados em 375x812 e 320x812 em 20,7s) |

Nenhum push, abertura de PR ou merge foi realizado. Aguardando revisão final local do novo SHA.
