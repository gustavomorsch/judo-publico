# Decisão: Criar espaço a partir do pacote (NUC.5)

- **Data:** 2026-11-27
- **Card:** NUC.5 (`t_fb7c55fc`, bloco `nucleo`)
- **Superfície sensível:** função privilegiada (`SECURITY DEFINER`), autenticação (criação de usuário do dono em `auth."user"`), papel global de operador e migration.
- **Escopo:** implementa NUC-01: tabela global `privado.operadores_rahz`, função estreita `privado.e_operador_rahz()`, função privilegiada `privado.criar_espaco(...)`, listagem global `privado.listar_espacos_operador()`, registro por bloco de ganchos `aoCriarEspaco(tx, pacote)` rodando sob RLS na mesma transação, classe própria de autorização `operadorRahz` para `/api/rahz/*`, evento `nucleo.espaco_criado`, telas preguiçosas `/rahz/espacos` e `/rahz/espacos/novo`, seed, sanitizador do Sentry e testes completos (incluindo rollback, isolamento e E2E).
- **Fora do escopo:** importação de dados (NUC.12) e edição/versionamento de pacotes (OPR.2).

## 1. Tabela global `privado.operadores_rahz` e funções de checagem

Serão criadas duas migrations aditivas na pasta `drizzle/`:

1. `0041_operadores_rahz.sql` (gerada pelo Drizzle Kit): cria `privado.operadores_rahz`.
2. `0042_funcoes_criar_espaco.sql` (customizada): revoga todas as permissões em `privado.operadores_rahz`, cria `privado.e_operador_rahz()`, `privado.criar_espaco(...)` e `privado.listar_espacos_operador()`, atualiza `privado.usuario_e_membro(uuid)` para permitir login do operador mesmo antes da primeira escola e aplica grants mínimos.

### 1.1 Estrutura de `privado.operadores_rahz`

| Coluna | Tipo | Nulo | Padrão / Regra | Observação |
| --- | --- | --- | --- | --- |
| `usuario_id` | `uuid` | não | `PRIMARY KEY`, FK `auth."user"(id) ON DELETE RESTRICT` | Identifica quem é operador global da Rahz. |
| `criado_em` | `timestamptz` | não | `now()` | Momento do cadastro como operador. |

- **Privilégios:** `REVOKE ALL ON TABLE privado.operadores_rahz FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
  - Nenhum papel do app tem `SELECT`, `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE`. Somente o dono do banco (migrations, seed de teste e SQL manual do Gustavo em produção) lê ou grava diretamente nela.
- Modelada em `src/blocos/nucleo/esquema.ts` (`schemaPrivado.table('operadores_rahz', ...)`) e exportada em `src/servidor/esquema.ts` para manter zero drift em `tests/banco/esquema.test.ts`. Como reside no schema `privado`, `pnpm checar:tabelas` segue aprovando as 13 tabelas do schema `public`.

### 1.2 Função estreita `privado.e_operador_rahz()`

```sql
CREATE FUNCTION privado.e_operador_rahz()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  IF v_usuario IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM privado.operadores_rahz AS o
    WHERE o.usuario_id = v_usuario
  );
END;
$$;
```

- `REVOKE ALL ON FUNCTION privado.e_operador_rahz() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
- `GRANT EXECUTE ON FUNCTION privado.e_operador_rahz() TO app_usuario;` (somente `app_usuario`).

### 1.3 Ajuste em `privado.usuario_e_membro(p_usuario_id uuid)` (bootstrap em produção)

Hoje `privado.usuario_e_membro(uuid)` (usada por `app_auth` no login por código) verifica apenas `public.membros`. Em produção, antes da criação da primeira escola, o usuário operador do Gustavo estará em `auth."user"` e `privado.operadores_rahz`, ainda com zero linhas em `public.membros`. Sem este ajuste, o operador não receberia código de entrada.

