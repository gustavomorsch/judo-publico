# Decisão: Catálogo de indicadores (GES.1)

- **Data:** 2026-12-12
- **Card:** GES.1 (`t_b4e066ab`), bloco `gestao` (e `indicadores.ts` em `pessoas`, `presenca`, `dinheiro`)
- **Status:** proposta (implementada localmente para revisão independente)
- **Superfície sensível:** Leitura agregada de vários blocos (`pessoas`, `presenca`, `dinheiro`), filtragem por papel mínimo (`equipe` vs `dono`) e por blocos ligados do espaço.
- **Relacionadas:** NUC.3 (`2026-11-26-pacotes-e-blocos.md`), NUC.4 (`2026-11-28-dicionario-do-nicho.md`), PRE.6 (`src/blocos/presenca/pendentes.ts`), PRE.7 (`2026-12-01-frequencia.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.8 (`2026-12-06-mensalidades-do-mes.md`), DIN.9 (`2026-12-07-atrasos-e-acordos.md`).

## Contexto

O card GES.1 implementa GES-07: cada bloco declara seus indicadores em `indicadores.ts` com o contrato `{ id, nome, unidade, sentidoBom, papelMinimo, calcular(contexto, periodo) }`, e o bloco novo `src/blocos/gestao` expõe `GET /api/indicadores?periodo=AAAA-MM` reunindo os indicadores dos blocos ligados sem acoplamento a cada bloco futuro.

Restrições importantes desta base:
- **Sem migration e sem tabela nova:** o card DIN.12 corre em paralelo no repositório criando a próxima migration. Alterar `BLOCOS` em `src/pacotes/tipos.ts` exigiria migration na constraint `espacos_blocos_ligados_validos` e na função `privado.alterar_bloco`.
- **Fronteira entre blocos sem ciclos:** o ESLint (`blocos/entrada-publica`) impede imports internos entre blocos e `termos/sem-vocabulario-de-nicho` proíbe vocabulário fixo do nicho em `src/blocos/`.
- **Desempenho e isolamento:** toda leitura passa por `comTransacaoLeitura` (`app_usuario`, RLS ativa) em consultas SQL agregadas para ficar bem abaixo de 10 ms de CPU no Worker.

## Opções

### A. Registro central em `src/indicadores/index.ts` + motor agnóstico em `src/blocos/gestao` + rota sob `bloco: 'nucleo'` (sem migration)

Os tipos puros do contrato e a validação de período ficam em `src/lib/indicadores.ts`; os tipos de servidor com `TransacaoNodePg` ficam em `src/indicadores/tipos.ts`; cada bloco exporta `INDICADORES_<BLOCO>` em seu `index.ts`; o registro central `src/indicadores/index.ts` reúne o catálogo (mesmo padrão de `src/encaixes/index.ts` e `src/ganchos/index.ts`). O serviço `src/blocos/gestao/servico.ts` recebe o catálogo por injeção (sem importar indicadores de outros blocos), filtra por `papelMinimo` e `blocosLigados`, resolve os nomes pelo dicionário e executa o cálculo em transação somente leitura. A rota `GET /api/indicadores` entra em `CLASSIFICACAO_ROTAS` sob `{ bloco: 'nucleo', papelMinimo: 'equipe' }`, como `GET /api/hoje`.

- **Prós:** zero ciclo de import; zero migration (sem conflito com DIN.12); adicionar um bloco de exemplo com `indicadores.ts` ao catálogo não altera uma linha de `src/blocos/gestao`; `src/blocos/gestao/indicadores.ts` calcula a métrica principal usando apenas os `index.ts` de `pessoas` e `dinheiro`.
- **Contras:** `gestao` ainda não aparece como chave desligável em `espacos.blocos_ligados` até uma migration futura (GES.2 ou GES.4).
- **Custo:** 1 card (GES.1) · **Risco:** baixo, segue exatamente os precedentes consolidados de `src/encaixes/` e `src/ganchos/`.

### B. `src/blocos/gestao` importa diretamente todos os `INDICADORES_*` e adiciona `'gestao'` em `BLOCOS` com migration

`gestao` importaria todos os blocos produtores diretamente no seu serviço e abriria migration alterando `espacos_blocos_ligados_validos`, o default de `espacos.blocos_ligados` e `privado.alterar_bloco`.

- **Prós:** `gestao` já nasceria ligável/desligável por espaço no banco.
- **Contras:** viola o escopo sem migration em paralelo ao DIN.12; acopla `src/blocos/gestao/servico.ts` a cada bloco novo (enfraquecendo o CA5) e aproxima ciclos de dependência quando blocos precisarem de tipos de gestão.
- **Custo:** 1 card + risco de conflito de migration e snapshot com DIN.12 · **Risco:** alto em execução paralela.

### C. Persistir catálogo de indicadores em tabela no banco

Criar tabela `indicadores` no banco para cadastro dinâmico.

- **Prós:** permitiria edição de metadados via banco.
- **Contras:** o planejamento (seção 5) fixa explicitamente que o catálogo de indicadores mora em código (`(catálogo em código), metas`), porque o cálculo é função TypeScript/SQL ligada ao bloco.
- **Custo:** maior e contrário ao planejamento · **Risco:** médio (complexidade sem ganho).

## Decisão recomendada

**Opção A**, porque cumpre integralmente os 5 critérios de aceite sem abrir migration durante o trabalho paralelo do DIN.12, mantém `src/blocos/gestao/servico.ts` completamente desacoplado de blocos específicos (provado no CA5), evita ciclos de import seguindo o padrão já provado de `src/encaixes/` e `src/ganchos/`, e concentra todas as contas em SQL agregado na mesma transação somente leitura. Abrimos mão, por ora, de tornar `gestao` uma chave desligável individualmente em `espacos.blocos_ligados`, o que pode entrar numa migration futura quando GES.2 ou GES.4 precisarem.

## Modelo de dados

Não se aplica (card sem migration e sem tabela nova).

Toda leitura ocorre sobre tabelas já existentes com RLS ativa sob `app_usuario` e `SET LOCAL transaction_read_only = on`:
- `public.espacos` (fuso, pacote, dicionário e `blocos_ligados` do espaço ativo);
- `public.pessoas` e `public.vinculos` (bloco `pessoas`, respeitando EQP.2 para equipe);
- `public.compromissos`, `public.grupos`, `public.presencas` e `public.presenca_atual` (bloco `presenca`, respeitando EQP.2);
- `public.cobrancas`, `public.cobranca_itens`, `public.assinaturas`, `public.recebimentos` e `public.acordos` (bloco `dinheiro`, com RLS `privado.pode_ver_dinheiro()`, nunca executadas para equipe nem com `dinheiro` desligado).

## Contratos

### Contrato de `indicadores.ts` (`src/lib/indicadores.ts` e `src/indicadores/tipos.ts`)

```ts
export type UnidadeIndicador = 'numero' | 'percentual' | 'centavos'
export type SentidoBomIndicador = 'subir' | 'descer'

export interface PeriodoIndicador {
  mes: string            // 'AAAA-MM'
  inicio: string         // 'AAAA-MM-01'
  fim: string            // último dia do mês em 'AAAA-MM-DD'
  proximoMes: string     // primeiro dia do mês seguinte em 'AAAA-MM-DD'
  dataReferencia: string // min(hojeNoFusoDoEspaco, fim)
}

export interface ContextoIndicador {
  espacoId: string
  usuarioId: string
  papel: PapelMembro
  fuso: string
  dataHoje: string
  agora: Date
  blocosLigados: readonly BlocoId[]
  t: FuncaoTradutorTermos
  tx: TransacaoNodePg
}

export interface Indicador {
  readonly id: string
  readonly bloco: BlocoId | 'gestao' | (string & {})
  readonly blocosNecessarios?: readonly BlocoId[]
  readonly nome: (t: FuncaoTradutorTermos) => string
  readonly unidade: UnidadeIndicador
  readonly sentidoBom: SentidoBomIndicador
  readonly papelMinimo: PapelMembro
  calcular(contexto: ContextoIndicador, periodo: PeriodoIndicador): Promise<number | null>
}
```

Regras do contrato:
- **Elegibilidade prévia:** antes de chamar `calcular`, o serviço exige `papelAtendeMinimo(contexto.papel, indicador.papelMinimo)` e que todos os blocos exigidos (`indicador.blocosNecessarios` quando informado, ou `[indicador.bloco]`) estejam presentes em `espacos.blocos_ligados`. Indicador filtrado não aparece na resposta e seu `calcular` não é executado.
- **Precisão dos valores:**
  - `numero`: inteiro não negativo (`number`, `>= 0`).
  - `centavos`: inteiro em centavos (`number`, `>= 0`).
  - `percentual`: inteiro arredondado de `0` a `100` (`Math.round((numerador / denominador) * 100)`), alinhado a `PRE.6` (`calcularPercentualComPresenca`) e `PRE.7` (`calcularPercentualFrequencia`). Quando o denominador é `0`, devolve `null` (nunca `NaN`, evitando confundir ausência de base no período com `0%`).
- **Período e fuso:** `periodo` segue o formato `AAAA-MM` (ano `1970..2100`, mês `01..12`). Quando omitido, assume o mês corrente no fuso do espaço (`espacos.fuso`, padrão `America/Sao_Paulo`). `dataReferencia` é `min(hojeLocal, fim)`: no mês atual usa hoje; em meses anteriores usa o fim do mês (conforme documento 3); em meses futuros limita-se a hoje para não antecipar atrasos.

### Catálogo inicial (7 indicadores)

| # | ID | Bloco (necessários) | Nome (dicionário `artes-marciais`) | Unidade | Sentido bom | Papel mínimo | Regra (SQL agregado) |
|---|---|---|---|---|---|---|---|
| 1 | `gestao.clientes_ativos_em_dia` | `gestao` (`pessoas`, `dinheiro`) | Alunos ativos com pagamento em dia | `numero` | `subir` | `dono` | Pessoas ativas em `dataReferencia` (`pessoas`) excluindo quem tem cobrança em atraso (`dinheiro`: pagador direto, vínculo de item de assinatura ou vínculo da cobrança original de parcela de acordo). Inativos em atraso não descontam ativos. |
| 2 | `pessoas.clientes_ativos` | `pessoas` | Alunos ativos | `numero` | `subir` | `equipe` | `COUNT(DISTINCT v.pessoa_id)` com vínculo ativo em `dataReferencia` (`inicio_em <= d AND (fim_em IS NULL OR fim_em > d)`), respeitando RLS/EQP.2. |
| 3 | `presenca.compromissos_com_presenca` | `presenca` | Aulas com chamada | `percentual` | `subir` | `equipe` | Reutiliza a consulta SQL agregada de `PRE.6` (`obterPercentualComPresencaNoBanco`) no intervalo `[inicio, fim]`. |
| 4 | `presenca.frequencia_media` | `presenca` | Frequência média | `percentual` | `subir` | `equipe` | Razão agregada `sum(presentes) / sum(elegiveis)` de `PRE.7` em SQL agregado sobre `presenca_atual` e compromissos realizados de grupos visíveis no intervalo `[inicio, fim]`, excluindo visitantes/experimentais e compromissos só não regulares. |
| 5 | `dinheiro.recebido` | `dinheiro` | Recebido | `centavos` | `subir` | `dono` | Soma de `recebimentos.valor_centavos` com `desfeito_em IS NULL` e `recebido_em` dentro de `[inicio, proximoMes)` no fuso do espaço (visão caixa PR-07; não inclui lançamentos avulsos do DIN.12). |
| 6 | `dinheiro.em_atraso` | `dinheiro` | Em atraso | `centavos` | `descer` | `dono` | Reutiliza `obterTotalEmAbertoNoBanco` (`DIN.6`/`DIN.9`): soma do saldo em aberto de cobranças `aberta`/`parcial` com `vencimento < dataReferencia` (acordos de nova data, desconto e parcelamento refletem automaticamente). |
| 7 | `dinheiro.pagos_ate_vencimento` | `dinheiro` | Pagos até o vencimento | `percentual` | `subir` | `dono` | Percentual de cobranças não canceladas com `vencimento` em `[inicio, proximoMes)` elegíveis no denominador (`vencimento <= dataReferencia` ou já `paga` com último recebimento ativo `<= vencimento` no fuso do espaço) que foram quitadas até o vencimento. Cobranças abertas ou parciais que ainda vão vencer após `dataReferencia` ficam fora do denominador para não derrubar o indicador no início do mês; cobranças pagas antes de vencer contam no numerador e no denominador. |

### Rota e funções públicas

| Tipo | Nome | Entrada | Saída e erros |
|---|---|---|---|
| Rota API | `GET /api/indicadores` | Query opcional `?periodo=AAAA-MM`; espaço e papel do contexto validado (`bloco: 'nucleo'`, `papelMinimo: 'equipe'`) | `200` `{ periodo, inicio, fim, dataReferencia, fuso, indicadores }` com `Cache-Control: no-store` · `400 VALIDATION_FAILED` período inválido · `401` sem sessão · `403` sem acesso ao espaço |
| Serviço (`gestao`) | `calcularIndicadores` | `(executar, contexto, { periodo?, indicadores?, agora? })` | `ResultadoServicoGestao<RespostaIndicadoresDto>` |
| Registro central | `INDICADORES_PRODUCAO`, `montarCatalogoIndicadores` (`src/indicadores/index.ts`) | Listas de indicadores por bloco | Catálogo imutável com validação de IDs únicos |
| Helpers expostos (`index.ts`) | `pessoas`: `contarPessoasAtivasNoBanco`, `contarPessoasAtivasExcluindoNoBanco` · `dinheiro`: `obterRecebidoNoMesNoBanco`, `obterPercentualPagosAteVencimentoNoBanco`, `obterReferenciasEmAtrasoNoBanco` · `presenca`: `obterPercentualComPresencaNoBanco`, `obterFrequenciaMediaEspacoNoBanco` | `tx`, `espacoId`, período/data | Totais agregados e UUIDs mínimos sem dado pessoal |
| Rotina / Gatilho | não se aplica | | |

## Ordem de implementação

| # | Card | Depende de | Pode correr em paralelo com |
|---|---|---|---|
| 1 | GES.1 Catálogo de indicadores (este card) | PRE.6, PRE.7, DIN.6 | DIN.12 (toca apenas exportações aditivas em `src/blocos/dinheiro/`) |
| 2 | GES.2 Painel financeiro | GES.1, DIN.14 | DIN.16 |
| 3 | GES.3 / GES.4 / GES.5 (V2: painel de clientes, metas, cartões explicados) | GES.1 | Demais blocos da V2 que adicionarem `indicadores.ts` |

## Riscos

| Risco | Mitigação |
|---|---|
| Vazamento de dados financeiros para `equipe` via indicador composto | `gestao.clientes_ativos_em_dia` declara `papelMinimo: 'dono'` e `blocosNecessarios: ['pessoas', 'dinheiro']`; filtro prévio impede até a execução do `calcular`, além da RLS `privado.pode_ver_dinheiro()` no banco. |
| Ex-alunos inativos com cobrança atrasada distorcerem "alunos ativos com pagamento em dia" | A subtração usa interseção real no SQL (`contarPessoasAtivasExcluindoNoBanco`), nunca `totalAtivos - totalInadimplentes`. |
| Crianças em atraso não descontadas quando o `pagador_id` é o responsável (ou em parcelamento DIN.9) | `obterReferenciasEmAtrasoNoBanco` retorna tanto `pagadoresIds` quanto `vinculosIds` (dos itens de assinatura e da cobrança original de acordos de parcelamento). |
| Divergência de regra com PRE.6, PRE.7 ou DIN.9 | Reutilização direta de `obterPercentualComPresencaNoBanco` (PRE.6), `obterTotalEmAbertoNoBanco` (DIN.6/DIN.9) e equivalência exata em SQL da lógica de `PRE.7`, conferidas em testes automatizados. |
| Conflito com DIN.12 (Codex) no bloco dinheiro | Sem migrations; alterações em `src/blocos/dinheiro/` restritas a arquivo novo `indicadores.ts` e adições no final de `cobrancas.ts` e `index.ts`. |

## Fora deste desenho

- Metas (GES.4) e cartões explicados com alavancas e próxima ação (GES.5), na V2.
- Tela `/painel/financeiro` e soma de lançamentos avulsos do caixa (GES.2 e DIN.12).
- Tornar `gestao` um bloco desligável em `espacos.blocos_ligados` (exige migration fora do escopo deste card).
- Histórico retroativo do estado de quitação de cobranças em meses passados: `dinheiro.em_atraso` e `gestao.clientes_ativos_em_dia` usam o estado atual das cobranças em aberto com `vencimento < dataReferencia`, preservando 100% de consistência com `obterTotalEmAbertoNoBanco` (DIN.6/DIN.9).
