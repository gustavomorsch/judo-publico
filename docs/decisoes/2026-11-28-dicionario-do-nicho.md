# Decisão: dicionário do nicho (NUC.4)

- **Data:** 2026-11-28
- **Card:** `t_3ed37e2b` (NUC.4, bloco `nucleo`)
- **Status:** Aprovado com ajustes (em implementação)
- **Relacionadas:** NUC.2 (`privado.papel_atual()` e `src/servidor/autorizacao.ts`), NUC.3 (`docs/decisoes/2026-11-26-pacotes-e-blocos.md`), AGD.1 (`docs/decisoes/2026-11-27-locais-de-aula.md`), NUC.10 (`docs/decisoes/2026-11-27-links-pessoais.md`)

## 1. Contexto e objetivo

O sistema precisa falar a língua da escola ("aluno", "turma", "faixa", "chamada", "professor", "matrícula") sem fixar vocabulário de um nicho no código dos blocos reutilizáveis (`src/blocos/` e `src/encaixes/`).

O pacote do nicho define a tradução padrão dos 18 termos genéricos (com singular, plural e gênero gramatical para concordância com artigos), e cada escola pode sobrescrever individualmente qualquer termo em **Configurações > Nomes** (coluna `espacos.dicionario`, restrita a `dono` e `rahz`). O dicionário do espaço chega na mesma consulta de contexto do pedido, sem consulta nem conexão adicional ao banco (orçamento de CPU do G0).

**Fora do escopo deste card:**
- Modelos de mensagem (COM.1).
- Suporte a outros idiomas.
- Tela de lista/cadastro de pessoas (PES.x).

## 2. Tipos do pacote e os 18 termos genéricos

### 2.1 Contrato tipado em `src/pacotes/tipos.ts`

`Pacote.dicionario` deixa de ser `Readonly<Record<string, string>>` e passa a exigir exatamente as 18 chaves canônicas, cada uma com `singular`, `plural` e `genero` (`'m' | 'f'`):

```ts
export const TERMOS_CHAVE = [
  'espaco',
  'cliente',
  'contato_relacionado',
  'organizacao',
  'vinculo',
  'grupo',
  'compromisso',
  'local',
  'presenca',
  'nivel',
  'avaliacao_progressao',
  'evento',
  'documento',
  'oferta',
  'oportunidade',
  'experiencia',
  'pessoa_equipe',
  'renovacao',
] as const

export type TermoChave = (typeof TERMOS_CHAVE)[number]
export type GeneroTermo = 'm' | 'f'

export interface DefinicaoTermo {
  readonly singular: string
  readonly plural: string
  readonly genero: GeneroTermo
}

export type DicionarioPacote = Readonly<Record<TermoChave, DefinicaoTermo>>
export type TrocasDicionarioEspaco = Partial<Record<TermoChave, DefinicaoTermo>>
```

- Um pacote que omitir qualquer uma das 18 chaves, declarar uma chave desconhecida ou informar um gênero fora de `'m' | 'f'` não compila (verificado com `@ts-expect-error` em `src/pacotes/pacotes.test.ts`).

### 2.2 Tradução das 18 chaves no pacote `artes-marciais` (`src/pacotes/artes-marciais/index.ts`)

