# Decisão: links pessoais sem senha (NUC.10)

- **Data:** 2026-11-27
- **Card:** `t_99f03b33` (NUC.10, bloco `nucleo`)
- **Status:** Aprovado com ajustes (em implementação)
- **Relacionadas:** FUN.3 (RLS e isolamento), FUN.6 (`pessoas`), FUN.7 (`scripts/preparar-producao.mjs`), FUN.11 (`sanitizar-sentry`), NUC.1 (`eventos` e gatilho de autoria), NUC.2 (`privado.papel_atual()` e `autorizacao.ts`), NUC.3 (`pacotes-e-blocos`)

## 1. Contexto e objetivo

Responsáveis precisam abrir páginas feitas para eles (termos e documentos em DOC.2, confirmações em COM.10, reposições em REP.1) a partir de um link pessoal enviado pela escola, sem criar conta nem senha, e a escola precisa poder cancelar esse link a qualquer momento.

Este card entrega a fundação segura de links pessoais sem senha no bloco `nucleo`: tabela `public.links_acesso`, papel de banco `app_publico`, função estreita `privado.resolver_link(token_hash)`, serviços `nucleo.gerarLink` e `nucleo.revogarLink`, rota pública `POST /api/publico/link` com rate limit dedicado, página pública estática `/l/:token` com limpeza imediata do token na URL e `Referrer-Policy: no-referrer`, além de rotas e tela de demonstração (somente em desenvolvimento e teste) para validação manual no celular.

**Fora do escopo deste card:**
- As páginas e políticas RLS específicas de cada finalidade futura (DOC.2, COM.10, REP.1).
- Código de confirmação para ações sensíveis (COM.12).

## 2. Modelo de dados

### 2.1 Tabela `public.links_acesso`

Definida por fábrica `criarTabelaLinksAcesso(pessoa?)` em `src/blocos/nucleo/esquema.ts` (mesmo padrão de `criarTabelaEventos` para evitar ciclo de importação entre `nucleo` e `pessoas`) e composta com `pessoas` em `src/servidor/esquema.ts` para geração de migrations pelo Drizzle Kit.

| Coluna | Tipo SQL | Nulo | Padrão | Observação |
|---|---|---|---|---|
| `id` | `uuid` | não | `uuidv7()` | Chave primária (`links_acesso_pkey`). |
| `espaco_id` | `uuid` | não | sem padrão | FK para `public.espacos(id) ON DELETE RESTRICT`. |
| `pessoa_id` | `uuid` | não | sem padrão | FK composta `(espaco_id, pessoa_id)` para `public.pessoas(espaco_id, id) ON DELETE RESTRICT`. |
| `finalidade` | `text` | não | sem padrão | CHECK em domínio fechado (ver 2.2). |
| `alvo_id` | `uuid` | sim | `null` | Recurso alvo opcional da finalidade (ex.: documento ou aula). |
| `token_hash` | `text` | não | sem padrão | SHA-256 em hex minúsculo (64 chars), `UNIQUE`, nunca o token bruto. |
| `expira_em` | `timestamptz` | não | sem padrão | Obrigatório; sempre no futuro e limitado ao prazo máximo proposto (90 dias). |
| `revogado_em` | `timestamptz` | sim | `null` | Preenchido ao revogar; links nunca são apagados. |
| `ultimo_uso_em` | `timestamptz` | sim | `null` | Atualizado atomicamente por `privado.resolver_link(token_hash)` a cada uso válido. |
| `criado_por` | `uuid` | sim | `null` | Preenchido no banco por gatilho `BEFORE INSERT` a partir de `app.usuario_id` da sessão. |
| `criado_em` | `timestamptz` | não | `now()` | Fixado pelo relógio do banco no gatilho `BEFORE INSERT` (`clock_timestamp()`). |

Nota: a tabela não possui coluna `atualizado_em` (segue a especificação exata de 11 colunas, marcada com `-- fabrica: sem-atualizado` na migration, igual a `0017_eventos.sql`).

### 2.2 Domínio de `finalidade`, prazo máximo de `expira_em` e escolha de `criado_por`

