# Decisão: locais de aula (AGD.1)

- **Data:** 2026-11-27
- **Card:** `t_7b91577d` (AGD.1, bloco `agenda`)
- **Status:** Aprovado com ajustes (em implementação)
- **Relacionadas:** FUN.6 (`organizacoes` e chave composta por espaço), NUC.2 (`privado.papel_atual()` e `src/servidor/autorizacao.ts`), NUC.3 (`docs/decisoes/2026-11-26-pacotes-e-blocos.md`)

## 1. Contexto e objetivo

O dono do espaço precisa cadastrar uma única vez os locais onde as aulas acontecem (a sede própria, cada colégio parceiro ou outro endereço). Esse cadastro alimenta os cards seguintes de `agenda` (turmas em AGD.2, exceções de calendário em AGD.8).

Na V0, um local nunca é apagado: ele é desativado (sai da lista padrão de ativos) e pode ser reativado quando necessário. Apenas `dono` (e `rahz`, pela hierarquia de `papelAtendeMinimo`) cria, edita, desativa e reativa; `equipe` apenas consulta a lista, sem botões de criação ou edição.

**Fora do escopo deste card:**
- Contagem de turmas no botão "Desativar" (fica para a AGD.2).
- Registro de eventos da NUC.1 para `locais` (`eventos.pessoa_id` é obrigatório hoje; a AGD.2 resolve isso).
- Exceções de calendário por local (AGD.8) e tempo de deslocamento entre locais.
- Exclusão definitiva (`DELETE`) de locais.

## 2. Modelo de dados

### 2.1 Tabela `public.locais`

Definida em `src/blocos/agenda/esquema.ts` e reexportada em `src/blocos/agenda/index.ts` e `src/servidor/esquema.ts` (ponto de entrada do Drizzle Kit em `drizzle.config.ts`).

| Coluna | Tipo SQL | Nulo | Padrão | Observação |
|---|---|---|---|---|
| `id` | `uuid` | não | `gerarId()` (UUIDv7) | Chave primária (`locais_pkey`). |
| `espaco_id` | `uuid` | não | sem padrão | FK para `public.espacos(id) ON DELETE RESTRICT`. |
| `nome` | `text` | não | sem padrão | Nome visível do local (ex.: `"Colégio X, unidade Tijuca"`). |
| `tipo` | `text` | não | sem padrão | Restrito por CHECK aos tipos do pacote: `'sede'`, `'colegio_parceiro'`, `'outro'`. |
| `endereco` | `text` | sim | `null` | Endereço opcional do local. |
| `organizacao_id` | `uuid` | sim | `null` | Vínculo opcional com organização do mesmo espaço. |
| `ativo` | `boolean` | não | `true` | Controle de ativação (na V0 não há exclusão física). |
| `criado_em` | `timestamptz` | não | `now()` | Timestamp de criação. |
| `atualizado_em` | `timestamptz` | não | `now()` | Atualizado pelo gatilho `privado.definir_atualizado_em()`, seguindo o padrão de `pessoas` e `organizacoes`. |

### 2.2 Restrições, índices e gatilhos

- **Chave única composta:** `UNIQUE (espaco_id, id)` (`locais_espaco_id_id_unique`), já preparando chaves compostas futuras (AGD.2 turmas, AGD.8 exceções) no mesmo padrão de `organizacoes` e `pessoas`.
- **Chave estrangeira para espaço:** `FOREIGN KEY (espaco_id) REFERENCES public.espacos(id) ON DELETE RESTRICT` (`locais_espaco_id_espacos_id_fk`).
- **Chave estrangeira composta para organização:** `FOREIGN KEY (espaco_id, organizacao_id) REFERENCES public.organizacoes(espaco_id, id) ON DELETE RESTRICT` (`locais_espaco_organizacao_fk`).
  - Com o padrão `MATCH SIMPLE` do Postgres, `organizacao_id IS NULL` é aceito (para sede própria ou outro local sem organização parceira).
  - Quando `organizacao_id IS NOT NULL`, o Postgres exige que `(espaco_id, organizacao_id)` exista em `public.organizacoes(espaco_id, id)`, recusando com `23503` qualquer vínculo com organização de outro espaço ou inexistente.
