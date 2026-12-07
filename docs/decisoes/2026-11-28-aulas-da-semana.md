# Decisão: Aulas da semana (AGD.4)

- **Data:** 2026-11-28
- **Card:** AGD.4 (`t_74d53954`)
- **Escopo:** Implementa AGD-01 (`compromissos`), registro de rotinas agendadas por bloco, geração automática de aulas dos próximos 14 dias via instrução SQL única por espaço, geração na criação (`POST /api/grupos`) e regeração transacional no `PATCH` e encerramento de grupos, leitura semanal (`GET /api/agenda/semana`) e tela de demonstração (`/demo/agenda`, apenas desenvolvimento e teste).
- **Fora do escopo:** feriados e recessos (AGD.8 e AGD.9) e compromissos individuais/extras criados manualmente (AGD.12).

## 1. Modelo de dados e CHECKs (`public.compromissos`)

Serão criadas duas migrations na pasta `drizzle/`:

1. `0035_compromissos.sql`: tabela `public.compromissos`, chaves compostas, índices e CHECKs.
2. `0036_rls_compromissos_e_agendador.sql`: RLS, permissões mínimas de `app_sistema` e `app_usuario`, gatilhos de `compromissos` e função `privado.listar_espacos_agendador_com_blocos()`.

### Colunas de `public.compromissos`

| Coluna | Tipo | Nulo | Padrão / Regra | Observação |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | não | `gen_random_uuid()` | Chave primária. `gen_random_uuid()` nativo do PostgreSQL permite geração em lote em uma única SQL sem laço nem custo de CPU no Worker. |
| `espaco_id` | `uuid` | não | FK `espacos(id) ON DELETE RESTRICT` | Isolamento multi-tenant obrigatório. |
| `grupo_id` | `uuid` | sim | FK `(espaco_id, grupo_id) -> grupos(espaco_id, id) ON DELETE RESTRICT` | Obrigatório quando `tipo = 'grupo'`; reservado nulo para futuros extras individuais (AGD.12). |
| `local_id` | `uuid` | não | FK `(espaco_id, local_id) -> locais(espaco_id, id) ON DELETE RESTRICT` | Local onde a aula acontece (copiado da turma na geração). |
| `dia` | `date` | não | sem padrão | Data local no fuso `espacos.fuso`, nunca UTC. |
| `hora_inicio` | `time` | não | sem padrão | Horário local no fuso `espacos.fuso`. |
| `duracao_min` | `smallint` | não | sem padrão | Duração em minutos, na mesma faixa de `grupos` (`15` a `480`). |
| `situacao` | `text` | não | `'prevista'` | Domínio fechado: `'prevista'`, `'realizada'`, `'cancelada'`. |
| `tipo` | `text` | não | `'grupo'` | Domínio fechado: `'grupo'`, `'extra'`. |
| `origem_id` | `uuid` | sim | `NULL` | Reservado para origem de reposição/extra em cards futuros (sem FK neste card). |
| `motivo_cancelamento` | `text` | sim | `NULL` | Obrigatório apenas quando `situacao = 'cancelada'`. |
| `criado_em` | `timestamptz` | não | `now()` | Registro técnico de criação. |
| `atualizado_em` | `timestamptz` | não | `now()` | Mantido por gatilho `privado.definir_atualizado_em()`. |

### Restrições, índices e gatilhos

- **Chave composta para FKs futuras (ex.: `presencas` na PRE.2):** `CONSTRAINT compromissos_espaco_id_id_unique UNIQUE (espaco_id, id)`.
- **Índice único parcial para aulas de turma (idempotência no banco):**
  ```sql
  CREATE UNIQUE INDEX compromissos_espaco_grupo_dia_hora_uidx
    ON public.compromissos (espaco_id, grupo_id, dia, hora_inicio)
    WHERE tipo = 'grupo';
  ```
- **Índices de consulta e manutenção:**
  - `compromissos_espaco_dia_hora_idx` em `(espaco_id, dia, hora_inicio)` para `GET /api/agenda/semana`.
  - `compromissos_espaco_grupo_dia_idx` em `(espaco_id, grupo_id, dia)` para filtro por turma e regeração no `PATCH` de `grupos`.
