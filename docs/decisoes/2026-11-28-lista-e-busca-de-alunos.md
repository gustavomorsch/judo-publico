# Decisão: Lista e busca de alunos (PES.5)

- **Data:** 2026-11-28
- **Card:** PES.5 (`t_ce828dc1`), bloco `pessoas` (com filtro de faixa fornecido pelo bloco `niveis` via contrato)
- **Status:** Aprovada
- **Superfície sensível:** migration (coluna `nome_busca`, gatilho e índice em `public.pessoas`), contrato entre blocos (`filtros.ts`) e controle de acesso por papel (`equipe`).

## Ajustes confirmados antes da implementação

1. **Busca por início de palavra:** a pessoa (ou responsável) casa quando o termo normalizado casa com o começo de qualquer palavra de `nome_busca` (`nome_busca LIKE termo || '%' OR nome_busca LIKE '% ' || termo || '%'`, com escape de `%`, `_` e `\`). O índice com `text_pattern_ops` é usado no casamento pelo começo do nome (`termo || '%'`), e não no casamento por palavras seguintes (`'% ' || termo || '%'`).
2. **Sentry e query string:** confirmado no sanitizador e coberto em `src/lib/sanitizar-sentry.test.ts` com `/clientes?busca=joao` (query string e breadcrumbs descartados, termo nunca presente no evento).
3. **Situação padrão e inativos:** abre em `todos`; `inativos` = sem vínculo aberto hoje no fuso do espaço (`ativos` + `inativos` = `todos`); `"Limpar filtros"` volta para `todos`.
4. **Seed de volume:** `scripts/seed/volume-pessoas.ts` fica fora de `SEEDS_BLOCOS`, em função própria com `conferirAmbienteSeed`, preservando os espaços A e B intactos; o PR registra que a versão de teste não contém a escola de volume e que o CA4 é provado pelo E2E em `Slow 4G`.

## 1. Objetivo e escopo

Permitir que a equipe e o dono encontrem qualquer aluno ou responsável em segundos na tela `/clientes` (exibida como `"Alunos"` pelo dicionário do pacote de artes marciais) e filtrem por turma, local, situação (`ativos`, `inativos`, `todos`), idade e faixa (nível atual do NIV.1), mantendo todos os filtros no endereço (search params) e entregando os 50 primeiros resultados de uma base de 500 alunos em até 2 segundos no perfil `Slow 4G` do Playwright.

**Fora do escopo:** segmentos salvos (PES.10); exportar a lista.

## 2. Normalização e índice de busca (`nome_busca` em `public.pessoas`)

### 2.1 Conferência de extensões no PGlite e na Neon

Executamos diretamente no PGlite do projeto (`@electric-sql/pglite` 0.5.17, PostgreSQL 18.7 WASM, configurado em `tests/banco/preparar.ts` com `new PGlite()`):

```sql
SELECT name, default_version
FROM pg_available_extensions
WHERE name IN ('unaccent', 'pg_trgm', 'citext');
-- Resultado: [] (nenhuma extensão contrib disponível no PGlite padrão dos testes)
```

Como `unaccent` e `pg_trgm` não existem no PGlite padrão dos testes, **não usaremos nenhuma extensão do Postgres**. A solução é 100% SQL padrão + TypeScript puro, funcionando de modo idêntico no PGlite e na Neon.

### 2.2 Estratégia escolhida: função pura no app + coluna `nome_busca` preenchida por gatilho SQL

1. **Função pura em TypeScript (`src/lib/pessoas-busca.ts`):**
   - `normalizarNomeBusca(texto: string): string`: aplica `normalize('NFD')`, remove marcas diacríticas (`[\u0300-\u036f]`), converte para minúsculas e colapsa espaços (`replace(/\s+/g, ' ').trim()`).
   - Usada para normalizar o termo digitado na busca antes de enviar ao `LIKE` (com escape de `\`, `%` e `_` via `ESCAPE '\'`).
2. **Coluna em `public.pessoas` (`src/blocos/pessoas/esquema.ts`):**
   - `nome_busca text NOT NULL DEFAULT ''` (aditiva, sem quebra de compatibilidade).
   - **Por que gatilho em vez de `GENERATED ALWAYS AS (...) STORED`:** o motor genérico de isolamento (`tests/isolamento/motor.ts`) testa `INSERT` clonando todas as colunas da tabela via `jsonb_populate_record`; colunas `GENERATED ALWAYS` recusam valores explícitos com erro `428C9`. Com coluna comum + gatilho `BEFORE INSERT OR UPDATE OF nome`, o motor de isolamento funciona intacto e qualquer inserção ou atualização (via serviço, seed ou SQL direto) sempre mantém `nome_busca` sincronizado.
3. **Função SQL imutável e gatilho (na migration):**
   - `privado.normalizar_nome_busca(p_texto text)` (`IMMUTABLE`, `STRICT`, `SET search_path = ''`, sem `SECURITY DEFINER`, com `GRANT EXECUTE` apenas para `app_usuario`):
     ```sql
     SELECT pg_catalog.btrim(
       pg_catalog.regexp_replace(
         pg_catalog.translate(
           pg_catalog.lower(p_texto),
           'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ',
           'aaaaaaeeeeiiiiooooouuuucnyy'
         ),
         '\s+',
         ' ',
         'g'
       )
     );
     ```
   - Gatilho `pessoas_preencher_nome_busca` (`BEFORE INSERT OR UPDATE OF nome ON public.pessoas`), que executa `NEW.nome_busca := privado.normalizar_nome_busca(NEW.nome)`.
   - **Backfill na migration:** `UPDATE public.pessoas SET nome_busca = privado.normalizar_nome_busca(nome);` garante que todas as pessoas já existentes recebam `nome_busca` preenchido imediatamente.
4. **Índice de busca:**
   - `CREATE INDEX pessoas_espaco_nome_busca_idx ON public.pessoas (espaco_id, nome_busca text_pattern_ops, id);`
   - Espelhado no Drizzle (`src/blocos/pessoas/esquema.ts`), mantendo zero drift em `tests/banco/esquema.test.ts` (que terá a conferência do novo índice e coluna junto aos índices anteriores).
   - A busca pelo responsável reutiliza os índices já existentes em `public.relacoes` (`relacoes_espaco_pessoa_relacionada_unique` e `relacoes_espaco_relacionada_idx`) e o novo índice em `public.pessoas`.

## 3. Contrato `filtros.ts` e filtro de faixa (sem ciclos entre blocos)

### 3.1 Direção de dependências (respeitando `tests/ciclos-blocos.test.ts`)

Hoje `niveis` já importa `pessoas` (`src/blocos/niveis/esquema.ts` importa `pessoas` de `../pessoas/index.ts`). Portanto, `src/blocos/pessoas/` **não pode** importar `src/blocos/niveis/`.

Seguindo o padrão já adotado em `src/encaixes/`, `src/ganchos/` e `src/implantacao/`:

1. **Contrato em `src/blocos/pessoas/filtros.ts`** (re-exportado por `src/blocos/pessoas/index.ts`):
   ```ts
   export interface ContextoFiltroSqlPessoas {
     espacoId: string
     aliasPessoa: string
     hojeLocalSql: SQL
     valor: string
   }

   export interface FiltroListaPessoas {
     id: string
     parametroUrl: string
     bloco: BlocoId
     termoRotulo?: TermoChave
     rotuloFixo?: string
     validarValor: (bruto: string) => string | null
     // Predicado SQL embutido diretamente no WHERE da consulta principal (zero N+1).
     condicaoSql: (ctx: ContextoFiltroSqlPessoas) => SQL
     // Projeção SQL opcional aplicada somente sobre a página já recortada (até 50 linhas).
     projecaoSql?: (ctx: { aliasPessoa: string }) => SQL
   }
   ```
2. **Filtro de faixa em `src/blocos/niveis/filtros.ts`** (re-exportado por `src/blocos/niveis/index.ts`):
   - Importa apenas `type FiltroListaPessoas` de `../pessoas/index.ts` (mesma direção de dependência já existente; zero ciclo e zero import de interior de outro bloco).
   - Exporta `FILTROS_LISTA_PESSOAS_NIVEIS: readonly FiltroListaPessoas[]` contendo o filtro `nivel` (`parametroUrl: 'nivel'`, `bloco: 'niveis'`, `termoRotulo: 'nivel'`, validação estrita de UUID).
   - **`condicaoSql` (regra exata do `nivelAtual` do NIV.1):**
     ```sql
     (
       select pr.nivel_id
       from public.progressoes pr
       where pr.espaco_id = p.espaco_id
         and pr.pessoa_id = p.id
       order by pr.concedida_em desc, pr.criado_em desc, pr.id desc
       limit 1
     ) = ${valor}::uuid
     ```
   - **`projecaoSql` (para exibir a faixa atual na linha do aluno sem consulta extra):**
     ```sql
     (
       select jsonb_build_object('id', n.id::text, 'nome', n.nome, 'cor', n.cor)
       from public.progressoes pr
       inner join public.niveis n
         on n.espaco_id = pr.espaco_id
        and n.id = pr.nivel_id
       where pr.espaco_id = pg.espaco_id
         and pr.pessoa_id = pg.id
       order by pr.concedida_em desc, pr.criado_em desc, pr.id desc
       limit 1
     )
     ```
3. **Composição sem ciclo (`src/servidor/app.ts`):**
   - `app.ts` importa `FILTROS_LISTA_PESSOAS_NIVEIS` exclusivamente de `../blocos/niveis/index.ts` e injeta `filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS` em `criarRotasPessoas(...)`.
   - Na execução de cada requisição, apenas filtros cujo `bloco` está em `espacoAtivo.blocosLigados` ficam ativos (se o bloco `niveis` estiver desligado, o filtro é ignorado e nenhuma tabela de `niveis` é tocada).

## 4. Consulta agregada da lista e contagem de consultas SQL

A listagem é executada em **1 única consulta SQL** dentro de uma transação somente leitura (`comTransacaoLeitura`) sob RLS do papel `app_usuario`:

- **CTE `base`:** resolve `hoje_local` no fuso horário do espaço (`(${agoraIso}::timestamptz at time zone e.fuso)::date`).
- **CTE `filtradas`:** seleciona as pessoas do espaço aplicando todos os filtros ativos numa única passagem:
  - **`busca`:** `p.nome_busca LIKE $padrao ESCAPE '\'` **OU** `EXISTS` em `public.relacoes` + `public.pessoas` (responsável com `resp.nome_busca LIKE $padrao ESCAPE '\'`). Sem duplicação quando mais de um responsável casa.
  - **`situacao`:**
    - `'ativos'`: existe vínculo aberto hoje no fuso do espaço (`v.inicio_em <= base.hoje_local AND (v.fim_em IS NULL OR v.fim_em > base.hoje_local)`).
    - `'inativos'`: não existe vínculo aberto hoje no fuso do espaço (ponto de confirmação #1 abaixo).
    - `'todos'` (padrão): não restringe por vínculo.
  - **`grupo` e `local`:** quando combinados com `situacao = 'ativos'`, exige que o vínculo que satisfaz `grupo_id` e/ou `local_id` esteja ativo hoje; quando `situacao = 'inativos'`, exige histórico naquele `grupo`/`local` sem vínculo ativo hoje; quando `situacao = 'todos'`, exige vínculo (ativo ou encerrado) naquele `grupo`/`local`.
  - **`idadeMin` e `idadeMax`:** `p.data_nascimento IS NOT NULL` e `extract(year from age(base.hoje_local, p.data_nascimento))::int` dentro do intervalo informado.
  - **Filtros de outros blocos ativos (ex.: `nivel`):** injetados diretamente no `WHERE` via `filtro.condicaoSql(...)`.
- **CTE `pagina`:** ordena deterministicamente por `nome_busca ASC, id ASC` e recorta `LIMIT 50 OFFSET (pagina - 1) * 50`.
- **`SELECT` final:** devolve na mesma consulta:
  1. `total` (`(SELECT count(*)::int FROM filtradas)`), funcionando inclusive quando `pagina` vier vazia; e
  2. `itens` (`jsonb_agg` sobre as, no máximo, 50 linhas de `pagina`), agregando:
     - dados seguros da pessoa (`id`, `nome`, `dataNascimento`, `idade`, `telefone`, `email`, `ativo`);
     - `vinculosAtivos` (lista com `id`, `grupoId`, `grupoNome`, `localId`, `localNome`);
     - `responsaveis` (lista com `id`, `nome`, `tipo`, `contatoPrincipal`, **sem** expor `financeiro` nem qualquer campo financeiro ou de saúde);
     - `extras` (mapa de projeções dos blocos ativos, ex.: `extras.nivel` com `{ id, nome, cor }`).

### Contagem planejada de consultas SQL por requisição

- **`GET /api/pessoas/lista`:** exatamente **1 consulta SQL** na transação de negócio (além do `SET LOCAL` da transação RLS e da resolução de sessão/contexto do middleware), independente de haver 10 ou 500 alunos ou quantos filtros estejam ligados.
- **Opções dos selects na tela `/clientes`:** carregadas em paralelo pelas rotas de leitura já existentes (`GET /api/grupos`, `GET /api/locais` e `GET /api/niveis`, todas com `papelMinimo: 'equipe'`) e cacheadas pelo TanStack Query; digitar na busca ou mudar filtros dispara apenas `GET /api/pessoas/lista`.

## 5. Rota, autorização, privacidade e Sentry

- **Rota nova:** `GET /api/pessoas/lista` (mantém `GET /api/pessoas` do FUN.6 100% compatível com os testes e chamadores atuais).
- **Classificação obrigatória em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`):**
  - `'GET /api/pessoas/lista': { bloco: 'pessoas', papelMinimo: 'equipe' }`
- **Autorização e privacidade:**
  - Não membro ou usuário sem sessão recebe `401` / `403`.
  - Membro de outro espaço (RLS) recebe `0` resultados do espaço alheio.
  - `equipe`, `dono` e `rahz` acessam a lista, mas **nenhum dado financeiro** (`financeiro`, cobranças, valores) **nem observação de saúde** é selecionado ou retornado.
  - Erros nunca logam o termo `busca`, nomes, e-mails ou telefones (apenas `rota`, `codigo`, `espacoId`, `usuarioId`).
- **Sentry (`src/lib/sanitizar-sentry.ts`):** incluir `'lista'` e `'clientes'` em `SEGMENTOS_ROTA_PERMITIDOS`.

## 6. Tela `/clientes` e filtros no endereço

- **Registro em `src/web/blocos.tsx`:** no bloco `pessoas`:
  ```ts
  { caminho: '/clientes', termoLabel: 'cliente', termoPlural: true, papelMinimo: 'equipe', tela: 'clientes' }
  ```
  - No pacote de artes marciais, o menu `"Funções do espaço"` e o cabeçalho exibem `"Alunos"`, e o botão `"Falar com a Rahz"` (NUC.8) recebe automaticamente o nome `"Alunos"` (ou o termo personalizado pelo dicionário no NUC.4).
- **Chunk lazy (`src/web/clientes.tsx`):** carregada via `React.lazy(() => import('./clientes'))` em `src/web/rotas.tsx`, preservando o bundle inicial abaixo do teto de 200 KB gzip.
- **Filtros no endereço (search params):**
  - `?busca=...&grupo=...&local=...&situacao=...&idadeMin=...&idadeMax=...&nivel=...&pagina=...`
  - Validados no roteador (`validateSearch` em `src/web/rotas.tsx`); toda troca de filtro atualiza a URL (`replace: true`) e reinicia `pagina` para `1`; recarregar a página reproduz exatamente a mesma consulta e tela (CA3).
  - Busca com debounce curto (250 ms) e botão para limpar.
- **Os 4 estados obrigatórios e responsividade (375 px + fonte 200%):**
  1. **Carregando:** skeleton acessível (`aria-busy="true"`).
  2. **Erro / sem rede:** alerta (`role="alert"`) com botão `"Tentar de novo"` (`min-h-11`); nunca aparece como lista vazia.
  3. **Vazio:**
     - Com filtros ativos: **`"Nenhum <cliente> encontrado com esses filtros"`** (com concordância de gênero via `flexaoGenero`, ex.: `"Nenhum aluno encontrado com esses filtros"`) + botão **`"Limpar filtros"`** (`min-h-11`).
     - Sem filtros ativos: `"Nenhum <cliente> cadastrado ainda."`.
  4. **Sucesso:** contagem no topo (`role="status"`), lista de até 50 cartões compactos por página com nome, situação, idade, turma/local, faixa atual e responsável(is), além de paginação (`Anterior` / `Próxima`, `min-h-11`) e zero rolagem horizontal em `375 px` com fonte em `200%`.

## 7. Seed de volume (`scripts/seed/volume-pessoas.ts`)

- Arquivo próprio `scripts/seed/volume-pessoas.ts`, exportando `DEMO_VOLUME_IDS` e `semearVolumePessoas(db, opcoes)` (com trava `conferirAmbienteSeed`, recusando produção e ausência de `AMBIENTE=teste`).
- Cria um espaço de volume dedicado (`"Judô Volume 500"`, com dono próprio, 2 locais, 4 turmas, escala de faixas e **500 alunos fictícios determinísticos**, incluindo `"João Pedro"` e criança cujo responsável é `"João Carlos"`), inseridos em lotes com `ON CONFLICT DO NOTHING` (idempotente).
- **Não altera `espacoA`, `espacoB` nem `SEEDS_BLOCOS`**, preservando 100% intactos `tests/banco/seed-demo.test.ts`, `tests/isolamento/`, `src/servidor/app.test.ts` e `e2e/espacos.spec.ts` (ponto de confirmação #2 abaixo).

## 8. Migration e rebase antes do PR

- A migration (nova coluna `nome_busca`, índice `pessoas_espaco_nome_busca_idx`, função `privado.normalizar_nome_busca`, gatilho `pessoas_preencher_nome_busca` e backfill `UPDATE public.pessoas`) será gerada **por último**, após toda a implementação pronta.
- Antes de abrir o PR, rodaremos `git fetch origin && git rebase origin/main`. Caso a `main` tenha recebido novas migrations (como as do PR #40), removeremos nossa migration e snapshot provisórios e geraremos novamente com o próximo número livre, atualizando o snapshot de referência em `tests/banco/esquema.test.ts` (sem nunca editar migration já presente na `main`).

## 9. Plano de testes e matriz critério -> evidência

### Testes unitários (`src/lib/pessoas-busca.test.ts`)
- `normalizarNomeBusca`: acentos (`João`, `Ágatha`, `Conceição`, `Ñunes`), maiúsculas, espaços múltiplos nas pontas e no meio, e escape de `%`, `_`, `\`.
- Parsing e serialização dos search params da lista (valores válidos, inválidos descartados, omissão de padrões).

### Testes de banco e integração (`src/blocos/pessoas/lista.test.ts`)
- **CA1:** buscar `"joao"` retorna `"João Pedro"` e a criança cujo responsável se chama `"João Carlos"`, sem duplicar e sem diferença de acento/maiúscula; backfill preenche `nome_busca` para linhas existentes e gatilho atualiza `nome_busca` em `INSERT` e `UPDATE` de `nome`.
- **CA2:** filtrar por turma `"Infantil 6 a 9"` e situação `"ativos"` retorna apenas alunos com matrícula aberta hoje nessa turma (no fuso do espaço), excluindo encerrados e futuros, com `total` exato.
- **Todos os filtros combinados:** `local`, `situacao` (`ativos`, `inativos`, `todos`), `idadeMin` / `idadeMax` (na data local do espaço), `nivel` (faixa atual = progressão mais recente, não progressão antiga superada!).
- **Bloco `niveis` desligado:** lista continua funcionando sem erro, ignora o parâmetro `nivel` e não consulta `niveis`.
- **Contagem de SQL:** teste instrumentado comprovando exatamente **1 consulta SQL** para `GET /api/pessoas/lista` (com e sem filtros, inclusive com 500 alunos da seed de volume).
- **Paginação:** com 500 alunos da seed de volume (`semearVolumePessoas`), página 1 retorna 50 itens e `total: 500`, página 2 retorna os próximos 50 sem sobreposição, e rodar `semearVolumePessoas` 2 vezes não duplica registros.
- **Autorização e privacidade:** não membro recebe `403`, sem sessão recebe `401`, equipe acessa e a resposta não contém nenhum campo financeiro (`financeiro`, valores) nem observação de saúde; logs de erro não imprimem o termo de busca.
- **Sentry:** `normalizarCaminhoRota('/clientes')` e `normalizarCaminhoRota('/api/pessoas/lista')`.

### Testes de isolamento (`tests/isolamento/` e `src/blocos/pessoas/lista.test.ts`)
- Motor genérico de isolamento (`pnpm test:isolamento`) continua 100% verde com a nova coluna e gatilho em `public.pessoas`.
- Busca em `espacoA` nunca encontra pessoa nem responsável de `espacoB`; filtro por `grupo`, `local` ou `nivel` de `espacoB` em `espacoA` devolve `0` resultados.

### Testes de componente (`src/web/clientes.test.tsx`)
- Menu `"Funções do espaço"` mostra `"Alunos"` (e acompanha troca no dicionário para `"Estudantes"`).
- Os 4 estados: carregando, erro (com `"Tentar de novo"`, nunca lista vazia), vazio com filtros (`"Nenhum aluno encontrado com esses filtros"` + clique em `"Limpar filtros"` restaurando a lista) e sucesso com contagem, turma/local, faixa e responsável.
- Sincronização de filtros com os search params da URL.

### Testes E2E (`e2e/clientes.spec.ts` em `375 x 812` + fonte `200%` + `Slow 4G`)
- **CA1:** buscar `"joao"` exibe `"João Pedro"` e a criança cujo responsável é `"João Carlos"`.
- **CA2:** filtrar por turma `"Infantil 6 a 9"` e situação `"Ativos"` exibe apenas os alunos com matrícula aberta nessa turma e a contagem no topo.
- **CA3:** `page.reload()` preserva a URL com filtros e exibe exatamente o mesmo resultado.
- **CA4 (`Slow 4G` com 500 alunos):** no espaço de volume semeado com 500 alunos, ativa emulação de rede `Slow 4G` via CDP (`Network.emulateNetworkConditions`: latência 400 ms, download 50 KB/s, upload 20 KB/s), abre `/clientes`, mede o tempo até renderizar os 50 primeiros alunos e a contagem `500`, e comprova tempo **<= 2000 ms** (além de paginação para a página 2).
- **CA5:** busca sem resultado exibe `"Nenhum aluno encontrado com esses filtros"` e clicar em `"Limpar filtros"` limpa os filtros e volta a mostrar os alunos.
- **Responsividade e acessibilidade:** 0 rolagem horizontal em `375 px` normal e com fonte em `200%`.

### Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
| --- | --- |
| 1. Buscar `"joao"` mostra `"João Pedro"` e a criança cujo responsável se chama `"João Carlos"` | `src/lib/pessoas-busca.test.ts`, `src/blocos/pessoas/lista.test.ts` e `e2e/clientes.spec.ts` |
| 2. Filtrar por turma `"Infantil 6 a 9"` e situação `"Ativos"` mostra só os alunos com matrícula aberta nessa turma, com a contagem no topo | `src/blocos/pessoas/lista.test.ts`, `src/web/clientes.test.tsx` e `e2e/clientes.spec.ts` |
| 3. Recarregar a página mostra o mesmo resultado, porque os filtros ficam no endereço | `src/web/clientes.test.tsx` e `e2e/clientes.spec.ts` (`page.reload()`) |
| 4. Com 500 alunos, a lista mostra os 50 primeiros em até 2 segundos no perfil `"Slow 4G"` do Playwright | `scripts/seed/volume-pessoas.ts`, `src/blocos/pessoas/lista.test.ts` (1 consulta SQL) e `e2e/clientes.spec.ts` (CDP `Slow 4G`, medição `<= 2000 ms`) |
| 5. Sem resultado, a tela mostra `"Nenhum aluno encontrado com esses filtros"` e o botão `"Limpar filtros"` (termos do dicionário) | `src/web/clientes.test.tsx` (incluindo troca de termo no dicionário) e `e2e/clientes.spec.ts` |

## 10. Riscos e mitigações

- **Ciclo entre blocos (`pessoas` <-> `niveis`):** mitigado definindo `FiltroListaPessoas` em `src/blocos/pessoas/filtros.ts`, implementando `FILTROS_LISTA_PESSOAS_NIVEIS` em `src/blocos/niveis/filtros.ts` (importando só `../pessoas/index.ts`) e injetando em `src/servidor/app.ts`. Validado por `tests/ciclos-blocos.test.ts` e `pnpm lint`.
- **Orçamento do bundle inicial (teto 200 KB gzip, hoje em 197,4 KB):** mitigado carregando `src/web/clientes.tsx` via `React.lazy`, levando ao bundle inicial apenas a linha de registro da rota em `blocos.tsx` e `rotas.tsx`.
- **Latência em `Slow 4G` (CA4, limite de 2 s):** mitigado com 1 única consulta SQL agregada (payload enxuto de 50 itens ~3 KB gzip), chunk lazy leve de `clientes.tsx` (sem bibliotecas extras) e consultas dos dropdowns de filtro em paralelo sem bloquear o render da lista.
- **Colisão de número de migration com PR #40 (PRE.1):** mitigado gerando a migration por último e rodando `git fetch origin && git rebase origin/main` antes do PR, regenerando se a `main` tiver novas migrations.
- **Quebra do motor de isolamento (`tests/isolamento/motor.ts`):** mitigado usando coluna normal `text NOT NULL DEFAULT ''` + gatilho `BEFORE INSERT OR UPDATE OF nome` em vez de coluna `GENERATED ALWAYS`.
- **Quebra de testes de seed existentes:** mitigado isolando os 500 alunos em `scripts/seed/volume-pessoas.ts` com espaço dedicado fora de `SEEDS_BLOCOS`.
