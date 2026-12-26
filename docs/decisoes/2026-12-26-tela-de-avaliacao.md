# Decisão: Tela de avaliação (REP.1)

- **Data:** 2026-12-26 (atualizado após revisão local do SHA `19ceac63d97333df76649c3bc78d903fda786913` e integração sobre NIV.3)
- **Card:** REP.1 (adiantado da V3 por autorização explícita do Gustavo), bloco `reputacao`
- **Status:** Implementado e integrado localmente sobre `689a254ab2c571585f7f60d91f550a5b141e7c80` (NIV.3, que já contém AGD.9), aguardando revisão independente local do novo SHA
- **Reserva no Hermes:** pendente (sessão local sem acesso ao Hermes; registrar após o repasse)
- **Superfície sensível:** Rotas públicas (`/api/publico/avaliacao*`, `/e/<apelido>/avaliar`), link pessoal sem senha (`finalidade = 'avaliacao'`), papel `app_publico`, gatilhos `BEFORE INSERT`, RLS, LGPD, `public/_headers`, `vite.config.ts` (`navigateFallbackDenylist`) e migrations (`0139` e `0140`).
- **Relacionadas:** NUC.10 (`2026-11-27-links-pessoais.md`), DOC.2 (`2026-11-29-aceite-pelo-link.md`), RET.3 (`2026-12-25-pesquisa-de-saida.md`), GES.4 (`2026-12-24-metas-com-ritmo.md`), NIV.3.

## 1. Objetivo

Permitir que qualquer cliente avalie a experiência (nota de 1 a 5 e comentário opcional) numa página pública com a marca da escola, entrando pelo link pessoal ou pelo link geral (`/e/<apelido>/avaliar`), e convidar todos os respondentes, com qualquer nota, a avaliar no Google (premissa PR-22), registrando o clique no botão.

## 2. Escopo e escolhas

### 2.1 Avaliação sem filtro (PR-22) e endereço do Google

- **Sem filtro por nota:** após o envio, toda pessoa que responde (nota 1, 2, 3, 4 ou 5) vê exatamente o mesmo agradecimento, o mesmo estilo visual e o mesmo botão `"Avaliar no Google"`. O componente da tela (`src/web/avaliacao-publica.tsx`) nem sequer armazena a nota no estado de agradecimento, impedindo por construção qualquer variação de texto ou destaque conforme a nota.
- **Reabertura do link pessoal já respondido:** quando o link pessoal já foi respondido (ao reabrir ou ao receber `409`), a página exibe `"Obrigado, sua avaliação já foi registrada"` e também mostra o botão `"Avaliar no Google"` (quando configurado). Esse botão apenas abre o Google em nova aba, sem criar mecanismo paralelo de registro de clique sem o `cliqueToken` da resposta original.
- **Configuração restrita à Rahz:** o endereço do perfil do Google (`espacos.url_avaliacao_google`) e o apelido público do espaço (`espacos.apelido`) só podem ser alterados pelo papel `rahz`, via `PATCH /api/reputacao/configuracao` (`bloco: 'nucleo'`, `papelMinimo: 'rahz'`) com revalidação obrigatória na função SQL `privado.definir_config_reputacao_espaco`. Dono e equipe recebem `403` na rota e `42501` no banco.
- **Validação estrita e alinhada do endereço do Google:** aceita apenas `https://`, sem usuário/senha, sem porta customizada, sem espaços ou caracteres de controle, até 500 caracteres, na mesma lista fechada de 10 domínios em TypeScript (`src/lib/reputacao.ts`) e no `CHECK` do banco (`espacos_url_avaliacao_google_valida`): `g.page`, `maps.app.goo.gl`, `google.com`, `www.google.com`, `search.google.com`, `maps.google.com`, `business.google.com`, `google.com.br`, `www.google.com.br` e `maps.google.com.br`. Recusa também caminhos `/url` e `/amp` (em qualquer caixa ou com barras repetidas) em ambos os níveis, além do encurtador genérico `goo.gl`.
- **Sem endereço do Google configurado:** a página grava a avaliação normalmente, mostra o agradecimento completo e omite o botão `"Avaliar no Google"`, sem exibir botão quebrado nem erro. O envio devolve `urlGoogle: null` e `cliqueToken: null`.

### 2.2 Bloco novo `src/blocos/reputacao` seguindo o padrão de `gestao`

