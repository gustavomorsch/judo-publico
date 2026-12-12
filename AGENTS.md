# AGENTS.md: judo

Regras deste repositório para qualquer agente (executor, revisor, Claude, Codex). As skills da fábrica dizem que o `AGENTS.md` manda sobre convenções: onde este arquivo diverge da skill, vale este arquivo. Se um card conflitar com este arquivo, o executor segue este arquivo e registra no PR, na seção "Decisões para o Gustavo", o que do card ficou de fora (desde 29/11 a fábrica não espera aprovação antes do PR; Gustavo decide no PR).

Escrito fora da fábrica (card FUN.0). O executor não altera este arquivo nem `.github/workflows/`. Mudança aqui é pedida ao Gustavo.

## 0. Repositório ativo (decisão de Gustavo em 07/12/2026)

O desenvolvimento, os novos cards, PRs e CI deste projeto passam a usar `gustavomorsch/judo-publico` (https://github.com/gustavomorsch/judo-publico). No Mac de Gustavo, a pasta ativa é `/Users/gustavomorsch/Projects/judo-publico`.

`gustavomorsch/judo` e `/Users/gustavomorsch/Projects/judo` ficam como histórico privado para consulta. Não abrir novos PRs, enviar commits ou implementar cards no antigo por padrão. O board de coordenação continua sendo `judo`; referências a esse nome não autorizam publicar no repositório antigo. Confirme que o origin da worktree aponta para `gustavomorsch/judo-publico` antes de qualquer push.

O público começou com histórico independente para preservar a privacidade do anterior. Não fazer merge, cherry-pick, importação de branches ou push de histórico do privado para o público. Alterações pendentes no privado só podem ser reaplicadas como conteúdo revisado, em commits novos do público, após conferir compatibilidade e exposição.

Novos commits de Gustavo usam exclusivamente `66748607+gustavomorsch@users.noreply.github.com` como autor e committer. Confira ambos antes de publicar; não reescreva histórico nem altere configuração global sem pedido correspondente.

No Mac, leia também `ORIENTACOES-LOCAIS.md`, se existir. Os arquivos locais de entrada de Claude e Gemini apontam para estas mesmas regras. `.contexto/` e `.agents/skills/` são atalhos privados de contexto e ferramentas, não conteúdo para publicar. Não copiar segredos, logs privados ou arquivos de ambiente do antigo para o público. A migração do código não configura automaticamente os acessos de prévia na Neon/Cloudflare nem autoriza deploy.

## 1. O que é

Plataforma de gestão do dia a dia para empreendedor individual e microempresa, montada em blocos, pensada a partir de uma escola de judô infantil (o caso de referência). Projeto da Rahz Comunicação.

Este repositório começa pela **fundação da plataforma** (cards FUN.0 a FUN.12): é a prova da stack nova. Depois vêm os blocos da V0 em diante.

O plano fica no Drive da fábrica. Dentro do container, em `/fabrica/entrada/judo/`:

| Arquivo | O que tem |
| --- | --- |
| `planejamento.md`, **seção 3** | Regras que valem para todos os cards (tela, dados, código, fábrica) |
| `planejamento.md`, **seção 5** | Vocabulário técnico: nome de cada tabela, bloco e card que a cria |
| `planejamento.md`, seção 2 | Premissas (PR-n) citadas nos cards |
| `historias-fundacao.md` | Os cards da fundação, com a ordem e as levas |
| `produto-4-stack-e-arquitetura.md` | A stack e a arquitetura (seções 2, 4 e 6) |

O card do Kanban traz o Contexto necessário; este arquivo traz o que vale para todos; o guia da stack (seção 3) traz o como fazer na tecnologia. Se o card e o planejamento divergirem, vale o card e o executor avisa no PR.

## 2. Comandos

| Comando | O que faz |
| --- | --- |
| `pnpm install --frozen-lockfile` | Instala exatamente o que está no lockfile |
| `pnpm typecheck` | `tsc --noEmit`, TypeScript `strict` |
| `pnpm lint` | ESLint, incluindo a regra de fronteira entre blocos |
| `pnpm test` | Vitest: unidade, componente e banco (PGlite em memória, migrations aplicadas do zero) |
| `pnpm test:isolamento` | Teste de isolamento entre espaços em `tests/isolamento/`, com os quatro usuários da seção 4 |
| `pnpm test:e2e` | Playwright em `e2e/`, no projeto "celular" (375 x 812), inclusive sem rede |
| `pnpm build` | Build das telas (Vite, PWA) e do Worker; tem de passar sem nenhuma variável de ambiente |
| `pnpm tamanho` | Reprova o pacote inicial das telas acima do teto (250 KB comprimidos, temporário na fase de teste com o professor; volta a 200 KB antes de usuários reais) |
| `pnpm db:gerar` | Drizzle Kit: gera a migration SQL em `drizzle/` a partir dos `esquema.ts` |
| `pnpm checar:tabelas` | Depois das migrations, reprova tabela do schema `public` sem `espaco_id` ou sem RLS (exceto as globais de `scripts/tabelas-globais.ts`) |
| `pnpm db:migrar` | Aplica as migrations de `drizzle/` no banco de `DATABASE_URL` (versões de teste e produção). Não é usado pela fábrica |
| `pnpm preparar:producao` e `pnpm publicar:producao` | Só no Mac do Gustavo (FUN.7): preparam o banco de produção e publicam a produção. Nunca na fábrica |

Os nomes acima são os que o CI procura: não renomear. Um comando que ainda não existe é criado pelo card que precisa dele (FUN.1 cria os de app, FUN.2 os de banco, FUN.3 o de isolamento).

Versões fixadas: Node em `.nvmrc`; pnpm no campo `packageManager` do `package.json`. Atualizar versão é card próprio.

### Execução local e Hermes (decisão de Gustavo em 30/11/2026)

Implementação, revisão e testes rodam **no Mac**, com `mise exec --`. O PGlite executa os testes de banco localmente, sem Docker. **Hermes é somente Kanban e histórico de coordenação deste projeto**: consultar cards e comentários, conferir concorrência, reservar para `local` e registrar PR, SHA, revisão e conclusão após merge confirmado. Não acionar agentes/modelos do Hermes, criar worktrees de código na VPS, instalar ferramentas ou executar testes/build no container para validar cards. Esta decisão substitui as orientações históricas de execução no container, inclusive nas skills e no guia da stack, para este fluxo local.

No fluxo local, a revisão independente ocorre antes do primeiro push e da abertura do PR, salvo pedido explícito de Gustavo. O executor entrega commit local, branch, base com SHA, caminho e evidências; outra sessão revisa o SHA em worktree separada. Após aprovação local, o executor publica o mesmo SHA e acompanha o CI. Correção posterior volta à revisão local antes de novo push. Aprovação local não substitui CI verde no SHA publicado nem autoriza merge. Esta decisão de 06/12/2026 substitui o fluxo anterior de abrir PR antes da revisão.

Antes de pedir revisão, o executor roda no Mac `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm checar:tabelas` e `pnpm test:isolamento` (os que já existirem), sempre pelo `mise exec --`, e registra no PR o resultado de cada um. Build e tamanho também devem passar; mudanças de tela incluem Playwright após o build. Teste de banco escrito mas não executado não conta como aprovado. Se faltar Chromium ou outro requisito local, registrar a limitação e usar o CI existente, sem transferir a execução para a VPS.

Se um card precisar da conexão de teste da Neon e ela não estiver disponível no ambiente local autorizado, pedir somente o acesso necessário. Não buscar credenciais no Hermes nem imprimir seus valores. Nenhuma credencial ou dado de produção entra na implementação, nos testes ou no CI dos PRs.

### Economia de contexto e acompanhamento

- Ler integralmente este arquivo no início da sessão e guardar as regras no contexto. Reler somente se o arquivo mudar, houver troca de base com mudança nas instruções ou faltar contexto após uma compactação.
- Ler o card, seus comentários e as referências necessárias uma vez; depois consultar trechos específicos. Carregar apenas as skills relevantes e reutilizar as já lidas. Não despejar repetidamente documentos completos, logs ou snapshots gerados no contexto.
- Desenvolver com testes dirigidos ao comportamento alterado. Executar os checks exigidos antes do repasse; depois de aprovados, repetir apenas quando mudança, falha ou risco concreto justificar. Não duplicar a mesma suíte no Mac e na VPS.
- Acompanhar cada execução de CI por um único caminho: uma espera automática ou consultas espaçadas, por padrão a cada 3 a 5 minutos. Não combinar watcher com consultas manuais repetidas nem consultar o CI a cada atualização da conversa. Inspecionar somente o log da etapa que falhou; guardar logs extensos em arquivo e trazer ao contexto apenas o diagnóstico e o resumo.
- Registrar evidências com comando, resultado e SHA. Um commit novo invalida o parecer anterior; indicar quais evidências continuam aplicáveis e conferir os checks do novo SHA. Economia de tokens não autoriza omitir checks obrigatórios, afrouxar asserções ou dispensar revisão independente.

### CI (`.github/workflows/ci.yml`)

Roda em todo PR e em todo push na `main`. Cada passo só roda quando o que ele precisa existe:

- `package.json` → install, typecheck, lint, test e build;
- script `checar:tabelas` → `pnpm checar:tabelas`;
- script `test:isolamento` → `pnpm test:isolamento`;
- script `tamanho` → `pnpm tamanho` (depois do build);
- script `test:e2e` → instala o Chromium do Playwright e roda `pnpm test:e2e` (depois do build);
- Gitleaks (segredos no histórico da versão conferida) e Semgrep (`p/default`) sempre.

O resumo de cada execução mostra o que rodou e o que foi pulado. Nenhuma credencial entra no CI dos PRs.

Falha de infraestrutura do runner, que não tem a ver com o código (download que caiu, runner sem espaço): a chave da fábrica não pode mandar rodar de novo. Faça um commit vazio (`git commit --allow-empty -m "ci: roda de novo após falha do runner"`) e envie, uma vez só. Se falhar de novo, bloqueie com o link da execução.

### Variáveis de ambiente

Todas listadas em `.env.example` com valor vazio, à medida que os cards as criam. Nenhum valor entra no repositório, nem os de teste. Localmente, o Wrangler lê `.dev.vars`, que está no `.gitignore` e nunca vai para o PR.

| Variável | Onde vale | Card |
| --- | --- | --- |
| `DATABASE_URL` | Desenvolvimento e testes contra a Neon (branch `dev`) | FUN.2 |
| `HYPERDRIVE` (binding do Wrangler) | Worker de produção (login `judo_worker`); nas versões de teste, `DATABASE_URL` cifrada como secret da versão (`pr-<n>`) | FUN.2, FUN.7 |
| `BETTER_AUTH_SECRET`, `RESEND_API_KEY` | Login | FUN.4 |
| `WEBHOOK_TESTE_SEGREDO` | Origem de teste dos webhooks | FUN.9 |
| `SENTRY_DSN` e as chaves de leitura de consumo da Neon e da Cloudflare | Avisos de operação | FUN.11 |

### Versões de teste e publicação (FUN.7, fora da fábrica)

- **Versão de teste por PR** (`.github/workflows/versao-teste.yml`): branch `pr-<n>` no projeto `judo-teste` da Neon, migrations, seed de demonstração e uma versão do Worker `rahz-escola-teste` em `https://pr-<n>-rahz-escola-teste.mtdmanagement.workers.dev`. O Cloudflare Access está pendente (débito F-16); até lá, a proteção da prévia é o login por código. Fechar o PR apaga a branch. No GitHub: segredos `NEON_API_KEY` (chave da Neon restrita ao projeto `judo-teste`), `CLOUDFLARE_API_TOKEN` (só `Workers Scripts: Edit` e `Account Settings: Read`) e `SEED_EMAIL_OPERADOR`; variáveis `NEON_PROJECT_ID_TESTE` e `CLOUDFLARE_ACCOUNT_ID`.
- **Produção**: sem o GitHub Pro, nenhum segredo de produção fica no GitHub. O Gustavo publica no Mac com `pnpm publicar:producao`, que confere a `main` e o CI verde, confere o binding `HYPERDRIVE`, aplica as migrations (e para se falharem) e só então faz `wrangler deploy --env producao`. A conexão de dono da produção fica no Porta-chaves do macOS (`judo-producao-banco-dono`). O Worker usa o login `judo_worker` pela Hyperdrive (sem cache): sem `BYPASSRLS`, sem ser dono de nada, sem herança (`NOINHERIT`), só pode virar `app_usuario`, `app_auth` e `app_sistema`.
- A configuração principal do `wrangler.toml` é o desenvolvimento local (`rahz-escola-dev`): um `wrangler deploy` sem `--env` nunca publica por cima da produção. `/api/saude/banco` responde `404` fora de `desenvolvimento` e `teste`.

## 3. Stack e nomes deste projeto

**Stack: `vite-hono-neon`.** As skills da fábrica não sabem de tecnologia: elas dizem o que fazer e o que conferir. O como fazer nesta stack (espaço ativo, `comTransacao`, papéis do banco, migrations com Drizzle, rotas Hono, telas com TanStack Query, PGlite, Playwright sem rede, checklist de segurança) está no guia:

- no container: `/opt/data/fabrica/stacks/vite-hono-neon/GUIA.md`;
- para descobrir sem decorar: `python3 <qualquer skill fabrica com scripts>/scripts/fabrica_projeto.py`.

Este arquivo manda sobre o guia. O guia está em prova: o que um card provar ou corrigir volta para ele, pelo Gustavo.

O `fabrica.toml` da raiz diz aos scripts da fábrica (`checar_backend.py`, `varrer_seguranca.py`, `guardas_diff.py` e os outros) a stack e os nomes deste projeto. O executor não altera o `fabrica.toml`: mudança é pedida ao Gustavo.

Nomes deste projeto (o vocabulário completo está na seção 5 do `planejamento.md`):

| O quê | Nome |
| --- | --- |
| Espaço (a escola) e quem acessa | `espacos`; `membros`, com chave `(espaco_id, usuario_id)` e `papel` em `dono`, `equipe`, `rahz` |
| Coluna do espaço | `espaco_id` |
| Datas | `criado_em`, `atualizado_em` |
| Papéis do banco | `app_usuario` (pedidos), `app_sistema` (agendador e webhooks); nenhum com `BYPASSRLS` |
| Schema técnico | `privado` (`e_membro`, `definir_atualizado_em`, `impedir_troca_de_espaco`, `avisos_recebidos`) |
| Contexto e isolamento | `nucleo.obterContexto()` (FUN.5), `comTransacao(contexto, fn)` (FUN.3), `nucleo.registrarEvento` (NUC.1) |
| Espaço ativo | cookie `espaco_ativo` |

Regras deste projeto, além das do guia:

- **Usuário nunca grava em `eventos`.** Eventos são gravados pela camada de serviço, na mesma transação da mudança. `dados` nunca leva nome, e-mail, telefone ou texto de observação: só IDs e os campos que mudaram.
- `espaco_id` não muda depois de gravado (gatilho, com teste).
- As únicas tabelas globais do `public` (sem `espaco_id`, só leitura) são `feriados` (AGD.8) e `datas_comemorativas` (CNT.2), declaradas em `scripts/tabelas-globais.ts`.
- Equipe nunca vê dinheiro nem observação de saúde de aluno fora das turmas em que é titular.

## 4. Regras de todo card

As completas estão no `planejamento.md`, seção 3. As que mais pegam:

**Tela**
- Texto de tela em português do Brasil. Nunca usar travessão (o traço longo) em tela, PR, commit ou documento: vírgula, ponto, dois-pontos ou parênteses.
- Termos do nicho só pelo dicionário (`t('cliente')` mostra "aluno"). Nenhum "aluno", "turma" ou "faixa" escrito direto no código de um bloco.
- Toda tela tem os quatro estados: vazio, carregando, erro e sucesso. Erro nunca aparece como lista vazia.
- Em 375 px de largura, nenhuma tela tem rolagem horizontal.
- Datas no fuso do espaço (padrão `America/Sao_Paulo`), formato `14/11/2026 14:30`. Valores no formato `R$ 4.500,00`.
- Cores só pelos tokens do tema (os do shadcn mais `success` e `warning`).

**Dados**
- Toda leitura e gravação passa por `nucleo.obterContexto()` e `comTransacao` (depois da FUN.5; antes disso, pelo que o card disser).
- Tabela nova: `espaco_id`, chave `(espaco_id, id)`, chaves estrangeiras compostas, RLS e teste de isolamento no mesmo card. A checagem do CI reprova tabela sem isso.
- Testes de isolamento sempre com quatro usuários: dono do espaço A, equipe do espaço A, dono do espaço B e um usuário membro dos dois espaços.
- Toda rota declara o papel mínimo, e o teste confere que o papel abaixo recebe 403.
- Dinheiro em centavos (inteiro). Valor não informado fica vazio e aparece como "Valor não informado".
- Momentos em `timestamptz` (UTC); o dia de um compromisso em `date`, no fuso do espaço.
- Migration aplicada não se edita. Toda mudança é compatível com a versão anterior (primeiro acrescenta, depois remove).
- Todo card que cria tabela acrescenta os seus dados ao seed de demonstração. O seed nunca roda em produção.

**Código**
- Toda saída para fora (mensagem, cobrança, chamada a provedor) é uma tarefa no banco com chave de idempotência (FUN.8).
- Toda entrada de fora (webhook) confere a assinatura, grava o aviso bruto com o ID externo como chave única e processa numa tarefa (FUN.9).
- Nenhum pedido passa de 10 ms de CPU no Worker. Trabalho pesado (PDF, imagem) é feito no celular.
- Nenhum dado pessoal em log, em mensagem de erro ou no Sentry: só IDs.
- Dependência nova: listar no PR, com a licença.

**Armadilhas já vistas** (cards de 27 a 29/11, feitos fora da fábrica; detalhes em `docs/decisoes/`)
- `SELECT ... FOR UPDATE`, `FOR SHARE` ou `FOR KEY SHARE` aplica a política de UPDATE da tabela. Um papel que lê mas não atualiza (a equipe em `grupos`, por exemplo) recebe zero linhas, e o erro aparece como "não encontrado". Não trave linha de tabela que o papel não atualiza: a FK composta já trava a chave ao inserir, e a UNIQUE resolve a corrida (PES.4, DOC.1).
- `CHECK (coluna in (...))` aceita NULL. Quando o valor é obrigatório, use `NOT NULL` ou `coluna is not null` no próprio CHECK (AGD.5).
- Teste nunca depende do dia em que roda: nada de "28/11" fixo. Calcule a data e o rótulo a partir do dia real (por exemplo, `formatarCabecalhoDia(hoje)`) ou fixe `agora` nas dependências do app. O e2e da chamada quebrou na virada do dia (DOC.2).
- A checagem de vocabulário de nicho (`checar:termos`) lê também nomes de variável e função em `src/blocos/` e `src/encaixes/`: uma função chamada `turma` reprova. Use nomes neutros (`grupo`) e o texto por `t()` (PES.6).
- Tela importa só de `src/lib/` e do registro `src/web/blocos.tsx`, nunca o `index.ts` de um bloco: ele leva tabela e serviço do servidor para o pacote do navegador (PRE.1).
- Tabela com UNIQUE além de `(espaco_id, id)`: o motor de isolamento (`tests/isolamento/motor.ts`) clona uma linha para o controle positivo de INSERT e colide com a UNIQUE. Acrescente o caso da tabela no motor (há exemplos para `relacoes`, `vinculos`, `termos`, `termo_versoes` e `aceites`).
- Papel `app_publico` (link sem login): nunca recebe acesso a `pessoas` nem a `relacoes`. O que ele precisa ver sai por função `SECURITY DEFINER` em `privado` que lê `app.link_pessoa_id` (por exemplo, `privado.criancas_do_link()`, só com o primeiro nome). Grant novo para ele entra na lista de `tests/isolamento/papeis-publico.test.ts` (DOC.2).
- Rota nova, inclusive pública, entra em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`); a pública também na lista de `src/servidor/autorizacao.test.ts`. Segmento novo de URL entra em `src/lib/sanitizar-sentry.ts`.
- Bloco novo que cria tabela também atualiza as listas fixas de tabelas e blocos nos testes (`tests/banco/checar-tabelas.test.ts`, `tests/banco/seed-demo.test.ts`, `tests/isolamento/isolamento.test.ts` e `tests/isolamento/papeis-sistema.test.ts`) e o snapshot citado em `tests/banco/esquema.test.ts` (NIV.1, DOC.1).
- Conhecido e ainda aberto: o teste "atualiza atualizado_em por gatilho" de `src/blocos/pessoas/pessoas.test.ts` falha às vezes na suíte completa (duas gravações no mesmo milissegundo). Passa sozinho; não é regressão do card.

## 5. Estrutura e blocos

Do documento 4, seção 4.2:

```
src/
  blocos/<bloco>/       um bloco por área: nucleo, pessoas, agenda, presenca...
    esquema.ts          tabelas do bloco (Drizzle), só dele
    servico.ts          funções públicas, com as regras
    eventos.ts          o que avisa e o que escuta
    rotas.ts            a API do bloco (Hono)
    encaixes.ts         cartões que contribui para Hoje, Ficha, Painel
    indicadores.ts      indicadores que oferece
    config.ts           o que o pacote configura; rotinas do agendador
    index.ts            a única porta de entrada para os outros blocos
  encaixes/             telas compartilhadas (Hoje, Ficha, Painel)
  pacotes/artes-marciais/   dicionário, faixas, configurações iniciais
  web/                  casca da PWA, rotas, service worker, fila sem sinal (web/fila/)
  servidor/             app Hono, autenticação, webhooks, agendador
  components/ui/        componentes do shadcn/ui
drizzle/                migrations SQL geradas pelo Drizzle Kit
scripts/                checar-tabelas, tabelas-globais.ts, administração de teste
tests/banco/            preparação do PGlite e testes de banco
tests/isolamento/       teste de isolamento genérico e o vazamento proposital
e2e/                    Playwright
```

- Um bloco usa o outro só pelo `index.ts` dele e nunca lê as tabelas de outro bloco. O lint barra import do interior de outro bloco.
- Nomes técnicos genéricos e em português (`pessoas`, `compromissos`, `niveis`), como no vocabulário da seção 5 do planejamento. Nome novo entra lá primeiro.
- Pacote de nicho é configuração, não cópia de código.

## 6. O que fica fora dos agentes

- `.github/workflows/`, `AGENTS.md`, `fabrica.toml` e as linhas de segredo do `.gitignore` (`.env*`, `.dev.vars`).
- Contas, segredos e variáveis da Cloudflare, da Neon, do Resend, do Sentry e do GitHub.
- Merge na `main`: só o Gustavo.
- Dados reais: nenhum agente acessa o banco de produção.