- Atualização aditiva (`CREATE OR REPLACE FUNCTION privado.usuario_e_membro(p_usuario_id uuid)`): retorna `true` se existir linha em `public.membros` **ou** em `privado.operadores_rahz`.
- Grants preservados: `EXECUTE` continua exclusivo para `app_auth`; `app_auth` continua sem nenhum acesso direto a `privado.operadores_rahz` nem a `public.*`.

## 2. Assinatura e validações de `privado.criar_espaco(...)`

```sql
CREATE FUNCTION privado.criar_espaco(
  p_espaco_id uuid,
  p_nome text,
  p_pacote_id text,
  p_pacote_versao text,
  p_blocos_ligados text[],
  p_fuso text,
  p_cor_principal text,
  p_telefone text,
  p_dono_email text,
  p_dono_usuario_id uuid,
  p_dono_nome text
)
RETURNS TABLE (
  espaco_id uuid,
  dono_usuario_id uuid,
  dono_criado boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
```

### 2.1 Ordem de verificações e gravação

1. **Autorização antes de qualquer validação ou leitura de dados:**
   - Lê `v_operador_id` exclusivamente de `app.usuario_id` da transação (nunca por parâmetro).
   - Se `v_operador_id IS NULL` ou `NOT privado.e_operador_rahz()`, lança `ERRCODE = '42501'` (`'Operação não permitida.'`).
   - Lê `v_operador_nome` de `auth."user"` para `v_operador_id`; se ausente, `42501`.
2. **Validação estrita dos parâmetros (`ERRCODE = '22023'` em entrada inválida):**
   - `p_espaco_id` e `p_dono_usuario_id` obrigatórios (UUIDv7 gerados pelo servidor).
   - `p_nome`: obrigatório, `btrim(p_nome) = p_nome`, `char_length(p_nome) BETWEEN 1 AND 120`.
   - `p_pacote_id`: obrigatório, `p_pacote_id ~ '^[a-z0-9-]+$'`, `char_length BETWEEN 1 AND 60` (o servidor também confere em `PACOTES_POR_ID` que o pacote existe e deriva `pacote_versao` e `blocos_ligados` exclusivamente do pacote em código).
   - `p_pacote_versao`: obrigatório, `p_pacote_versao ~ '^\d+\.\d+\.\d+$'`.
   - `p_blocos_ligados`: obrigatório (o `CHECK espacos_blocos_ligados_validos` na tabela valida unidimensionalidade, domínio fechado dos 7 blocos, `'nucleo'` obrigatório e sem repetições).
   - `p_fuso`: obrigatório, conferido contra `EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS tz WHERE tz.name = p_fuso)`.
   - `p_cor_principal`: se não nulo, deve casar `^#[0-9A-Fa-f]{6}$` (normalizado em maiúsculas no servidor).
   - `p_telefone`: se não nulo, deve casar E.164 `^\+[1-9][0-9]{7,14}$` (normalizado no servidor por `normalizarTelefoneE164`, extraído para `src/lib/telefone.ts` e reexportado por `src/blocos/pessoas/telefone.ts` para evitar ciclo `nucleo -> pessoas`).
   - `p_dono_email`: obrigatório, já normalizado (`btrim(pg_catalog.lower(p_dono_email)) = p_dono_email`), `char_length BETWEEN 3 AND 254`, formato básico com `@`.
   - `p_dono_nome`: obrigatório, `btrim(p_dono_nome) = p_dono_nome`, `char_length BETWEEN 1 AND 200`.
3. **Montagem de `espacos.marca`:**
   - `v_marca := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('corPrincipal', p_cor_principal, 'telefone', p_telefone))`.
   - `espacos.dicionario` nasce como `'{}'::jsonb` (o CHECK `espacos_dicionario_valido` continua valendo integralmente na inserção feita pelo dono da tabela).
