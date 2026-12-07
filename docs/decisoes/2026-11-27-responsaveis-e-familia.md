# Decisão: Responsáveis e família (PES.2)

- **Data:** 2026-11-27
- **Card:** PES.2 (`t_7f50e940`, bloco `pessoas`)
- **Escopo:** Implementa PES-02: tipos de relação no pacote, tabela `public.relacoes` com chaves compostas, índices únicos parciais e RLS, proteção contra ciclo direto, gravação de relações no `criar` (`POST /api/pessoas`), serviço de criação e atualização atômica de marcações (`contato_principal`, `financeiro`, `pode_buscar`), fechamento da regra de contato da PES.1 nos dois lados (criança e responsável), consulta `familia(pessoaId)` em uma consulta única, eventos `pessoas.relacao_criada` e `pessoas.relacao_alterada`, rota de demonstração em desenvolvimento/teste, seed e cobertura de isolamento.
- **Fora do escopo:** telas de cadastro/ficha (PES.4 e PES.6), exclusão de relações (`DELETE`) e cobrança agrupada de irmãos (DIN.7).

## 1. Tipos de relação no pacote (`src/pacotes/`)

Em `src/pacotes/tipos.ts`, definimos o domínio fechado (sem acentos nos valores persistidos):

```ts
export const TIPOS_RELACAO = [
  'mae',
  'pai',
  'responsavel_legal',
  'avo_f',
  'avo_m',
  'outro',
] as const
export type TipoRelacao = (typeof TIPOS_RELACAO)[number]

export interface ConfiguracaoPessoasPacote {
  readonly contato: RegraContatoPessoa
  readonly tiposOrganizacao?: readonly TipoOrganizacao[]
  readonly tiposRelacao?: readonly TipoRelacao[]
}
```

- **Escolha de `'avo_f'` (Avó) e `'avo_m'` (Avô):** sem acentos, "avó" e "avô" colidiriam em `'avo'`; usar `'avo_f'` e `'avo_m'` é simétrico e sem ambiguidade no SQL e no código. Os rótulos de exibição ficam em `ROTULOS_TIPO_RELACAO` (`mae: 'Mãe'`, `pai: 'Pai'`, `responsavel_legal: 'Responsável legal'`, `avo_f: 'Avó'`, `avo_m: 'Avô'`, `outro: 'Outro'`).
- Em `src/pacotes/artes-marciais/index.ts`, `configuracao.pessoas` declara `tiposRelacao: TIPOS_RELACAO`.
- Em `src/pacotes/index.ts`, adicionamos `obterTiposRelacaoPacote(pacote?)`, no mesmo padrão de `obterTiposOrganizacaoPacote`.
- Qualquer valor fora de `TipoRelacao` em `configuracao.pessoas.tiposRelacao` falha na compilação TypeScript (coberto com `@ts-expect-error` em `src/pacotes/pacotes.test.ts`).

## 2. Modelo de dados, índices e CHECKs (`public.relacoes`)

Serão criadas duas migrations na pasta `drizzle/`:

1. `0037_relacoes.sql`: tabela `public.relacoes`, chaves compostas, índices (inclusive únicos parciais e anti-ciclo) e CHECKs.
2. `0038_rls_relacoes.sql`: RLS, permissões mínimas e gatilhos `atualizado_em` e `espaco_fixo`.

### Colunas de `public.relacoes`

| Coluna | Tipo | Nulo | Padrão / Regra | Observação |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | não | UUIDv7 (`gerarId()`) | Chave primária. |
| `espaco_id` | `uuid` | não | FK `espacos(id) ON DELETE RESTRICT` | Isolamento multi-tenant obrigatório. |
| `pessoa_id` | `uuid` | não | FK `(espaco_id, pessoa_id) -> pessoas(espaco_id, id) ON DELETE RESTRICT` | A criança / dependente. |
| `relacionada_id` | `uuid` | não | FK `(espaco_id, relacionada_id) -> pessoas(espaco_id, id) ON DELETE RESTRICT` | O responsável. |
| `tipo` | `text` | não | sem padrão | Domínio fechado do pacote (`'mae'`, `'pai'`, `'responsavel_legal'`, `'avo_f'`, `'avo_m'`, `'outro'`). |
| `financeiro` | `boolean` | não | `false` | Indica quem responde pelo pagamento. |
| `contato_principal` | `boolean` | não | `false` | Indica quem recebe os avisos principais. |
| `pode_buscar` | `boolean` | não | `false` | Indica quem está autorizado a buscar a criança. |
| `criado_em` | `timestamptz` | não | `now()` | Registro técnico de criação. |
| `atualizado_em` | `timestamptz` | não | `now()` | Atualizado automaticamente por `privado.definir_atualizado_em()`. |