| Chave genérica | Singular | Plural | Gênero | Exemplo com artigo |
|---|---|---|---|---|
| `espaco` | escola | escolas | `f` | a escola / as escolas |
| `cliente` | aluno | alunos | `m` | o aluno / os alunos |
| `contato_relacionado` | responsável | responsáveis | `m` | o responsável / os responsáveis |
| `organizacao` | colégio parceiro | colégios parceiros | `m` | o colégio parceiro / os colégios parceiros |
| `vinculo` | matrícula | matrículas | `f` | a matrícula / as matrículas |
| `grupo` | turma | turmas | `f` | a turma / as turmas |
| `compromisso` | aula | aulas | `f` | a aula / as aulas |
| `local` | local de aula | locais de aula | `m` | o local de aula / os locais de aula |
| `presenca` | chamada | chamadas | `f` | a chamada / as chamadas |
| `nivel` | faixa | faixas | `f` | a faixa / as faixas |
| `avaliacao_progressao` | exame de faixa | exames de faixa | `m` | o exame de faixa / os exames de faixa |
| `evento` | evento | eventos | `m` | o evento / os eventos |
| `documento` | documento | documentos | `m` | o documento / os documentos |
| `oferta` | plano | planos | `m` | o plano / os planos |
| `oportunidade` | interessado | interessados | `m` | o interessado / os interessados |
| `experiencia` | aula experimental | aulas experimentais | `f` | a aula experimental / as aulas experimentais |
| `pessoa_equipe` | professor | professores | `m` | o professor / os professores |
| `renovacao` | rematrícula | rematrículas | `f` | a rematrícula / as rematrículas |

### 2.3 API de tradução (`src/lib/dicionario.ts`, `src/blocos/nucleo/dicionario.ts` e `src/web/use-termos.ts`)

- Para manter o bundle web livre de dependências de servidor (Drizzle/Hono), as funções puras de resolução e tradução ficam em `src/lib/dicionario.ts` e são reexportadas por `src/blocos/nucleo/dicionario.ts` e `src/blocos/nucleo/index.ts` (mesmo padrão de `src/lib/papeis.ts`, `src/lib/locais.ts` e `src/lib/links.ts`).
- `resolverDicionario(pacoteId?: string, trocas?: TrocasDicionarioEspaco | null): DicionarioPacote`: resolve o dicionário do pacote do espaço (com fallback seguro para `PACOTE_ARTES_MARCIAIS` em contextos antigos/legados) e aplica somente as trocas válidas de `espacos.dicionario`.
- `criarTradutor(dicionario)` devolve `t(chave, opcoes?)`:
  - `opcoes?: { plural?: boolean; maiuscula?: boolean; artigo?: boolean }`.
  - Exemplos: `t('cliente')` -> `'aluno'`, `t('cliente', { plural: true })` -> `'alunos'`, `t('cliente', { plural: true, maiuscula: true })` -> `'Alunos'`, `t('grupo', { artigo: true })` -> `'a turma'`, `t('cliente', { plural: true, artigo: true, maiuscula: true })` -> `'Os alunos'`.
- No servidor: `criarTradutorEspaco(espaco)` (ou `t(chave, opcoes)` ligado ao `dicionario` do contexto já carregado) para compor mensagens com o vocabulário do espaço.
- Nas telas: hook `useTermos(espaco)` em `src/web/use-termos.ts`, devolvendo `{ t, dicionario, dicionarioPacote, personalizado }` com fallback transparente caso `espaco.dicionario` esteja ausente (por exemplo, contexto offline antigo no IndexedDB).

## 3. Modelo de dados e CHECK no banco

### 3.1 Coluna `public.espacos.dicionario`

- Nova coluna aditiva em `public.espacos`: `dicionario jsonb NOT NULL DEFAULT '{}'::jsonb`.
- Guarda **apenas** as trocas personalizadas pelo espaço; termos não trocados continuam vindo do pacote.

### 3.2 Validação por CHECK (`espacos_dicionario_valido`)

No Postgres, cláusulas `CHECK` não aceitam subqueries diretas sobre `jsonb_each`. Para garantir validação estrita no banco (tanto em `INSERT` quanto em `UPDATE` administrativo ou via função), criamos uma função pura `IMMUTABLE` usada no `CHECK`:

