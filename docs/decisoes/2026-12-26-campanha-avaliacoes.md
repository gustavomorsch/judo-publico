# Decisão: Campanha com a base antiga (REP.4)

- **Data:** 2026-12-26 (atualizado após segunda revisão local do SHA `45409f44a8828d9ef502d6959022b6b64158ee6d`)
- **Card:** REP.4 ("Campanha com a base antiga"), bloco `reputacao`
- **Status:** Implementado e integrado localmente sobre `3abcc9153fd6697dc8c5da1d10d4cf47a8a02e98` (main com AUT.5 e EVT.1 + COM.3), aguardando nova revisão independente local
- **Card no Hermes:** inexistente (instrução explícita para não criar)
- **Superfície sensível:** Envio assistido de dados pessoais, rotina semanal sob `app_sistema`, função estreita `SECURITY DEFINER` (`0145`), trava transacional por espaço, RBAC (`dono`/`rahz`, bloqueio `403` para `equipe`), sigilo de logs/eventos/Sentry.
- **Relacionadas:** REP.1 (`2026-12-26-tela-de-avaliacao.md`), RET.3 (`2026-12-25-pesquisa-de-saida.md`), COM.1 (`2026-12-14-modelos-de-mensagem.md`), COM.2 (`2026-12-17-envio-assistido.md`), AUT.5 (`2026-12-26-registro-de-automacoes.md`), EVT.1 (`2026-12-26-eventos-e-inscricoes.md`), COM.3 (`2026-12-26-conectar-whatsapp.md`).

## 1. Objetivo

Permitir que o dono (e a Rahz) peça avaliações às famílias que já passaram pela escola aos poucos, sem pico, combinando a tela "Campanha de avaliações" (link geral, QR code gerado no celular com baixar e imprimir, texto pronto para grupos e contagem semanal de avaliações) com uma rotina semanal de segunda-feira que abastece a fila de envio assistido com até 15 ex-alunos com telefone.

## 2. Escopo e escolhas

### 2.1 Tela "Campanha de avaliações" (`/avaliacoes/campanha`) e RBAC

- **Acesso restrito a `dono` e `rahz`:** a rota `GET /api/reputacao/campanha` fica classificada em `bloco: 'nucleo'`, `papelMinimo: 'dono'`. Usuários de papel `equipe` recebem `403` na API, não veem o item no menu e são bloqueados na rota web.
- **Link geral e QR code no celular (baixar e imprimir):** o QR code é gerado localmente no navegador com `uqr` (já presente no projeto, sem dependência nova), codificando a URL completa `${window.location.origin}/e/<apelido>/avaliar` em SVG nítido com fundo branco e `ecc: 'M'`. A tela oferece botões para baixar o QR code como SVG pronto (`qrcode-avaliacao-<apelido>.svg`) e para imprimir (`window.print()`), usáveis em 320 px e 375 px sem rolagem horizontal. Na impressão, regras `@media print` restritas ao marcador `[data-impressao-qr-campanha="true"]` ocultam o cabeçalho, o menu, os botões e os demais cartões e geram uma única página A4 contendo apenas o nome da escola, uma chamada curta, o QR code grande e o link, sem alterar a tela normal nem a impressão das outras telas do app.
- **Espaço sem apelido configurado:** quando `espacos.apelido` é `null`, a tela exibe um aviso claro orientando a pedir à Rahz que configure o apelido do espaço, sem renderizar link, QR code nem texto quebrado. Na rotina semanal, a ausência de apelido ou de `APP_URL` apenas registra aviso estruturado com `espacoId` (sem dados pessoais) e não gera mensagens.
- **Texto pronto para grupos e cópia:** montado com o nome do espaço, o link geral e o termo do dicionário (`t('espaco', { artigo: true })`), sem travessão, com botões de copiar link e copiar texto e feedback acessível (`aria-live="polite"`).
- **Nome legível da rotina em Configurações > Automações:** `resolverNomeRotina` em `src/lib/automacoes.ts` traduz `reputacao.campanha_avaliacoes` para `"Preparar campanha de avaliações"`.
- **Quatro estados e celular:** tela implementa carregando, erro com retentativa, vazio (sem avaliações pelo link geral ou sem apelido) e sucesso, sem rolagem horizontal em 320 px e 375 px.

### 2.2 Anonimato do link geral e contagem semanal

- As avaliações recebidas pelo link geral (`/e/<apelido>/avaliar`) são anônimas (`pedido_id IS NULL` e `pessoa_id IS NULL`), conforme REP.1. O sistema não tenta ligar essas respostas a nenhuma pessoa.
- **Limitação registrada:** o sistema conta todas as avaliações recebidas pelo link geral agrupadas por semana (segunda a domingo no fuso do espaço), sem separar quem respondeu a partir da fila semanal de envio assistido de quem abriu o mesmo link por grupos de WhatsApp, cartaz ou QR code. Avaliações de links pessoais (`pedido_id IS NOT NULL`) ficam fora desta contagem.