- **Domínio fechado de `finalidade` (CHECK `links_acesso_finalidade_valida`):**
  - Valores iniciais: `'teste'`, `'documento'`, `'confirmacao'`, `'reposicao'`.
  - `'teste'` é reservada exclusivamente à demonstração (bloqueada fora de `desenvolvimento` e `teste` tanto na geração quanto na resolução HTTP).
  - `'documento'` (DOC.2), `'confirmacao'` (COM.10) e `'reposicao'` (REP.1) já deixam o domínio pronto para os próximos cards; novas finalidades futuras entram por migration aditiva.
- **Prazo de `expira_em`:**
  - Padrão na aplicação quando não informado: **7 dias** (`168 horas`).
  - Prazo máximo obrigatório (validado na aplicação e garantido por CHECK no banco): **90 dias** (`expira_em > criado_em AND expira_em <= criado_em + interval '90 days'`). Esse teto cobre autorizações e ciclos trimestrais sem permitir links perpétuos.
- **Por que `criado_por` NÃO tem FK para `public.membros`:**
  - `criado_por` é um carimbo histórico de autoria preenchido pelo próprio Postgres via gatilho `BEFORE INSERT` (`NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid`), assim como `ator_id` em `public.eventos`.
  - Criar uma FK `(espaco_id, criado_por) -> membros(espaco_id, usuario_id) ON DELETE RESTRICT` bloquearia a remoção futura de qualquer membro da escola que já tenha gerado links, mesmo links antigos, expirados ou revogados.
  - Usar `ON DELETE CASCADE` destruiria trilha de auditoria e `ON DELETE SET NULL` apagaria o autor histórico.
  - A integridade na criação já é assegurada pela política RLS `INSERT` (`privado.papel_atual()` exige vínculo ativo no espaço na hora da emissão) e pelo gatilho `BEFORE UPDATE` que torna `criado_por` imutável.

### 2.3 Restrições, índices e gatilhos

- **Índices:**
  - `UNIQUE (token_hash)` (`links_acesso_token_hash_unique`): unicidade global e busca O(log n) na resolução sem conhecer o espaço.
  - `INDEX (espaco_id, pessoa_id, criado_em DESC, id DESC)` (`links_acesso_espaco_pessoa_idx`): consulta de links por pessoa no espaço.
  - `INDEX (espaco_id, expira_em)` parcial `WHERE revogado_em IS NULL` (`links_acesso_espaco_ativos_idx`): busca eficiente de links ativos.
- **CHECKs:**
  - `links_acesso_finalidade_valida`: `finalidade IN ('teste', 'documento', 'confirmacao', 'reposicao')`.
  - `links_acesso_token_hash_valido`: `token_hash ~ '^[0-9a-f]{64}$'`.
  - `links_acesso_expira_em_valido`: `expira_em > criado_em AND expira_em <= criado_em + interval '90 days'`.
- **Gatilhos:**
  - `BEFORE INSERT`: `privado.fixar_autoria_link_acesso()` grava `NEW.criado_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid`, `NEW.criado_em := pg_catalog.clock_timestamp()`, `NEW.revogado_em := NULL` e `NEW.ultimo_uso_em := NULL` (evita injeção de autoria, data ou estado pela aplicação).
  - `BEFORE UPDATE`:
    - `privado.impedir_troca_de_espaco()` (reutilizada da `0003`).
    - `privado.proteger_campos_link_acesso()`: impede alteração de `id`, `pessoa_id`, `finalidade`, `alvo_id`, `token_hash`, `expira_em`, `criado_por`, `criado_em`; impede "desrevogar" (`OLD.revogado_em IS NOT NULL AND NEW.revogado_em IS DISTINCT FROM OLD.revogado_em`); e impede que `app_usuario` altere `ultimo_uso_em` (`current_user = 'app_usuario' AND NEW.ultimo_uso_em IS DISTINCT FROM OLD.ultimo_uso_em`), preservando que apenas `privado.resolver_link` (`SECURITY DEFINER`) atualize `ultimo_uso_em`.

### 2.4 Migrations (somente aditivas) e seed