- O bloco `src/blocos/reputacao` não entra em `BLOCOS` nem em `espacos.blocos_ligados`.
- Todas as rotas autenticadas (`/api/reputacao/avaliacoes`, `/api/reputacao/pedidos`, `/api/reputacao/configuracao`) ficam classificadas em `bloco: 'nucleo'` no `CLASSIFICACAO_ROTAS`.

### 2.3 Duas entradas públicas, limite de corpo e PWA

- **Link pessoal (`/l/<token>`, finalidade `avaliacao`):**
  - Reaproveita o mecanismo de `links_acesso` e `app.link_finalidade` do RET.3 (`0134`), com prazo padrão e máximo de 30 dias.
  - Link de outra finalidade não lê contexto nem grava avaliação (`404` idêntico ao de link inválido na API e zero linhas / `42501` na RLS de `app_publico`).
  - A resposta única é garantida pelo índice único parcial `avaliacoes_espaco_pedido_uidx` (`UNIQUE (espaco_id, pedido_id) WHERE pedido_id IS NOT NULL`) com `ON CONFLICT DO NOTHING`, devolvendo `409` com `"Obrigado, sua avaliação já foi registrada"` inclusive em dois envios simultâneos.
- **Link geral (`/e/<apelido>/avaliar`):**
  - Nova coluna `espacos.apelido` (`text`, anulável, única via `espacos_apelido_unique`, validada entre 3 e 60 caracteres no padrão `^[a-z0-9]+(?:-[a-z0-9]+)*$`).
  - As quatro rotas públicas de avaliação (`POST /api/publico/avaliacao`, `POST /api/publico/avaliacao/contexto`, `POST /api/publico/avaliacao/geral` e `POST /api/publico/avaliacao/clique-google`) aplicam `limitarLinkPublico` (30 req/min por IP, falha fechada) e `bodyLimit` antes da leitura do JSON (4 KB para envios com comentário, 1 KB para contexto e clique, devolvendo `413`).
  - Apelido malformado ou inexistente devolve o mesmo `404` (`"Página de avaliação não encontrada."`), sem revelar existência ou nomes de outras escolas.
  - `public/_headers` inclui `/e/*` (`Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`) e `vite.config.ts` inclui `/^\/e(?:\/|$)/` em `navigateFallbackDenylist`.

### 2.4 Gatilhos separados (`SECURITY DEFINER` vs `SECURITY INVOKER`), `app_publico` e clique no Google

- **Correção dos gatilhos `BEFORE INSERT`:** funções de validação cruzada entre tabelas (`privado.validar_pedido_avaliacao` e `privado.validar_avaliacao`) permanecem `SECURITY DEFINER` apenas para consultar `public.links_acesso` e `public.pedidos_avaliacao`. A fixação de `enviado_em`, `respondido_em`, `criado_em`, `atualizado_em`, `clicou_google` e `clicou_google_em` foi separada em gatilhos `BEFORE INSERT` com funções `SECURITY INVOKER` (`privado.fixar_pedido_avaliacao` e `privado.fixar_avaliacao`), com `SET search_path = ''` e `REVOKE ALL` de `PUBLIC` e dos papéis da aplicação. Assim `current_user` reflete o papel real (`app_usuario`, `app_publico`, `app_sistema`) e impede forjar datas ou `clicou_google = true`, preservando o caminho do dono do banco usado pelo seed e por `privado.registrar_avaliacao_geral`.
- **`app_publico` mínimo:** sem acesso direto a `pessoas`, `relacoes`, `espacos` ou `pedidos_avaliacao`, e sem `UPDATE` nem `DELETE` em nenhuma tabela. As operações públicas usam funções estreitas `SECURITY DEFINER` com `SET search_path = ''` e `GRANT EXECUTE` exclusivo para `app_publico`.
- **Clique no Google e retentativa:** `cliqueToken` aleatório de 32 bytes (armazenado apenas como hash SHA-256 em `avaliacoes.clique_token_hash`), sem expor `avaliacoes.id`. Na interface (`src/web/avaliacao-publica.tsx`), `cliqueGoogleRegistradoRef` só é marcado após resposta `2xx`, permitindo nova tentativa em caso de falha de rede ou erro não 2xx.

### 2.5 Comentário livre, RBAC e LGPD

