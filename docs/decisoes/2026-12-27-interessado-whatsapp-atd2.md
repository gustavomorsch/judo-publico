# Decisão: Interessado novo pelo WhatsApp vai para o funil (ATD.2)

- **Data:** 2026-12-27
- **Card:** ATD.2 (`t_79fe257d`), integração entre `atendimento`, `vendas` e `integracoes`
- **Status:** Implementado localmente sobre `609edfc169a52617263560cd8af24eb33b817ff3` com ajustes da revisão independente.
- **Superfície sensível:** webhook do WhatsApp (`messages` e `smb_message_echoes`), nome de perfil fornecido por terceiros, migrations (`0157` e `0158` definitivas), funções `SECURITY DEFINER` para `app_sistema`, RLS, isolamento entre espaços e LGPD.
- **Relacionadas:** ATD.1 (contatos recebidos e eco do celular), VND.1 (interessados e experimental), COM.3 e COM.4 (webhook e janela de 24h), NUC.12 (LGPD). Fora deste card: resposta automática (ATD.3 e ATD.6), lista de pendentes (ATD.4), ação "Não é interessado", limpeza por prazo e chamada real à Meta.

## 1. Objetivo

Quando um número desconhecido escreve pela primeira vez no WhatsApp da escola, o sistema cria automaticamente um interessado no funil (`/interessados`) com origem `"WhatsApp"`, etapa `"novo"`, próxima ação `"Responder"` para hoje (no fuso do espaço) e o nome do perfil do WhatsApp marcado como `"a confirmar"`, sem duplicar quando o mesmo número escreve novamente com interessado aberto.

## 2. Divergência em relação ao texto original do card (aceita na revisão)

O texto original do card falava em pedir ao bloco `vendas` "uma pessoa com o telefone e uma oportunidade no funil". **Não foi criada pessoa em `public.pessoas`:** seguindo a decisão arquitetural do VND.1 (`docs/decisoes/2026-12-26-interessados-e-experimental.md`) e confirmada na revisão deste card, o interessado permanece exclusivamente em `public.oportunidades` até a matrícula ser concluída, evitando encher o cadastro com contatos que ainda não viraram alunos e reduzindo a retenção de dados pessoais.

## 3. Decisões do Gustavo (27/12/2026) e definições de produto

1. **Todo número desconhecido entra na lista:** decidido por Gustavo em 27/12/2026. Fornecedor, engano ou propaganda que escreve pela primeira vez entra no funil como desconhecido; o botão **"Não é interessado"** será implementado em card próprio, antes de ligar o número real (fora deste card).
2. **Interessado anterior `perdido` ou `matriculado`:**
   - **Anterior `perdido`:** confirmado por Gustavo em 27/12/2026 que continua voltando quando a pessoa escreve de novo. Uma nova mensagem de contato desconhecido cria um novo interessado em etapa `novo`, origem `"WhatsApp"` e próxima ação `"Responder"` para hoje, preservando o registro encerrado anterior no histórico.
   - **Anterior `matriculado`:** no fluxo normal, o telefone já está gravado em `public.pessoas`, então o ATD.1 reconhece a pessoa como aluno, responsável, ex-aluno ou cadastro sem matrícula e o ATD.2 não cria interessado. No caso excepcional em que o contato original foi feito por um número que não entrou em `public.pessoas` (por exemplo, um responsável chamou no WhatsApp, mas a matrícula ficou apenas com o telefone do outro), o número continua desconhecido para o cadastro e uma nova mensagem abre um novo interessado para que o atendimento não se perca.
3. **Espaço sem o bloco do funil ligado:**
   - Hoje o funil de interessados acompanha o bloco `pessoas` em `espacos.blocos_ligados` (conforme o VND.1). Quando o bloco `pessoas` está desligado no espaço, o contato recebido do ATD.1 continua sendo gravado normalmente em `public.contatos_recebidos` e nenhum interessado é criado em `public.oportunidades`. Se no futuro o produto separar um bloco próprio `vendas`, bastará atualizar essa verificação na função `privado.garantir_interessado_whatsapp_sistema`.
