# Decisão: Vínculo como período (PES.3)

- **Data:** 2026-11-27
- **Card:** PES.3 (`t_61d2a39d`, bloco `pessoas`)
- **Escopo:** Implementa PES-04 (banco e serviços): tabela `public.vinculos`, motivos de saída fechados no pacote, FKs compostas sem ciclo entre blocos, serviços `abrirVinculo`, `encerrarVinculo`, `trocarGrupo`, `reabrirVinculo`, `ondeComecou` e `listarAtivos`, eventos `pessoas.vinculo_aberto`, `pessoas.vinculo_encerrado` e `pessoas.grupo_trocado`, RLS/grants coerentes, rotas reais, rotas de demonstração em desenvolvimento/teste, seed e cobertura de isolamento.
- **Fora do escopo:** telas de matrícula e encerramento (PES.4 e PES.8) e plano/valor de mensalidade (DIN.4).

## 1. Modelo de dados e CHECKs (`public.vinculos`)

Serão criadas duas migrations na pasta `drizzle/`:

1. `0039_vinculos.sql`: tabela `public.vinculos`, chaves compostas (`espacos`, `pessoas`, `grupos`, `locais`), índices (incluindo o índice único parcial de vínculo aberto) e CHECKs.
2. `0040_rls_vinculos.sql`: RLS, permissões mínimas e gatilhos `atualizado_em` e `espaco_fixo`.

### Colunas de `public.vinculos`

| Coluna | Tipo | Nulo | Padrão / Regra | Observação |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | não | UUIDv7 (`gerarId()`) | Chave primária. |
| `espaco_id` | `uuid` | não | FK `espacos(id) ON DELETE RESTRICT` | Isolamento multi-tenant obrigatório. |
| `pessoa_id` | `uuid` | não | FK `(espaco_id, pessoa_id) -> pessoas(espaco_id, id) ON DELETE RESTRICT` | Pessoa vinculada (criança/participante). |
| `grupo_id` | `uuid` | não | FK `(espaco_id, grupo_id) -> grupos(espaco_id, id) ON DELETE RESTRICT` | Grupo (turma) em que o vínculo existe; FK ligada em `src/servidor/esquema.ts`. |
| `local_id` | `uuid` | não | FK `(espaco_id, local_id) -> locais(espaco_id, id) ON DELETE RESTRICT` | Copiado de `grupos.local_id` no momento da abertura para que `ondeComecou` não mude se o grupo trocar de local; FK ligada em `src/servidor/esquema.ts`. |
| `inicio_em` | `date` | não | sem padrão no banco (serviço preenche com hoje no fuso do espaço) | Data inicial inclusiva do vínculo (`YYYY-MM-DD`). |
| `fim_em` | `date` | sim | `NULL` | Primeiro dia sem o vínculo (exclusivo, mesmo padrão da AGD.2). Encerrar hoje grava hoje e o vínculo sai dos ativos no mesmo dia. |
| `motivo_saida` | `text` | sim | `NULL` | Obrigatório quando `fim_em IS NOT NULL`; nulo quando `fim_em IS NULL`. |
| `observacao_saida` | `text` | sim | `NULL` | Opcional quando `fim_em IS NOT NULL`, nulo quando `fim_em IS NULL`, até 500 caracteres sem espaços nas pontas. Nunca vai para eventos nem logs. |
| `criado_em` | `timestamptz` | não | `now()` | Momento técnico de criação. |
| `atualizado_em` | `timestamptz` | não | `now()` | Mantido por gatilho `privado.definir_atualizado_em()`. |

### Restrições, índices e gatilhos

- **Chave composta para FKs futuras (ex.: DIN.4):** `CONSTRAINT vinculos_espaco_id_id_unique UNIQUE (espaco_id, id)`.
- **Índice único parcial contra dois vínculos abertos da mesma pessoa no mesmo grupo (CA3):**
  ```sql
  CREATE UNIQUE INDEX vinculos_espaco_pessoa_grupo_aberto_uidx
    ON public.vinculos (espaco_id, pessoa_id, grupo_id)
    WHERE fim_em IS NULL;
  ```