1. `drizzle/0024_links_acesso.sql`: gerada pelo Drizzle Kit (`pnpm db:gerar --name=links_acesso`).
2. `drizzle/0025_rls_links_acesso_e_app_publico.sql`: migration customizada criando `app_publico`, `privado.resolver_link(text)`, gatilhos, RLS e grants mínimos.
3. `scripts/seed-demo.ts`: acrescenta 1 link de demonstração no Espaço A (`DEMO_IDS.linkA`, ligado a `DEMO_IDS.pessoaA1`, `finalidade: 'teste'`) e 1 no Espaço B (`DEMO_IDS.linkB`, ligado a `DEMO_IDS.pessoaB1`, `finalidade: 'teste'`), com hashes SHA-256 sintéticos e `expira_em` válido, garantindo amostras nos dois espaços para o motor de isolamento.

## 3. Papel do banco `app_publico` e grants

### 3.1 Definição na migration

```sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_publico') THEN
    CREATE ROLE app_publico NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE pg_catalog.format('GRANT app_publico TO %I', current_user);
END
$$;
```

### 3.2 Grants mínimos (nenhum grant em tabela neste card)

- `REVOKE ALL` em schemas `auth`, `privado` e `public` (tabelas, funções e `ALTER DEFAULT PRIVILEGES` em `auth` e `privado`).
- `GRANT USAGE ON SCHEMA privado TO app_publico;` (estritamente para executar `privado.resolver_link(text)`).
- `GRANT USAGE ON SCHEMA public TO app_publico;` (pronto para políticas RLS das finalidades futuras, mas sem nenhum grant em tabela agora).
- `GRANT EXECUTE ON FUNCTION privado.resolver_link(text) TO app_publico;`
- **Zero grants** de `SELECT`, `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE` em qualquer tabela de `public`, `auth` ou `privado` (incluindo `public.links_acesso`: `app_publico` nunca lê nem faz `UPDATE` direto na tabela).

### 3.3 `scripts/preparar-producao.mjs`

- Atualizar `PAPEIS_ESPERADOS` para `['app_auth', 'app_publico', 'app_sistema', 'app_usuario']`.
- Atualizar o grant do `judo_worker` para `grant app_usuario, app_auth, app_sistema, app_publico to judo_worker with inherit false, set true`.
- **Aviso operacional obrigatório no PR:** antes de publicar a produção com este PR, Gustavo precisa rodar `pnpm preparar:producao <id-da-hyperdrive>` para aplicar a migration e conceder `app_publico` ao login `judo_worker`.

## 4. Função `privado.resolver_link(p_token_hash text)`

```sql
CREATE OR REPLACE FUNCTION privado.resolver_link(p_token_hash text)
RETURNS TABLE (
  espaco_id uuid,
  pessoa_id uuid,
  finalidade text,
  alvo_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.links_acesso l
  SET ultimo_uso_em = pg_catalog.clock_timestamp()
  WHERE l.token_hash = p_token_hash
    AND l.revogado_em IS NULL
    AND l.expira_em > pg_catalog.clock_timestamp()
  RETURNING l.espaco_id, l.pessoa_id, l.finalidade, l.alvo_id;
END;
$$;
```