4. **Saída e reabertura da próxima ação `"Responder"` (alinhada ao horário do ATD.1):**
   - Na tela `/interessados`, o dono pode clicar em **"Já respondi"** (`POST /api/interessados/:id/respondido`), que troca a próxima ação de `"Responder"` para `"Marcar experimental"` para hoje (no fuso do espaço), mantendo a etapa `"novo"`.
   - O dono também pode ir direto em **"Marcar experimental"** e informar o nome da criança no próprio formulário de marcação quando o campo ainda estiver vazio (se já estiver preenchido, o servidor não permite troca por tela desatualizada). Ao marcar a experimental, a etapa avança para `"experimental_marcada"` e a próxima ação é limpa.
   - **Eco do celular (`smb_message_echoes`):** quando o dono responde pelo app do celular e o ATD.1 processa o eco, a função estreita `privado.marcar_interessado_respondido_whatsapp_sistema` compara a hora da resposta com a hora em que a última mensagem foi escrita (`ultima_mensagem_em` em `contatos_recebidos`, ou `criado_em` na ausência de contato). Quando a resposta cobre a última mensagem escrita, muda interessados em etapa `novo` com `proxima_acao = 'responder'` para `"Marcar experimental"` hoje.
   - **Nova mensagem após resposta:** enquanto o interessado estiver na etapa `novo`, se a pessoa voltar a escrever depois da última resposta humana (`escrita_em > respondido_humano_em`), a próxima ação volta para `"Responder"` com a data de hoje. Mensagem atrasada, escrita antes ou na hora da resposta, não reabre nem o contato nem o interessado. Fora da etapa `novo`, novas mensagens não alteram a próxima ação.
5. **Nome do perfil do WhatsApp (`"a confirmar"`):**
   - Higienizado na fronteira do webhook (`sanitizarNomePerfilWhatsapp`) e novamente no banco (defesa em profundidade): remove caracteres de controle ASCII/C1, marcadores bidi/zero-width, invisíveis como `U+3164` e `U+2800` e surrogates soltos, normaliza espaços Unicode e limita a 120 caracteres sem quebrar emojis. Vazio após limpeza vira `null` com `responsavel_nome_a_confirmar = false`. Nunca é interpretado como HTML.
   - Nunca sobrescreve um nome já existente ou confirmado pelo dono. Se o interessado aberto estava sem nome (`responsavel_nome IS NULL`) e uma mensagem posterior traz nome de perfil, preenche com a marca `"a confirmar"`.
   - A marca `"a confirmar"` só some quando o dono confirma explicitamente em **"Confirmar nome"** (`PATCH /api/interessados/:id` com `{ responsavelNomeAConfirmar: false }`), quando efetivamente altera o nome do responsável na edição (mudar apenas a origem ou outros campos mantém a marca) ou quando conclui a matrícula.
   - **Privacidade e minimização:** o nome do perfil nunca vai para `public.eventos`, `public.contatos_recebidos`, `public.tarefas`, logs ou mensagens de erro. No webhook, ele só entra temporariamente no corpo do aviso de mensagens de conversa em `privado.avisos_recebidos` enquanto a tarefa está pendente ou em nova tentativa, e é removido do corpo na mesma transação assim que o interessado é garantido com sucesso. Em `statuses`, `smb_message_echoes`, `reaction`, `edit`, `revoke`, `system` e mensagens sem telefone, o campo `contacts` é descartado na entrada. Um campo `contacts` fora do formato (`null`, objeto ou texto) é ignorado com `.catch(undefined)` sem descartar a mensagem.
6. **Dependências e variáveis de ambiente novas:** nenhuma.

## 4. Decisões técnicas

- **Isolamento de falhas entre `atendimento` e `vendas` via savepoint e tarefa própria:** as duas chamadas do atendimento ao bloco vendas (`garantirInteressadoWhatsappNoBanco` e `marcarInteressadoRespondidoWhatsappNoBanco`) rodam dentro de `SAVEPOINT` PostgreSQL. Se o bloco `vendas` falhar, o contato recebido, a janela de 24 horas e a marcação `"respondido"` do ATD.1 são preservados, o erro é registrado em log apenas com identificadores e código técnico (sem telefone nem nome) e uma tarefa separada (`atendimento.garantir_interessado_whatsapp` ou `atendimento.marcar_interessado_respondido_whatsapp`) é enfileirada em `public.tarefas` com chave de idempotência e apenas IDs/horários nos dados. O executor dessa tarefa roda pelo agendador (até 4 tentativas com backoff, visível à operação, sem laço e sem duplicar) e descarta a repetição se já houver mensagem mais nova no contato (`ultima_mensagem_em > escrita_em`), evitando recriar ou reabrir interessado já tratado após uma mensagem posterior. No caso de falha na criação, o nome do perfil permanece no corpo de `privado.avisos_recebidos` até a tarefa de recuperação concluir (ou descartar por mensagem mais nova) e removê-lo.
- **Prioridade para etapa `novo` entre irmãos com o mesmo telefone:** quando há mais de um interessado aberto para o mesmo telefone (irmãos), `privado.garantir_interessado_whatsapp_sistema` prioriza quem está na etapa `novo` ao reabrir `"Responder"`.
- **Sem acesso direto de `app_sistema` a `public.oportunidades`:** `app_sistema` continua sem `SELECT`, `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE` em `public.oportunidades` (conferido por `tests/isolamento/papeis-sistema.test.ts`). Toda interação do webhook e das tarefas de recuperação ocorre por duas funções estreitas em `privado`, ambas `SECURITY DEFINER`, `SET search_path = ''`, com `EXECUTE` concedido exclusivamente a `app_sistema`, conferindo `app.espaco_id` e devolvendo apenas o identificador (e o sinal `criou` na criação):
  - `privado.garantir_interessado_whatsapp_sistema(uuid, text, text, timestamptz, timestamptz)`
  - `privado.marcar_interessado_respondido_whatsapp_sistema(text, timestamptz)`