4. **Criação ou reaproveitamento do usuário do dono:**
   - Tenta `INSERT INTO auth."user" (id, name, email, email_verified) VALUES (p_dono_usuario_id, p_dono_nome, p_dono_email, true) ON CONFLICT (email) DO NOTHING RETURNING id, name`.
   - Se inseriu: `v_dono_criado := true`, usa `p_dono_usuario_id` e `p_dono_nome`. Não cria conta (`auth.account`), senha nem sessão: o login por código da FUN.4 já aceita qualquer usuário em `auth."user"` com vínculo em `public.membros`.
   - Se já existia (reaproveitamento): `v_dono_criado := false`, faz `SELECT u.id, u.name FROM auth."user" AS u WHERE u.email = p_dono_email LIMIT 1` (também conferindo `lower(u.email) = p_dono_email`), **sem alterar `name` nem `email`** do usuário existente.
5. **Inserção em `public.espacos` e `public.membros`:**
   - Insere a linha em `public.espacos` (nenhum caminho do app recebe `INSERT` em `espacos` ou `membros`).
   - Insere o operador em `public.membros` com papel `'rahz'`.
   - Insere o dono em `public.membros` com papel `'dono'` (ver seção 2.2 para o caso em que o dono é o próprio operador).
6. **Grants:**
   - `REVOKE ALL` de `PUBLIC, app_usuario, app_auth, app_sistema, app_publico` e `GRANT EXECUTE TO app_usuario`.

### 2.2 Decisões confirmadas

1. **Nome do usuário do dono novo:**
   - **Confirmado:** campo opcional `"Nome do dono"` no formulário (1 a 200 caracteres, sem espaços sobrando). Quando vazio, grava **`'Dono'`** em `auth."user".name` e `public.membros.nome`. Se o e-mail já existir em `auth."user"`, mantém o nome atual intacto.
2. **Quando o e-mail informado para o dono é o do próprio operador:**
   - **Confirmado (Opção A):** aceitar e gravar **uma única linha** em `public.membros` com papel **`'rahz'`** (evitando conflito na PK `(espaco_id, usuario_id)` e preservando todas as permissões de `rahz`/`dono`/`equipe`).
3. **`corPrincipal` e `telefone` no formulário `/rahz/espacos/novo`:**
   - **Confirmado:** `corPrincipal` com padrão `#1D4ED8` (editável em `#RRGGBB`) e `telefone` opcional (quando informado, validado e normalizado para E.164).

## 3. Lista global de espaços (`privado.listar_espacos_operador()`)

```sql
CREATE FUNCTION privado.listar_espacos_operador()
RETURNS TABLE (
  id uuid,
  nome text,
  pacote_id text,
  pacote_versao text,
  fuso text,
  criado_em timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT e.id, e.nome, e.pacote_id, e.pacote_versao, e.fuso, e.criado_em
    FROM public.espacos AS e
    ORDER BY e.criado_em DESC, e.id DESC;
END;
$$;
```

- Uma única consulta; devolve apenas `id`, `nome`, `pacote_id`, `pacote_versao`, `fuso` e `criado_em`, **sem nenhum dado de pessoas, telefone, e-mail ou marca**.
- `REVOKE ALL` de todos e `GRANT EXECUTE TO app_usuario`.

## 4. Registro de `aoCriarEspaco(tx, pacote)` e ordem dentro da transação

Seguindo o mesmo padrão de `src/rotinas/index.ts` (AGD.4) e `src/encaixes/index.ts` (NUC.6), sem criar ciclos entre blocos:

1. **Contrato de tipos (`src/pacotes/tipos.ts` ou `src/ganchos/tipos.ts`, somente tipos):**
   - `export type GanchoAoCriarEspaco = (tx: TransacaoNodePg, pacote: Pacote) => Promise<void>`
2. **Declaração por bloco (`config.ts` de cada bloco):**
   - Cada bloco que precisar inicialização ao criar espaço exporta `aoCriarEspaco` em `src/blocos/<bloco>/config.ts` e o reexporta pela porta pública `src/blocos/<bloco>/index.ts`.
   - Nesta entrega, `src/blocos/nucleo/config.ts` expõe `aoCriarEspaco` (no-op preparado para futuras configurações do núcleo); blocos futuros como `niveis` (NIV.1) só precisam exportar seu `aoCriarEspaco` no respectivo `config.ts` e ligá-lo no registro central.