- `REVOKE ALL ON FUNCTION privado.resolver_link(text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
- `GRANT EXECUTE ON FUNCTION privado.resolver_link(text) TO app_publico;`
- Busca pelo hash antes de saber o espaço, valida atomicamente `revogado_em IS NULL` e `expira_em > clock_timestamp()`, atualiza `ultimo_uso_em` no mesmo comando `UPDATE ... RETURNING`, devolve apenas os 4 campos necessários (`espaco_id`, `pessoa_id`, `finalidade`, `alvo_id`) e retorna 0 linhas para qualquer caso inválido (inexistente, revogado ou vencido), sem diferenciar o motivo.

## 5. Políticas de RLS e papéis de quem gera e revoga

### 5.1 Proposta de papéis (`gerarLink` e `revogarLink`)

- **Proposta para a V0 (princípio do menor privilégio):**
  - **`nucleo.gerarLink`: `papelMinimo = 'dono'`** (`dono` e `rahz`).
  - **`nucleo.revogarLink`: `papelMinimo = 'dono'`** (`dono` e `rahz`).
  - **Motivo:** um link pessoal concede acesso sem login a uma página de responsável. Na fundação (NUC.10), restringir emissão e revogação a `dono` e `rahz` evita que uma conta `equipe` gere links arbitrários antes de existirem as regras finas de cada finalidade (DOC.2, COM.10, REP.1). Se um fluxo futuro precisar que `equipe` emita links de uma finalidade específica (ex.: confirmação de aula), a abertura será feita de forma cirúrgica naquele card.
  - *(Alternativa caso prefira já liberar no dia a dia: `equipe` gera e `dono` revoga, ou `equipe` gera e revoga. Posso ajustar antes de implementar se preferir outra combinação.)*

### 5.2 Políticas de RLS e grants em `public.links_acesso`

- `ALTER TABLE public.links_acesso ENABLE ROW LEVEL SECURITY;`
- **Leitura (`SELECT` para `app_usuario`):**
  ```sql
  CREATE POLICY links_acesso_select ON public.links_acesso
    FOR SELECT TO app_usuario
    USING (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.e_membro(espaco_id)
    );
  ```
  (Permite que o motor de isolamento valide leitura pelos 4 usuários sem expor o token bruto, que não existe no banco.)
- **Inserção (`INSERT` para `app_usuario`):**
  ```sql
  CREATE POLICY links_acesso_insert ON public.links_acesso
    FOR INSERT TO app_usuario
    WITH CHECK (
      espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.papel_atual() IN ('dono', 'rahz')
    );
  ```
- **Atualização (`UPDATE` para `app_usuario`, usada por `revogarLink` para gravar `revogado_em`):**
  ```sql
  CREATE POLICY links_acesso_update ON public.links_acesso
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
- **Grants em `public.links_acesso`:**
  ```sql
  REVOKE ALL ON TABLE public.links_acesso FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
  GRANT SELECT, INSERT, UPDATE ON TABLE public.links_acesso TO app_usuario;
  ```
  - Sem `DELETE` nem `TRUNCATE` para ninguém.
  - `revogarLink` sempre executa `UPDATE public.links_acesso SET revogado_em = clock_timestamp() WHERE espaco_id = $1 AND id = $2 AND revogado_em IS NULL` (idempotente se já revogado, nunca apaga).

## 6. Rotas e classificação (`src/servidor/autorizacao.ts`)

| Método e caminho | Classificação em `CLASSIFICACAO_ROTAS` | Comportamento |
|---|---|---|
| `POST /api/publico/link` | `{ publica: true, motivo: 'Resolve link pessoal sem senha por token no corpo, com limite de 30 tentativas por IP/min antes do banco e resposta indistinguível.' }` | Fora do middleware de sessão e espaço ativo. Valida presença do binding de rate limit (fail closed -> `503`), IP e chama `LIMITE_LINK_PUBLICO.limit({ key: ip })` **no início de todo pedido, antes do SHA-256 e antes da `resolver_link`** (30 tentativas por 60 s por IP). Se estourar o limite, devolve `429` (`Retry-After: 60`) sem tocar no banco. Dentro do limite, calcula SHA-256 e executa `privado.resolver_link` + seta `app.espaco_id` e `app.link_pessoa_id` na **mesma transação** sob `app_publico` (1 conexão). Se válido (e permitido no ambiente), responde `200` apenas com `{ valido: true, finalidade }` (nunca `espaco_id`, `pessoa_id`, `alvo_id` nem `token_hash`). Se inválido, revogado, vencido ou `'teste'` em produção, devolve `404` `{ error: { code: 'LINK_INVALIDO', message: 'Link inválido ou expirado.' } }`. |
| `GET /api/demo/links` | `{ bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] }` | `404` fora de desenvolvimento/teste. Lista metadados dos links recentes do espaço ativo (nunca token nem hash) e a responsável de demonstração disponível para gerar link. |
| `POST /api/demo/links` | `{ bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] }` | `404` fora de desenvolvimento/teste. Chama `nucleo.gerarLink` com `finalidade: 'teste'` para a pessoa informada (ou responsável padrão do espaço) e devolve `201` com `{ id, url: '/l/' + token, expiraEm }` uma única vez. |
| `POST /api/demo/links/:id/revogar` | `{ bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] }` | `404` fora de desenvolvimento/teste. Chama `nucleo.revogarLink` no espaço ativo e devolve `200` com `{ id, revogadoEm }` (ou `404` se inexistente no espaço). |

A cobertura de rotas (`src/servidor/autorizacao.test.ts`) continua 100% fechada, sem nenhuma exceção fora do registro.

## 7. Fluxo do token: do navegador ao banco (e sanitização)