- **CHECKs no banco:**
  - `locais_tipo_valido`: `tipo IN ('sede', 'colegio_parceiro', 'outro')`.
  - `locais_nome_tamanho`: `char_length(trim(nome)) > 0 AND char_length(nome) <= 200`.
  - `locais_endereco_tamanho`: `endereco IS NULL OR (char_length(trim(endereco)) > 0 AND char_length(endereco) <= 300)`.
- **Índices:**
  - `locais_espaco_ativo_nome_idx` em `(espaco_id, ativo, nome)` (cobre listagem padrão de ativos ordenada por nome e listagem completa).
  - `locais_espaco_organizacao_idx` em `(espaco_id, organizacao_id)`.
- **Gatilhos (na migration customizada de RLS):**
  - `BEFORE UPDATE`: `privado.definir_atualizado_em()` (mantém `atualizado_em` coerente).
  - `BEFORE UPDATE`: `privado.impedir_troca_de_espaco()` (impede mover um local para outro `espaco_id`, igual a `pessoas` e `organizacoes`).

### 2.3 Tipos do pacote

Os tipos permitidos ficam centralizados como constantes puras em `src/lib/locais.ts` (reexportadas por `src/blocos/agenda/index.ts`) e declarados em `PACOTE_ARTES_MARCIAIS.configuracao.tiposLocal` em `src/pacotes/artes-marciais/index.ts`:
- `sede`: rótulo `"Sede"`
- `colegio_parceiro`: rótulo `"Colégio parceiro"`
- `outro`: rótulo `"Outro"`

### 2.4 Migrations (somente aditivas)

1. `drizzle/0022_locais.sql`: gerada pelo Drizzle Kit (`pnpm db:gerar`), criando `public.locais`, índices, FKs e CHECKs.
2. `drizzle/0023_rls_locais.sql`: migration customizada (`pnpm db:gerar --custom --name=rls_locais`) com gatilhos, `ENABLE ROW LEVEL SECURITY`, políticas de RLS e `REVOKE`/`GRANT`.

### 2.5 Seed de demonstração (`scripts/seed-demo.ts`)

- Adicionar a organização `"Colégio X"` (`DEMO_IDS.organizacaoColegioX`, `tipo: 'colegio'`) no espaço `"Judô Exemplo"` (`DEMO_IDS.espacoA`), preservando `"Colégio Exemplo A"` (`DEMO_IDS.organizacaoA`) para não afetar nenhum teste existente.
- Semear 1 local ativo em `"Judô Exemplo"` (`DEMO_IDS.localA`, `"Sede Judô Exemplo"`, `tipo: 'sede'`, `endereco: 'Rua das Flores, 100'`, `organizacaoId: null`) e 1 local ativo no Espaço B (`DEMO_IDS.localB`, `"Sede Judô B"`, `tipo: 'sede'`, `endereco: 'Av. Central, 200'`, `organizacaoId: null`).
  - Garante amostras em A e B para o motor de isolamento (`tests/isolamento/motor.ts`) provar leitura e escrita nas duas direções.
  - Garante que o "Professor Auxiliar" (`equipe`) no espaço `"Judô Exemplo"` já enxergue um local na lista durante o teste de navegador.

## 3. Políticas de RLS e grants

Seguindo `drizzle/0008_rls_pessoas_e_organizacoes.sql` e `drizzle/0019_papel_atual.sql` (NUC.2):

- `ALTER TABLE public.locais ENABLE ROW LEVEL SECURITY;`
- **Leitura (`SELECT`):** qualquer membro do espaço ativo (`equipe`, `dono`, `rahz`):
  ```sql
  CREATE POLICY locais_select ON public.locais
    FOR SELECT TO app_usuario
    USING (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.e_membro(espaco_id)
    );
  ```