- **Comentário livre:** limite de 1.000 caracteres na interface, no Zod e no `CHECK` do banco; caractere nulo (`\u0000`) recusado com `400`; texto puro no React; nunca incluído em `public.eventos`, logs, URL ou Sentry (`src/lib/sanitizar-sentry.ts`).
- **Leitura restrita a dono e rahz:** `equipe` recebe `403` em `/api/reputacao/*` e lê zero linhas por RLS em `pedidos_avaliacao` e `avaliacoes`.
- **LGPD sobre NIV.3 (`0138`):** `pedidos_avaliacao` e `avaliacoes` entram em `privado.fixar_pedido_titular`, `privado.previa_titular`, `privado.apagar_dados_titular_bloco` (`WHEN 'reputacao'`) e `src/servidor/dados-titular.ts` (associado ao bloco `'nucleo'`, sempre ligado), preservando integralmente `itens_elegibilidade`, a contagem de `listas_elegibilidade_itens` e o `DELETE` de `listas_elegibilidade_itens` antes de `progressoes` no bloco `niveis`. No bloco `reputacao` de `apagar_dados_titular_bloco`, os IDs de `pedidos_avaliacao` são guardados em `v_pedidos_avaliacao uuid[]` antes da exclusão para garantir a limpeza de `links_acesso` por `alvo_id`. A exportação omite `clique_token_hash` e avaliações gerais sem pessoa permanecem intactas.

## 3. Modelo de dados e migrations

- **`drizzle/0139_reputacao_avaliacoes.sql`** (gerada pelo Drizzle Kit sobre a `0138` do NIV.3, sem alterar `0135` a `0138`):
  - Acrescenta `apelido` (único e validado) e `url_avaliacao_google` (validada com os 10 domínios e bloqueio de `/url` e `/amp`) em `public.espacos`.
  - Acrescenta `UNIQUE (espaco_id, id)` em `public.links_acesso` (posicionada antes da FK composta de `pedidos_avaliacao`) e atualiza os `CHECK`s de finalidade e prazo (30 dias) para aceitar `'avaliacao'`.
  - Cria `public.pedidos_avaliacao` e `public.avaliacoes` com chaves compostas, FKs compostas, índices e `CHECK`s.
- **`drizzle/0140_rls_reputacao_rep1.sql`** (custom):
  - Habilita RLS, aplica grants mínimos e cria os gatilhos separados (`validar_*` `SECURITY DEFINER` e `fixar_*` `SECURITY INVOKER`), além de `impedir_troca_de_espaco` e `definir_atualizado_em`.
  - Cria políticas RLS, funções `SECURITY DEFINER` estreitas e atualiza o fluxo LGPD a partir da `0138`.

### Como renumerar caso outra migration entre antes na `main`

1. Salve uma cópia de `drizzle/0140_rls_reputacao_rep1.sql` fora de `drizzle/`.
2. Remova `drizzle/0139_reputacao_avaliacoes.sql`, `drizzle/0140_rls_reputacao_rep1.sql`, `drizzle/meta/0139_snapshot.json`, `drizzle/meta/0140_snapshot.json` e as duas entradas finais de `drizzle/meta/_journal.json`.
3. Atualize a branch sobre a nova `main`.
4. Rode `mise exec -- pnpm db:gerar --name=reputacao_avaliacoes` e garanta que `links_acesso_espaco_id_id_unique` fique antes da FK `pedidos_avaliacao_espaco_link_fk`.
5. Rode `mise exec -- pnpm exec drizzle-kit generate --custom --name=rls_reputacao_rep1`, copie a antiga `0140` e confira se alguma migration mais nova alterou as funções de titular.
6. Atualize o número do snapshot em `tests/banco/esquema.test.ts` e as contagens de tabelas em `tests/banco/checar-tabelas.test.ts` e `tests/isolamento/isolamento.test.ts`, e reexecute todos os checks.

## 4. Decisões para o Gustavo

1. **Sem endereço do Google configurado:** a página de avaliação agradece normalmente e não exibe o botão `"Avaliar no Google"`, evitando botão quebrado ou link vazio.
2. **Lista fechada de domínios do Google e bloqueio de redirecionadores:** aceita apenas `https://` em `g.page`, `maps.app.goo.gl`, `google.com`, `www.google.com`, `search.google.com`, `maps.google.com`, `business.google.com`, `google.com.br`, `www.google.com.br` e `maps.google.com.br`, recusando `/url`, `/amp`, credenciais, porta e `goo.gl`, de forma idêntica em TypeScript e no `CHECK` do banco.
3. **Configuração pela Rahz:** `PATCH /api/reputacao/configuracao` (papel `rahz` na rota e na função SQL) e `GET /api/reputacao/configuracao`, `GET /api/reputacao/avaliacoes` e `POST /api/reputacao/pedidos` (papel `dono` e `rahz`), mantendo telas de campanha (REP.4) e recuperação (REP.3) fora do escopo.
4. **Reserva no Hermes:** pendente por ausência de acesso ao Hermes nesta sessão local.
5. **Dependências novas:** nenhuma.