- **CHECKs:**
  - `compromissos_situacao_valida`: `situacao IN ('prevista', 'realizada', 'cancelada')`
  - `compromissos_tipo_valido`: `tipo IN ('grupo', 'extra')`
  - `compromissos_duracao_min_valida`: `duracao_min BETWEEN 15 AND 480`
  - `compromissos_grupo_obrigatorio`: `tipo <> 'grupo' OR grupo_id IS NOT NULL`
  - `compromissos_motivo_cancelamento_valido`:
    `(situacao = 'cancelada' AND motivo_cancelamento IS NOT NULL AND btrim(motivo_cancelamento) = motivo_cancelamento AND char_length(motivo_cancelamento) BETWEEN 1 AND 300) OR (situacao <> 'cancelada' AND motivo_cancelamento IS NULL)`
- **Gatilhos (`BEFORE UPDATE`):**
  - `compromissos_atualizado_em` -> `privado.definir_atualizado_em()`
  - `compromissos_espaco_fixo` -> `privado.impedir_troca_de_espaco()`

No código TypeScript de `src/blocos/agenda/`, todos os nomes respeitam a regra de termos da NUC.4 (`compromissos`, `grupos`, `locais`, sem termos de nicho como `aula` ou `turma`).

## 2. Registro de rotinas por bloco (sem ciclo)

Seguindo o padrão do registro de encaixes da NUC.6 (`src/encaixes/index.ts` fora de `src/blocos/`):

1. Em `src/blocos/nucleo/tarefas.ts`, `RotinaAgendada` ganha o campo opcional `bloco?: BlocoId` (opcional para preservar compatibilidade com testes unitários da FUN.8 que criam rotinas sintéticas; todas as rotinas registradas em produção declaram `bloco` explicitamente).
2. Em `src/blocos/nucleo/config.ts`, `rotinaBatimento` declara `bloco: 'nucleo'`.
3. Em `src/blocos/agenda/rotinas.ts`, o bloco `agenda` exporta `TIPO_TAREFA_GERAR_COMPROMISSOS = 'agenda.gerar_compromissos'`, `rotinaGerarCompromissos` (`bloco: 'agenda'`, `quando: 'diaria'`), `ROTINAS_AGENDA` e `EXECUTORES_AGENDA`. Esse arquivo importa apenas tipos de `../nucleo/index.ts`, mantendo o grafo acíclico (`agenda -> nucleo`) e `tests/ciclos-blocos.test.ts` verde.
4. Novo arquivo `src/rotinas/index.ts` (fora de `src/blocos/`) agrega as listas de cada bloco:
   - `ROTINAS_PRODUCAO = [...ROTINAS_NUCLEO, ...ROTINAS_AGENDA]`
   - `EXECUTORES_PRODUCAO = { ...EXECUTORES_NUCLEO, ...EXECUTORES_AGENDA }`
5. Em `src/servidor/agendador.ts`:
   - `executarRodadaAgendadorNoBanco` usa `ROTINAS_PRODUCAO` e `EXECUTORES_PADRAO` (com `EXECUTORES_PRODUCAO` + `EXECUTORES_WEBHOOKS_PADRAO`) por padrão.
   - Em vez de alterar o tipo de retorno de `privado.listar_espacos_agendador()` (preservada para compatibilidade de deploy sem quebra), a migration `0036` cria `privado.listar_espacos_agendador_com_blocos()` retornando `(id uuid, fuso text, blocos_ligados text[])`, executável por `app_sistema`.
   - Ao avaliar cada espaço, o agendador filtra rotinas por momento e por bloco ligado:
     `(!rotina.bloco || rotina.bloco === 'nucleo' || espaco.blocosLigados.includes(rotina.bloco))`.
   - Com o bloco `agenda` desligado, nenhuma tarefa `agenda.gerar_compromissos` é enfileirada.

## 3. Tarefa e executor