### 2.3 Rotina semanal de segunda-feira e envio assistido (COM.2)

- **Agendamento no fuso do espaço:** `rotinaCampanhaAvaliacoes` (`tipo: 'reputacao.campanha_avaliacoes'`, `bloco: 'pessoas'`, `quando: 'segunda'`) roda apenas às segundas-feiras no fuso do espaço, usando `APP_URL` para compor o link geral completo no texto da mensagem.
- **Envio exclusivamente pelo envio assistido:** usa `comunicacao.prepararMensagemNoBanco` (`origem: { bloco: 'reputacao', id: null }`, modelo `campanha_avaliacao` adicionado ao pacote `artes-marciais`), sem qualquer integração com a API da Meta.
- **Idempotência, trava transacional por espaço e teto de 15 na própria função SQL:**
  - Cada destinatário recebe chave única `reputacao.campanha_avaliacao:<destinatario_id>` na tabela `public.mensagens`.
  - Dentro da própria função `privado.ex_clientes_campanha_avaliacao_sistema`, uma trava transacional por espaço (`pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_espaco::text, 4404))`) serializa execuções simultâneas do mesmo espaço até o fim da transação da rotina.
  - A própria função conta quantas mensagens da campanha (`reputacao.campanha_avaliacao:%`) já foram preparadas naquela data local (no fuso do espaço) e aplica teto duro de `15` (`LEAST(GREATEST(COALESCE(p_limite, 15), 1), 15) - v_ja_preparadas`). Assim, tanto a chamada repetida da rotina quanto uma chamada direta à função na mesma segunda-feira nunca ultrapassam 15.
  - **Limite do que o PGlite prova:** o teste em `src/blocos/reputacao/campanha.test.ts` prova diretamente via `pg_catalog.pg_locks` (`locktype = 'advisory'`) que a trava transacional é adquirida dentro da transação, usa chave diferente entre espaço A e espaço B e some ao fim da transação (e foi visto reprovando com a linha `pg_advisory_xact_lock` comentada antes de restaurá-la). Como o PGlite opera com uma única conexão por instância em memória, a espera real entre duas conexões simultâneas não é provada pelo PGlite (cenário que só ocorre em PostgreSQL multi-conexão, como a Neon).
- **Regras de elegibilidade, conflito de interesse, telefone único e proteção de crianças:**
  - Ex-clientes são pessoas que tiveram pelo menos um vínculo encerrado (`fim_em <= data_referencia`) e não possuem nenhum vínculo aberto ou futuro (`fim_em IS NULL OR fim_em > data_referencia`).
  - **Matrícula futura:** vínculos com `fim_em IS NULL` (inclusive com `inicio_em > data_referencia`) entram em `pessoas_ativas`, excluindo tanto a pessoa quanto seu responsável.
  - **Contrato de equipe aberto:** pessoas com contrato aberto em `public.contratos_equipe` (`fim_em IS NULL OR fim_em > data_referencia`) e seus telefones ficam de fora para evitar conflito de interesse.
  - **Quem já avaliou pelo link pessoal (inclusive pela criança):** pessoas com avaliação em `public.avaliacoes` ligada a `pedido_id IS NOT NULL`, e também os responsáveis ligados a crianças que tenham avaliação pessoal registrada no cadastro da criança, ficam de fora com qualquer nota (de 1 a 5, sem usar nota como critério).
  - **Telefones inválidos descartados antes do limite:** a função SQL descarta números inválidos com a mesma regra de validade do serviço (`normalizarTelefoneE164`) antes do `LIMIT v_vagas`, impedindo que contatos inválidos no topo da lista ocupem vagas das 15 semanais.
  - **Contato principal e irmãos:** se a pessoa tem relação cadastrada em `public.relacoes`, o destinatário é exclusivamente o contato principal (`ORDER BY contato_principal DESC, criado_em ASC, id ASC LIMIT 1`), nunca a criança. Irmãos com o mesmo responsável são agrupados em uma única mensagem, ordenados pela saída mais recente entre eles.
  - **Telefone único por dígitos:** todos os telefones são comparados apenas pelos dígitos (alinhando números locais brasileiros de 10/11 dígitos ao prefixo `55`, como faz `normalizarTelefoneE164`). Um mesmo telefone recebe apenas uma mensagem mesmo em dois cadastros diferentes e em semanas diferentes, e nunca entra se também pertencer a alguém com matrícula ativa/futura, a responsável com filho ativo/futuro, a quem tem contrato de equipe aberto ou a quem já avaliou pelo link pessoal.
  - Ordenação determinística da saída mais recente para a mais antiga (`ultima_saida DESC, destinatario_id ASC`).