## 5. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: página mostra nota de 1 a 5 e campo de comentário com a marca da escola | `src/blocos/reputacao/reputacao.test.ts`, `src/web/avaliacao-publica.test.tsx`, `e2e/avaliacao.spec.ts` (320 px e 375 px) |
| CA2: depois de responder, todo mundo, com nota 1 ou 5, vê o botão `"Avaliar no Google"` sem mudança de texto ou destaque | `src/blocos/reputacao/reputacao.test.ts`, `src/web/avaliacao-publica.test.tsx`, `e2e/avaliacao.spec.ts` |
| CA3: clique no botão do Google fica registrado na avaliação (só para quem respondeu, sem expor ID, com retentativa após erro) | `src/blocos/reputacao/reputacao.test.ts`, `src/web/avaliacao-publica.test.tsx`, `e2e/avaliacao.spec.ts` |
| CA4: link geral grava sem pessoa e link pessoal grava ligada ao responsável | `src/blocos/reputacao/reputacao.test.ts`, `e2e/avaliacao.spec.ts` |
| CA5: mesmo link pessoal recusa segunda avaliação com 409 `"Obrigado, sua avaliação já foi registrada"` (inclusive sob concorrência) e mantém o botão `"Avaliar no Google"` apenas para abrir o Google | `src/blocos/reputacao/reputacao.test.ts`, `src/web/avaliacao-publica.test.tsx`, `e2e/avaliacao.spec.ts` |
| Correções da revisão e segurança (gatilhos `SECURITY INVOKER` substituindo datas e clique forjados por `app_publico` e `dono`, `bodyLimit` 413 nas 4 rotas públicas, bloqueio de `/url` e `/amp` + domínios alinhados TS/SQL, `/e/` em `vite.config.ts`, limpeza de links por `alvo_id` com `v_pedidos_avaliacao`, preservação LGPD do NIV.3) | `src/blocos/reputacao/reputacao.test.ts`, `src/web/avaliacao-publica.test.tsx`, `src/servidor/autorizacao.test.ts`, `src/servidor/dados-titular.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-publico.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |

## 6. Fora do escopo

- Pedido automático de avaliação (REP.2).
- Nota baixa virando pendente de recuperação (REP.3).
- Tela de campanha com base antiga e QR code (REP.4).
- Leitura de avaliações do Google (INT.7, V4).

## 7. Verificação local

Todos os comandos rodaram no Mac com `mise exec --` e tempos padrão na worktree `/Users/gustavomorsch/Projects/judo-wt/rep1` (base `689a254ab2c571585f7f60d91f550a5b141e7c80`, NIV.3 + AGD.9):

- Reprodução do bug obrigatório (`privado.validar_e_fixar_*` `SECURITY DEFINER` com `current_user`): teste direto de `INSERT` em `pedidos_avaliacao` (`app_usuario` dono) e `avaliacoes` (`app_publico`) falhou antes da correção (preservou `2020-01-01` e `clicou_google = true`) e passou após a separação em gatilhos `SECURITY INVOKER`.
- `mise exec -- pnpm typecheck`: aprovado.
- `mise exec -- pnpm lint`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:termos`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:tabelas`: aprovado (58 tabelas no schema `public`).
- `mise exec -- pnpm db:gerar`: aprovado (`No schema changes, nothing to migrate`).
- `mise exec -- pnpm test:isolamento`: aprovado (28/28 arquivos, 124/124 testes em 51,7 s).
- `mise exec -- pnpm test`: 227/228 arquivos (1.505 testes aprovados, 0 falhas de asserção; apenas 1 `HookTimeoutError` de 10 s no `beforeAll` de `src/blocos/pessoas/segmentos.test.ts` sob paralelismo padrão), revalidado em seguida com 26/26 testes aprovados em 3,3 s (`src/blocos/pessoas/segmentos.test.ts`), totalizando 228/228 arquivos e 1.531/1.531 testes aprovados.
- `mise exec -- pnpm build`: aprovado sem variáveis de ambiente.
- `mise exec -- pnpm tamanho`: aprovado (211,49 KB gzip, teto de 250 KB).
- `mise exec -- pnpm test:e2e`: aprovado (111/111 testes em 1,9 min, celular 375 x 812 e checagem 320 px em `e2e/avaliacao.spec.ts`).

