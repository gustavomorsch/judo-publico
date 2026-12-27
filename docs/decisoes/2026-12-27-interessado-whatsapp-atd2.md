# Decisão: Interessado novo pelo WhatsApp vai para o funil (ATD.2)

- **Data:** 2026-12-27
- **Card:** ATD.2 (`t_79fe257d`), integração entre `atendimento`, `vendas` e `integracoes`
- **Status:** Implementado localmente sobre `609edfc169a52617263560cd8af24eb33b817ff3`, aguardando revisão independente local.
- **Superfície sensível:** webhook do WhatsApp (`messages` e `smb_message_echoes`), nome de perfil fornecido por terceiros, migrations (`0157` e `0158`), funções `SECURITY DEFINER` para `app_sistema`, RLS, isolamento entre espaços e LGPD.
- **Relacionadas:** ATD.1 (contatos recebidos e eco do celular), VND.1 (interessados e experimental), COM.3 e COM.4 (webhook e janela de 24h), NUC.12 (LGPD). Fora deste card: resposta automática (ATD.3 e ATD.6), lista de pendentes (ATD.4), limpeza por prazo e chamada real à Meta.

## 1. Objetivo

Quando um número desconhecido escreve pela primeira vez no WhatsApp da escola, o sistema cria automaticamente um interessado no funil (`/interessados`) com origem `"WhatsApp"`, etapa `"novo"`, próxima ação `"Responder"` para hoje (no fuso do espaço) e o nome do perfil do WhatsApp marcado como `"a confirmar"`, sem duplicar quando o mesmo número escreve novamente com interessado aberto.

## 2. Divergência em relação ao texto original do card

O texto original do card falava em pedir ao bloco `vendas` "uma pessoa com o telefone e uma oportunidade no funil". **Não foi criada pessoa em `public.pessoas`:** seguindo a decisão arquitetural do VND.1 (`docs/decisoes/2026-12-26-interessados-e-experimental.md`), o interessado permanece exclusivamente em `public.oportunidades` até a matrícula ser concluída, evitando encher o cadastro com contatos que ainda não viraram alunos e reduzindo a retenção de dados pessoais.

## 3. Decisões para o Gustavo

1. **Interessado anterior `perdido` ou `matriculado`:**
   - **Anterior `perdido`:** uma nova mensagem de contato desconhecido cria um novo interessado em etapa `novo`, origem `"WhatsApp"` e próxima ação `"Responder"` para hoje, preservando o registro encerrado anterior no histórico.
   - **Anterior `matriculado`:** no fluxo normal, o telefone já está gravado em `public.pessoas`, então o ATD.1 reconhece a pessoa como aluno, responsável, ex-aluno ou cadastro sem matrícula e o ATD.2 não cria interessado. No caso excepcional em que o contato original foi feito por um número que não entrou em `public.pessoas` (por exemplo, um responsável chamou no WhatsApp, mas a matrícula ficou apenas com o telefone do outro), o número continua desconhecido para o cadastro e uma nova mensagem abre um novo interessado para que o atendimento não se perca.
2. **Espaço sem o bloco do funil ligado:**
   - Hoje o funil de interessados acompanha o bloco `pessoas` em `espacos.blocos_ligados` (conforme o VND.1). Quando o bloco `pessoas` está desligado no espaço, o contato recebido do ATD.1 continua sendo gravado normalmente em `public.contatos_recebidos` e nenhum interessado é criado em `public.oportunidades`. Se no futuro o produto separar um bloco próprio `vendas`, bastará atualizar essa verificação na função `privado.garantir_interessado_whatsapp_sistema`.
3. **Como sair da próxima ação `"Responder"` (inclusive com eco do celular):**
   - Na tela `/interessados`, o dono pode clicar em **"Já respondi"** (`POST /api/interessados/:id/respondido`), que troca a próxima ação de `"Responder"` para `"Marcar experimental"` para hoje (no fuso do espaço), mantendo a etapa `"novo"`.
   - O dono também pode ir direto em **"Marcar experimental"** e informar o nome da criança no próprio formulário de marcação, sem precisar abrir "Mais opções > Editar" antes. Ao marcar a experimental, a etapa avança para `"experimental_marcada"` e a próxima ação é limpa.
   - **Eco do celular (`smb_message_echoes`):** quando o dono responde pelo app do celular e o ATD.1 processa o eco, a função estreita `privado.marcar_interessado_respondido_whatsapp_sistema` atualiza interessados abertos daquele telefone canônico em etapa `novo` com `proxima_acao = 'responder'` e `criado_em <= momentoResposta`, passando a próxima ação para `"Marcar experimental"` (hoje no fuso do espaço). Ecos atrasados (anteriores à criação do interessado) são ignorados.