- **Índices de leitura:**
  - `vinculos_espaco_pessoa_inicio_idx` em `(espaco_id, pessoa_id, inicio_em, criado_em, id)` para `ondeComecou` e histórico da pessoa.
  - `vinculos_espaco_grupo_fim_idx` em `(espaco_id, grupo_id, fim_em)` para capacidade e listagem filtrada por grupo.
  - `vinculos_espaco_fim_pessoa_idx` em `(espaco_id, fim_em, pessoa_id)` para lista de ativos do espaço.
- **CHECKs:**
  - `vinculos_periodo_valido`: `fim_em IS NULL OR fim_em >= inicio_em`
  - `vinculos_motivo_saida_valido`:
    `(fim_em IS NULL AND motivo_saida IS NULL) OR (fim_em IS NOT NULL AND motivo_saida IS NOT NULL AND motivo_saida IN ('mudou_de_cidade', 'horario', 'financeiro', 'perdeu_interesse', 'outra_academia', 'troca_de_grupo', 'outro'))`
  - `vinculos_observacao_saida_valida`:
    `(fim_em IS NULL AND observacao_saida IS NULL) OR (fim_em IS NOT NULL AND (observacao_saida IS NULL OR (btrim(observacao_saida) = observacao_saida AND char_length(observacao_saida) BETWEEN 1 AND 500)))`
- **Gatilhos (`BEFORE UPDATE`):**
  - `vinculos_atualizado_em` -> `privado.definir_atualizado_em()`
  - `vinculos_espaco_fixo` -> `privado.impedir_troca_de_espaco()`

## 2. FKs sem ciclo e leitura do grupo sem importar `agenda`

O bloco `agenda` já importa `pessoas` (`organizacoes`, `listarOrganizacoesNoBanco`). Para não criar ciclo (`pessoas -> agenda -> pessoas`), seguimos exatamente o padrão de `eventos` e `links_acesso` (`NUC.1` / `NUC.10`):

1. **FKs no schema Drizzle (`src/servidor/esquema.ts`):**
   - `src/blocos/pessoas/esquema.ts` exporta `criarTabelaVinculos(refs?: { grupo; local })` e `export const vinculos = criarTabelaVinculos()`.
   - `src/servidor/esquema.ts` (consumido apenas pelo Drizzle Kit) liga as FKs compostas:
     `export const vinculos = criarTabelaVinculos({ grupo: grupos, local: locais })`.
   - As migrations preservam `vinculos_espaco_grupo_fk` e `vinculos_espaco_local_fk` no banco, `tests/banco/esquema.test.ts` garante zero drift e `tests/ciclos-blocos.test.ts` permanece verde.
2. **Leitura de `public.grupos` e `public.locais` pelo serviço de `pessoas`:**
   - O serviço `src/blocos/pessoas/vinculos.ts` executa consultas SQL parametrizadas diretas (`tx.execute(sql\`...\`)`) sobre `public.grupos` e `public.locais` dentro da mesma transação sob RLS de `app_usuario` (que já possui `SELECT` em `grupos` e `locais`), sem importar nenhum arquivo nem tipo de `src/blocos/agenda/`.
   - Benefícios: zero acoplamento de imports entre blocos, zero camada de adaptadores desnecessária e possibilidade de fazer `JOIN` direto com `espacos` e `locais` mantendo `ondeComecou` e `listarAtivos` em **1 única instrução SQL cada**.

## 3. "Aberto", "ativo" e proteção contra sobreposição

- **Vínculo aberto:** `fim_em IS NULL` (ainda sem data de encerramento gravada).
- **Vínculo ativo (em `hoje_espaco`, no fuso `espacos.fuso`):** `inicio_em <= hoje_espaco AND (fim_em IS NULL OR fim_em > hoje_espaco)`.
  - Um vínculo sem `fim_em` iniciado hoje ou antes é simultaneamente aberto e ativo.
  - Um vínculo encerrado com data futura (`fim_em > hoje_espaco`) já não está aberto, mas permanece ativo até `fim_em - 1` (pois `fim_em` é o primeiro dia sem o vínculo, exclusivo).
  - Ao encerrar com `fim_em = hoje_espaco`, o vínculo sai da lista de ativos no mesmo dia.