- **Nome da rotina:** `'agenda.gerar_compromissos'`
- **Bloco:** `'agenda'`
- **Frequência:** `'diaria'` (disparada pelo cron diário `0 9 * * *` em `wrangler.toml`, que equivale a 06:00 em `America/Sao_Paulo`, e também acionável manualmente via `POST /api/admin/agendador/disparar` com `{ gatilho: 'diaria' }` em desenvolvimento e teste).
- **Tarefa gerada por espaço:**
  - `tipo`: `'agenda.gerar_compromissos'` (incluído em `TIPOS_TAREFA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts`).
  - `chaveIdempotencia`: `` `agenda.gerar_compromissos:${ctx.dataLocal}` `` (uma tarefa por espaço por data local; rodar o agendador novamente no mesmo dia cai no `ON CONFLICT DO NOTHING` de `tarefas`).
  - `dados`: `{ dataLocal: ctx.dataLocal, dias: 14 }` (apenas metadados técnicos, zero dado pessoal).
- **Executor (`executarGerarCompromissos`):**
  - Executa dentro da transação de sistema do espaço (`comTransacaoSistemaNoBanco`, papel `app_sistema`, `app.espaco_id` fixado).
  - Chama `gerarCompromissosNoBanco(tx, { espacoId: tarefa.espacoId, agora })`, que dispara **uma única instrução SQL** de geração para todas as turmas ativas do espaço.

## 4. Instrução SQL única de geração

A função compartilhada `gerarCompromissosNoBanco(tx, { espacoId, agora, grupoId?, somenteHorarioFuturoHoje? })` executa exatamente **1 instrução SQL** por chamada (tanto na rotina diária quanto na regeração no `PATCH` da turma):

```sql
WITH espaco_base AS (
  SELECT
    e.id AS espaco_id,
    e.fuso,
    ($2::timestamptz AT TIME ZONE e.fuso)::date AS hoje_local,
    ($2::timestamptz AT TIME ZONE e.fuso)::time AS hora_local
  FROM public.espacos e
  WHERE e.id = $1::uuid
    AND 'agenda' = ANY(e.blocos_ligados)
)
INSERT INTO public.compromissos (
  espaco_id,
  grupo_id,
  local_id,
  dia,
  hora_inicio,
  duracao_min,
  situacao,
  tipo
)
SELECT
  g.espaco_id,
  g.id AS grupo_id,
  g.local_id,
  (eb.hoje_local + d.deslocamento)::date AS dia,
  g.hora_inicio,
  g.duracao_min,
  'prevista',
  'grupo'
FROM espaco_base eb
INNER JOIN public.grupos g
  ON g.espaco_id = eb.espaco_id
CROSS JOIN LATERAL pg_catalog.generate_series(0, 13) AS d(deslocamento)
WHERE ($3::uuid IS NULL OR g.id = $3::uuid)
  AND (eb.hoje_local + d.deslocamento) >= g.inicio_em
  AND (g.fim_em IS NULL OR (eb.hoje_local + d.deslocamento) < g.fim_em)
  AND extract(isodow FROM (eb.hoje_local + d.deslocamento))::smallint = ANY(g.dias_semana)
  AND (
    NOT $4::boolean
    OR (eb.hoje_local + d.deslocamento) > eb.hoje_local
    OR g.hora_inicio > eb.hora_local
  )
ON CONFLICT (espaco_id, grupo_id, dia, hora_inicio) WHERE tipo = 'grupo'
DO NOTHING;
```

### Por que essa forma protege o orçamento de 10 ms de CPU e todos os critérios