4. **Nome do perfil do WhatsApp (`"a confirmar"`):**
   - Higienizado na fronteira do webhook (`sanitizarNomePerfilWhatsapp`) e novamente no banco (defesa em profundidade): remove caracteres de controle ASCII/C1, marcadores de direção bidi/zero-width e surrogates soltos, normaliza espaços e limita a 120 caracteres sem quebrar emojis. Vazio após limpeza vira `null` com `responsavel_nome_a_confirmar = false`. Nunca é interpretado como HTML.
   - Nunca sobrescreve um nome já existente ou confirmado pelo dono. Se o interessado aberto estava sem nome (`responsavel_nome IS NULL`) e uma mensagem posterior traz nome de perfil, preenche com a marca `"a confirmar"`.
   - A marca `"a confirmar"` some quando o dono clica em **"Confirmar nome"** (`PATCH /api/interessados/:id` com `{ responsavelNomeAConfirmar: false }`), quando edita o nome do responsável (permitido na etapa `novo` mesmo antes de saber nome ou idade da criança) ou quando matricula o interessado.
   - **Privacidade e minimização:** o nome do perfil nunca vai para `public.eventos`, `public.contatos_recebidos`, `public.tarefas`, logs ou mensagens de erro. No webhook, ele só entra temporariamente no corpo do aviso de mensagens de conversa em `privado.avisos_recebidos` enquanto a tarefa está pendente ou em nova tentativa, e é removido do corpo na mesma transação assim que o aviso é processado com sucesso. Em `statuses`, `smb_message_echoes`, `reaction`, `edit`, `revoke`, `system` e mensagens sem telefone, o campo `contacts` é descartado já na entrada.
5. **Dependências e variáveis de ambiente novas:** nenhuma.

## 4. Decisões técnicas

- **Sem acesso direto de `app_sistema` a `public.oportunidades`:** `app_sistema` continua sem `SELECT`, `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE` em `public.oportunidades` (conferido por `tests/isolamento/papeis-sistema.test.ts`). Toda interação do webhook ocorre por duas funções estreitas em `privado`, ambas `SECURITY DEFINER`, `SET search_path = ''`, com `EXECUTE` concedido exclusivamente a `app_sistema`, conferindo `app.espaco_id` e devolvendo apenas o identificador (e o sinal `criou` na criação):
  - `privado.garantir_interessado_whatsapp_sistema(uuid, text, text, timestamptz)`
  - `privado.marcar_interessado_respondido_whatsapp_sistema(text, timestamptz)`
- **Comparação de telefone nos dois lados aproveitando o índice parcial existente:** a busca de interessado aberto compara o telefone canônico (`privado.telefone_whatsapp`) nas duas formas E.164 equivalentes (com e sem o nono dígito), usando diretamente o índice parcial `oportunidades_aberta_unica_uidx` sem precisar conceder permissão de execução de `privado.telefone_whatsapp` a `app_usuario`. Qualquer interessado aberto do mesmo telefone (com ou sem `crianca_nome`) impede duplicação.
- **Concorrência e corrida com cadastro manual:** o ATD.1, as funções `privado.*` do ATD.2 e o cadastro manual `criarInteressado` em `src/blocos/vendas/servico.ts` usam a mesma trava transacional `pg_advisory_xact_lock(hashtextextended(espaco_id || ':' || telefone_canonico, 4101))`, na mesma ordem de travas (advisory lock antes de tocar em `oportunidades`), eliminando duplicação entre mensagens simultâneas, avisos repetidos e corrida com o dono, além de fallback para `unique_violation` no banco.
- **Fronteira entre blocos sem ciclo:** `src/blocos/atendimento/servico.ts` chama `src/blocos/vendas/index.ts` (apenas a porta pública), sem ciclo de imports (`vendas` não importa `atendimento`).
- **Eventos restritos à equipe:** a migration `0158` acrescenta a política restritiva `eventos_vendas_leitura_restrita` em `public.eventos`, garantindo que o papel `equipe` não veja nem interessados nem eventos `vendas.*`.
- **LGPD preservada sem alterar a `0156`:** `privado.oportunidades_titular(p)` (da `0156`) já alcança interessados pelo telefone canônico com equivalência do nono dígito, e `dadosDaPessoa` em `src/blocos/vendas/dados-titular.ts` já exporta a coluna nova `responsavelNomeAConfirmar`. A prévia, a exportação e a exclusão foram provadas em teste contra interessados criados via WhatsApp.

