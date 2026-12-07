# Decisão: Escola de demonstração por bloco (NUC.17)

- **Data:** 2026-11-27
- **Card:** NUC.17 (`t_2e556f5e`)
- **Status:** Aprovada

## Ajustes confirmados antes da implementação

1. **Lock explícito das tabelas base mantido:** mantemos `lock table auth."user", public.espacos, public.membros in share row exclusive mode` no início da transação (como já existia na `main`) para proteger as checagens de colisão contra execução concorrente.
2. **`blocosExtras` somente em código (testes):** jamais lido de variável de ambiente nem de argumento de linha de comando.

## 1. Objetivo

Reorganizar `scripts/seed-demo.ts` em módulos por bloco dentro de `scripts/seed/`, mantendo os mesmos dados determinísticos e a idempotência, padronizando a mensagem de bloqueio de ambiente (`"Seed bloqueado neste ambiente"`), renomeando o membro de equipe do espaço A para `"Rodolfo"` e permitindo que novos blocos entrem com 1 arquivo novo e 1 linha no índice, sem alterar os arquivos dos outros blocos.

## 2. Divisão em arquivos e ordem de execução

```text
scripts/
  seed-demo.ts          ponto de entrada CLI (usado pelo workflow e por scripts/g0-*) e reexportação
  seed/
    tipos.ts            DEMO_IDS, DEMO_EMAILS, MENSAGEM_SEED_BLOQUEADO, tipos (SeedBloco, OpcoesSeedDemo, ContextoSeedDemo)
    nucleo.ts           bloco nucleo
    pessoas.ts          bloco pessoas
    agenda.ts           bloco agenda
    presenca.ts         bloco presenca
    index.ts            SEEDS_BLOCOS (ordem declarada), trava de ambiente, proteção contra colisões, transação e orquestrador
```

### Ordem declarada e respeito às chaves estrangeiras

Há duas dependências cruzadas reais entre os blocos atuais no banco:
- `public.locais` (`agenda`) referencia `public.organizacoes` (`pessoas`) em `localColegioX -> organizacaoColegioX`.
- `public.vinculos` (`pessoas`) referencia `public.grupos` e `public.locais` (`agenda`), e `public.eventos` / `public.links_acesso` (`nucleo`) referenciam `public.pessoas` (`pessoas`).

Para manter **exatamente 1 arquivo por bloco** sem violar nenhuma FK, cada módulo implementa a interface `SeedBloco`:

```ts
export interface SeedBloco {
  nome: string
  semear: (tx: DbInsercao, ctx: ContextoSeedDemo) => Promise<void>
  semearDepois?: (tx: DbInsercao, ctx: ContextoSeedDemo) => Promise<void>
}
```

O orquestrador (`scripts/seed/index.ts`) executa `SEEDS_BLOCOS` na ordem `[seedNucleo, seedPessoas, seedAgenda, seedPresenca]` em duas passagens dentro da mesma transação:

1. **Passagem 1 (`semear`, na ordem do índice):**
   1. `scripts/seed/nucleo.ts`: `auth."user"`, `privado.operadores_rahz`, `public.espacos`, `public.membros`, `public.tarefas`, `privado.avisos_recebidos`.
   2. `scripts/seed/pessoas.ts`: `public.organizacoes`, `public.pessoas`, `public.relacoes`.
   3. `scripts/seed/agenda.ts`: `public.locais`, `public.grupos`, `public.compromissos` (via `gerarCompromissosNoBanco`).
   4. `scripts/seed/presenca.ts`: `public.demo_marcacoes`.
2. **Passagem 2 (`semearDepois`, opcional, na mesma ordem):**
   1. `scripts/seed/nucleo.ts`: `public.eventos` (`eventoA`, `eventoB`) e `public.links_acesso` (`linkA`, `linkB`).
   2. `scripts/seed/pessoas.ts`: `public.vinculos` (`vinculoA1`, `vinculoA2`, `vinculoB1`).
   3. `agenda.ts` e `presenca.ts`: não precisam de `semearDepois`.

## 3. Como um bloco novo entra