3. **Agregação fora de `src/blocos/` (`src/ganchos/index.ts`):**
   - Importa das portas públicas `../blocos/*/index.ts` e exporta `GANCHOS_CRIACAO_ESPACO: Partial<Record<BlocoId, GanchoAoCriarEspaco>>`.
   - Zero ciclo entre blocos (validado por `tests/ciclos-blocos.test.ts` e `blocos/entrada-publica`).
4. **Ordem exata na transação única (`criarEspaco` em `src/servidor/rahz.ts` ou `src/blocos/nucleo/espacos-rahz.ts`):**
   - Abre transação via `executarTransacaoUsuario(env, operadorId, async (tx) => { ... })` (`SET LOCAL ROLE app_usuario` + `app.usuario_id = operadorId`).
   - **Passo 1:** chama `SELECT espaco_id, dono_usuario_id, dono_criado FROM privado.criar_espaco(...)` com `espacoId = gerarId()` e `donoUsuarioId = gerarId()` (UUIDv7).
   - **Passo 2:** troca o espaço ativo da transação localmente:
     `SELECT pg_catalog.set_config('app.espaco_id', espacoId, true)`.
     Daqui em diante, toda operação roda como `app_usuario` sob RLS no espaço recém-criado, onde o operador já tem vínculo `rahz`.
   - **Passo 3:** grava o evento `nucleo.espaco_criado` na mesma transação via `registrarEvento(tx, { espacoId }, { tipo: 'nucleo.espaco_criado', pessoaId: null, alvoTipo: 'espaco', alvoId: espacoId, dados: { pacoteId: pacote.id, pacoteVersao: pacote.versao, donoUsuarioId, donoCriado, blocosLigados: [...pacote.blocos] } })`. Nenhum e-mail, telefone ou nome entra em `dados`.
   - **Passo 4:** percorre `pacote.blocos` em sequência (`for (const bloco of pacote.blocos)`): se houver gancho registrado para `bloco`, executa `await gancho(tx, pacote)` (sem savepoint!).
   - **Rollback total (CA5):** qualquer erro lançado por um gancho (ou pelo evento) aborta a transação inteira, desfazendo `public.espacos`, `public.membros`, `public.eventos`, gravações de ganchos anteriores e o usuário recém-inserido em `auth."user"`.

## 5. Autorização: classe própria de operador da Rahz

Em `src/servidor/autorizacao.ts`:

```ts
type ClassificacaoRota =
  | { publica: true; motivo: string }
  | { autenticadaSemEspaco: true; motivo: string }
  | { operadorRahz: true; motivo: string }
  | { bloco: BlocoId; papelMinimo: PapelMembro; ambientes?: readonly string[]; porTipoFila?: true }
```

- **Rotas declaradas com `{ operadorRahz: true, motivo }`:**
  - `GET /api/rahz/acesso`: confere se o usuário autenticado é operador global da Rahz (sem consultar dados de espaços nem pessoas); devolve `200 { operador: true }` ou `403`.
  - `GET /api/rahz/espacos`: lista todos os espaços via `privado.listar_espacos_operador()`.
  - `POST /api/rahz/espacos`: cria espaço via `privado.criar_espaco(...)`, grava `nucleo.espaco_criado` e executa ganchos `aoCriarEspaco`.
- **Fluxo nos middlewares de `src/servidor/app.ts`:**
  1. Middleware de sessão (`401` se não autenticado).
  2. Middleware de espaço ativo: pula quando `ehRotaPublicaApi`, `ehRotaSemEspacoAtivo` **ou `ehRotaOperadorRahz`** (operador global não exige espaço ativo).
  3. Middleware de autorização (`autorizarRota`): quando a rota é `{ operadorRahz: true }`, executa **1 única consulta** `SELECT privado.e_operador_rahz() AS ok` via `executarTransacaoUsuario`; se `ok !== true`, responde `403 FORBIDDEN` (`'Acesso restrito a operadores da Rahz.'`) antes de chegar ao handler.