- **LGPD e sigilo:** como a mensagem é endereçada ao `destinatario_id` (sem citar nomes de filhos), ela já é coberta pela exportação e exclusão LGPD em `comunicacao` (`DELETE FROM public.mensagens WHERE espaco_id = e AND pessoa_id = p`). Nenhum nome, telefone ou texto vai para `public.eventos`, logs estruturados ou Sentry.

## 3. Migration e como renumerar se outra entrar antes na `main`

- **`drizzle/0145_sistema_campanha_avaliacoes_rep4.sql`** (custom, sobre `0141` a `0144` do EVT.1 e COM.3, que foram preservadas intactas):
  - `app_sistema` continua sem acesso direto a `pessoas`, `relacoes`, `vinculos`, `contratos_equipe` e `avaliacoes`.
  - Toda a leitura dessas tabelas fica contida na única função estreita `privado.ex_clientes_campanha_avaliacao_sistema(date, integer)` com `VOLATILE`, `SECURITY DEFINER`, `SET search_path = ''`, limitada a `app.espaco_id` e com `GRANT EXECUTE` exclusivo para `app_sistema`.

### Como renumerar caso outra migration ocupe a `0145` antes na `main`

1. Salve uma cópia de `drizzle/0145_sistema_campanha_avaliacoes_rep4.sql` fora de `drizzle/`.
2. Remova `drizzle/0145_sistema_campanha_avaliacoes_rep4.sql`, `drizzle/meta/0145_snapshot.json` e a última entrada de `drizzle/meta/_journal.json`.
3. Atualize a branch sobre a nova `main`.
4. Rode `mise exec -- pnpm exec drizzle-kit generate --custom --name=sistema_campanha_avaliacoes_rep4`.
5. Copie o conteúdo salvo da antiga `0145` para o novo arquivo SQL gerado.
6. Atualize o número do snapshot em `tests/banco/esquema.test.ts` para o novo snapshot gerado e reexecute `pnpm db:gerar`, `pnpm checar:tabelas`, `pnpm test` e `pnpm test:isolamento`.

## 4. Decisões para o Gustavo

1. **Anonimato do link geral:** avaliações pelo link geral continuam anônimas, sem tentativa de ligar resposta a pessoa e sem separar quem veio da fila semanal de quem usou o mesmo link por grupos ou QR code.
2. **Aceite e descarte de envio (COM.6 / COM.7 / F-8):**
   - A campanha prepara mensagens sem conferir aceite, porque a tabela `aceites` só guarda o sim.
   - Quem pediu para parar só sai se o dono descartar a mensagem, e só nesta campanha.
   - A rotina deve passar pelo COM.6 e pelo COM.7 quando existirem.
   - O termo de mensagens não cita pedido de avaliação e entra na revisão jurídica F-8.
3. **Criança sem responsável cadastrado:** criança sem responsável cadastrado em `public.relacoes`, mas com telefone próprio preenchido, recebe a mensagem no nome dela (o sistema só impede envio à criança quando existe responsável ligado a ela).
4. **Limite por IP em eventos presenciais:** o limite atual de 30 chamadas por minuto por IP nas rotas públicas (`/api/publico/avaliacao*`, definido no REP.1) trava o QR code num evento com muita gente conectada no mesmo Wi-Fi. Avaliar ajuste de janela ou orientação para usar dados móveis antes de eventos grandes.
5. **Modelo de mensagem `campanha_avaliacao`:** adicionado ao pacote `artes-marciais` com `{{link}}` obrigatória e sem `{{aluno}}`, permitindo texto único para famílias com irmãos e personalização pelo dono em Configurações > Mensagens.
6. **Migration `0145` estreita para `app_sistema`:** necessária porque `app_sistema` não lê `pessoas`, `relacoes`, `vinculos`, `contratos_equipe` nem `avaliacoes`. Toda a lógica de elegibilidade, conflito de interesse, deduplicação por telefone, trava transacional e teto de 15 fica nessa única função `SECURITY DEFINER` com `search_path` vazio e `EXECUTE` só para `app_sistema`, sem ampliar grants de tabelas.
7. **Espaço sem apelido ou sem `APP_URL`:** a tela exibe aviso claro pedindo à Rahz para configurar o apelido, e a rotina semanal pula o espaço com aviso estruturado contendo apenas `espacoId`.
8. **Dependências novas:** nenhuma (`uqr` já fazia parte do projeto; baixar e imprimir o QR code usam apenas SVG nativo e `window.print()`).
9. **Comportamentos conhecidos aceitos nesta versão (sem mudança de código):**
   - O limite de 15 na função SQL é por dia (`p_data_referencia`): a tarefa de segunda executada duas vezes na terça criaria 15 + 15; hoje a fila de tarefas (idempotência por data) impede isso.
   - Se o contato principal não tem telefone, a família fica de fora, mesmo que o segundo responsável tenha número.
   - Zero antes do DDD escapa da comparação de telefones; só acontece com carga direta no banco.
   - Irmãos com contatos principais e telefones diferentes geram uma mensagem para cada responsável.