```sql
CREATE FUNCTION privado.dicionario_espaco_valido(p_dicionario jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_chave text;
  v_valor jsonb;
  v_singular text;
  v_plural text;
  v_genero text;
  v_qtd_chaves integer;
BEGIN
  IF pg_catalog.jsonb_typeof(p_dicionario) <> 'object' THEN
    RETURN false;
  END IF;

  FOR v_chave, v_valor IN SELECT * FROM pg_catalog.jsonb_each(p_dicionario) LOOP
    IF v_chave NOT IN (
      'espaco', 'cliente', 'contato_relacionado', 'organizacao', 'vinculo', 'grupo',
      'compromisso', 'local', 'presenca', 'nivel', 'avaliacao_progressao', 'evento',
      'documento', 'oferta', 'oportunidade', 'experiencia', 'pessoa_equipe', 'renovacao'
    ) THEN
      RETURN false;
    END IF;

    IF pg_catalog.jsonb_typeof(v_valor) <> 'object' THEN
      RETURN false;
    END IF;

    SELECT pg_catalog.count(*) INTO v_qtd_chaves FROM pg_catalog.jsonb_object_keys(v_valor);
    IF v_qtd_chaves <> 3
      OR NOT (v_valor ? 'singular' AND v_valor ? 'plural' AND v_valor ? 'genero')
      OR pg_catalog.jsonb_typeof(v_valor -> 'singular') <> 'string'
      OR pg_catalog.jsonb_typeof(v_valor -> 'plural') <> 'string'
      OR pg_catalog.jsonb_typeof(v_valor -> 'genero') <> 'string' THEN
      RETURN false;
    END IF;

    v_singular := v_valor ->> 'singular';
    v_plural := v_valor ->> 'plural';
    v_genero := v_valor ->> 'genero';

    IF pg_catalog.char_length(v_singular) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(v_singular) <> v_singular
      OR pg_catalog.char_length(v_plural) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(v_plural) <> v_plural
      OR v_genero NOT IN ('m', 'f') THEN
      RETURN false;
    END IF;
  END LOOP;

  RETURN true;
END;
$$;
```

### 3.3 Sequência de migrations (somente aditivas)

1. `drizzle/0026_funcao_validar_dicionario.sql` (customizada): cria `privado.dicionario_espaco_valido(jsonb)` antes do `ALTER TABLE`.
2. `drizzle/0027_espacos_dicionario.sql` (gerada pelo Drizzle Kit): adiciona `espacos.dicionario` (`jsonb not null default '{}'`) e o `CONSTRAINT espacos_dicionario_valido CHECK (privado.dicionario_espaco_valido("espacos"."dicionario"))`.
3. `drizzle/0028_funcoes_dicionario.sql` (customizada): cria `privado.alterar_dicionario(...)` e `privado.meus_espacos_com_contexto()`, com `REVOKE`/`GRANT` mínimos.

## 4. Função de troca (`privado.alterar_dicionario`) e grants

Seguindo exatamente o padrão de `privado.alterar_bloco` (`drizzle/0021_funcoes_pacotes_e_blocos.sql`):

- `app_usuario` **continua sem `UPDATE` direto em `public.espacos`**.
- Assinatura:
  ```sql
  CREATE FUNCTION privado.alterar_dicionario(
    p_chave text,
    p_singular text DEFAULT NULL,
    p_plural text DEFAULT NULL,
    p_genero text DEFAULT NULL
  )
  RETURNS jsonb
  ```
- **Propriedades de segurança:**
  - `SECURITY DEFINER`, `SET search_path = ''`, nomes totalmente qualificados.
  - Lê `v_usuario` de `app.usuario_id` e `v_espaco` de `app.espaco_id` (espaço vem exclusivamente da transação).
  - Verifica `privado.papel_atual() IN ('dono', 'rahz')` e reconfere no `WHERE` do `UPDATE` `EXISTS (SELECT 1 FROM public.membros m WHERE m.espaco_id = e.id AND m.usuario_id = v_usuario AND m.papel IN ('dono', 'rahz'))`. Qualquer `equipe`, sem sessão ou dono de outro espaço recebe `42501`.
  - Valida `p_chave` nas 18 chaves; quando os 3 campos são `NULL`, remove a chave atomicamente (`e.dicionario - p_chave`) para voltar ao padrão do pacote; quando informados, valida 1..40 caracteres sem espaços nas pontas e `p_genero IN ('m', 'f')` e aplica `pg_catalog.jsonb_set(e.dicionario, ARRAY[p_chave], pg_catalog.jsonb_build_object('singular', p_singular, 'plural', p_plural, 'genero', p_genero), true)` em um **único `UPDATE` atômico** (não sobrescreve alterações concorrentes de outros termos).