- **Comparação de telefone nos dois lados aproveitando o índice parcial existente:** a busca de interessado aberto compara o telefone canônico (`privado.telefone_whatsapp`) nas duas formas E.164 equivalentes (com e sem o nono dígito), usando diretamente o índice parcial `oportunidades_aberta_unica_uidx` sem precisar conceder permissão de execução de `privado.telefone_whatsapp` a `app_usuario`. Qualquer interessado aberto do mesmo telefone (com ou sem `crianca_nome`) impede duplicação.
- **Concorrência e corrida com cadastro manual:** o ATD.1, as funções `privado.*` do ATD.2 e o cadastro manual `criarInteressado` em `src/blocos/vendas/servico.ts` usam a mesma trava transacional `pg_advisory_xact_lock(hashtextextended(espaco_id || ':' || telefone_canonico, 4101))`, na mesma ordem de travas (advisory lock antes de tocar em `oportunidades`), eliminando duplicação entre mensagens simultâneas, avisos repetidos e corrida com o dono, além de fallback para `unique_violation` no banco.
- **Fronteira entre blocos sem ciclo:** `src/blocos/atendimento/` chama `src/blocos/vendas/index.ts` e `src/blocos/integracoes/index.ts` (apenas as portas públicas), sem ciclo de imports.
- **Eventos restritos à equipe:** a migration `0158` acrescenta a política restritiva `eventos_vendas_leitura_restrita` em `public.eventos`, garantindo que o papel `equipe` não veja nem interessados nem eventos `vendas.*`.
- **LGPD preservada sem alterar a `0156`:** `privado.oportunidades_titular(p)` (da `0156`) já alcança interessados pelo telefone canônico com equivalência do nono dígito, e `dadosDaPessoa` em `src/blocos/vendas/dados-titular.ts` já exporta a coluna nova `responsavelNomeAConfirmar`. A prévia, a exportação e a exclusão foram provadas em teste contra interessados criados via WhatsApp.

## 5. Limitações

- Nenhuma chamada real à API da Meta foi feita; todos os fluxos foram verificados com webhooks simulados assinados por HMAC SHA-256.
- **Limite da listagem de abertos (200 itens):** a tela `/interessados` mostra até 200 interessados abertos ordenados pelas próximas ações mais antigas primeiro (`proxima_acao_em ASC`). Em um espaço com mais de 200 interessados abertos acumulados com datas anteriores, um interessado novo do dia pode não aparecer até que parte dos antigos seja encerrada.
- **Cadastro manual com nome da criança após entrada pelo WhatsApp:** se o dono cadastrar manualmente pela tela, informando o nome da criança, alguém que já havia entrado pelo WhatsApp (ainda sem nome da criança), o índice único `(espaco_id, telefone, lower(coalesce(crianca_nome, '')))` permite os dois registros e ficam dois cartões abertos (comportamento herdado do VND.1 para permitir irmãos com o mesmo telefone).
- **Ordem inversa de travas entre eco e exclusão do titular:** o eco adquire trava em `contatos_recebidos` e depois em `oportunidades`, enquanto a exclusão LGPD (`apagar_dados_titular_bloco`) passa por `vendas` antes de `atendimento`. Em uma corrida simultânea entre eco e exclusão da mesma pessoa, o Postgres detecta o deadlock e cancela uma das transações (o eco é repetido pela tarefa do webhook).
- **Mensagem escrita antes do clique em "Já respondi", mas entregue depois:** o botão **"Já respondi"** na tela altera `public.oportunidades` sem gravar `respondido_humano_em` em `public.contatos_recebidos`. Se uma mensagem escrita antes do clique só chegar pelo webhook depois, ela reabre `"Responder"`; um novo clique em **"Já respondi"** resolve.
- **Única mensagem que falha e dono cadastra e encerra à mão antes da repetição:** a proteção contra recriação na repetição usa o avanço de `ultima_mensagem_em` por uma mensagem posterior. Se houver apenas uma mensagem, ela falhar na criação do interessado e o dono cadastrar e encerrar a pessoa manualmente antes da tarefa de repetição rodar, ela ainda pode voltar quando a repetição executar.
- **Eco que chega antes do processamento da mensagem:** se a tarefa da mensagem recebida falhar e só rodar na próxima rodada do agendador, um eco chegado nesse intervalo não encontra o interessado ainda criado e não remove `"Responder"`. Nesse caso, o dono usa o botão **"Já respondi"** ou marca a experimental direto na tela `/interessados`.
- **Eco em etapas posteriores:** se o interessado já saiu da etapa `novo` (por exemplo, está em `compareceu` com `"Perguntar como foi"`), um eco do celular não altera aquela próxima ação.
- Mensagens sem telefone (`from_user_id` / BSUID) ou com telefone fora do formato E.164 (`^\+[1-9][0-9]{7,14}$`) não criam interessado.
- A ação "Não é interessado", limpeza automática por prazo, resposta automática (ATD.3 e ATD.6) e lista de pendentes (ATD.4) continuam fora deste card.