### Restrições, índices e gatilhos

- **Chave composta para FKs futuras:** `CONSTRAINT relacoes_espaco_id_id_unique UNIQUE (espaco_id, id)`.
- **Unicidade do par direcionado:** `CONSTRAINT relacoes_espaco_pessoa_relacionada_unique UNIQUE (espaco_id, pessoa_id, relacionada_id)`.
- **Índices únicos parciais (no máximo 1 por criança):**
  ```sql
  CREATE UNIQUE INDEX relacoes_espaco_contato_principal_uidx
    ON public.relacoes (espaco_id, pessoa_id)
    WHERE contato_principal;

  CREATE UNIQUE INDEX relacoes_espaco_financeiro_uidx
    ON public.relacoes (espaco_id, pessoa_id)
    WHERE financeiro;
  ```
- **Índice para busca pelo responsável:** `relacoes_espaco_relacionada_idx` em `(espaco_id, relacionada_id)` (atende consulta `familia` e verificação de dependentes ao remover telefone de responsável).
- **CHECKs:**
  - `relacoes_pessoas_distintas`: `pessoa_id <> relacionada_id`
  - `relacoes_tipo_valido`: `tipo IN ('mae', 'pai', 'responsavel_legal', 'avo_f', 'avo_m', 'outro')`
- **Gatilhos (`BEFORE UPDATE`):**
  - `relacoes_atualizado_em` -> `privado.definir_atualizado_em()`
  - `relacoes_espaco_fixo` -> `privado.impedir_troca_de_espaco()`

## 3. Regra contra ciclo direto (`A` responsável de `B` e `B` responsável de `A`)

Uma pessoa não pode ser criança de outra e responsável dessa mesma pessoa ao mesmo tempo.

- **Análise das alternativas:**
  1. `CHECK`: no PostgreSQL não pode consultar outras linhas da tabela.
  2. Regra apenas no serviço: vulnerável a gravações concorrentes ou inserção direta no banco.
  3. Gatilho `BEFORE INSERT OR UPDATE`: consulta `EXISTS` na linha inversa, mas sob isolamento padrão `READ COMMITTED` duas transações simultâneas ainda podem passar pelo `EXISTS` antes do commit.
  4. **Proposta principal (índice único de par não ordenado no banco + validação no serviço):**
     ```sql
     CREATE UNIQUE INDEX relacoes_espaco_par_sem_ciclo_uidx
       ON public.relacoes (
         espaco_id,
         LEAST(pessoa_id, relacionada_id),
         GREATEST(pessoa_id, relacionada_id)
       );
     ```
     - Impede fisicamente e de forma atômica (mesmo sob duas transações simultâneas em `READ COMMITTED`) que `(espaco, A, B)` e `(espaco, B, A)` coexistam.
     - Dispensa função PL/pgSQL extra e dispensa locks manuais.
     - Mantém também `UNIQUE (espaco_id, pessoa_id, relacionada_id)` para consistência explícita do schema e uso como alvo de consultas por `(espaco_id, pessoa_id)`.
     - Na camada de serviço, a violação `23505` em `relacoes_espaco_pessoa_relacionada_unique` retorna `409 CONFLICT` ("Esta relação já existe."), enquanto `23505` em `relacoes_espaco_par_sem_ciclo_uidx` retorna `400 VALIDATION_FAILED` ("Não é possível cadastrar vínculo inverso entre essas duas pessoas.").

## 4. RLS e permissões mínimas (`0038_rls_relacoes.sql`)

Alinhada ao padrão de `public.pessoas` (`0008_rls_pessoas_e_organizacoes.sql`), porque a equipe da escola gerencia o cadastro de alunos e responsáveis no dia a dia:

- `ALTER TABLE public.relacoes ENABLE ROW LEVEL SECURITY;`
- Política `relacoes_do_espaco_ativo` `FOR ALL TO app_usuario`:
  - `USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id))`
  - `WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id))`
- Permissões mínimas:
  - `REVOKE ALL ON TABLE public.relacoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
  - `GRANT SELECT, INSERT, UPDATE ON TABLE public.relacoes TO app_usuario;`
  - Sem `DELETE` e sem `TRUNCATE` (`42501`): exclusão de relação fica fora deste card (PES.4 só cria/vincula; eventual desvinculação ficará em card posterior com auditoria e garantia de não deixar dependente sem contato).
  - `app_auth`, `app_sistema` e `app_publico` com zero privilégios em `relacoes`.
- Papel mínimo nas rotas de relações e família: `'equipe'` (mesmo de `GET/POST/PATCH /api/pessoas`).

## 5. Entrada nova do `criar` (`POST /api/pessoas`)

Substituímos `responsaveisIds` (provisório da PES.1, que não gravava nada) por `responsaveis` em `esquemaCriarPessoa` e `esquemaCriarContatoOrganizacao`:

```ts
responsaveis?: Array<{
  pessoaId: string
  tipo: TipoRelacao
  financeiro?: boolean       // padrão false
  contatoPrincipal?: boolean // padrão false
  podeBuscar?: boolean       // padrão false
}>
```

Regras dentro da **mesma transação** de `criar`:

1. Validação Zod: máximo 10 responsáveis, sem `pessoaId` repetido na lista, no máximo 1 item com `contatoPrincipal: true` e no máximo 1 item com `financeiro: true`.
2. Valida cada `tipo` contra `obterTiposRelacaoPacote(pacote)`.
3. Se `responsaveis` tiver 1 ou mais itens, executa **1 consulta** `SELECT id, telefone FROM public.pessoas WHERE espaco_id = ... AND id IN (...)`.
   - Se algum `pessoaId` informado não existir no espaço ativo (inexistente ou de outro espaço), devolve `404 NOT_FOUND` ("Responsável não encontrado neste espaço.") antes de gravar qualquer linha.
4. Chama `validarContato({ telefone, email }, responsaveisComTelefone, pacote)` passando os tipos e telefones reais.
   - Em `src/blocos/pessoas/regras.ts`, `validarContato` passa a aceitar qualquer `TipoRelacao` (além de `'responsavel'` ou `undefined` para manter testes unitários da PES.1), exigindo `telefone` preenchido em ao menos um responsável quando a regra é `'proprio_ou_responsavel'`.
5. Insere a pessoa em `public.pessoas`, grava o evento `pessoa.criada`, insere as relações em `public.relacoes` em um único `INSERT` em lote e grava um evento `pessoas.relacao_criada` para cada relação gravada. Tudo atômico: se qualquer passo falhar, a transação sofre rollback inteiro.
6. Atualizamos todas as chamadas existentes em testes (`pessoas.test.ts`, `app.test.ts`) e no seed (`scripts/seed-demo.ts`).

## 6. Serviço de relações e troca atômica de marcações

Rotas reais registradas em `CLASSIFICACAO_ROTAS` (`bloco: 'pessoas'`, `papelMinimo: 'equipe'`):

- `POST /api/pessoas/:id/relacoes` -> `criarRelacao`
- `PATCH /api/pessoas/:id/relacoes/:relacaoId` -> `atualizarRelacao`
- `GET /api/pessoas/:id/familia` -> `familia`

### `criarRelacao(executar, contexto, pessoaId, entrada, opcoes?)`

- Entrada: `{ relacionadaId, tipo, financeiro?: boolean, contatoPrincipal?: boolean, podeBuscar?: boolean }`.
- Valida `pessoaId !== relacionadaId` (`400 VALIDATION_FAILED`) e `tipo` permitido pelo pacote.
- Confere em 1 consulta que ambas as pessoas existem no espaço ativo (`404 NOT_FOUND` caso contrário).
- Insere em `public.relacoes`:
  - Se já existir relação igual (`relacoes_espaco_pessoa_relacionada_unique`) -> `409 CONFLICT` ("Esta relação já existe.").
  - Se já existir vínculo inverso (`relacoes_espaco_par_sem_ciclo_uidx`) -> `400 VALIDATION_FAILED` ("Não é possível cadastrar vínculo inverso entre essas duas pessoas.").
  - Se já existir outro `contato_principal` (`relacoes_espaco_contato_principal_uidx`) ou `financeiro` (`relacoes_espaco_financeiro_uidx`) -> `409 CONFLICT` com mensagem específica, preservando a regra de não sobrescrever marcações exclusivas acidentalmente na criação (a troca explícita acontece no `PATCH`).
- Grava evento `pessoas.relacao_criada` na mesma transação.

### `atualizarRelacao(executar, contexto, pessoaId, relacaoId, entrada, opcoes?)`

- Entrada: `{ tipo?, financeiro?, contatoPrincipal?, podeBuscar? }` (ao menos 1 campo).
- **Troca atômica na mesma transação:**
  1. Bloqueia em 1 consulta todas as relações da criança (`SELECT ... FROM public.relacoes WHERE espaco_id = ... AND pessoa_id = pessoaId ORDER BY id FOR UPDATE`) para serializar alterações concorrentes de `contato_principal` e `financeiro`.
  2. Localiza a relação `relacaoId` (`404 NOT_FOUND` se não pertencer a `pessoaId` no espaço ativo).
  3. Se `contatoPrincipal === true` e houver outra relação da mesma criança com `contato_principal = true` (`anteriorContato`), desmarca `contato_principal = false` na relação anterior **antes** de marcar `contato_principal = true` na relação alvo (evitando violar `relacoes_espaco_contato_principal_uidx` no meio da transação).
  4. Mesmo fluxo atômico para `financeiro === true` quando houver outra relação com `financeiro = true` (`anteriorFinanceiro`).
  5. Atualiza a relação alvo com os campos alterados.
  6. Se houve alteração efetiva em ao menos um campo, grava **1 evento `pessoas.relacao_alterada`** na mesma transação com o antes e o depois (somente IDs e marcações).

## 7. Regra de contato nos dois lados (ponte da PES.1 fechada)

Em `atualizar` (`PATCH /api/pessoas/:id`), dentro da mesma transação (com a linha da pessoa já bloqueada por `FOR UPDATE` e `pacoteId` já carregado no `JOIN` com `espacos`):

### Lado 1: editando uma criança (removendo telefone e/ou e-mail próprios)

- Quando `campos.telefone !== undefined || campos.email !== undefined`:
  - Se o contato próprio final (`telefoneFinal`, `emailFinal`) já tiver telefone ou e-mail, passa direto sem consulta extra.
  - Se o contato próprio final ficar vazio e a regra do pacote for `'proprio_ou_responsavel'`, consulta os responsáveis persistidos da pessoa em **1 query**:
    ```sql
    SELECT r.tipo, p.telefone
    FROM public.relacoes r
    INNER JOIN public.pessoas p
      ON p.espaco_id = r.espaco_id
      AND p.id = r.relacionada_id
    WHERE r.espaco_id = $1::uuid
      AND r.pessoa_id = $2::uuid
    ```
  - Passa as relações gravadas para `validarContato({ telefone: telefoneFinal, email: emailFinal }, relacoesGravadas, pacote)`.
  - Resultado: tirar o telefone de uma criança que possui ao menos um responsável com telefone passa a ser **aceito**; se não houver responsável com telefone, é recusado com `400 VALIDATION_FAILED` (`"Informe um telefone ou um responsável com telefone"`).

### Lado 2: editando um responsável (removendo seu telefone)

- Quando `anterior.telefone` era preenchido e `telefoneFinal === null`, e a regra do pacote for `'proprio_ou_responsavel'`:
  - Executa **1 única consulta** verificando se alguma criança dependente desse responsável ficaria sem caminho de contato (sem telefone próprio, sem e-mail próprio e sem outro responsável com telefone):
    ```sql
    SELECT c.id
    FROM public.relacoes r
    INNER JOIN public.pessoas c
      ON c.espaco_id = r.espaco_id
      AND c.id = r.pessoa_id
    WHERE r.espaco_id = $1::uuid
      AND r.relacionada_id = $2::uuid
      AND (c.telefone IS NULL OR btrim(c.telefone) = '')
      AND (c.email IS NULL OR btrim(c.email) = '')
      AND NOT EXISTS (
        SELECT 1
        FROM public.relacoes r2
        INNER JOIN public.pessoas outro
          ON outro.espaco_id = r2.espaco_id
          AND outro.id = r2.relacionada_id
        WHERE r2.espaco_id = c.espaco_id
          AND r2.pessoa_id = c.id
          AND r2.relacionada_id <> $2::uuid
          AND outro.telefone IS NOT NULL
          AND btrim(outro.telefone) <> ''
      )
    LIMIT 1
    ```
  - Se retornar 1 linha, recusa com `400 VALIDATION_FAILED` (`"Não é possível remover o telefone porque há dependente sem outro contato."`), mantendo o telefone intacto.
  - Se toda criança vinculada tiver telefone/e-mail próprio ou outro responsável (ex.: pai) com telefone, a remoção é **permitida**.

## 8. Consulta `familia(pessoaId)` (uma consulta só)

Executa em `comTransacaoLeitura` com **1 única instrução SQL** via CTEs (`alvo`, `meus_responsaveis`, `meus_irmaos`) combinadas por `UNION ALL`:

```sql
WITH alvo AS (
  SELECT p.id, p.espaco_id
  FROM public.pessoas p
  WHERE p.espaco_id = $1::uuid
    AND p.id = $2::uuid
),
meus_responsaveis AS (
  SELECT
    r.id AS relacao_id,
    r.tipo,
    r.financeiro,
    r.contato_principal,
    r.pode_buscar,
    p.id AS pessoa_id,
    p.nome,
    p.telefone,
    p.email
  FROM alvo a
  INNER JOIN public.relacoes r
    ON r.espaco_id = a.espaco_id
    AND r.pessoa_id = a.id
  INNER JOIN public.pessoas p
    ON p.espaco_id = r.espaco_id
    AND p.id = r.relacionada_id
),
meus_irmaos AS (
  SELECT DISTINCT ON (irmao.id)
    irmao.id AS pessoa_id,
    irmao.nome,
    irmao.data_nascimento
  FROM alvo a
  INNER JOIN public.relacoes r_alvo
    ON r_alvo.espaco_id = a.espaco_id
    AND r_alvo.pessoa_id = a.id
  INNER JOIN public.relacoes r_irmao
    ON r_irmao.espaco_id = r_alvo.espaco_id
    AND r_irmao.relacionada_id = r_alvo.relacionada_id
    AND r_irmao.pessoa_id <> a.id
  INNER JOIN public.pessoas irmao
    ON irmao.espaco_id = r_irmao.espaco_id
    AND irmao.id = r_irmao.pessoa_id
  ORDER BY irmao.id
)
SELECT
  'alvo'::text AS papel_linha,
  a.id::text AS pessoa_id,
  NULL::text AS relacao_id,
  NULL::text AS nome,
  NULL::text AS telefone,
  NULL::text AS email,
  NULL::text AS data_nascimento,
  NULL::text AS tipo,
  NULL::boolean AS financeiro,
  NULL::boolean AS contato_principal,
  NULL::boolean AS pode_buscar