- Cria-se 1 arquivo novo em `scripts/seed/<bloco>.ts` exportando um objeto `SeedBloco` (`{ nome, semear }`, com `semearDepois` opcional apenas se referenciar tabelas de blocos posteriores).
- Adiciona-se 1 linha no array `SEEDS_BLOCOS` em `scripts/seed/index.ts`.
- Nenhum arquivo dos blocos anteriores (`nucleo.ts`, `pessoas.ts`, `agenda.ts`, `presenca.ts`) precisa ser alterado.
- Para o teste do critério 4, `OpcoesSeedDemo` aceita `blocosExtras?: readonly SeedBloco[]`, permitindo registrar um bloco de exemplo apenas no teste, executá-lo junto dos blocos reais na mesma transação e verificar o resultado sem tocar em nenhum arquivo de outro bloco.

## 4. Exportações e compatibilidade

- **`scripts/seed/index.ts`** passa a ser a fonte canônica e exporta:
  - `DEMO_IDS`, `DEMO_EMAILS`, `MENSAGEM_SEED_BLOQUEADO`, `SEEDS_BLOCOS`, `semearEspacosDemo`, `conferirAmbienteSeed` e os tipos `OpcoesSeedDemo`, `ContextoSeedDemo`, `SeedBloco`, `DbInsercao`.
- **`scripts/seed-demo.ts`** permanece como ponto de entrada CLI (`node scripts/seed-demo.ts`, chamado por `.github/workflows/versao-teste.yml` e por `scripts/g0-preparar-banco.mjs`) e reexporta `DEMO_IDS`, `DEMO_EMAILS`, `MENSAGEM_SEED_BLOQUEADO`, `semearEspacosDemo` e `OpcoesSeedDemo` de `./seed/index.ts`.
- **Proposta para importações existentes:** manter os 50+ arquivos existentes (incluindo os `scripts/g0-*`, que não podem ser alterados) importando `scripts/seed-demo.ts` sem churn desnecessário, garantindo 100% de compatibilidade.

## 5. Trava de ambiente e mensagem de recusa

- Constante única `MENSAGEM_SEED_BLOQUEADO = 'Seed bloqueado neste ambiente'`.
- Regras preservadas (sem criar `SEED_PERMITIDO`):
  - **Produção sempre bloqueada:** se `process.env.NODE_ENV === 'production'` ou `process.env.AMBIENTE === 'producao'`, bloqueia antes de conectar ou gravar, mesmo que `{ ambiente: 'teste' }` seja passado em código.
  - **Fora de teste:**
    - Na CLI (`node scripts/seed-demo.ts`): exige estritamente `process.env.AMBIENTE === 'teste'` (e `NODE_ENV !== 'production'`). Caso contrário, imprime `Seed bloqueado neste ambiente\n` em `stderr` e encerra com código `1` sem tocar no banco.
    - Na função `semearEspacosDemo(db, opcoes)`: exige `(opcoes.ambiente ?? process.env.AMBIENTE) === 'teste'` ou `process.env.NODE_ENV === 'test'` (mantendo compatibilidade com testes Vitest que não passam `{ ambiente: 'teste' }` explicitamente), recusando com `new Error(MENSAGEM_SEED_BLOQUEADO)` caso contrário (por exemplo, `NODE_ENV='development'` e `AMBIENTE` ausente ou diferente de `'teste'`).
- **Privacidade nos erros:** nenhuma mensagem de erro do seed imprime `DATABASE_URL`, credenciais ou o e-mail de `SEED_EMAIL_OPERADOR`.

## 6. Dados, papéis e nomes

- **Operador (`SEED_EMAIL_OPERADOR`):** continua como `papel = 'rahz'` em `public.membros` nos dois espaços (`espacoA` e `espacoB`) e registrado em `privado.operadores_rahz`; não vira `dono`.
- **Membro de equipe do espaço A (`DEMO_IDS.equipeA`):** passa de `"Professor Auxiliar"` para `"Rodolfo"` em `auth."user"`, `public.membros` e na verificação de colisão de identidade.
- **Espaço B (`DEMO_IDS.espacoB`):** mantido como `"Judô Filial Demo"` (há 24 referências em 7 arquivos de teste de unidade, componente e E2E; manter o nome evita alterações amplas fora do escopo do card).
- **`DEMO_IDS`, `DEMO_EMAILS` e demais registros:** rigorosamente inalterados.

## 7. Lista de testes existentes afetados

1. `tests/banco/seed-demo.test.ts`:
   - Atualizar asserções das linhas 14 e 21 de `'produção'` / `/produção/` para `'Seed bloqueado neste ambiente'` / `/Seed bloqueado neste ambiente/`.
   - Expandir com testes explícitos dos 4 critérios de aceite (CA1 a CA4), inclusive recusa sem `AMBIENTE=teste`, idempotência conferindo a contagem de linhas de **todas** as 16 tabelas semeadas após 2 execuções, bloco extra registrado só no teste, checagem do nome `"Rodolfo"` e garantia de que erros nunca expõem `DATABASE_URL` nem e-mail.