- **Criação (`INSERT`):** somente quando `privado.papel_atual()` atende `'dono'` (`'dono'` ou `'rahz'`, mesma hierarquia de `papelAtendeMinimo`):
  ```sql
  CREATE POLICY locais_insert ON public.locais
    FOR INSERT TO app_usuario
    WITH CHECK (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.papel_atual() IN ('dono', 'rahz')
    );
  ```
- **Atualização (`UPDATE`):** somente no espaço ativo e com papel `dono` ou `rahz` (cobre edição, desativação e reativação):
  ```sql
  CREATE POLICY locais_update ON public.locais
    FOR UPDATE TO app_usuario
    USING (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.papel_atual() IN ('dono', 'rahz')
    )
    WITH CHECK (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.papel_atual() IN ('dono', 'rahz')
    );
  ```
- **Grants mínimos:**
  ```sql
  REVOKE ALL ON TABLE public.locais FROM PUBLIC, app_usuario, app_auth, app_sistema;
  GRANT SELECT, INSERT, UPDATE ON TABLE public.locais TO app_usuario;
  ```
  - Sem `DELETE` e sem `TRUNCATE` para nenhum papel da aplicação.
  - Sem nenhum privilégio para `app_auth` nem `app_sistema`.
  - O papel nunca é lido de `app.papel` nem do corpo do pedido: `privado.papel_atual()` deriva o papel exclusivamente da tabela `public.membros` a partir de `app.usuario_id` e `app.espaco_id`.

## 4. Rotas, autorização e fronteira entre blocos

### 4.1 Registro em `src/servidor/autorizacao.ts`

Todas as rotas novas são registradas em `CLASSIFICACAO_ROTAS` com `tipo: 'espaco'`, `bloco: 'agenda'` e seu `papelMinimo`. Nenhuma exceção nova é adicionada à cobertura de rotas. A checagem de bloco e de papel roda no middleware `autorizarRota` usando `c.get('contexto')` e `c.get('espacoAtivo')` já carregados na requisição, sem nenhuma consulta nem conexão adicional ao banco (orçamento de CPU do G0).

| Método e caminho | Bloco | `papelMinimo` | Comportamento |
|---|---|---|---|
| `GET /api/locais` | `agenda` | `equipe` | Lista locais do espaço ativo ordenados por `nome`. Por padrão devolve só `ativo = true`; aceita `?incluirInativos=true` para listar ativos e inativos. Faz `LEFT JOIN` com `organizacoes` no mesmo espaço para já devolver `organizacaoNome`, evitando chamadas extras. |
| `GET /api/locais/organizacoes` | `agenda` | `dono` | Lista apenas `id` e `nome` das organizações do espaço ativo via `listarOrganizacoes` exportada por `src/blocos/pessoas/index.ts`, para popular o seletor de organização no formulário exclusivo do dono. |
| `POST /api/locais` | `agenda` | `dono` | Valida com Zod (`nome`, `tipo`, `endereco?`, `organizacaoId?`), força `espacoId = contexto.espacoId` e `ativo = true`, insere e devolve `201` com `{ local }` (já incluindo `organizacaoNome`). Erro `23503` (organização inexistente ou de outro espaço) devolve `404 NOT_FOUND` genérico, sem revelar dados de outro espaço. |
| `PATCH /api/locais/:id` | `agenda` | `dono` | Valida `:id` como UUID e corpo parcial com Zod (`nome?`, `tipo?`, `endereco?`, `organizacaoId?`, `ativo?`, exigindo ao menos um campo). Cobre editar dados, desativar (`{ ativo: false }`) e reativar (`{ ativo: true }`). Devolve `200` com `{ local }`, ou `404` se o local ou a organização informada não pertencerem ao espaço ativo. |

Não existe rota `DELETE /api/locais/:id`.

### 4.2 Fronteira entre blocos e sanitização

