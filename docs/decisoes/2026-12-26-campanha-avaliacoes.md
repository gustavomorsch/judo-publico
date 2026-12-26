# Decisão: Campanha com a base antiga (REP.4)

- **Data:** 2026-12-26
- **Card:** REP.4 ("Campanha com a base antiga"), bloco `reputacao`
- **Status:** Implementado localmente na branch `gemini/rep4-campanha-avaliacoes` sobre `406b55fab973562979d3d45dfc59b684e69103fe` (main com REP.1), aguardando revisão independente local
- **Card no Hermes:** inexistente (instrução explícita para não criar)
- **Superfície sensível:** Envio assistido de dados pessoais, rotina semanal sob `app_sistema`, função estreita `SECURITY DEFINER` (`0141`), RBAC (`dono`/`rahz`, bloqueio `403` para `equipe`), sigilo de logs/eventos/Sentry.
- **Relacionadas:** REP.1 (`2026-12-26-tela-de-avaliacao.md`), RET.3 (`2026-12-25-pesquisa-de-saida.md`), COM.1 (`2026-12-14-modelos-de-mensagem.md`), COM.2 (`2026-12-17-envio-assistido.md`).

## 1. Objetivo

Permitir que o dono (e a Rahz) peça avaliações às famílias que já passaram pela escola aos poucos, sem pico, combinando a tela "Campanha de avaliações" (link geral, QR code gerado no celular, texto pronto para grupos e contagem semanal de avaliações) com uma rotina semanal de segunda-feira que abastece a fila de envio assistido com até 15 ex-alunos com telefone.

## 2. Escopo e escolhas

### 2.1 Tela "Campanha de avaliações" (`/avaliacoes/campanha`) e RBAC

- **Acesso restrito a `dono` e `rahz`:** a rota `GET /api/reputacao/campanha` fica classificada em `bloco: 'nucleo'`, `papelMinimo: 'dono'`. Usuários de papel `equipe` recebem `403` na API, não veem o item no menu e são bloqueados na rota web.
- **Link geral e QR code no celular:** o QR code é gerado localmente no navegador com `uqr` (já presente no projeto, sem dependência nova), codificando a URL completa `${window.location.origin}/e/<apelido>/avaliar` em SVG nítido com fundo branco e `ecc: 'M'`. Ao ser lido pela câmera do celular, abre diretamente o link geral de avaliação.
- **Espaço sem apelido configurado:** quando `espacos.apelido` é `null`, a tela exibe um aviso claro orientando a pedir à Rahz que configure o apelido do espaço, sem renderizar link, QR code nem texto quebrado. Na rotina semanal, a ausência de apelido ou de `APP_URL` apenas registra aviso estruturado com `espacoId` (sem dados pessoais) e não gera mensagens.
- **Texto pronto para grupos e cópia:** montado com o nome do espaço, o link geral e o termo do dicionário (`t('espaco', { artigo: true })`), sem travessão, com botões de copiar link e copiar texto e feedback acessível (`aria-live="polite"`).
- **Quatro estados e celular:** tela implementa carregando, erro com retentativa, vazio (sem avaliações pelo link geral ou sem apelido) e sucesso, sem rolagem horizontal em 320 px e 375 px.

### 2.2 Anonimato do link geral e contagem semanal

- As avaliações recebidas pelo link geral (`/e/<apelido>/avaliar`) são anônimas (`pedido_id IS NULL` e `pessoa_id IS NULL`), conforme REP.1. O sistema não tenta ligar essas respostas a nenhuma pessoa.
- **Limitação registrada:** o sistema conta todas as avaliações recebidas pelo link geral agrupadas por semana (segunda a domingo no fuso do espaço), sem separar quem respondeu a partir da fila semanal de envio assistido de quem abriu o mesmo link por grupos de WhatsApp, cartaz ou QR code. Avaliações de links pessoais (`pedido_id IS NOT NULL`) ficam fora desta contagem.

### 2.3 Rotina semanal de segunda-feira e envio assistido (COM.2)