2. `src/servidor/app.test.ts` (linha 451): `{ nome: 'Professor Auxiliar', papel: 'equipe' }` -> `{ nome: 'Rodolfo', papel: 'equipe' }` (mantendo a mesma ordem alfabética após `'Operador Rahz'`).
3. `src/web/hoje.test.tsx` (linhas 61 e 245): alinhar mock de membro equipe de `'Professor Auxiliar'` para `'Rodolfo'`.
4. `src/web/rotas.test.tsx` (linha 14): alinhar mock de membro equipe de `'Professor Auxiliar'` para `'Rodolfo'`.
5. `e2e/locais.spec.ts` (linha 207): atualizar descrição do teste de `Professor Auxiliar` para `Rodolfo`.

Nenhuma verificação existente será removida.

## 8. Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
|---|---|
| 1. A versão de teste de um PR novo abre com `"Judô Exemplo"` e o espaço de isolamento (`"Judô Filial Demo"`), com o operador (`SEED_EMAIL_OPERADOR`) com acesso aos dois | `tests/banco/seed-demo.test.ts` (conferindo os 2 espaços, vínculo `rahz` nos 2 espaços, presença em `privado.operadores_rahz`, membro `"Rodolfo"` no espaço A e dados de cada bloco) + job `Versão de teste/Publicar` rodando `node scripts/seed-demo.ts` no PR |
| 2. Sem `AMBIENTE=teste`, o seed para e mostra `"Seed bloqueado neste ambiente"` | `tests/banco/seed-demo.test.ts` via CLI (`node scripts/seed-demo.ts` sem `AMBIENTE`, com `AMBIENTE=desenvolvimento`, com `AMBIENTE=producao` e com `NODE_ENV=production` + `AMBIENTE=teste`) e via função `semearEspacosDemo` (0 linhas gravadas, sem vazar `DATABASE_URL` nem e-mail) |
| 3. Rodar o seed 2 vezes não cria nenhum registro a mais | `tests/banco/seed-demo.test.ts` executando `semearEspacosDemo` 2 vezes no PGlite e comparando a contagem de linhas de cada uma das 16 tabelas semeadas (`auth."user"`, `privado.operadores_rahz`, `public.espacos`, `public.membros`, `public.organizacoes`, `public.locais`, `public.grupos`, `public.compromissos`, `public.pessoas`, `public.relacoes`, `public.vinculos`, `public.eventos`, `public.links_acesso`, `public.tarefas`, `public.demo_marcacoes` e `privado.avisos_recebidos`) |
| 4. O seed aceita um bloco novo com 1 arquivo a mais, sem mudar os dos outros blocos | Estrutura `scripts/seed/<bloco>.ts` + `SEEDS_BLOCOS` em `scripts/seed/index.ts`, provado em `tests/banco/seed-demo.test.ts` registrando um `SeedBloco` de exemplo via `blocosExtras` e comprovando execução na mesma transação sem modificar os blocos existentes |

## 9. Riscos e mitigações

- **Quebra de `scripts/g0-*` ou do workflow `versao-teste.yml`:** mitigado mantendo `scripts/seed-demo.ts` como entrada CLI idêntica (`node scripts/seed-demo.ts`) e reexportando `DEMO_IDS`, `DEMO_EMAILS` e `semearEspacosDemo`.
- **Violação de FK ao dividir por bloco e corrida nas checagens de colisão:** mitigado pelo modelo em duas passagens (`semear` e `semearDepois`) dentro da mesma transação mantendo o lock explícito das tabelas base (`auth."user"`, `public.espacos`, `public.membros`), testado contra PGlite com todas as migrations aplicadas do zero.
- **Falha de idempotência em `compromissos` quando a data vira entre execuções:** o teste de idempotência passa `{ agora }` fixo e também confirma que `ON CONFLICT DO NOTHING` preserva a contagem exata em todas as tabelas.
- **Vazamento de `DATABASE_URL` ou `SEED_EMAIL_OPERADOR` em erro do CLI:** mitigado não interpolando variáveis de ambiente nem `erro.message` bruto no `stderr` do CLI e validado por teste dedicado.