1. **Geração (`nucleo.gerarLink`):**
   - Gera 32 bytes criptograficamente aleatórios com `crypto.getRandomValues(new Uint8Array(32))` e codifica em `base64url` sem padding (43 caracteres, 256 bits de entropia).
   - Calcula `tokenHash = SHA-256(token)` em hex minúsculo via `crypto.subtle.digest('SHA-256', ...)`.
   - Grava apenas `tokenHash` em `public.links_acesso` dentro da transação de `app_usuario`; retorna `{ id, token, url: '/l/' + token, expiraEm }` uma única vez.
2. **Abertura da página pública (`/l/:token`):**
   - `wrangler.toml` mantém `run_worker_first = ["/api/*", "/webhooks/*"]` nos 3 ambientes: **`/l/*` fica fora do `run_worker_first`** e é servido como asset estático (`index.html`), nunca passando pelo Worker nem pelos seus logs.
   - `public/_headers` (copiado para `dist/web/_headers` no build) declara:
     ```text
     /l/*
       Referrer-Policy: no-referrer
       Cache-Control: no-store
       X-Robots-Tag: noindex, nofollow
     ```
   - `vite.config.ts` adiciona `/^\/l(?:\/|$)/` em `workbox.navigateFallbackDenylist` para que navegações `/l/*` nunca sejam interceptadas pelo Service Worker em cache, recebendo sempre os headers dos assets estáticos.
3. **Limpeza da URL e chamada à API (tela pública sob demanda `src/web/link-publico.tsx`):**
   - Carregada via `React.lazy(() => import('./link-publico'))` para não pesar no pacote inicial.
   - Montada fora de `RotaAutenticada` e sem disparar `GET /api/auth/sessao` (o responsável não tem conta).
   - Ao montar, lê o parâmetro `token`, guarda em memória (`useRef`) e executa `window.history.replaceState(null, '', '/l')` **antes** de chamar `POST /api/publico/link` com `{ token }` no corpo JSON.
   - A rota `/l` sem token exibe imediatamente `"Link inválido ou expirado"`.
   - Para qualquer resposta de erro `404` (inválido, revogado ou vencido), exibe a mesma página limpa em 375 px: `"Link inválido ou expirado"`. Para `429`, exibe aviso de limite temporário. Para `200` com `finalidade: 'teste'`, exibe a página de demonstração confirmando que o link pessoal foi validado.
   - Também oferecemos uma tela leve sob demanda `/demo/links` (`demo: true`, `papelMinimo: 'dono'`, `bloco: 'nucleo'`) para gerar, abrir no celular e revogar o link na versão de teste.
4. **Execução no banco (`comTransacaoPublicaResolverLink` em `src/servidor/transacao.ts`):**
   - Abre uma única transação:
     1. `SET LOCAL ROLE app_publico`
     2. Limpa `app.usuario_id`, `app.espaco_id`, `app.link_pessoa_id` com `''` (higiene de pool).
     3. Calcula `tokenHash` no Worker e chama `SELECT espaco_id, pessoa_id, finalidade, alvo_id FROM privado.resolver_link($1)`.
     4. Se encontrou linha, grava na mesma transação `set_config('app.espaco_id', espaco_id, true)` e `set_config('app.link_pessoa_id', pessoa_id, true)` e executa a lógica da finalidade na mesma transação (zero conexões extras).