- **Agendamento no fuso do espaço:** `rotinaCampanhaAvaliacoes` (`tipo: 'reputacao.campanha_avaliacoes'`, `bloco: 'pessoas'`, `quando: 'segunda'`) roda apenas às segundas-feiras no fuso do espaço, usando `APP_URL` para compor o link geral completo no texto da mensagem.
- **Envio exclusivamente pelo envio assistido:** usa `comunicacao.prepararMensagemNoBanco` (`origem: { bloco: 'reputacao', id: null }`, modelo `campanha_avaliacao` adicionado ao pacote `artes-marciais`), sem qualquer integração com a API da Meta.
- **Idempotência por destinatário e teto rígido de 15 na mesma segunda:**
  - Cada destinatário recebe chave única `reputacao.campanha_avaliacao:<destinatario_id>` na tabela `public.mensagens`. Assim, ninguém recebe duas vezes, mesmo entre segundas diferentes.
  - Antes de buscar novos candidatos, a rotina conta quantas mensagens com o prefixo `reputacao.campanha_avaliacao:` já foram preparadas naquela data local (no fuso do espaço) e limita as novas criações a `max(0, 15 - jaPreparadasNaData)`. Se a rotina rodar novamente na mesma segunda-feira, nunca passa de 15.
- **Regras de elegibilidade e proteção de crianças:**
  - Ex-clientes são pessoas que tiveram pelo menos um vínculo encerrado (`fim_em <= data_referencia`) e não possuem nenhum vínculo aberto ou futuro (`fim_em IS NULL OR fim_em > data_referencia`).
  - Se a pessoa tem qualquer relação cadastrada em `public.relacoes`, o destinatário é exclusivamente o contato principal (`ORDER BY contato_principal DESC, criado_em ASC, id ASC LIMIT 1`), **nunca** a criança, mesmo que a criança tenha telefone próprio e o responsável não tenha.
  - Irmãos com o mesmo responsável são agrupados por `destinatario_id`, gerando uma única mensagem e usando a data de saída mais recente entre eles (`MAX(fim_em)`) para ordenação.
  - Destinatários que possuem matrícula própria ativa ou qualquer outro filho/dependente com matrícula ativa não entram como ex-alunos.
  - Somente destinatários com telefone válido (E.164 e link `wa.me`) entram na fila; contatos sem telefone não consomem vagas das 15 semanais.
  - Ordenação determinística da saída mais recente para a mais antiga (`ultima_saida DESC, destinatario_id ASC`).
- **LGPD e sigilo:** como a mensagem é endereçada ao `destinatario_id` (sem citar nomes de filhos), ela já é coberta automaticamente pela exportação e exclusão LGPD em `comunicacao` (`DELETE FROM public.mensagens WHERE espaco_id = e AND pessoa_id = p`). Nenhum nome, telefone ou texto vai para `public.eventos`, logs estruturados ou Sentry.

## 3. Migration e como renumerar se o COM.3 entrar antes na `main`

- **`drizzle/0141_sistema_campanha_avaliacoes_rep4.sql`** (custom):
  - `app_sistema` não possui acesso direto às tabelas `pessoas`, `relacoes` e `vinculos` (privilégio mínimo mantido intacto).
  - Cria apenas uma função estreita `privado.ex_clientes_campanha_avaliacao_sistema(date, integer)` com `SECURITY DEFINER`, `SET search_path = ''`, limitada a `app.espaco_id` e com `GRANT EXECUTE` exclusivo para `app_sistema`. Nenhum acesso direto a tabelas foi concedido.

### Como renumerar caso o COM.3 (ou outra migration) ocupe a `0141` antes na `main`

1. Salve uma cópia de `drizzle/0141_sistema_campanha_avaliacoes_rep4.sql` fora de `drizzle/`.
2. Remova `drizzle/0141_sistema_campanha_avaliacoes_rep4.sql`, `drizzle/meta/0141_snapshot.json` e a última entrada de `drizzle/meta/_journal.json`.
3. Atualize a branch sobre a nova `main`.
4. Rode `mise exec -- pnpm exec drizzle-kit generate --custom --name=sistema_campanha_avaliacoes_rep4` (gerando a `0142` ou o próximo número disponível).
5. Copie o conteúdo salvo da antiga `0141` para o novo arquivo SQL gerado.
6. Atualize o número do snapshot em `tests/banco/esquema.test.ts` para o novo snapshot gerado (ex.: `0142_snapshot.json`) e reexecute `pnpm db:gerar`, `pnpm checar:tabelas`, `pnpm test` e `pnpm test:isolamento`.