## 6. Migrations (`0157` e `0158` definitivas)

O ATD.2 entra antes do COM.6, tornando `0157_interessado_whatsapp_atd2.sql` e `0158_rls_interessado_whatsapp_atd2.sql` os números definitivos deste card. Este card **não alterou** as funções de LGPD da `0156`. Caso um card futuro precise renumerar migrations sobre outra base, gere de novo com o Drizzle (`pnpm db:gerar`), nunca só renomeie, porque o Drizzle ignora silenciosamente migrations com `when` anterior ao último aplicado.

## 7. Como testar

1. **Pela versão de teste (com WhatsApp ligado):** envie uma mensagem de um número não cadastrado na escola (com nome de perfil preenchido no WhatsApp).
2. Abra `/interessados` como dono e confira o novo cartão com origem `"WhatsApp"`, etapa `"Novo"`, próxima ação `"Responder"` e a marca `"a confirmar"` junto ao nome.
3. Envie outra mensagem do mesmo celular e confira que o interessado não duplicou.
4. Responda pelo celular do dono (ou clique em **"Já respondi"** na tela) e confira que `"Responder"` muda para `"Marcar experimental"`. Se a pessoa voltar a escrever em etapa `"Novo"`, `"Responder"` volta para hoje.
5. Edite apenas a origem e confira que a marca `"a confirmar"` permanece; depois clique em **"Confirmar nome"** (ou altere o nome) e confira que a marca desaparece.
6. Entre como equipe e confira que `/interessados` e `/api/interessados` continuam bloqueados (403).

## 8. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: primeiro contato desconhecido cria interessado com origem "WhatsApp", etapa "novo" e próxima ação "Responder" para hoje no fuso do espaço | Atendido (Meta simulada) | `src/blocos/atendimento/atd2.test.ts`, `e2e/interessados.spec.ts` |
| CA2: segundo contato do mesmo número com interessado aberto não cria outro (com/sem nono dígito nos dois sentidos, com criança já preenchida e sob concorrência) | Atendido | `src/blocos/atendimento/atd2.test.ts`, `e2e/interessados.spec.ts` |
| CA3: nome do perfil do WhatsApp aparece com marca "a confirmar", higienizado (inclusive `U+3164` e `U+2800`), sem sobrescrever nome confirmado, preservada ao editar outros campos e limpa ao confirmar/editar nome/matricular | Atendido | `src/blocos/integracoes/whatsapp/whatsapp.test.ts`, `src/blocos/atendimento/atd2.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| CA4: interessado aparece no funil do espaço, sincronizado com eco e reabertura do ATD.1, isolado em savepoint com retry em tarefa própria e sem acesso da equipe | Atendido | `src/blocos/atendimento/atd2.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| Isolamento 4 usuários, funções `SECURITY DEFINER` com filtro de espaço, `app_sistema` sem acesso direto a `oportunidades` e LGPD | Atendido | `src/blocos/atendimento/atd2.test.ts`, `tests/isolamento/papeis-sistema.test.ts`, `tests/isolamento/isolamento.test.ts` |