- **Proteção contra dois vínculos abertos ou sobrepostos no mesmo grupo:**
  - **No banco:** índice único parcial B-Tree `vinculos_espaco_pessoa_grupo_aberto_uidx` em `(espaco_id, pessoa_id, grupo_id) WHERE fim_em IS NULL`. Escolhido em vez de `EXCLUDE USING gist (daterange)` para não exigir a extensão `btree_gist` em Neon/PGlite.
  - **No serviço:** ao abrir, reabrir ou trocar de grupo, a transação trava a linha da pessoa (`SELECT id FROM public.pessoas WHERE espaco_id = ... AND id = pessoaId FOR UPDATE`) para serializar gravações concorrentes da mesma pessoa e verifica se existe qualquer vínculo daquele `(pessoa_id, grupo_id)` com `fim_em IS NULL OR fim_em > inicio_em_novo`:
    - Se houver vínculo aberto (`fim_em IS NULL`), devolve `409 CONFLICT` ("Esta pessoa já possui vínculo aberto neste grupo.").
    - Se houver vínculo com encerramento futuro posterior ao novo início (`fim_em > inicio_em_novo`), devolve `409 CONFLICT` ("Já existe vínculo em vigor neste grupo para a data informada.").
    - Se o vínculo anterior encerrou em `fim_em <= inicio_em_novo` (inclusive encerrar hoje e reabrir hoje, pois `fim_em` é exclusivo), a abertura do novo período é permitida sem sobreposição.

## 4. Datas e operações de serviço

- **`abrirVinculo(executar, contexto, pessoaId, { grupoId, inicioEm? }, opcoes?)`:**
  - `inicioEm` opcional; se omitido, preenchido com `hoje_espaco` (calculado no banco a partir de `espacos.fuso`).
  - Copia `local_id` de `public.grupos` no momento da abertura.
  - Grava evento `pessoas.vinculo_aberto`.
- **`encerrarVinculo(executar, contexto, pessoaId, vinculoId, { motivoSaida, fimEm?, observacaoSaida? }, opcoes?)`:**
  - `motivoSaida` obrigatório; se omitido ou vazio, devolve `400 VALIDATION_FAILED` com a mensagem exata do CA4: **`"Escolha o motivo da saída"`**.
  - `fimEm` opcional; se omitido, usa `hoje_espaco`.
  - Recusa encerrar vínculo já encerrado (`fim_em IS NOT NULL`) com `409 CONFLICT`.
  - Recusa `fimEm < hoje_espaco` (`400 VALIDATION_FAILED`) e `fimEm < inicio_em` (`400 VALIDATION_FAILED`).
  - Grava evento `pessoas.vinculo_encerrado`.
- **`trocarGrupo(executar, contexto, pessoaId, vinculoId, { novoGrupoId, data?, observacaoSaida? }, opcoes?)`:**
  - `data` opcional (padrão `hoje_espaco`). Recusa `novoGrupoId === vinculoAtual.grupoId`, `data < hoje_espaco`, `data < vinculoAtual.inicio_em` e vínculo atual já encerrado (`fim_em IS NOT NULL`).
  - Na **mesma transação**:
    1. Encerra o vínculo antigo com `fim_em = data`, `motivo_saida = 'troca_de_grupo'` e `observacao_saida` opcional.
    2. Valida o novo grupo (ativo, `data >= novoGrupo.inicio_em`, sem sobreposição).
    3. Abre o novo vínculo com `inicio_em = data`, `fim_em = NULL` e `local_id = novoGrupo.local_id`.
    4. Registra **dois eventos** para a linha do tempo:
       - `pessoas.grupo_trocado` no vínculo antigo (`alvo_tipo: 'vinculo'`, `alvo_id: vinculoAntigo.id`, com `vinculoNovoId`, `grupoAnteriorId`, `grupoNovoId`, `localAnteriorId`, `localNovoId`, `data` e `motivoSaida: 'troca_de_grupo'` em `dados`, sem `observacaoSaida`).
       - `pessoas.vinculo_aberto` no vínculo novo (`alvo_tipo: 'vinculo'`, `alvo_id: novoVinculo.id`, com `grupoId`, `localId`, `inicioEm: data` e `trocaDeVinculoId: vinculoAntigo.id` em `dados`).