- **Grants:**
  - `REVOKE ALL ON FUNCTION privado.alterar_dicionario(text, text, text, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
  - `GRANT EXECUTE ON FUNCTION privado.alterar_dicionario(text, text, text, text) TO app_usuario;`

## 5. Nova função de leitura de contexto (`privado.meus_espacos_com_contexto`)

- `privado.meus_espacos()` e `privado.meus_espacos_com_pacote()` permanecem **100% intactas** para compatibilidade retroativa.
- Nova função `privado.meus_espacos_com_contexto()` (`STABLE`, `SECURITY DEFINER`, `SET search_path = ''`):
  - Devolve `(id uuid, nome text, papel text, pacote_id text, pacote_versao text, blocos_ligados text[], dicionario jsonb)` em uma **única consulta** `JOIN public.espacos`.
  - `REVOKE ALL` de todos e `GRANT EXECUTE TO app_usuario`.
- `src/blocos/nucleo/contexto.ts`:
  - `EspacoDoUsuario` recebe `dicionario?: TrocasDicionarioEspaco`.
  - `obterContexto` e `selecionarEspacoAtivo` passam a chamar `listarMeusEspacosComContextoNoBanco` (continua sendo **uma única consulta** por pedido, zero conexões extras).
- `GET /api/espacos/ativo` em `src/servidor/app.ts` devolve `dicionario: c.get('espacoAtivo').dicionario ?? {}` dentro de `espaco`.
- **Uso sem rede (`src/web/fila/banco.ts`):**
  - `EspacoAtivoLocal` e `salvarEspacoAtivoLocal` persistem `dicionario` no contexto local do IndexedDB.
  - Se o navegador tiver um contexto local antigo sem `dicionario`, `useTermos(espaco)` usa os termos padrão do pacote sem erro.

## 6. Rota de API e autorização

- **Rota nova:** `PATCH /api/nucleo/dicionario/:chave`
  - Declarada em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`):
    `'PATCH /api/nucleo/dicionario/:chave': { bloco: 'nucleo', papelMinimo: 'dono' }`
  - Montada em `src/blocos/nucleo/rotas.ts` com `exigirPapel('dono')` (defesa em profundidade).
  - Aceita:
    - `{ singular: string, plural: string, genero: 'm' | 'f' }` (validado por Zod: 1..40 chars após conferência sem espaços nas pontas, gênero `'m' | 'f'`).
    - `{ restaurar: true }` (remove a troca do espaço, voltando ao padrão do pacote).
  - Chama `privado.alterar_dicionario(...)` dentro de `executarTransacao` e devolve `200` com `{ dicionario }`.
  - Devolve `403` para `equipe` (no middleware de autorização e no banco), `400` para entrada inválida, `401` sem sessão.
- `src/lib/sanitizar-sentry.ts`: acrescenta `'dicionario'`, `'configuracoes'`, `'nomes'` e `'presenca'` em `SEGMENTOS_ROTA_PERMITIDOS`.

## 7. Regra do ESLint (`checar:termos`) e auditoria do código atual

### 7.1 Implementação da regra