- `src/blocos/agenda/` contém `esquema.ts`, `validacao.ts`, `servico.ts`, `rotas.ts` e `index.ts`.
- `src/blocos/agenda/` importa de `nucleo` (`espacos`, `gerarId`) e de `pessoas` (`organizacoes`, `listarOrganizacoes`) exclusivamente pelos respectivos `index.ts`, respeitando a regra ESLint `blocos/entrada-publica`.
- `src/blocos/pessoas/servico.ts` ganha a função pura `listarOrganizacoes(tx, espacoId)` (somente leitura na mesma transação), reexportada em `src/blocos/pessoas/index.ts`.
- `src/servidor/app.ts` monta `app.route('/api/locais', criarRotasAgenda({ executarTransacao }))`.
- `src/lib/sanitizar-sentry.ts` adiciona `'locais'` e `'organizacoes'` em `SEGMENTOS_ROTA_PERMITIDOS` para manter a allowlist de rotas íntegra sem vazar parâmetros.

## 5. Telas, navegação e estados (`/locais`)

### 5.1 Registro da rota e carregamento sob demanda

- `src/web/blocos.tsx`:
  - `REGISTRO_BLOCOS.agenda` registra `{ caminho: '/locais', label: 'Locais', papelMinimo: 'equipe', tela: 'locais' }` (sem `demo: true`, pois é funcionalidade real de produto).
  - Ajuste em `GuardaBloco`: acrescentar propriedade opcional `demo?: boolean` (padrão `false` ou passada de `rota.demo`), de forma que rotas reais de bloco só exijam `ligado(bloco)` (independente de `demoBlocos`), enquanto rotas marcadas `demo: true` (como `Chamada` e `Demonstração da fila`) continuem exigindo `demoBlocos === true && ligado(bloco)`.
- `src/web/rotas.tsx`:
  - `TelaLocaisPreguicosa = lazy(() => import('./locais'))`, carregada sob demanda dentro de `Suspense` com skeleton, protegida por `RotaAutenticada` -> `ConteudoComEspaco` -> `GuardaBloco (bloco='agenda')`.
  - Mantém o pacote inicial abaixo do teto de 200 KB gzip (`pnpm tamanho`) e garante que desligar o bloco `agenda` desmonta a tela com "Página não encontrada" sem disparar novas consultas a `/api/locais`.
  - Não importar `src/blocos/agenda/index.ts` em `src/web/blocos.tsx` (evita puxar Drizzle/Hono para o bundle web); os tipos/rótulos compartilhados vêm de `src/lib/locais.ts`.

### 5.2 Experiência e estados da tela `/locais`

- **Cabeçalho:** título `"Locais"`, subtítulo curto e botão `"Novo local"` visível apenas quando `usePapel(espaco).pode('dono')` for verdadeiro. Link de retorno para `/hoje`.
- **Filtro de inativos:** controle simples (checkbox/alternador `"Mostrar inativos"`) que controla `incluirInativos` na consulta `GET /api/locais`.
  - Por padrão desligado: lista exibe apenas locais ativos. Ao desativar um local, ele sai imediatamente da lista de ativos.
  - Quando ligado: exibe locais ativos e inativos (com selo visual `"Inativo"` nos desativados), permitindo ao dono clicar em `"Reativar"` para trazê-lo de volta à lista de ativos.
- **Estados obrigatórios:**
  1. **Carregando:** skeleton acessível (`aria-busy="true"`) sem pulo brusco de layout.
  2. **Erro:** mensagem clara em português + botão `"Tentar de novo"` (refaz a consulta).
  3. **Vazio:** mensagem orientativa; se for `dono`, oferece atalho para criar o primeiro local; se for `equipe`, apenas informa que não há locais cadastrados.
  4. **Sucesso:** cartões/itens empilhados em coluna (responsivos a 375 px sem rolagem horizontal, com `min-w-0` e `wrap-anywhere`), exibindo nome, rótulo do tipo (`Sede`, `Colégio parceiro`, `Outro`), nome da organização vinculada (quando houver) e endereço (quando houver).