- **`reabrirVinculo(executar, contexto, pessoaId, { grupoId, inicioEm? }, opcoes?)`:**
  - Sempre cria um **novo registro** em `public.vinculos`, preservando integralmente o vínculo encerrado no histórico (nunca limpa `fim_em` de um vínculo antigo).
  - Verifica se há sobreposição no mesmo grupo, aplica as mesmas validações do grupo de destino e grava evento `pessoas.vinculo_aberto` (com `reabertura: true` em `dados` quando já existia vínculo anterior encerrado no mesmo grupo).

## 5. Regras do grupo (encerrado, início futuro, capacidade e efeito na AGD.2)

- **Grupo encerrado:** se `grupo.fim_em IS NOT NULL AND (grupo.fim_em <= hoje_espaco OR grupo.fim_em <= inicio_em_vinculo)`, a abertura é recusada com `409 CONFLICT` ("Não é possível abrir vínculo em um grupo encerrado.").
- **Grupo com início no futuro (`grupo.inicio_em > hoje_espaco`):**
  - **Decisão confirmada:** permitido quando `inicioEm >= grupo.inicio_em`, e recusado com `400 VALIDATION_FAILED` ("A data de início do vínculo não pode ser anterior ao início do grupo.") quando `inicioEm < grupo.inicio_em` (inclusive quando `inicioEm` é omitido e `hoje_espaco < grupo.inicio_em`).
  - O vínculo com `inicio_em > hoje_espaco` fica aberto (`fim_em IS NULL`), mas só conta como ativo em `listarAtivos` e na contagem de capacidade quando `inicio_em <= hoje_espaco`.
- **Capacidade do grupo (`grupos.capacidade`):**
  - **Decisão confirmada:** não bloquear a abertura quando a capacidade é atingida; devolver na resposta do serviço um campo informativo `avisoCapacidade: { atingida: boolean, ativos: number, capacidade: number | null }` (contando os vínculos ativos do grupo após a abertura).
- **Efeito no encerramento do grupo pela AGD.2 (`encerrarGrupo`):**
  - **Decisão confirmada (mudança sobre AGD.2):** `encerrarGrupo` passa a recusar com `409 CONFLICT` quando houver vínculos abertos (`fim_em IS NULL`) no grupo, devolvendo mensagem montada pelo dicionário do espaço via `t()` (no pacote `artes-marciais`, por exemplo: `"Esta turma tem 3 alunos ativos"` ou `"Esta turma tem 1 aluno ativo"`). A transferência assistida fica para a PES.8.
  - Em `src/blocos/agenda/servico.ts`, `agenda` já importa `pessoas`, então consulta `vinculos` diretamente na transação sem criar ciclo.

## 6. Motivos de saída no pacote (`src/pacotes/`)

Em `src/pacotes/tipos.ts`, definimos o domínio fechado sem acentos (e sem vocabulário de nicho para cumprir `pnpm checar:termos` em `src/blocos/`):

```ts
export const MOTIVOS_SAIDA_VINCULO = [
  'mudou_de_cidade',
  'horario',
  'financeiro',
  'perdeu_interesse',
  'outra_academia',
  'troca_de_grupo',
  'outro',
] as const
export type MotivoSaidaVinculo = (typeof MOTIVOS_SAIDA_VINCULO)[number]
```

- **Rótulos de exibição (`ROTULOS_MOTIVO_SAIDA` em `src/lib/vinculos.ts`):**
  - `mudou_de_cidade`: `'Mudou de cidade'`
  - `horario`: `'Horário'`
  - `financeiro`: `'Financeiro'`
  - `perdeu_interesse`: `'Perdeu o interesse'`
  - `outra_academia`: `'Foi para outra academia'`
  - `troca_de_grupo`: `'Troca de turma'`
  - `outro`: `'Outro'`