- Novo arquivo `scripts/checar-termos.mjs` (mesmo padrão de `scripts/fronteira-blocos.mjs`), registrado em `eslint.config.mjs` como `termos/sem-vocabulario-de-nicho: 'error'` para `files: ['src/blocos/**/*.{ts,tsx,js,mjs}', 'src/encaixes/**/*.{ts,tsx,js,mjs}']` com `ignores: ['**/*.test.ts', '**/*.test.tsx']`.
- Novo script em `package.json`: `"checar:termos": "eslint src/blocos src/encaixes --max-warnings 0"`, de modo que tanto `pnpm lint` (já rodado no CI) quanto `pnpm checar:termos` bloqueiam qualquer violação.
- **Critério de detecção:**
  - Palavras proibidas (singular e plural, sem diferenciar maiúsculas nem acentos): `aluno(s)`, `turma(s)`, `faixa(s)`, `matricula(s)`, `professor(es)`, `chamada(s)`.
  - Comparação por palavra inteira, separando `camelCase`/`PascalCase` e delimitadores (`_`, `-`, `/`, espaços) antes da normalização NFD.
  - Verifica **identificadores** (`Identifier`, `JSXIdentifier`), **strings e templates** (`Literal`, `TemplateElement`, `JSXText`) e **caminho relativo do arquivo** (em `src/blocos/` e `src/encaixes/`).
  - Arquivos em `src/pacotes/` e testes `*.test.ts` / `*.test.tsx` ficam fora da regra.

### 7.2 O que a regra encontra hoje na base

Auditoria completa executada sobre todos os arquivos não-teste de `src/blocos/` e `src/encaixes/`:

| Arquivo | Linha | Ocorrências detectadas | Correção planejada |
|---|---|---|---|
| `src/blocos/presenca/index.ts` | 5 | `caminho: '/demo/chamada'` e `label: 'Chamada'` | Trocar `caminho` para `'/demo/presenca'` e substituir `label` literal por `termoLabel: 'presenca'`. Em `NavegacaoBlocos` (`src/web/blocos.tsx`), resolver `termoLabel` via `useTermos(espaco)` (`t('presenca', { maiuscula: true })`), exibindo `"Chamada"` no pacote `artes-marciais`. |

Nenhuma outra ocorrência existe em `src/blocos/` nem `src/encaixes/` fora dos testes. Os testes que navegavam diretamente para `/demo/chamada` (`src/web/blocos.test.tsx`, `src/web/locais.test.tsx`, `src/web/rotas.test.tsx` e `e2e/fila.spec.ts`) terão apenas o caminho atualizado para `/demo/presenca`, mantendo intactas todas as verificações e o texto visível `"Chamada"`.

## 8. Tela do Critério 1 e Tela Configurações > Nomes

### 8.1 Critérios 1 e 2 fora da `TelaHoje` (sem adiantar PES.x nem alterar `/hoje`)

- A `TelaHoje` (`/hoje`) permanece intacta (a NUC.6 a reconstrói em seguida).
- Os Critérios 1 e 2 são provados em duas superfícies reais e integradas:
  1. **Tela Configurações > Nomes (`/configuracoes/nomes`):** exibe, para cada termo, como ele aparece nas telas usando o próprio `t()` (por exemplo `"Alunos"` vindo de `t('cliente', { plural: true, maiuscula: true })` e exemplo com artigo via `t(..., { artigo: true })`), e após trocar `"aluno"` por `"estudante"` e recarregar a página exibe `"Estudantes"`.
  2. **Rótulos dos blocos (menu e controle de blocos `/nucleo/blocos`):** passam a vir do dicionário via `obterRotuloBloco(bloco, t)` onde houver termo correspondente (`pessoas` -> `t('cliente', { plural: true, maiuscula: true })`, `presenca` -> `t('presenca', { maiuscula: true })`, `niveis` -> `t('nivel', { plural: true, maiuscula: true })`, `documentos` -> `t('documento', { plural: true, maiuscula: true })`, `equipe` -> `t('pessoa_equipe', { plural: true, maiuscula: true })`). Assim, em `/nucleo/blocos`, `pessoas` exibe `"Alunos"` e passa a exibir `"Estudantes"` após a troca e recarga.