FROM alvo a
UNION ALL
SELECT
  'responsavel'::text,
  mr.pessoa_id::text,
  mr.relacao_id::text,
  mr.nome,
  mr.telefone,
  mr.email,
  NULL::text,
  mr.tipo,
  mr.financeiro,
  mr.contato_principal,
  mr.pode_buscar
FROM meus_responsaveis mr
UNION ALL
SELECT
  'irmao'::text,
  mi.pessoa_id::text,
  NULL::text,
  mi.nome,
  NULL::text,
  NULL::text,
  to_char(mi.data_nascimento, 'YYYY-MM-DD'),
  NULL::text,
  NULL::boolean,
  NULL::boolean,
  NULL::boolean
FROM meus_irmaos mi
```

- Se `alvo` não existir no espaço ativo, retorna 0 linhas -> `404 NOT_FOUND`.
- `SELECT DISTINCT ON (irmao.id)` elimina duplicatas mesmo quando dois irmãos compartilham tanto a mãe quanto o pai (caso de pais separados ou casal).
- Retorna `{ pessoaId, responsaveis: [...], irmaos: [...] }`, com `responsaveis` ordenados por `contatoPrincipal DESC, financeiro DESC, nome ASC` (em memória sobre a lista pequena de responsáveis da pessoa) e `irmaos` ordenados por `nome ASC`.

## 9. Eventos (`NUC.1`)

Novos tipos em `src/blocos/pessoas/eventos.ts`:

- `pessoas.relacao_criada`
- `pessoas.relacao_alterada`

Contrato de gravação em `public.eventos`:

- `pessoaId`: UUID da criança (`relacao.pessoaId`)
- `alvoTipo`: `'relacao'`
- `alvoId`: UUID da relação (`relacao.id`)
- `dados` de `pessoas.relacao_criada`:
  ```json
  {
    "relacionadaId": "<uuid>",
    "tipo": "mae",
    "financeiro": true,
    "contatoPrincipal": true,
    "podeBuscar": true
  }
  ```
- `dados` de `pessoas.relacao_alterada` (somente IDs e campos que mudaram):
  ```json
  {
    "relacionadaId": "<uuid>",
    "mudancas": {
      "contatoPrincipal": {
        "antes": "<uuid da pessoa responsável anterior ou null>",
        "depois": "<uuid da pessoa responsável nova ou null>",
        "relacaoAnteriorId": "<uuid da relação anterior ou null>",
        "relacaoNovaId": "<uuid da relação nova ou null>"
      },
      "podeBuscar": {
        "antes": false,
        "depois": true
      }
    }
  }
  ```
- Zero nomes, telefones, e-mails ou texto livre em `dados`.

## 10. Rota de demonstração, seed, isolamento e Sentry

- **Rotas de demonstração (somente `desenvolvimento` e `teste`, devolvendo `404` antes do handler fora deles):**
  - Declaradas em `CLASSIFICACAO_ROTAS` com `bloco: 'pessoas'`, `papelMinimo: 'equipe'`, `ambientes: ['desenvolvimento', 'teste']` (mesmo padrão de `/api/demo/hoje` e `/api/demo/links`):
    - `POST /api/demo/familia`: recebe `{ responsavelId, criancasIds: [uuid, ...], tipo, financeiro?, contatoPrincipal?, podeBuscar? }`, cria as relações da responsável para cada criança informada na mesma transação e devolve as relações criadas + a consulta `familia` da primeira criança.
    - `GET /api/demo/familia/:id`: devolve a consulta `familia(id)` da pessoa no espaço ativo.
- **Sanitizador do Sentry (`src/lib/sanitizar-sentry.ts`):**
  - Acrescentar `'relacoes'` e `'familia'` em `SEGMENTOS_ROTA_PERMITIDOS`.
- **Seed (`scripts/seed-demo.ts`):**
  - Preserva `pessoaA1` ("Lucas Exemplo"), `pessoaA2` ("Marina Exemplo") e `pessoaB1` ("Pedro Filial") com seus telefones intactos.
  - Adiciona em "Judô Exemplo" (`espacoA`): mãe `maeA` ("Clara Exemplo", telefone `+5521999990010`) e segundo filho `filhoA2` ("Davi Exemplo", sem telefone próprio, `dataNascimento: '2020-05-14'`), com duas relações ligando `maeA` a `pessoaA2` e `filhoA2`.
  - Adiciona em "Judô Filial Demo" (`espacoB`): `filhoB1` ("Sofia Filial", sem telefone próprio, `dataNascimento: '2019-08-10'`) e uma relação ligando `pessoaB1` a `filhoB1`.
- **Motor de isolamento (`tests/isolamento/motor.ts`, `isolamento.test.ts`, `papeis-sistema.test.ts` e `checar-tabelas.test.ts`):**
  - `relacoes` entra automaticamente no motor de isolamento e no `checar:tabelas` (`12` tabelas no `public`).
  - No controle positivo de `INSERT` em `espacoA` de `motor.ts`, para `relacoes` (que possui unicidade composta sobre par de FKs UUID + índices únicos parciais em booleanos), ajustamos o clone positivo para escolher um par válido ainda sem relação em `espacoA` (ex.: `filhoA2` + `pessoaA1`, com `contato_principal: false` e `financeiro: false`), revertido via `SAVEPOINT`, mantendo intacta a prova de bloqueio `42501` no `INSERT` cruzado em `espacoB`.
- **Regra de termos (NUC.4) e pacote inicial:**
  - Zero termos de nicho em `src/blocos/` (`relacoes`, `pessoas`, `relacionadaId`, `familia`).
  - Como não há tela nova neste card, o tamanho do pacote inicial (`192.47 KB gzip` na `main`) não deve crescer.

## 11. Matriz critério -> evidência planejada

| Critério | Evidência planejada |
| --- | --- |
| 1. Uma mãe com dois filhos fica gravada como uma pessoa com duas relações, e `familia` de um filho devolve o irmão. | Teste de serviço + banco (`src/blocos/pessoas/relacoes.test.ts`), seed de demonstração (`scripts/seed-demo.ts`) e teste HTTP em `POST /api/demo/familia` + `GET /api/pessoas/:id/familia` (incluindo caso de pais separados sem duplicar o irmão e contagem de 1 consulta SQL). |
| 2. O banco recusa um segundo contato principal para a mesma criança. | Teste direto no banco (`src/blocos/pessoas/relacoes.test.ts`) inserindo segundo `contato_principal = true` -> SQLSTATE `23505` em `relacoes_espaco_contato_principal_uidx` (e também `financeiro = true` em `relacoes_espaco_financeiro_uidx`), além de `409 CONFLICT` no `POST /api/pessoas/:id/relacoes`. |
| 3. A consulta mostra a mãe como financeira e o pai como "pode buscar" quando foram marcados assim. | Teste de serviço e HTTP `GET /api/pessoas/:id/familia` com mãe (`tipo: 'mae'`, `financeiro: true`, `contatoPrincipal: true`, `podeBuscar: false`) e pai (`tipo: 'pai'`, `financeiro: false`, `contatoPrincipal: false`, `podeBuscar: true`). |
| 4. O banco recusa uma relação entre pessoas de espaços diferentes. | Teste direto no banco (`src/blocos/pessoas/relacoes.test.ts`) com `pessoa_id` de A e `relacionada_id` de B (e vice-versa) -> SQLSTATE `23503` pelas FKs compostas, mais cobertura completa em `pnpm test:isolamento`. |
| 5. Trocar o contato principal grava um evento com o antes e o depois, só com IDs. | Teste de serviço e HTTP `PATCH /api/pessoas/:id/relacoes/:relacaoId` trocando `contatoPrincipal` da mãe para o pai na mesma transação (sem colidir com índice único), verificando `pessoas.relacao_alterada` com `pessoaId` da criança, `alvoTipo = 'relacao'`, `antes`/`depois` com IDs e zero nomes/telefones. |

## 12. Riscos e mitigações

- **Colisão de índice único parcial na troca de `contato_principal` / `financeiro`:** se o `UPDATE` marcasse o novo antes de desmarcar o anterior, o PostgreSQL lançaria `23505`. Mitigação: `SELECT ... FOR UPDATE` nas relações da criança, `UPDATE` desmarcando o anterior primeiro e `UPDATE` marcando o novo em seguida na mesma transação.
- **Corrida concorrente ao remover telefone de dois responsáveis simultaneamente:** se mãe e pai tentassem remover seus telefones no mesmo instante, ambos poderiam ver o outro ainda com telefone. Mitigação: na checagem de dependentes ao remover telefone, travar com `FOR SHARE` / `FOR UPDATE` as linhas das crianças dependentes (`c`) na mesma transação.
- **Violação de `23505` no controle positivo de `INSERT` do motor de isolamento:** `relacoes` tem unicidade por par de pessoas. Mitigação: `motor.ts` resolve um par livre válido em `espacoA` para o controle positivo revertido em `SAVEPOINT`, preservando todas as provas de `42501` no espaço B.
- **Vazamento de dados pessoais em eventos ou logs:** `pessoas.relacao_criada` e `pessoas.relacao_alterada` gravam apenas UUIDs, tipo do domínio fechado e marcações booleanas, verificado explicitamente em teste.