- `ConfiguracaoPessoasPacote` ganha `readonly motivosSaida?: readonly MotivoSaidaVinculo[]`, preenchido em `PACOTE_ARTES_MARCIAIS.configuracao.pessoas` e lido por `obterMotivosSaidaPacote(pacote?)`. Valor desconhecido falha na compilação (`@ts-expect-error` em `src/pacotes/pacotes.test.ts`).

## 7. RLS e permissões mínimas (`0040_rls_vinculos.sql`)

**Proposta de papel:** somente **`dono` e `rahz`** abrem, encerram, trocam e reabrem vínculos; **`equipe` apenas lê** (ativos, histórico de vínculos e `ondeComecou`).

- **Justificativa:** na escola, a equipe (professor auxiliar) consulta quem são os alunos ativos da turma para dar aula e fazer chamada, enquanto abrir, encerrar ou transferir matrícula é ato administrativo ligado a vagas e futuro financeiro (DIN.4), no mesmo padrão de `grupos`, `locais` e `organizacoes`.
- **Políticas RLS em `public.vinculos`:**
  - `vinculos_select` (`FOR SELECT TO app_usuario`): `espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id)`
  - `vinculos_insert` (`FOR INSERT TO app_usuario`): `espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono', 'rahz')`
  - `vinculos_update` (`FOR UPDATE TO app_usuario`): `USING` e `WITH CHECK` com `espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono', 'rahz')`