5. **Igualdade de resposta e proteção contra timing/oráculo:**
   - Mesmo se o corpo tiver token malformado ou curto, o handler sempre calcula SHA-256 e chama `privado.resolver_link(hash)` antes de decidir a resposta, eliminando atalhos que diferenciem token inventado, revogado ou vencido no tempo de resposta.
   - Status (`404`), headers (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`) e corpo (`{ error: { code: 'LINK_INVALIDO', message: 'Link inválido ou expirado.' } }`) são bit a bit idênticos nos três casos.
6. **Zero vazamento em logs e Sentry:**
   - Nenhum `console.*` registra `token`, `tokenHash` ou corpo de `POST /api/publico/link`.
   - `src/lib/sanitizar-sentry.ts` acrescenta `'l'`, `'publico'`, `'link'`, `'links'`, `'revogar'` em `SEGMENTOS_ROTA_PERMITIDOS`. Assim `/l/<token>` vira `/l/:param` e `/api/publico/link` mantém o caminho sem corpo, headers, cookies, breadcrumbs ou extra.

## 8. Rate limit por ambiente (`wrangler.toml`)

Novo binding `LIMITE_LINK_PUBLICO` (30 tentativas inválidas por 60 segundos por IP), com `namespace_id` exclusivo por ambiente, sendo a única adição feita em `wrangler.toml`:

| Ambiente | Seção em `wrangler.toml` | `name` | `namespace_id` | Regra |
|---|---|---|---|---|
| Desenvolvimento | `[[ratelimits]]` | `LIMITE_LINK_PUBLICO` | `2026112701001` | `{ limit = 30, period = 60 }` |
| Teste | `[[env.teste.ratelimits]]` | `LIMITE_LINK_PUBLICO` | `2026112701002` | `{ limit = 30, period = 60 }` |
| Produção | `[[env.producao.ratelimits]]` | `LIMITE_LINK_PUBLICO` | `2026112701003` | `{ limit = 30, period = 60 }` |

- **Aplicação antes do banco:** logo no início de todo `POST /api/publico/link`, antes do SHA-256 e antes de abrir qualquer transação, o handler confere o IP (`CF-Connecting-IP`, ou `'local'` apenas em dev/teste) e chama `LIMITE_LINK_PUBLICO.limit({ key: ip })`. Se o binding faltar ou lançar erro, devolve `503` (fail closed) sem tocar no banco. Se `{ success: false }` (31ª tentativa no mesmo minuto do mesmo IP), devolve `429` com `Retry-After: 60` **sem abrir transação**.
- Nos testes unitários e E2E, injeta-se um binding falso em memória que replica a semântica da Cloudflare (`limit = 30`, janela de 60 s), com prova de que a 31ª chamada não abre transação.

## 9. Evidência por critério de aceite

| Critério | Evidência planejada |
|---|---|
| **1.** `gerarLink` devolve o link uma única vez, e o banco grava só o hash do token. | Teste em `src/blocos/nucleo/links.test.ts`: `gerarLink` retorna `token` base64url (32 bytes = 43 chars) e `url: '/l/' + token`; consulta direta em `public.links_acesso` prova que `token_hash` é o SHA-256 hex do token, o token bruto não aparece em nenhuma coluna, e `GET /api/demo/links` nunca devolve o token nem o hash. |
| **2.** Um link revogado mostra `"Link inválido ou expirado"`, a mesma página de um token inventado. | Teste de API (`src/blocos/nucleo/links.test.ts`): token inventado, revogado e expirado devolvem status `404` e corpo JSON idênticos; teste de componente (`src/web/link-publico.test.tsx`) e E2E Playwright (`e2e/links.spec.ts` a 375 px) abrindo link revogado e link inventado e verificando exatamente a mesma tela `"Link inválido ou expirado"` e URL limpa para `/l` via `history.replaceState` antes do `POST`. |
| **3.** A 31ª tentativa inválida no mesmo minuto vinda do mesmo IP recebe `429`. | Teste em `src/blocos/nucleo/links.test.ts`: 30 chamadas inválidas com o mesmo `CF-Connecting-IP` recebem `404`, a 31ª recebe `429` com `Retry-After: 60`; chamadas válidas não consomem o limite; outro IP continua recebendo `404`; sem binding de rate limit devolve `503` (fail closed). |
| **4.** Pelo papel `app_publico`, um link de uma pessoa do espaço A não consegue ler nada do espaço B, conferido pelo teste de isolamento. | Extensão de `tests/isolamento/motor.ts` e `tests/isolamento/papeis-publico.test.ts` (ou `papeis-sistema.test.ts`): confere propriedades do papel `app_publico` (`NOLOGIN`, `NOINHERIT`, `NOBYPASSRLS`, 0 tabelas próprias, 0 grants em `auth`/`public`/`privado`), prova que com `(espacoA, pessoaA1)` na sessão qualquer leitura direta em tabelas do espaço B (e de A) falha com `42501`, e valida que `privado.resolver_link` só é executável por `app_publico` e devolve apenas o vínculo daquele token. |
| **5.** Cada uso do link atualiza `ultimo_uso_em`. | Teste em `src/blocos/nucleo/links.test.ts`: antes do uso `ultimo_uso_em` é `null`; após 1º uso via `POST /api/publico/link` fica preenchido; após 2º uso avança para timestamp mais recente; uso inválido/revogado não altera `ultimo_uso_em`. |

**Verificações adicionais obrigatórias:**
- Teste de configuração estática verificando que `/l/*` **não** está em `run_worker_first` dos 3 ambientes do `wrangler.toml` e que `public/_headers` (e `dist/web/_headers` após build) contém `Referrer-Policy: no-referrer` para `/l/*`.
- Teste em `src/lib/sanitizar-sentry.test.ts` cobrindo `/l/<token>` e corpo `{ token }` de `POST /api/publico/link`, provando que nem o token nem o hash escapam.
- Teste em `tests/isolamento/isolamento.test.ts` e `tests/banco/checar-tabelas.test.ts` incluindo `links_acesso` (9 tabelas no `public`, com `espaco_id` e RLS).
- Teste de autoria e RLS de `links_acesso`: `criado_por` sempre preenchido pelo banco (ignora valor injetado), `equipe` não gera nem revoga (`42501` no banco, `403` na rota), `DELETE`/`TRUNCATE` recusados (`42501`), tentativa de "desrevogar" ou alterar `ultimo_uso_em` como `app_usuario` recusada (`42501`).
- Teste em `scripts/preparar-producao.mjs` (ou verificação estática) confirmando `app_publico` em `PAPEIS_ESPERADOS` e no `grant ... with inherit false, set true`.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm checar:tabelas`, `pnpm test:isolamento`, `pnpm build`, `pnpm tamanho` (comparando antes e depois, abaixo de 200 KB gzip) e `pnpm test:e2e`.

## 10. Riscos e mitigações

1. **Vazamento do token em URL, Referer, histórico do navegador, Worker logs ou Sentry:**
   - *Mitigação:* `/l/*` fora de `run_worker_first`; `public/_headers` com `Referrer-Policy: no-referrer` e `Cache-Control: no-store`; `/l/*` fora do `navigateFallback` do Workbox; `history.replaceState(..., '/l')` síncrono antes do `fetch`; envio exclusivo no corpo de `POST /api/publico/link`; allowlist de `sanitizar-sentry.ts` cobrindo `/l/:param` e descartando corpo/extra/breadcrumbs.
2. **Colisão no `motor.ts` por causa do `UNIQUE (token_hash)` global:**
   - *Risco:* `tests/isolamento/motor.ts` hoje só substitui valores em índices únicos compostos com `espaco_id`; ao clonar uma linha de `links_acesso` para o controle positivo de `INSERT`, repetiria `token_hash` (erro `23505`) ou geraria texto fora do formato hex-64 (erro `23514`).
   - *Mitigação:* estender `motor.ts` para reconhecer também índices únicos em colunas `text` sem `espaco_id` e gerar um hash hex-64 determinístico/único válido quando o nome/check for de hash (ou SHA-256 do sufixo aleatório).
3. **Desmontagem da tela `/l/:token` ao limpar a URL com `history.replaceState`:**
   - *Risco:* trocar `/l/<token>` para `/l` pode acionar navegação ou perder o token em memória se o estado estiver acoplado ao parâmetro da rota.
   - *Mitigação:* capturar o token em `useRef` na montagem inicial, chamar `window.history.replaceState(null, '', '/l')` (que não dispara `popstate`) antes do `fetch`, e validar em teste de componente e Playwright E2E que a URL final é `/l` e a tela conclui a resolução normalmente.
4. **Esquecimento do `preparar:producao` antes do deploy em produção:**
   - *Risco:* em produção, `judo_worker` falharia ao executar `SET LOCAL ROLE app_publico` se o grant ainda não tiver sido aplicado.
   - *Mitigação:* atualizar `scripts/preparar-producao.mjs` neste PR e incluir aviso destacado no topo da descrição do PR para Gustavo rodar `pnpm preparar:producao <id-da-hyperdrive>` antes do próximo `pnpm publicar:producao`.
5. **Orçamento de bundle inicial (200 KB gzip) e CPU do Worker (G0):**
   - *Mitigação:* carregar `src/web/link-publico.tsx` e `src/web/demo-links.tsx` sob demanda via `React.lazy`, medir antes e depois com `pnpm tamanho`, e resolver + executar a finalidade em uma única transação/conexão no banco.