- **Separação de papéis:** ter `membros.papel = 'rahz'` em um espaço **não** satisfaz `operadorRahz`; somente estar em `privado.operadores_rahz` autoriza `/api/rahz/*`.
- `src/servidor/autorizacao.test.ts` passa a conferir também a lista exata de rotas `operadorRahz` com `motivo` obrigatório.

## 6. Telas `/rahz/espacos` e `/rahz/espacos/novo` e Sanitizador do Sentry

- **Carregamento sob demanda (`React.lazy`):** `src/web/rahz-espacos.tsx` carregado preguiçosamente em `src/web/rotas.tsx` (zero impacto relevante no pacote inicial de 200 KB gzip).
- **Guarda no navegador (`GuardaOperadorRahz`):**
  - Envolvida por `<RotaAutenticada>` (não usa `<ConteudoComEspaco>`, pois não exige espaço ativo).
  - Consulta `GET /api/rahz/acesso` (`['rahz-acesso', usuarioAtivo.id]`).
  - Se `403`, renderiza imediatamente a tela de acesso negado (`"Você não tem acesso a esta tela"` + link `"Voltar para Hoje"`) **sem montar a lista nem o formulário e sem consultar `/api/rahz/espacos`**.
  - Estados de carregando (esqueleto acessível) e erro (com botão `"Tentar de novo"`).
- **Tela `/rahz/espacos`:**
  - Lista todos os espaços retornados por `GET /api/rahz/espacos` mostrando nome, nome legível do pacote, fuso e data de criação formatada em `pt-BR`.
  - Botão `"Novo espaço"` (link para `/rahz/espacos/novo`, altura mínima `min-h-11`).
  - Os 4 estados completos: carregando, vazio (`"Nenhum espaço criado ainda"`), erro (`role="alert"` + `"Tentar de novo"`) e sucesso.
- **Tela `/rahz/espacos/novo`:**
  - Campos: **Nome do espaço**, **Pacote** (seletor preenchido a partir de `PACOTES_POR_ID`, padrão `artes-marciais`), **Cor principal** (`<input type="color">` sincronizado com campo texto `#RRGGBB`, padrão `#1D4ED8`), **Telefone** (placeholder `(11) 99999-9999`), **E-mail do dono**, **Fuso horário** (seletor com fusos do Brasil/UTC e padrão `America/Sao_Paulo`).
  - Validação clara por campo, estado `"Criando espaço..."` no botão durante o envio, erro acionável (`role="alert"`) sem expor dados sensíveis, e ao criar com sucesso: invalida `['rahz-espacos']` e `['espacos']`, exibe confirmação ou navega para `/rahz/espacos` destacando o espaço criado na lista.
  - Responsiva a 375 px com fonte em 200% sem rolagem horizontal (`min-w-0`, `max-w-full`, `flex-wrap`, alvos `min-h-11`).
- **Sentry (`src/lib/sanitizar-sentry.ts`):**
  - Acrescentar `'rahz'`, `'novo'` e `'acesso'` em `SEGMENTOS_ROTA_PERMITIDOS`.
  - Logs de erro do servidor nas rotas `/api/rahz/*` gravam apenas `{ rota, codigo, usuarioId }` (nunca e-mail, telefone ou nome).

## 7. Seed, isolamento e testes de rollback