- **Ações do dono (ocultas para `equipe`):**
  - **Criar / Editar:** formulário inline (ou painel no topo da tela, leve e sem dependência nova) com campos:
    - Nome (obrigatório, máximo 200 caracteres)
    - Tipo (`select` com as opções do pacote: `Sede`, `Colégio parceiro`, `Outro`)
    - Organização vinculada (`select` opcional com `"Nenhuma"` e as organizações do espaço, carregadas via `GET /api/locais/organizacoes` quando o formulário abre)
    - Endereço (opcional, máximo 300 caracteres)
    - Botões `"Salvar"` e `"Cancelar"`, com estado de envio (`isPending`) e erro inline acessível (`role="alert"`).
  - **Desativar / Reativar:** em cada cartão de local, botão `"Editar"` e botão `"Desativar"` (se ativo) ou `"Reativar"` (se inativo). Sem contagem de turmas no botão `"Desativar"` (AGD.2). Sem botão `"Apagar"`.
- **Layout mobile (375 px):** alvos tocáveis com altura mínima `min-h-11` (44 px), botões com `flex-wrap`, zero rolagem horizontal (`scrollWidth <= innerWidth`).

## 6. Evidência por critério de aceite

| Critério | Evidência planejada |
|---|---|
| **1.** O dono cria o local `"Colégio X, unidade Tijuca"`, do tipo `colégio parceiro`, ligado ao `"Colégio X"`, e ele aparece na lista. | Teste de integração de rotas/serviço (`tests/blocos/agenda.locais.test.ts`: `POST /api/locais` -> `201` e `GET /api/locais` devolvendo o item com `organizacaoNome: 'Colégio X'`) + teste de componente (`src/web/locais.test.tsx`) + teste Playwright E2E (`e2e/locais.spec.ts`) criando o local pelo formulário no espaço `"Judô Exemplo"` (seed com `"Colégio X"`) e verificando sua exibição na lista a 375 px. |
| **2.** Desativar um local tira ele da lista de ativos sem apagar, e reativar traz de volta. | Teste de serviço/rotas (`PATCH /api/locais/:id` com `{ ativo: false }` some de `GET /api/locais`, continua existindo em `GET /api/locais?incluirInativos=true`, e `{ ativo: true }` o traz de volta) + teste Playwright E2E (`e2e/locais.spec.ts`) clicando em `"Desativar"`, confirmando ausência na lista de ativos, ativando `"Mostrar inativos"`, clicando em `"Reativar"` e confirmando retorno aos ativos. |
| **3.** O banco recusa um local ligado a uma organização de outro espaço. | Teste direto no Postgres/PGlite (`tests/blocos/agenda.locais.test.ts`): `INSERT` e `UPDATE` em `public.locais` com `espaco_id = espacoA` e `organizacao_id = organizacaoB` falham com SQLSTATE `23503` (FK composta `locais_espaco_organizacao_fk`), tanto via SQL direto quanto pela API (que devolve `404` sem gravar). |
| **4.** A equipe vê a lista de locais sem os botões de criar e editar. | Teste Playwright E2E (`e2e/locais.spec.ts`) autenticado como `"Professor Auxiliar"` (`equipe` no seed de `"Judô Exemplo"`) abrindo `/locais`, verificando a lista visível e ausência dos botões `"Novo local"`, `"Editar"`, `"Desativar"` e `"Reativar"` + teste de rotas/RLS provando que `equipe` recebe `403` em `POST`/`PATCH /api/locais` e `42501` no banco ao tentar `INSERT` (e 0 linhas em `UPDATE`), mesmo forjando `app.papel = 'dono'`. |