## 4. Decisões para o Gustavo

1. **Anonimato do link geral:** avaliações pelo link geral continuam anônimas, sem tentativa de ligar resposta a pessoa e sem separar quem veio da fila semanal de quem usou o mesmo link por grupos ou QR code.
2. **Modelo de mensagem `campanha_avaliacao`:** adicionado ao pacote `artes-marciais` com `{{link}}` obrigatória e sem `{{aluno}}`, permitindo texto único para famílias com irmãos e personalização pelo dono em Configurações > Mensagens.
3. **Migration `0141` estreita para `app_sistema`:** necessária porque `app_sistema` não lê `pessoas`, `relacoes` nem `vinculos`. Criada função única `SECURITY DEFINER` com `search_path` vazio e `EXECUTE` só para `app_sistema`, sem ampliar grants de tabelas. Se COM.3 entrar primeiro na `main`, renumerar seguindo a seção 3.
4. **Espaço sem apelido ou sem `APP_URL`:** a tela exibe aviso claro pedindo à Rahz para configurar o apelido, e a rotina semanal pula o espaço com aviso estruturado contendo apenas `espacoId`.
5. **Dependências novas:** nenhuma (`uqr` já fazia parte do projeto).

## 5. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: tela "Campanha de avaliações" (só dono e rahz; equipe recebe 403) mostra link geral, QR code no celular, texto pronto para grupos e botão de copiar, com aviso claro sem apelido e sem rolagem em 375/320 px | `src/blocos/reputacao/campanha.test.ts`, `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |
| CA2: toda segunda no fuso do espaço, rotina prepara até 15 ex-alunos com telefone da saída mais recente para a mais antiga, sem duplicar, sem passar de 15 na mesma segunda, 1 por responsável de irmãos, excluindo ativos/filho ativo e nunca mandando para criança | `src/blocos/reputacao/campanha.test.ts`, `tests/isolamento/papeis-sistema.test.ts`, `e2e/campanha-avaliacoes.spec.ts` |
| CA3: tela mostra avaliações recebidas por semana pelo link geral (anônimas, no fuso do espaço) | `src/blocos/reputacao/campanha.test.ts`, `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |
| CA4: QR code gerado com `uqr` codifica e abre o link geral | `src/web/campanha-avaliacoes.test.tsx`, `e2e/campanha-avaliacoes.spec.ts` |

## 6. Fora do escopo

- Pedido automático de avaliação no momento certo (REP.2).
- Nota baixa virando pendente de recuperação (REP.3).
- Envio pela API oficial do WhatsApp / Meta.

## 7. Verificação local

Todos os comandos rodaram no Mac com `mise exec --` na worktree `/Users/gustavomorsch/Projects/judo-wt/rep4` (base `406b55fab973562979d3d45dfc59b684e69103fe`):

- `mise exec -- pnpm typecheck`: aprovado.
- `mise exec -- pnpm lint`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:termos`: aprovado (0 erros, 0 avisos).
- `mise exec -- pnpm checar:tabelas`: aprovado (58 tabelas verificadas no schema `public`).
- `mise exec -- pnpm test:isolamento`: aprovado (28/28 arquivos, 125/125 testes em 41,7 s).
- `mise exec -- pnpm test` (`--maxWorkers=4`): aprovado (230/230 arquivos, 1.539/1.539 testes em 312,7 s).
- `mise exec -- pnpm build`: aprovado sem variáveis de ambiente.
- `mise exec -- pnpm tamanho`: aprovado (211,80 KB gzip, teto de 250 KB).
- `mise exec -- pnpm test:e2e`: aprovado (112/112 testes em 3,0 min, celular 375 x 812 e checagem 320 px em `e2e/campanha-avaliacoes.spec.ts`).
- `uvx --from semgrep==1.185.0 semgrep scan --config p/default --error --metrics=off`: aprovado (0 achados).
- Gitleaks no commit com `--exit-code 1`: aprovado (0 vazamentos).