- **Zero laço por aula no Worker:** todo o produto cartesiano de turmas x 14 dias acontece dentro do PostgreSQL em **1 única instrução SQL por espaço**.
- **Independência do fuso da sessão do Postgres:** somar `date + integer` (`eb.hoje_local + d.deslocamento`) produz `date` puro sem conversão intermediária por `TimeZone` da conexão.
- **Virada do dia às 22h de Brasília (CA4):** `($2::timestamptz AT TIME ZONE e.fuso)::date` converte `2026-11-28T01:00:00Z` para `2026-11-27` em `America/Sao_Paulo`, gerando a aula de sexta às `22:00` com `dia = '2026-11-27'`.
- **Janela exata:** `generate_series(0, 13)` cobre `hoje` até `hoje + 13` (14 dias corridos).
- **Início futuro e `fim_em` exclusivo (CA3):** `dia >= g.inicio_em` garante que turmas futuras não recebem aulas antes do início; `g.fim_em IS NULL OR dia < g.fim_em` garante que encerramento em `30/11` só gera aulas até `29/11`.
- **Defesa em profundidade para bloco desligado:** `AND 'agenda' = ANY(e.blocos_ligados)` impede geração mesmo se uma tarefa já estivesse na fila quando o bloco foi desligado.
- **Idempotência (CA1):** `ON CONFLICT (espaco_id, grupo_id, dia, hora_inicio) WHERE tipo = 'grupo' DO NOTHING` garante zero duplicatas em reexecuções no mesmo dia.
- **Parâmetro `$4` (`somenteHorarioFuturoHoje`):** na rotina diária (06h local), é `false` (gera toda a janela `hoje..hoje+13`); no `POST /api/grupos` e na regeração do `PATCH`, é `true` para não criar retroativamente uma aula no dia de hoje cujo horário já passou.

## 5. Permissões e RLS (`app_sistema` e `app_usuario`)

### `app_sistema`

Privilégios estritamente mínimos, todos cercados por RLS vinculada ao `app.espaco_id` da transação de sistema:

- `public.espacos`: `GRANT SELECT` + política `espacos_select_sistema` (`id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid`). Sem `app.espaco_id`, retorna 0 linhas.
- `public.grupos`: `GRANT SELECT` + política `grupos_select_sistema` (`espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid`).
- `public.compromissos`: `GRANT SELECT, INSERT, UPDATE` (sem `DELETE`, pois a rotina diária só insere com `ON CONFLICT DO NOTHING`) + políticas `compromissos_select_sistema`, `compromissos_insert_sistema` e `compromissos_update_sistema` presas a `espaco_id = app.espaco_id`.
- `privado.listar_espacos_agendador_com_blocos()`: `GRANT EXECUTE TO app_sistema`.

### `app_usuario`

- **Leitura (`SELECT`):** política `compromissos_select` para membros do espaço ativo (`espaco_id = app.espaco_id AND privado.e_membro(espaco_id)`). Atende `GET /api/agenda/semana` com papel mínimo `'equipe'`.
- **Escrita para geração e regeração na mesma transação dos serviços de `grupos` (decisão aprovada):**
  - `criarGrupo`, `atualizarGrupo` e `encerrarGrupo` executam em `comTransacao` com o papel `app_usuario` (restrito a `dono` e `rahz`).
  - Conceder `SELECT, INSERT, UPDATE, DELETE` em `public.compromissos` a `app_usuario`, com políticas RLS de escrita restritas a `privado.papel_atual() IN ('dono', 'rahz')` e `espaco_id = app.espaco_id`, sem criar nova função `SECURITY DEFINER`. Na política `compromissos_delete`, restringir adicionalmente a `situacao = 'prevista' AND tipo = 'grupo'`, impedindo no próprio banco que qualquer aula `realizada`, `cancelada` ou `extra` seja apagada.
  - A instrução SQL de geração vive em uma função única em TypeScript (`gerarCompromissosNoBanco`), chamada tanto pelo executor da rotina quanto pelos serviços de `grupos`, sem cópia. Não há rota HTTP de escrita direta em `compromissos` neste card. Um teste de banco prova explicitamente que um usuário com papel `equipe` não consegue inserir, alterar nem apagar compromissos diretamente no banco (`42501`).
- **`app_auth` e `app_publico`:** zero permissões (`REVOKE ALL`).

### Atualizações nos testes de isolamento e papéis

- `tests/isolamento/papeis-sistema.test.ts`: atualizar o conjunto de tabelas acessíveis por `app_sistema` (`tarefas`, `eventos`, `espacos`, `grupos`, `compromissos`), afirmando explicitamente que `app_sistema` tem apenas `SELECT` em `espacos` e `grupos` (zero `INSERT/UPDATE/DELETE`), `SELECT/INSERT/UPDATE` em `compromissos` (zero `DELETE`), e zero privilégios em todas as demais tabelas de `public` e `auth`.
- `tests/isolamento/isolamento.test.ts`: incluir `compromissos` nas tabelas isoladas, `grupos` e `compromissos` em `tabelasSistemaTestadas`, e `compromissos` em `tabelasSistemaGravaveisTestadas`.
- `scripts/checar-tabelas.ts`: validará automaticamente `compromissos` (possui `espaco_id` e RLS ativa).