**Verificações estruturais adicionais (gates obrigatórios):**
- `pnpm checar:tabelas`: valida `public.locais` com `espaco_id`, RLS ativo, política e grants sem `DELETE` (atualização da contagem esperada em `tests/banco/checar-tabelas.test.ts`).
- `pnpm test:isolamento`: motor de isolamento dos 4 usuários passa incluindo `locais` em `tabelasTestadas` e `tabelasGravaveisTestadas`, e `tests/isolamento/papeis-sistema.test.ts` prova que `app_sistema` não tem nenhum acesso a `locais`.
- `src/servidor/autorizacao.test.ts`: cobertura 100% das rotas montadas no app, sem nenhuma exceção nova, mais teste de bloco `agenda` desligado devolvendo `404` em todas as rotas `/api/locais*`.
- `tests/blocos/agenda.locais.test.ts`: CHECKs do banco rejeitam `tipo` inválido e `nome` vazio/só espaços (`23514`); `DELETE` como `app_usuario` rejeitado com `42501`; `privado.papel_atual()` bloqueia `equipe` em `INSERT` (`42501`) e `UPDATE` (0 linhas alteradas), mesmo com `SET LOCAL app.papel = 'dono'`; `dono` de A não altera local de B mesmo sabendo o `id`; `rahz` cria e edita locais.
- `src/web/locais.test.tsx`: prova que com `demoBlocos: false` (produção) a `/locais` aparece no menu e funciona normalmente enquanto as rotas de demonstração continuam escondidas; os testes existentes da NUC.3 (`src/web/blocos.test.tsx`) passam sem nenhuma alteração.
- `pnpm build` e `pnpm tamanho`: comparação de tamanho do pacote inicial antes e depois (gzip), abaixo do teto de 200 KB gzip, com `/locais` em chunk separado.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:e2e`.

## 7. Riscos e mitigações

1. **Vazamento de código de servidor para o bundle web / estouro do teto de 200 KB gzip:**
   - *Risco:* importar `src/blocos/agenda/index.ts` em `src/web/blocos.tsx` poderia arrastar Drizzle/Hono para o chunk inicial.
   - *Mitigação:* declarar a rota de `agenda` em `REGISTRO_BLOCOS` usando apenas constantes/tipos puros de `src/lib/locais.ts`, carregar `src/web/locais.tsx` via `React.lazy`, e validar explicitamente com `pnpm build` e `pnpm tamanho`.
2. **Quebra do comportamento de `GuardaBloco` para rotas demo existentes:**
   - *Risco:* alterar `GuardaBloco` para aceitar rotas reais sem `demoBlocos === true` poderia relaxar acidentalmente a trava das rotas `/demo/chamada` e `/demo/fila`.
   - *Mitigação:* manter `demo={rota.demo}` explícito em `PaginaDemoFila`, preservando integralmente todos os casos de `src/web/blocos.test.tsx` (produção, sem ambiente, legado, offline) e adicionando casos específicos para `/locais` (funciona com `demoBlocos: false` quando `agenda` está ligado; dá 404 visual quando `agenda` está desligado).
3. **Falha no motor de isolamento por falta de amostra ou papel incompatível:**
   - *Risco:* `tests/isolamento/motor.ts` exige ao menos 1 linha por espaço (`espacoA` e `espacoB`) em cada tabela gravável e testa `INSERT`/`UPDATE` positivos como `donoA`.
   - *Mitigação:* semear `DEMO_IDS.localA` e `DEMO_IDS.localB` no `scripts/seed-demo.ts` (sem depender de `organizacao_id` cruzado) e garantir que a política de `INSERT`/`UPDATE` aceite `privado.papel_atual() IN ('dono', 'rahz')`.
4. **Custo de CPU e conexões no Worker (G0):**
   - *Risco:* consultas extras na autorização ou N+1 para exibir nomes das organizações na lista.
   - *Mitigação:* autorização usa apenas o contexto já carregado; `GET /api/locais` resolve `organizacaoNome` via `LEFT JOIN` na mesma query e mesma transação; `GET /api/locais/organizacoes` só é disparada quando o dono abre o formulário e fica em cache no React Query.
5. **Contaminação dos arquivos experimentais `scripts/g0-*`:**
   - *Risco:* adicionar arquivos não rastreados do workspace por engano ao commitar.
   - *Mitigação:* nunca executar `git add -A` ou `git add .`; adicionar todos os arquivos explicitamente pelo caminho e conferir `git status` antes de cada commit.