## 5. Limitações

- Nenhuma chamada real à API da Meta foi feita; todos os fluxos foram verificados com webhooks simulados assinados por HMAC SHA-256.
- **Eco que chega antes do processamento da mensagem:** se a tarefa da mensagem recebida falhar e só rodar na próxima rodada do agendador, um eco chegado nesse intervalo não encontra o interessado ainda criado e não remove `"Responder"`. Nesse caso, o dono usa o botão **"Já respondi"** ou marca a experimental direto na tela `/interessados`.
- **Eco em etapas posteriores:** se o interessado já saiu da etapa `novo` (por exemplo, está em `compareceu` com `"Perguntar como foi"`), um eco do celular não altera aquela próxima ação.
- Mensagens sem telefone (`from_user_id` / BSUID) ou com telefone fora do formato E.164 (`^\+[1-9][0-9]{7,14}$`) não criam interessado.
- Limpeza automática por prazo, resposta automática (ATD.3 e ATD.6) e lista de pendentes (ATD.4) continuam fora deste card.

## 6. Migrations (`0157` e `0158`) e como renumerar

As migrations provisórias deste card são:
- `drizzle/0157_interessado_whatsapp_atd2.sql` (gerada pelo Drizzle: coluna `responsavel_nome_a_confirmar`, CHECK de coerência e CHECK de `proxima_acao` com `'responder'`).
- `drizzle/0158_rls_interessado_whatsapp_atd2.sql` (custom: funções `privado.garantir_interessado_whatsapp_sistema`, `privado.marcar_interessado_respondido_whatsapp_sistema` e política restritiva `eventos_vendas_leitura_restrita`).

Este card **não alterou** as funções de LGPD da `0156`. Se outra migration entrar antes deste PR, **gere de novo com o Drizzle, nunca só renomeie** (o Drizzle ignora silenciosamente migrations com `when` anterior ao último aplicado):
1. Restaurar `drizzle/meta` da base nova e remover os arquivos `.sql` e snapshots antigos deste card.
2. Rodar `mise exec -- pnpm db:gerar --name interessado_whatsapp_atd2`.
3. Rodar `mise exec -- pnpm exec drizzle-kit generate --custom --name rls_interessado_whatsapp_atd2` e copiar o conteúdo da migration custom `0158`.
4. Atualizar o número do snapshot e a verificação de ordem de `when` em `tests/banco/esquema.test.ts`.

## 7. Como testar

1. **Pela versão de teste (com WhatsApp ligado):** envie uma mensagem de um número não cadastrado na escola (com nome de perfil preenchido no WhatsApp).
2. Abra `/interessados` como dono e confira o novo cartão com origem `"WhatsApp"`, etapa `"Novo"`, próxima ação `"Responder"` e a marca `"a confirmar"` junto ao nome.
3. Envie outra mensagem do mesmo celular e confira que o interessado não duplicou.
4. Responda pelo celular do dono (ou clique em **"Já respondi"** na tela) e confira que `"Responder"` muda para `"Marcar experimental"`.
5. Clique em **"Confirmar nome"** (ou edite o nome em "Mais opções > Editar") e confira que a marca `"a confirmar"` desaparece.
6. Entre como equipe e confira que `/interessados` e `/api/interessados` continuam bloqueados (403).

## 8. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: primeiro contato desconhecido cria interessado com origem "WhatsApp", etapa "novo" e próxima ação "Responder" para hoje no fuso do espaço | Atendido (Meta simulada) | `src/blocos/atendimento/atd2.test.ts`, `e2e/interessados.spec.ts` |
| CA2: segundo contato do mesmo número com interessado aberto não cria outro (com/sem nono dígito, com criança já preenchida e sob concorrência) | Atendido | `src/blocos/atendimento/atd2.test.ts`, `e2e/interessados.spec.ts` |
| CA3: nome do perfil do WhatsApp aparece com marca "a confirmar", higienizado, sem sobrescrever nome confirmado e sem vazar para evento/log/erro/contatos_recebidos | Atendido | `src/blocos/integracoes/whatsapp/whatsapp.test.ts`, `src/blocos/atendimento/atd2.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| CA4: interessado aparece no funil do espaço, com saída de "Responder" e sem acesso da equipe | Atendido | `src/blocos/atendimento/atd2.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| Isolamento 4 usuários, `app_sistema` sem acesso direto a `oportunidades` e LGPD | Atendido | `src/blocos/atendimento/atd2.test.ts`, `tests/isolamento/papeis-sistema.test.ts`, `tests/isolamento/isolamento.test.ts` |