- **Grants mínimos:**
  - `REVOKE ALL ON TABLE public.vinculos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
  - `GRANT SELECT, INSERT, UPDATE ON TABLE public.vinculos TO app_usuario;` (sem `DELETE` nem `TRUNCATE` -> `42501`).
  - `app_auth`, `app_sistema` e `app_publico` com zero privilégios.
- **Testes obrigatórios de RLS:** provar no banco que `equipe` não consegue fazer `INSERT` (`42501`) nem `UPDATE` (0 linhas) direto em `public.vinculos`, e que `dono` de A não lê nem altera vínculo de B.

## 8. Eventos (`NUC.1`)

Novos tipos em `src/blocos/pessoas/eventos.ts`:

- `pessoas.vinculo_aberto`: `pessoaId` da criança, `alvoTipo: 'vinculo'`, `alvoId: vinculo.id`, `dados: { grupoId, localId, inicioEm, reabertura?: boolean, trocaDeVinculoId?: string }`.
- `pessoas.vinculo_encerrado`: `pessoaId` da criança, `alvoTipo: 'vinculo'`, `alvoId: vinculo.id`, `dados: { grupoId, localId, inicioEm, fimEm, motivoSaida }` (nunca `observacaoSaida`).
- `pessoas.grupo_trocado`: `pessoaId` da criança, `alvoTipo: 'vinculo'`, `alvoId: vinculoAntigo.id`, `dados: { vinculoNovoId, grupoAnteriorId, grupoNovoId, localAnteriorId, localNovoId, data, motivoSaida: 'troca_de_grupo' }` (nunca `observacaoSaida`). Na troca de grupo, grava `pessoas.grupo_trocado` no vínculo antigo e `pessoas.vinculo_aberto` no vínculo novo, ambos visíveis na `linhaDoTempo`.

## 9. `ondeComecou` e `listarAtivos` (uma consulta cada)

- **`ondeComecou(executar, contexto, pessoaId)`:** 1 consulta SQL única (`WITH alvo AS (...), primeiro AS (SELECT ... FROM public.vinculos v INNER JOIN public.locais l ... ORDER BY v.inicio_em ASC, v.criado_em ASC, v.id ASC LIMIT 1) SELECT ... FROM alvo LEFT JOIN primeiro ON true`). Retorna `404` se a pessoa não existir no espaço, `null` se nunca teve vínculo, ou `{ vinculoId, localId, localNome, inicioEm }` do primeiro vínculo (inalterado mesmo se o grupo mudar de local depois).
- **`listarAtivos(executar, contexto, { grupoId?, agora? })`:** 1 consulta SQL única com `WITH base AS (SELECT id, ($agora::timestamptz AT TIME ZONE e.fuso)::date AS hoje_local FROM public.espacos WHERE id = $1)` + `INNER JOIN public.vinculos` filtrando `v.inicio_em <= b.hoje_local AND (v.fim_em IS NULL OR v.fim_em > b.hoje_local)` + `INNER JOIN pessoas/grupos/locais`. Agrupa em memória por `pessoaId` para que uma criança com vínculos ativos em 2 grupos apareça uma única vez com a lista dos seus vínculos ativos.

## 10. Rotas reais, rota de demonstração, seed, isolamento e Sentry

- **Rotas reais (`CLASSIFICACAO_ROTAS`, `bloco: 'pessoas'`):**
  - `GET /api/pessoas/ativos` (`papelMinimo: 'equipe'`, query opcional `grupoId`)
  - `GET /api/pessoas/:id/vinculos` (`papelMinimo: 'equipe'`)
  - `GET /api/pessoas/:id/onde-comecou` (`papelMinimo: 'equipe'`)
  - `POST /api/pessoas/:id/vinculos` (`papelMinimo: 'dono'`) -> `abrirVinculo`
  - `POST /api/pessoas/:id/vinculos/reabrir` (`papelMinimo: 'dono'`) -> `reabrirVinculo`
  - `POST /api/pessoas/:id/vinculos/:vinculoId/encerrar` (`papelMinimo: 'dono'`) -> `encerrarVinculo`
  - `POST /api/pessoas/:id/vinculos/:vinculoId/trocar-grupo` (`papelMinimo: 'dono'`) -> `trocarGrupo`
- **Rotas de demonstração (somente `desenvolvimento` e `teste`, `404` antes do handler fora deles):**
  - `POST /api/demo/vinculos/abrir` (`bloco: 'pessoas'`, `papelMinimo: 'dono'`, `ambientes: ['desenvolvimento', 'teste']`)
  - `POST /api/demo/vinculos/trocar` (`bloco: 'pessoas'`, `papelMinimo: 'dono'`, `ambientes: ['desenvolvimento', 'teste']`)
  - `POST /api/demo/vinculos/encerrar` (`bloco: 'pessoas'`, `papelMinimo: 'dono'`, `ambientes: ['desenvolvimento', 'teste']`)
  - `GET /api/demo/vinculos/:id/linha-do-tempo` (`bloco: 'pessoas'`, `papelMinimo: 'equipe'`, `ambientes: ['desenvolvimento', 'teste']`) -> devolve `{ vinculos, ondeComecou, linhaDoTempo }`.
- **Seed (`scripts/seed-demo.ts`):**
  - Os dois filhos da mãe de demonstração (`DEMO_IDS.filhoA1` "Gabriel Exemplo" e `DEMO_IDS.filhoA2` "Davi Exemplo") com vínculo aberto em `DEMO_IDS.grupoA` ("Infantil 6 a 9", `localId: DEMO_IDS.localColegioX`).
  - No espaço B: `DEMO_IDS.filhoB1` ("Sofia Filial") com vínculo aberto em `DEMO_IDS.grupoB` ("Juvenil Filial", `localId: DEMO_IDS.localB`).
- **Isolamento (`tests/isolamento/motor.ts`, `isolamento.test.ts`, `papeis-sistema.test.ts` e `checar-tabelas.test.ts`):**
  - `vinculos` entra no `checar:tabelas` (`13` tabelas no `public`) e no motor de isolamento.
  - No controle positivo de `INSERT` em `espacoA` de `motor.ts`, para `vinculos`, selecionamos uma `pessoa_id` de `espacoA` sem vínculo aberto no `grupo_id` (ex.: `DEMO_IDS.pessoaA2` em `DEMO_IDS.grupoA`) para não colidir com o índice único parcial `WHERE fim_em IS NULL`, revertido em `SAVEPOINT`, mantendo a prova de bloqueio `42501` no espaço B.
- **Sentry (`src/lib/sanitizar-sentry.ts`):**
  - Acrescentar `'vinculos'`, `'ativos'`, `'onde-comecou'`, `'encerrar'`, `'trocar-grupo'`, `'reabrir'`, `'abrir'`, `'trocar'` e `'linha-do-tempo'` em `SEGMENTOS_ROTA_PERMITIDOS`.

## 11. Matriz critério -> evidência planejada

| Critério | Evidência planejada |
| --- | --- |
| 1. Uma criança com vínculo sem data de fim aparece como ativa; depois de encerrado com motivo, ela some da lista de ativos. | Teste de serviço + banco (`src/blocos/pessoas/vinculos.test.ts`) e HTTP (`GET /api/pessoas/ativos`, `POST /api/pessoas/:id/vinculos`, `POST /api/pessoas/:id/vinculos/:vinculoId/encerrar`), incluindo contagem de 1 consulta SQL em `listarAtivos`. |
| 2. Trocar de turma encerra o vínculo antigo e abre o novo na mesma data, e a linha do tempo registra os dois. | Teste de serviço + banco (`src/blocos/pessoas/vinculos.test.ts`) e rota demo (`POST /api/demo/vinculos/trocar` + `GET /api/demo/vinculos/:id/linha-do-tempo`), verificando `fim_em` do antigo igual a `inicio_em` do novo na mesma transação e os dois eventos na `linhaDoTempo` (`pessoas.grupo_trocado` no vínculo antigo e `pessoas.vinculo_aberto` no vínculo novo, sem observação). |
| 3. O banco recusa dois vínculos abertos da mesma pessoa no mesmo grupo. | Teste direto no banco (`src/blocos/pessoas/vinculos.test.ts`) inserindo segundo vínculo com `fim_em IS NULL` para mesma `(espaco_id, pessoa_id, grupo_id)` -> `23505`, e teste confirmando que a mesma pessoa pode ter dois vínculos abertos em grupos diferentes. |
| 4. O serviço recusa encerrar sem motivo, com "Escolha o motivo da saída". | Teste de serviço e HTTP (`src/blocos/pessoas/vinculos.test.ts`) chamando `encerrarVinculo` sem `motivoSaida` -> `400 VALIDATION_FAILED` com `message: 'Escolha o motivo da saída'`. |
| 5. `ondeComecou` devolve o local do primeiro vínculo da pessoa. | Teste de serviço + banco (`src/blocos/pessoas/vinculos.test.ts`) abrindo primeiro vínculo no local A, trocando o grupo para o local B (via `atualizarGrupo`) e trocando a pessoa para outro grupo no local B, confirmando em 1 consulta SQL que `ondeComecou` continua devolvendo o local A. |

## 12. Riscos e mitigações

- **Ciclo de imports entre `pessoas` e `agenda`:** `agenda` já importa `pessoas`. Mitigação: FKs compostas ligadas só em `src/servidor/esquema.ts` e leitura de `public.grupos`/`public.locais` via SQL parametrizada em `vinculos.ts`, validada por `tests/ciclos-blocos.test.ts`.
- **Vocabulário de nicho em `src/blocos/`:** palavras como `matrícula` ou `turma` falham `pnpm checar:termos`. Mitigação: usar `vinculo`, `grupo` e `'troca_de_grupo'` dentro de `src/blocos/`, mantendo os rótulos amigáveis (`"Troca de turma"`) em `src/lib/vinculos.ts`.
- **Vazamento de `observacao_saida` em eventos ou logs:** `observacao_saida` é texto livre. Mitigação: nunca entra em `eventos.dados` nem em logs de erro, verificado explicitamente nos testes.
- **Corrida concorrente ao abrir dois vínculos na mesma turma:** mitigado pelo `FOR UPDATE` na linha da pessoa na transação somado ao índice único parcial `WHERE fim_em IS NULL` no banco.