## 6. Regeração no `PATCH` e no encerramento da turma

### Decisão: apagar (`DELETE`) aulas futuras `prevista` em vez de cancelar (`UPDATE`)

Quando um grupo ativo tem alteração em `diasSemana`, `horaInicio`, `duracaoMin`, `localId` ou `inicioEm`, ou quando é encerrado (`fimEm`), as aulas afetadas em situação `prevista` serão **apagadas (`DELETE`)** e, em seguida (no caso de edição), as novas aulas dos próximos 14 dias serão recriadas pela mesma `gerarCompromissosNoBanco` **dentro da mesma transação do `PATCH /api/grupos/:id`**.

**Por que apagar em vez de cancelar:**

1. **Semântica correta:** mudar a turma de terça para quarta, ajustar horário ou encerrar a turma em `30/11` é uma mudança na programação recorrente, não o cancelamento eventual de uma aula ocorrida por imprevisto (chuva, feriado, imprevisto do professor).
2. **Sem `motivo_cancelamento` artificial:** o CHECK exige motivo obrigatório para `situacao = 'cancelada'`. Cancelar forçaria um texto sintético que poluiria a agenda e futuros relatórios de aulas canceladas.
3. **Sem colisão no índice único parcial:** se o dono trocar terça -> quarta e depois reverter para terça, uma linha antiga mantida como `cancelada` colidiria com `compromissos_espaco_grupo_dia_hora_uidx` `(espaco_id, grupo_id, dia, hora_inicio) WHERE tipo = 'grupo'`.
4. **Alinhamento ao CA3:** encerrar a turma em `30/11` remove imediatamente qualquer aula `prevista` em `30/11` ou posterior, sem deixar cartões cancelados na semana seguinte.

**Efeito na PRE.2 (chamada / tabela `presencas`):**

- Na PRE.2, `presencas` terá FK composta `(espaco_id, compromisso_id) REFERENCES public.compromissos(espaco_id, id) ON DELETE RESTRICT`.
- A instrução de limpeza na regeração acrescentará `AND NOT EXISTS (SELECT 1 FROM public.presencas p WHERE p.espaco_id = c.espaco_id AND p.compromisso_id = c.id)`, e a própria constraint `ON DELETE RESTRICT` garantirá no banco que nenhuma aula com presença registrada possa ser removida acidentalmente.
- Até a PRE.2, `situacao = 'prevista'` identifica exatamente as aulas sem chamada. Aulas passadas e aulas com `situacao IN ('realizada', 'cancelada')` nunca são alteradas nem apagadas.

### Regra de corte temporal (no fuso `espacos.fuso`)

- **Edição de `diasSemana`, `horaInicio`, `duracaoMin`, `localId` ou `inicioEm` (`atualizarGrupo`):**
  1. Se nenhum desses cinco campos mudou (ex.: mudou só `nome`, `idadeMin`, `idadeMax` ou `capacidade`), não regera compromissos.
  2. Se algum desses campos mudou:
     - Apaga em `compromissos` as linhas daquele `(espaco_id, grupo_id)` com `tipo = 'grupo'`, `situacao = 'prevista'` e `(dia > hoje_local OR (dia = hoje_local AND hora_inicio > hora_local))`.
     - Executa `gerarCompromissosNoBanco(tx, { espacoId, agora, grupoId: id, somenteHorarioFuturoHoje: true })`.
  3. Tudo dentro da mesma transação que atualiza `grupos` e grava o evento `agenda.grupo_atualizado`.