### 8.2 Tela Configurações > Nomes (`/configuracoes/nomes`)

- Registrada em `REGISTRO_BLOCOS.nucleo` como `{ caminho: '/configuracoes/nomes', label: 'Configurações > Nomes', papelMinimo: 'dono', tela: 'configuracoes-nomes' }` (visível para `dono` e `rahz`, oculta para `equipe`).
- Carregada sob demanda em `src/web/configuracoes-nomes.tsx` via `React.lazy(() => import('./configuracoes-nomes'))`, mantendo o pacote inicial abaixo do teto de 200 KB gzip.
- Protegida por `RotaAutenticada` -> `ConteudoComEspaco papelMinimo="dono"` (para `equipe`, exibe `"Você não tem acesso a esta tela"` sem disparar chamada à API).
- **Estados e interação (responsiva a 375 px sem rolagem horizontal, alvos `min-h-11`):**
  - **Carregando:** skeleton no `Suspense` e estado `"Salvando..."` no botão durante a mutação.
  - **Sucesso:** lista os 18 termos com rótulo do conceito, termo atual (`singular` / `plural`), exemplo com artigo (`"o aluno / os alunos"`), indicação `"Personalizado"` quando trocado, ação `"Editar"` (abre campos `Singular`, `Plural`, `Gênero` e prévia ao vivo) e botão `"Voltar ao padrão do pacote"` nos termos personalizados.
  - **Erro:** bloco acessível (`role="alert"`) com mensagem clara em português e botão `"Tentar de novo"` (repete a última alteração).
  - Ao salvar ou restaurar, atualiza imediatamente o cache React Query de `['espaco-ativo']`, o estado de `espacoAtivo` no contexto e o contexto local offline (`salvarEspacoAtivoLocal`).

## 9. Evidência por critério de aceite

| Critério | Evidência planejada |
|---|---|
| **1.** Na escola de demonstração, a tela mostra `"Alunos"` onde o código pede `t('cliente', { plural: true })`. | Teste unitário do tradutor (`src/blocos/nucleo/dicionario.test.ts`), teste de componente (`src/web/dicionario.test.tsx`) e Playwright E2E (`e2e/dicionario.spec.ts` a 375 px) abrindo `/hoje` em `"Judô Exemplo"` e confirmando `"Alunos"` vindo de `t('cliente', { plural: true })`, além do link `"Chamada"` vindo de `t('presenca')`. |
| **2.** O dono troca `"aluno"` por `"estudante"` em Configurações > Nomes, e a lista mostra `"Estudantes"` depois de recarregar. | Teste de serviço/rota (`src/blocos/nucleo/dicionario.test.ts`: `PATCH /api/nucleo/dicionario/cliente` persiste em `espacos.dicionario` e `GET /api/espacos/ativo` devolve a troca) + Playwright E2E (`e2e/dicionario.spec.ts` a 375 px): dono abre `/configuracoes/nomes`, troca `cliente` para `estudante`/`estudantes`, volta a `/hoje`, recarrega a página (`page.reload()`), confirma `"Estudantes"`, e depois usa `"Voltar ao padrão do pacote"` confirmando retorno a `"Alunos"`. |
| **3.** A rota de Configurações > Nomes devolve `403` para a equipe. | Teste HTTP (`src/blocos/nucleo/dicionario.test.ts`: `PATCH /api/nucleo/dicionario/cliente` com sessão de `equipe` devolve `403` e não altera `espacos.dicionario`) + teste direto no banco (`privado.alterar_dicionario` como `equipe` lança `42501`, mesmo forjando `app.papel = 'dono'`, e dono de A não altera B) + E2E (`equipe` não vê o link no menu e recebe tela de acesso negado em `/configuracoes/nomes`). |
| **4.** O `pnpm checar:termos` recusa a palavra `"turma"` escrita direto num arquivo de `src/blocos/`. | Teste automatizado da regra ESLint (`scripts/checar-termos.test.ts` ou `tests/lint/checar-termos.test.ts`) rodando `Linter` / `ESLint` sobre arquivos simulados em `src/blocos/` e `src/encaixes/` provando recusa para `"turma"`, `"Turmas"`, `"matrícula"`, `"aluno"`, `"faixa"`, `"professor"`, `"chamada"`, identificadores e nomes de arquivo, aceitação em `src/pacotes/` e em `*.test.ts(x)`, além da execução real de `pnpm checar:termos` e `pnpm lint`. |