- **Seed (`scripts/seed-demo.ts`):** insere `DEMO_IDS.membroAmbos` (`Operador Rahz`) em `privado.operadores_rahz` com `onConflictDoNothing()`. `donoA`, `equipeA` e `donoB` não entram em `privado.operadores_rahz`.
- **Testes de banco e rollback (`src/blocos/nucleo/criar-espaco.test.ts`):**
  - `privado.operadores_rahz` inacessível (`42501`) para `app_usuario`, `app_auth`, `app_sistema` e `app_publico`.
  - `privado.e_operador_rahz()`, `privado.criar_espaco(...)` e `privado.listar_espacos_operador()` com `SECURITY DEFINER`, `search_path=""`, `EXECUTE` apenas para `app_usuario` (`42501` para `app_auth`, `app_sistema`, `app_publico`).
  - Criação de espaço com usuário do dono novo vs e-mail já existente (reaproveita sem alterar `name`/`email`), e caso em que o dono é o próprio operador.
  - Validações de fuso contra `pg_timezone_names`, cor `#RRGGBB`, telefone E.164, nome vazio e pacote inválido.
  - **CA3:** bloco de exemplo no mapa de ganchos conta exatamente **1 execução** de `aoCriarEspaco` quando o bloco está no pacote e **0 execuções** quando o bloco não está no pacote; prova também que dentro do gancho `app.espaco_id` já aponta para o espaço novo sob RLS de `app_usuario`.
  - **CA5:** gancho que grava dados e lança erro desfaz a transação inteira (0 linhas em `espacos`, 0 em `membros`, 0 em `eventos`, 0 escritas parciais de ganchos anteriores e 0 usuário novo em `auth."user"`).
  - **CA4:** usuário `donoA`, `equipeA`, e usuário extra com `membros.papel = 'rahz'` fora de `privado.operadores_rahz` recebem `403` em `/api/rahz/acesso`, `/api/rahz/espacos` e `POST /api/rahz/espacos`, e `42501` direto no banco.
  - Evento `nucleo.espaco_criado` gravado no espaço novo contendo apenas IDs e pacote (zero e-mail/telefone/nome).
  - Operador com 0 vínculos em `public.membros` consegue pedir código e entrar (via `privado.usuario_e_membro` atualizado).
- **Testes de componente (`src/web/rahz-espacos.test.tsx`) e E2E (`e2e/criar-espaco.spec.ts`):**
  - Fluxo completo E2E a 375 px (e fonte 200%): operador entra, abre `/rahz/espacos/novo`, cria `"Judô Teste"` com cor, telefone e e-mail de dono novo, vê `"Judô Teste"` na lista `/rahz/espacos` (CA1), sai, entra com o e-mail do dono recebendo o código e abre o `/hoje` de `"Judô Teste"` (CA2); usuário não operador recebe `"Você não tem acesso a esta tela"` em `/rahz/espacos` e `/rahz/espacos/novo` sem disparar consulta a `/api/rahz/espacos` (CA4).

## 8. Passos manuais obrigatórios em produção (antes de publicar/usar)

1. Aplicar as migrations em produção via `pnpm publicar:producao` (que roda `pnpm db:migrar` com a conexão `judo-producao-banco-dono` do Porta-chaves do macOS antes do deploy do Worker).
2. Cadastrar o usuário de Gustavo em `auth."user"` (se ainda não existir) e em `privado.operadores_rahz` usando exclusivamente a conexão de dono do Porta-chaves (sem colar credenciais no histórico nem no repositório):
   ```sql
   BEGIN;

   INSERT INTO auth."user" (id, name, email, email_verified)
   VALUES ('<uuid-v7-gerado>', 'Gustavo Morsch', lower(trim('<email-do-gustavo>')), true)
   ON CONFLICT (email) DO NOTHING;

   INSERT INTO privado.operadores_rahz (usuario_id)
   SELECT id
   FROM auth."user"
   WHERE email = lower(trim('<email-do-gustavo>'))
   ON CONFLICT (usuario_id) DO NOTHING;

   SELECT o.usuario_id, u.email, o.criado_em
   FROM privado.operadores_rahz AS o
   JOIN auth."user" AS u ON u.id = o.usuario_id;

   COMMIT;
   ```
3. Confirmar que **nenhum** `GRANT` foi dado em `privado.operadores_rahz` para `judo_worker`, `app_usuario`, `app_auth`, `app_sistema` ou `app_publico`.
4. Entrar em produção com o e-mail cadastrado, acessar `/rahz/espacos` e validar a abertura da lista e do formulário `/rahz/espacos/novo`.