## 5. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: tela "Campanha de avaliações" (só dono e rahz; equipe recebe 403) mostra link geral, QR code no celular (com baixar e imprimir), texto pronto para grupos e botão de copiar, com aviso claro sem apelido e sem rolagem em 375/320 px | `src/blocos/reputacao/campanha.test.ts`, `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |
| CA2: toda segunda no fuso do espaço, rotina prepara até 15 ex-alunos com telefone da saída mais recente para a mais antiga, sem duplicar, sem passar de 15 na mesma segunda (inclusive na própria função SQL com trava transacional), 1 por responsável de irmãos, 1 por telefone (só dígitos) entre cadastros/semanas, excluindo ativos/futuros, responsáveis de ativos/futuros, equipe com contrato aberto e quem já avaliou pelo link pessoal (qualquer nota), e nunca mandando para criança com responsável | `src/blocos/reputacao/campanha.test.ts`, `tests/isolamento/papeis-sistema.test.ts`, `e2e/campanha-avaliacoes.spec.ts` |
| CA3: tela mostra avaliações recebidas por semana pelo link geral (anônimas, no fuso do espaço) | `src/blocos/reputacao/campanha.test.ts`, `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |
| CA4: QR code gerado com `uqr` codifica e abre o link geral | `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |
| Obrigatório B.4: `resolverNomeRotina` exibe `"Preparar campanha de avaliações"` em Configurações > Automações | `src/blocos/reputacao/campanha.test.ts` |

## 6. Fora do escopo

- Pedido automático de avaliação no momento certo (REP.2).
- Nota baixa virando pendente de recuperação (REP.3).
- Envio pela API oficial do WhatsApp / Meta.
- Regras de preferência de envio e descadastro (COM.6 e COM.7).

## 7. Verificação local

Todos os comandos rodaram no Mac com `mise exec --` na worktree `/Users/gustavomorsch/Projects/judo-wt/rep4` após os ajustes da segunda revisão:

- Prova obrigatória da trava (`Item 2`): com `PERFORM pg_catalog.pg_advisory_xact_lock(...)` comentado na `0145`, `campanha.test.ts -t "Item 2"` reprovou (`expected [] to have a length of 1`); restaurada a trava, `campanha.test.ts` passou integralmente (8/8 testes).
- `mise exec -- pnpm typecheck`: aprovado.
- `mise exec -- pnpm lint`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:termos`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:tabelas`: aprovado (60 tabelas verificadas no schema `public`).
- `mise exec -- pnpm db:gerar`: aprovado (`No schema changes, nothing to migrate`).
- `mise exec -- pnpm test -- --maxWorkers=4`: 235/236 arquivos e 1.612/1.613 testes aprovados (1 falha intermitente sob carga em `src/web/implantacao.test.tsx`); reexecução isolada de `src/web/implantacao.test.tsx` aprovada com 4/4 testes em 149 ms (total 236/236 arquivos e 1.613/1.613 testes aprovados).
- `mise exec -- pnpm test:isolamento`: 26/29 arquivos e 120/127 testes aprovados sob carga compartilhada do Mac, com 3 arquivos em timeout (`papeis.test.ts` 10 s hook, `isolamento.test.ts` 15 s e `vazamento.test.ts` 15 s, 0 falhas de asserção); reexecução isolada dos 3 arquivos aprovada com 3/3 arquivos e 14/14 testes em 14,9 s (total 29/29 arquivos e 127/127 testes aprovados).
- `mise exec -- pnpm build`: aprovado sem variáveis de ambiente.
- `mise exec -- pnpm tamanho`: aprovado (212,78 KB gzip, teto de 250 KB).
- `mise exec -- pnpm exec playwright test e2e/campanha-avaliacoes.spec.ts`: aprovado (1/1 teste em 4,8 s, validando 375 px, 320 px, `emulateMedia({ media: 'print' })` e `page.pdf({ format: 'A4' })` com 1 página).
- `mise exec -- gitleaks git --exit-code 1 --redact --log-opts="origin/main..HEAD" .`: verificado após o commit final (código 0, 0 vazamentos).
- `uvx --from semgrep==1.185.0 semgrep scan --config p/default --error --metrics=off`: verificado após o commit final (código 0, 0 achados).