**Verificações estruturais adicionais:**
- `src/pacotes/pacotes.test.ts`: testes `@ts-expect-error` provando que pacote sem algum dos 18 termos ou com chave desconhecida não compila.
- `tests/banco/esquema.test.ts`, `pnpm checar:tabelas`, `pnpm test:isolamento`: `espacos` mantém `UPDATE` bloqueado para `app_usuario` (`42501`), CHECK `espacos_dicionario_valido` recusa chave desconhecida, texto vazio, espaços sobrando, > 40 caracteres e gênero inválido (`23514`), e `privado.meus_espacos_com_pacote()` continua funcionando intacta.
- Teste de contexto offline legado (sem campo `dicionario`) provando fallback transparente para os termos do pacote.
- `pnpm build` e `pnpm tamanho`: medição antes e depois (gzip), confirmando `/configuracoes/nomes` fora do pacote inicial e abaixo de 200 KB gzip.

## 10. Riscos e mitigações

1. **Ordem de migrations para `CHECK` baseado em função:**
   - *Risco:* `ALTER TABLE espacos ADD CONSTRAINT ... CHECK (privado.dicionario_espaco_valido(dicionario))` falha se a função ainda não existir na migration anterior.
   - *Mitigação:* criar a função `IMMUTABLE` na migration `0026_funcao_validar_dicionario.sql` antes da migration `0027_espacos_dicionario.sql` gerada pelo Drizzle Kit, validado do zero em PGlite via `prepararBanco()` e `tests/banco/esquema.test.ts`.
2. **Impacto da troca de `/demo/chamada` para `/demo/presenca` nos testes existentes da NUC.3:**
   - *Risco:* testes de componente e E2E da NUC.3 referenciam o caminho `/demo/chamada`.
   - *Mitigação:* atualizar apenas o caminho `/demo/chamada` -> `/demo/presenca` nesses testes, mantendo 100% das verificações e o texto visível `"Chamada"` vindo do dicionário do pacote `artes-marciais`.
3. **Falso positivo ou falso negativo na regra `checar:termos`:**
   - *Risco:* detectar substrings acidentais (ex.: palavras que contenham `"faixa"` dentro de outra) ou deixar passar acentos/plurais/camelCase (`matrículas`, `buscarTurmas`).
   - *Mitigação:* normalização NFD + separação de camelCase + checagem estrita por fronteira de palavra inteira, ignorando `*.test.ts` e `*.test.tsx`, coberta por testes unitários dedicados com casos positivos e negativos.
4. **Estouro do pacote inicial (200 KB gzip) ou vazamento de código de servidor para a web:**
   - *Mitigação:* manter lógica pura do dicionário em `src/lib/dicionario.ts` (reexportada em `src/blocos/nucleo/dicionario.ts`), carregar `src/web/configuracoes-nomes.tsx` sob demanda via `React.lazy`, e medir antes e depois com `pnpm tamanho`.
5. **Gitleaks no histórico da branch e arquivos `scripts/g0-*`:**
   - *Mitigação:* nenhum literal parecido com chave ou token nos testes; adicionar todos os arquivos explicitamente pelo nome no `git add`, nunca tocar em `scripts/g0-*`.