## 9. Matriz critério -> evidência planejada

| Critério | Evidência planejada |
| --- | --- |
| 1. Um operador da Rahz preenche nome, pacote, cor, telefone e e-mail do dono, e o espaço novo aparece na lista `/rahz/espacos`. | Teste de serviço + HTTP (`src/blocos/nucleo/criar-espaco.test.ts`), teste de componente (`src/web/rahz-espacos.test.tsx`) e Playwright E2E (`e2e/criar-espaco.spec.ts` a 375 px com fonte 200%). |
| 2. O dono convidado recebe o código quando tenta entrar e vê o Hoje do espaço novo. | Teste de integração auth + criação (`src/blocos/nucleo/criar-espaco.test.ts`: `POST /api/auth/pedir-codigo` gera OTP, `POST /api/auth/verificar-codigo` autentica e `GET /api/hoje` responde 200 no espaço novo) + Playwright E2E (`e2e/criar-espaco.spec.ts`). |
| 3. O teste com um bloco de exemplo conta 1 execução do `aoCriarEspaco` dele por espaço criado. | Teste unitário/banco (`src/blocos/nucleo/criar-espaco.test.ts`) com gancho contador provando 1 execução quando o bloco está no pacote e 0 quando não está, rodando sob RLS no espaço novo. |
| 4. Quem não é operador da Rahz recebe 403 em `/rahz/espacos/novo`. | Teste HTTP (`403` em `GET /api/rahz/acesso`, `GET /api/rahz/espacos`, `POST /api/rahz/espacos` para `dono`, `equipe` e usuário com `membros.papel = 'rahz'` fora de `privado.operadores_rahz`), teste de banco (`42501`), componente e E2E mostrando `"Você não tem acesso a esta tela"` sem consultar `/api/rahz/espacos`. |
| 5. Se um `aoCriarEspaco` falha, o banco não grava nenhum pedaço do espaço. | Teste de banco/serviço (`src/blocos/nucleo/criar-espaco.test.ts`) com gancho que grava uma linha e lança erro, conferindo contagem inalterada em `public.espacos`, `public.membros`, `public.eventos`, tabela do gancho e `auth."user"`. |

## 10. Riscos e mitigações

- **Escalação de privilégio via `SECURITY DEFINER`:** funções privilegiadas usam `SET search_path = ''`, nomes totalmente qualificados, leem o operador exclusivamente de `app.usuario_id` (nunca parâmetro) e têm `EXECUTE` restrito a `app_usuario`.
- **Confusão entre papel `rahz` de um espaço e operador global da Rahz:** autorização de `/api/rahz/*` consulta exclusivamente `privado.e_operador_rahz()`, nunca `membros.papel`; coberto por teste negativo explícito com membro `rahz` fora de `privado.operadores_rahz`.
- **Operador trancado fora do login em produção antes da primeira escola:** mitigado pela atualização aditiva de `privado.usuario_e_membro(uuid)` incluindo `privado.operadores_rahz`, testada com operador sem linhas em `public.membros`.
- **Ciclo de imports entre blocos (`nucleo` <-> `pessoas` ou ganchos):** `normalizarTelefoneE164` vai para `src/lib/telefone.ts` e o agregador `GANCHOS_CRIACAO_ESPACO` fica em `src/ganchos/index.ts` fora de `src/blocos/`, validado por `tests/ciclos-blocos.test.ts`.
- **Vazamento de e-mail ou telefone em eventos, logs ou Sentry:** `nucleo.espaco_criado` guarda apenas IDs e pacote; logs estruturados registram só `{ rota, codigo, usuarioId }`; rotas `/api/rahz/*` e `/rahz/*` entram na lista permitida do sanitizador do Sentry.
- **Tamanho do pacote inicial (teto 200 KB gzip, baseline 192.62 KB):** ambas as telas `/rahz/espacos` e `/rahz/espacos/novo` carregam sob demanda via `React.lazy`.