- **Encerramento (`encerrarGrupo`, com `fimEm` exclusivo):**
  1. Apaga em `compromissos` as linhas daquele `(espaco_id, grupo_id)` com `tipo = 'grupo'`, `situacao = 'prevista'`, `dia >= fim_em` e `(dia > hoje_local OR (dia = hoje_local AND hora_inicio > hora_local))`.
  2. Como o grupo encerra em `fimEm`, não há novas aulas a gerar.
  3. Tudo na mesma transação que grava `fim_em` em `grupos` e o evento `agenda.grupo_encerrado`.
- **Criação (`POST /api/grupos`):**
  - Também gera imediatamente as aulas dos próximos 14 dias na mesma transação, chamando a mesma função única `gerarCompromissosNoBanco(tx, { espacoId, agora, grupoId: criado.id, somenteHorarioFuturoHoje: true })`, para não criar aula de hoje cujo horário já passou. A rotina diária continua rodando como garantia idempotente para estender a janela dia a dia.

## 7. Rotas de leitura e sanitizador do Sentry

### Rota `GET /api/agenda/semana`

- **Registro em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`):**
  - `'GET /api/agenda/semana': { bloco: 'agenda', papelMinimo: 'equipe' }`
- **Query string (validada com Zod):**
  - `inicio` (opcional, `YYYY-MM-DD`): qualquer data dentro da semana desejada. Quando omitida, usa a data local atual do espaço (`hoje_local`). O serviço alinha para a segunda-feira daquela semana (`inicio_semana = date_trunc('week', data_ref)::date`) e devolve os 7 dias `[inicio_semana .. inicio_semana + 6]` (segunda a domingo).
  - `grupoId` (opcional, UUID): restringe os resultados a um grupo específico do espaço ativo.
- **Consulta SQL única:**
  - Uma única query em `comTransacaoLeitura` com CTE lendo `espacos.fuso`, calculando `hoje_local`, `inicio_semana` e `fim_semana`, e retornando os compromissos do intervalo via `LEFT JOIN public.compromissos`, `INNER JOIN public.locais` e `LEFT JOIN public.grupos` ordenados por `dia ASC, hora_inicio ASC, id ASC`.
- **Resposta (`200`):**
  ```json
  {
    "semana": {
      "inicio": "2026-11-23",
      "fim": "2026-11-29",
      "hoje": "2026-11-27",
      "fuso": "America/Sao_Paulo"
    },
    "compromissos": [
      {
        "id": "...",
        "grupoId": "...",
        "grupoNome": "Infantil 6 a 9",
        "localId": "...",
        "localNome": "Colégio X",
        "dia": "2026-11-24",
        "horaInicio": "17:00",
        "duracaoMin": 60,
        "situacao": "prevista",
        "tipo": "grupo",
        "origemId": null,
        "motivoCancelamento": null
      }
    ]
  }
  ```

### Sanitizador do Sentry (`src/lib/sanitizar-sentry.ts`)

- Adicionar `'agenda'` e `'semana'` em `SEGMENTOS_ROTA_PERMITIDOS`.
- Adicionar `'agenda.gerar_compromissos'` em `TIPOS_TAREFA_PERMITIDOS`.

## 8. Tela de demonstração (`/demo/agenda`) e seed

- **Rota web:** `/demo/agenda`, declarada em `REGISTRO_BLOCOS.agenda.rotas` com `demo: true`, `papelMinimo: 'equipe'`, carregada sob demanda via `React.lazy(() => import('./demo-agenda'))` (sem crescer o pacote inicial).
- **Disponibilidade:** só existe em `desenvolvimento` e `teste` (via `GuardaBloco demo`, retornando "Página não encontrada" fora desses ambientes ou quando o bloco `agenda` estiver desligado).
- **Funcionalidades da tela:**
  - Cabeçalho com intervalo da semana (`DD/MM a DD/MM`), botões "Semana anterior", "Esta semana" e "Próxima semana".
  - Filtro por turma (carregado de `GET /api/grupos?incluirEncerrados=true`, usando o dicionário `t('grupo')` / `t('grupo', { plural: true })`).
  - Botão "Disparar rotina diária" visível para papel `'rahz'` (chama `POST /api/admin/agendador/disparar` com `{ gatilho: 'diaria' }` e recarrega a semana via TanStack Query).
  - Lista agrupada por dia da semana mostrando horário, duração, nome da turma, local e selo de situação (`Prevista`, `Realizada`, `Cancelada`).
  - Link para `/demo/grupos` para facilitar o teste manual de troca de dia/horário da turma.
  - Layout testado em 375 px e fonte 200%, alvos de toque mínimos de 44 px (`min-h-11`), estados de carregamento, vazio e erro com "Tentar de novo".
- **Seed (`scripts/seed-demo.ts`):**
  - Após semear `DEMO_IDS.grupoA` ("Infantil 6 a 9", espaço A) e `DEMO_IDS.grupoB` ("Juvenil Filial", espaço B), executa `gerarCompromissosNoBanco` para ambos os espaços (com `ON CONFLICT DO NOTHING`), deixando as aulas da turma "Infantil 6 a 9" prontas para demonstração e garantindo linhas nos dois espaços para o motor de isolamento.

## 9. Testes com relógio simulado e verificações

1. **Banco (`tests/banco/compromissos.test.ts` e `tests/banco/esquema.test.ts`):**
   - Todos os CHECKs (`situacao`, `tipo`, `duracao_min`, `grupo_id` obrigatório em `tipo = 'grupo'`, `motivo_cancelamento` obrigatório e sem sobra de espaço só em `cancelada`).
   - Índice único parcial (bloqueia duplicata de `tipo = 'grupo'`; permite `tipo = 'extra'` sem `grupo_id`).
   - FKs compostas cross-tenant rejeitadas e `ON DELETE RESTRICT` em `grupos` e `locais`.
   - Gatilhos `atualizado_em` e `espaco_fixo`.
2. **Rotina, geração, regeração e leitura (`tests/servidor/agenda-compromissos.test.ts`):**
   - **CA1 e idempotência:** relógio simulado em `2026-11-27T12:00:00Z` (09:00 em `America/Sao_Paulo`), roda `executarRodadaAgendadorNoBanco` com `{ gatilho: 'diaria', agora }`, verifica geração exata de todas as aulas de `2026-11-27` a `2026-12-10`; roda novamente no mesmo dia (e executa o executor direto uma segunda vez) e confirma `0` aulas adicionais.
   - **CA2:** cria aulas passadas (incluindo uma `realizada`) e aulas futuras `prevista` de terça; executa `PATCH /api/grupos/:id` mudando para quarta e trocando horário/local; confirma que passadas e `realizada` permanecem intactas e as futuras `prevista` passam para quarta na mesma transação.
   - **CA3:** encerra turma em `2026-11-30` (`fimEm = '2026-11-30'` exclusivo); confirma que aulas em `30/11` ou depois somem imediatamente, nova execução da rotina não recria nada em `30/11+`, e `GET /api/agenda/semana` mostra aulas só até `29/11`.
   - **CA4:** relógio simulado em `2026-11-28T01:00:00Z` (`2026-11-27 22:00` em `America/Sao_Paulo`, sexta-feira `ISODOW = 5`) para turma de sexta às `22:00`; confirma aula gravada com `dia = '2026-11-27'` e `horaInicio = '22:00'`.
   - **Turma com início no futuro:** `inicioEm = hoje + 5` gera aulas apenas a partir de `hoje + 5`.
   - **Bloco `agenda` desligado:** espaço sem `'agenda'` em `blocos_ligados` não enfileira tarefa e gera `0` aulas (mesmo se o executor for invocado diretamente).
   - **Medição de instruções SQL por espaço:** contagem instrumentada em `tx.execute` provando exatamente **1 instrução SQL** no executor de geração por espaço (com múltiplas turmas e aulas), valor a reportar no PR.
   - **Autorização e filtros de `GET /api/agenda/semana`:** `equipe` recebe `200`, bloco desligado recebe `403`, sem sessão recebe `401`, filtros `inicio` e `grupoId` funcionam e parâmetros inválidos retornam `400`.
3. **Isolamento, papéis e regras estáticas:**
   - `tests/isolamento/papeis-sistema.test.ts` (privilégios exatos de `app_sistema`).
   - `tests/isolamento/isolamento.test.ts` (incluindo `compromissos` e `grupos`).
   - `tests/ciclos-blocos.test.ts`, `pnpm checar:termos`, `pnpm checar:tabelas`, `pnpm tamanho` (comparando com a linha de base de `192.35 KB gzip` na `main`).
4. **Interface e E2E:**
   - `tests/web/demo-agenda.test.tsx` (estados de carregamento, lista semanal, filtro por turma, disparo de rotina para `rahz` e ocultação do botão para `equipe`).
   - `e2e/demo-agenda.spec.ts` (disparar rotina como `rahz`, abrir `/demo/agenda`, filtrar turma "Infantil 6 a 9", mudar o dia da turma e conferir atualização das aulas futuras na semana, verificar 375 px e fonte 200% sem overflow horizontal).

## 10. Evidência por critério de aceite

| Critério | Evidência planejada |
| --- | --- |
| 1. A rotina diária cria as aulas dos próximos 14 dias de cada turma ativa, e rodar de novo no mesmo dia não cria nenhuma aula a mais. | `tests/servidor/agenda-compromissos.test.ts` (rotina diária com relógio simulado + 2a rodada no mesmo dia + 2a chamada direta ao executor + contagem de 1 SQL por espaço) e `e2e/demo-agenda.spec.ts`. |
| 2. Mudar a turma de terça para quarta muda as aulas futuras sem chamada e mantém as passadas. | `tests/servidor/agenda-compromissos.test.ts` (`PATCH /api/grupos/:id` alterando dia/horário/local na mesma transação, preservando aulas passadas e `realizada`) e `e2e/demo-agenda.spec.ts`. |
| 3. A agenda não mostra aulas de uma turma encerrada em 30/11 depois dessa data. | `tests/servidor/agenda-compromissos.test.ts` (`encerrarGrupo` com `fimEm: '2026-11-30'`, geração diária posterior e leitura via `GET /api/agenda/semana` confirmando aulas só até `29/11`). |
| 4. Uma aula às 22h de Brasília fica gravada com o dia local, mesmo quando em UTC já é o dia seguinte. | `tests/servidor/agenda-compromissos.test.ts` (relógio simulado em `2026-11-28T01:00:00Z` com fuso `America/Sao_Paulo`, confirmando `dia = '2026-11-27'` e `horaInicio = '22:00'`). |

## 11. Riscos e mitigações

- **Escopo de permissões de `app_sistema` e `app_usuario`:** qualquer excesso de grant quebra o modelo de menor privilégio. Mitigação: RLS obrigatória ligada a `app.espaco_id` em todas as políticas de `app_sistema`, `app_sistema` sem `DELETE` em `compromissos` e só `SELECT` em `espacos`/`grupos`, `app_usuario` com `DELETE` restrito por RLS a `situacao = 'prevista' AND tipo = 'grupo'`, cobertos por `papeis-sistema.test.ts` e `isolamento.test.ts`.
- **Ciclo de imports ao registrar rotinas por bloco:** importar blocos dentro de `nucleo` quebraria `tests/ciclos-blocos.test.ts`. Mitigação: agregador externo `src/rotinas/index.ts`, igual a `src/encaixes/index.ts`.
- **Orçamento de 10 ms de CPU no Worker durante o cron:** laços por aula ou múltiplas queries por turma estouram o limite em espaços maiores. Mitigação: 1 única instrução `INSERT ... SELECT ... generate_series(0, 13) ... ON CONFLICT DO NOTHING` por espaço, verificada por teste com contagem instrumentada de SQL.
- **Corte de "aula futura" no dia corrente:** fuso horário da máquina ou do banco divergindo de `espacos.fuso` poderia apagar uma aula já iniciada ou recriar aula passada. Mitigação: todo cálculo de `hoje_local` e `hora_local` usa `($agora::timestamptz AT TIME ZONE e.fuso)` no PostgreSQL, com testes explícitos na virada de dia UTC/Brasília.
- **Tamanho do pacote inicial (`200 KB gzip`):** adicionar nova tela sem divisão de código aumentaria o bundle inicial (`192.35 KB gzip` atual). Mitigação: `demo-agenda.tsx` carregada exclusivamente via `React.lazy`.
