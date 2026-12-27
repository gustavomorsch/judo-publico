# Decisão: Contatos que chegam pelo WhatsApp (ATD.1)

- **Data:** 2026-12-26 (revisado em 2026-12-27)
- **Card:** ATD.1 (`t_0f6b965c`), bloco `atendimento`
- **Status:** Implementado localmente com correções da revisão independente e integrado ao AUT.4, aguardando nova revisão independente local. **Reserva no Hermes pendente** (sem acesso ao Hermes neste ambiente). **Conferência no celular real pendente.**
- **Superfície sensível:** webhook (`messages` e `smb_message_echoes`), dados pessoais (telefone), migrations (`0151` e `0152`), RLS, função `SECURITY DEFINER` e LGPD
- **Relacionadas:** COM.3 (conexão e webhook WhatsApp), COM.4 (envio pela API e janela de 24 horas), AUT.4, PES.2 (pessoas e relações), FUN.9 (webhooks), NUC.12 (LGPD). Fora deste card: lista de pendentes (ATD.4), resposta automática (ATD.3), funil (ATD.2), ligações (ATD.7) e guardar conversa.

## 1. Objetivo

Todo contato que chega pelo número oficial do WhatsApp da escola é registrado em `public.contatos_recebidos`, reconhecido pelo telefone canônico (cliente, contato relacionado, ex-cliente, cadastro sem vínculo ou desconhecido) e marcado como respondido quando chega o eco da resposta humana enviada pelo app do celular (`smb_message_echoes`), sem nunca gravar o texto da mensagem.

## 2. Decisões para o Gustavo

1. **Prazo de limpeza para telefone de desconhecido (proposta):** contatos classificados como `desconhecido` guardam o telefone de alguém sem vínculo com a escola e não podem ficar indefinidamente no banco. Proposta: **apagar automaticamente contatos `desconhecido` cuja `ultima_mensagem_em` tenha mais de 30 dias** (ou 90 dias, se a escola quiser janela trimestral de análise comercial antes de descartar), via rotina diária do agendador, quando não houver oportunidade/cadastro associado (ATD.2). O prazo de 30 dias fica alinhado à retenção já adotada para os corpos de `privado.avisos_recebidos`. Implementar essa rotina antes de ligar um número real em produção, junto com a limpeza de `janelas_whatsapp` apontada no COM.4.
2. **Resposta humana, múltiplos contatos pendentes e proteção da hora respondida:**
   - Um eco do app marca **todos** os contatos `pendente` daquele telefone naquele espaço com `ultima_mensagem_em <= horaResposta`, gravando um evento `atendimento.contato_respondido` para cada contato marcado.
   - Em contato já `respondido`, mensagens posteriores do dono (como um lembrete enviado dias depois) **não reescrevem** `respondido_humano_em`. Exceção: se um eco anterior chegar atrasado e ainda for `>= ultima_mensagem_em` e `< respondido_humano_em`, vale a hora mais antiga que respondeu à última mensagem da pessoa.
   - Se a pessoa escreve de novo depois da resposta e em menos de 4 horas da última mensagem dela, continua sendo **1 contato**, `ultima_mensagem_em` avança, o horário da resposta humana anterior permanece preservado e `situacao` volta para `pendente`. A próxima resposta grava a hora nova.
   - Um eco antigo que chega atrasado (`horaResposta < ultima_mensagem_em`) não marca como respondida uma mensagem mais nova (e a tarefa termina sem erro). Da mesma forma, uma mensagem antiga da pessoa (`horaMensagem <= respondido_humano_em`) não reabre o contato.
3. **Relógio no futuro, hora zero ou inválida:**
   - Na mensagem recebida e no eco, usa-se `min(enviadaEm, recebidaEm)`, evitando que um timestamp no futuro estrague o contato.
   - Mensagem com hora zero (`"0"`) ou inválida (ausente, não numérica ou fora de faixa) registra o contato com a hora da chegada (`recebidaEm`), sem alterar o comportamento da janela de 24 horas do COM.4.
   - Eco com hora zero ou inválida é ignorado, sem marcar nada.
4. **Prioridade no reconhecimento pelo telefone (incluindo cadastro sem vínculo):**
   1. Cliente com vínculo ativo (`cliente`), exibido como `t('cliente', { maiuscula: true })` (ex.: `"Aluno"`).
   2. Responsável com pelo menos um dependente ativo (`contato_relacionado`), mesmo que outro dependente tenha saído. Na leitura, o rótulo lista apenas os dependentes ativos (ex.: `"Responsável de Ana Souza"`).
   3. Ex-cliente (`ex_cliente`): a própria pessoa tem vínculo encerrado ou é responsável apenas de dependentes com vínculo encerrado, exibido como `Ex-${t('cliente')}` (ex.: `"Ex-aluno"`).
   4. Responsável de dependente ainda sem vínculo (`contato_relacionado`).
   5. Cadastro existente sem vínculo nem dependentes (`cadastro`), exibido como `Cadastro sem ${t('vinculo')}` (ex.: `"Cadastro sem matrícula"`), permitindo distinguir professor, fornecedor ou interessado de um cliente ativo na rota.
   6. Sem correspondência: `desconhecido` (`pessoa_id = null`, exibido como `"Desconhecido"`).
   Dentro da mesma prioridade, o desempate é determinístico por `criado_em ASC, id ASC`.
5. **Formato oficial da Meta e tipos que não abrem nem respondem conversa:**
   - Confirmado na documentação oficial da Meta para [`smb_message_echoes`](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes) e [`messages`](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages): o eco vem no campo `smb_message_echoes`, array `value.message_echoes[]`, com telefone do destinatário em `to` (ou `to_user_id`). O webhook aceita apenas lista fechada (`id`, `to`, `to_user_id`, `timestamp`, `type`) e descarta texto, mídia, perfil e demais campos. O eco não abre nem estende a janela de 24 horas do COM.4.
   - Os tipos oficiais `reaction` (reação), `edit` (edição), `revoke` (mensagem apagada) e `system` não abrem nem reabrem contato quando vêm da pessoa (mantendo inalterada a janela de 24 horas do COM.4) e não marcam contato como respondido quando vêm no eco.
6. **Rota mínima de consulta:** `GET /api/atendimento/contatos` (paginada, com filtros opcionais `situacao` e `tipo`), classificada no bloco `nucleo` com papel mínimo `dono` (acessível a `dono` e `rahz`, negada com 403 à equipe).
7. **Indicador do ATD.4:** o ATD.4 precisa definir explicitamente qual resposta entra no indicador de contatos respondidos em até 24 horas (primeira resposta humana ou última resposta após reabertura dentro das 4 horas).
8. **Dependências e variáveis de ambiente novas:** nenhuma.
9. **Reserva no Hermes:** pendente por ausência de acesso ao Hermes nesta sessão.

## 3. Decisões técnicas

- **Sem acoplamento entre `integracoes`, `comunicacao` e `atendimento`:** `src/blocos/integracoes/whatsapp/webhook.ts` expõe `aoReceberMensagem` e `aoReceberEco`. Quem liga os blocos é `src/servidor/webhooks.ts`, chamando `abrirJanelaWhatsapp` (apenas quando `enviadaEm !== null`, mantendo o COM.4 intacto) e `registrarMensagemRecebidaWhatsapp` em `aoReceberMensagem`, e ligando `registrarEcoRespostaWhatsapp` em `aoReceberEco`, tudo na mesma transação `app_sistema`.
- **Regra das 4 horas, fora de ordem e concorrência:** a tabela guarda `recebido_em` (menor hora efetiva do contato) e `ultima_mensagem_em` (maior hora efetiva do contato). O agrupamento aplica `< 4 horas` entre mensagens; exatamente 4 horas inicia um novo contato. O acesso por `(espaco_id, telefone)` é serializado com `pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(...))`.
- **Índices alinhados com `ORDER BY ... DESC`:** os índices compostos (`contatos_recebidos_espaco_ultima_idx`, `contatos_recebidos_espaco_situacao_idx` e `contatos_recebidos_espaco_telefone_ultima_idx`) usam `.desc().nullsFirst()`, que gera `DESC NULLS FIRST` (ordem padrão do PostgreSQL para `DESC`), evitando `Sort` e comprovado por `EXPLAIN` em teste.
- **Reconhecimento sem leitura direta de tabelas de outro bloco:** `app_sistema` continua sem `SELECT` direto em `public.pessoas`, `public.relacoes` ou `public.vinculos`. O bloco `pessoas` expõe `reconhecerPessoasPorTelefoneSistemaNoBanco` pela função estreita `privado.reconhecer_pessoas_por_telefone_sistema(text, timestamptz)` (`SECURITY DEFINER`, `SET search_path = ''`, `EXECUTE` exclusivo para `app_sistema`), usando `privado.telefone_whatsapp` para equivalência do nono dígito nos dois lados.
- **Identificação montada na leitura:** `contatos_recebidos` grava apenas `pessoa_id` e `tipo_reconhecido` com valores neutros (`cliente`, `contato_relacionado`, `ex_cliente`, `cadastro`, `desconhecido`). Na leitura, `listarContatosRecebidos` busca nomes e dependentes em lote pela porta pública `src/blocos/pessoas/index.ts` e traduz com `criarTradutorDoEspaco`.
- **RLS e eventos:** `app_usuario` só tem `SELECT` em `public.contatos_recebidos`, filtrado por espaço e restrito a `dono` e `rahz` (equipe recebe zero linhas). Só `app_sistema` tem `SELECT`, `INSERT` e `UPDATE` (sem `DELETE` nem `TRUNCATE`). Política restritiva `eventos_atd1_leitura_restrita` em `public.eventos` bloqueia também a leitura de `atendimento.contato_recebido` e `atendimento.contato_respondido` pela equipe. Os eventos nunca levam nome, telefone nem texto.
- **LGPD (sobre a `0149`):** `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco` partem integralmente da `0149` (o AUT.4 não alterou essas funções) e acrescentam apenas `contatos_recebidos` e o bloco `atendimento`. Prévia, exportação e exclusão alcançam tanto contatos com `pessoa_id = p` quanto contatos `desconhecido` (`pessoa_id IS NULL`) com o telefone canônico do titular (`privado.telefone_whatsapp`), preservando contatos explicitamente vinculados a outra pessoa e outros espaços.

## 4. Limitações

- Nenhuma chamada real à Meta foi feita; todos os fluxos de mensagem e eco foram testados com avisos simulados e assinados com HMAC SHA-256.
- **Eco que chega antes do registro da mensagem:** se o processamento do aviso da mensagem falhar, a nova tentativa só sai na próxima rodada do agendador (de hora em hora). Se o dono responder pelo celular nesse intervalo, o eco chega sem contato prévio e é descartado, deixando o contato pendente quando a mensagem finalmente for gravada. Essa limitação é coberta pela ação manual "Resolvido" do ATD.4.
- **Contato antigo permanece "Desconhecido" após cadastro:** o tipo reconhecido e o `pessoa_id` são gravados no momento da chegada do contato; cadastrar a pessoa depois não reclassifica retroativamente contatos antigos já registrados como `desconhecido`.
- **Exclusão LGPD leva contatos desconhecidos do mesmo número:** ao apagar os dados de uma pessoa na LGPD, qualquer contato `desconhecido` (`pessoa_id IS NULL`) registrado com o mesmo telefone canônico no espaço também é apagado, mesmo que o número tenha mudado de dono ou pertencido a outro contato antes do cadastro.
- **Indicador de resposta no ATD.4:** como um contato pode ser reaberto dentro das 4 horas e respondido novamente, o ATD.4 precisa definir qual resposta humana entra no cálculo do indicador de contatos respondidos em até 24 horas.
- Mensagens que chegam sem telefone (usuário apenas com `from_user_id` / BSUID) e ecos sem `to` não geram registro em `contatos_recebidos`.
- Se uma mensagem atrasada preencher uma lacuna exatamente no meio entre dois contatos já separados (por exemplo, 10:00, depois 15:00 e depois 12:30), ela se junta a um dos dois contatos sem fundir nem apagar o outro, preservando os IDs e eventos já emitidos.
- A limpeza automática por prazo de contatos `desconhecido` fica pendente de decisão do Gustavo (decisão 1) e de rotina própria antes da produção.

## 5. Como conferir na versão de teste

Com o WhatsApp ligado em `/rahz/espacos/:id/conexoes` e o campo `smb_message_echoes` assinado na Meta (além de `messages`), entre como dono e rode no console do navegador:

```js
await (await fetch('/api/atendimento/contatos?pagina=0&limite=20')).json()
```

A resposta lista os contatos ordenados da última mensagem mais recente para a mais antiga, com `tipoReconhecido`, `identificacao` (por exemplo, `"Responsável de Ana Souza"`, `"Ex-aluno"`, `"Aluno"`, `"Cadastro sem matrícula"`, `"Desconhecido"`), `situacao` e `respondidoHumanoEm`.

## 6. Como refazer as migrations se outra entrar antes

As migrations deste card foram geradas como `0151_contatos_recebidos.sql` (`when: 1798342769202`) e `0152_rls_atendimento_atd1.sql` (`when: 1798342772071`) após a integração com o AUT.4 (`0150_aprovacao_receitas.sql`, `when: 1798338385147`, SHA `bd722cc27148b2921f841d8104ab1eaa6f53a2d3`). Se outra migration entrar antes deste PR, repetir o procedimento. **Sempre gerar de novo, nunca só renomear:** o campo `when` no `drizzle/meta/_journal.json` precisa ser estritamente maior que o da última migration já integrada, senão o Drizzle pula a migration em bancos já existentes sem acusar erro.

Com `SHA` igual ao commit desta branch e `BASE` igual ao commit que entrou antes:

1. Trazer `BASE` e restaurar `drizzle/meta` inteiro com `git checkout BASE -- drizzle/meta`. Apagar os arquivos `.sql` deste card e quaisquer snapshots deste card que `BASE` não tenha, até `git diff BASE -- drizzle` ficar vazio.
2. Rodar `mise exec -- pnpm db:gerar --name contatos_recebidos` para gerar a nova migration da tabela a partir dos `esquema.ts`.
3. Rodar `mise exec -- pnpm exec drizzle-kit generate --custom --name rls_atendimento_atd1` para gerar a nova migration custom com `when` posterior.
4. Copiar da migration custom anterior **tudo até o fim da função `privado.reconhecer_pessoas_por_telefone_sistema`**.
5. Para as três funções de LGPD (`privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco`), partir da versão mais recente presente em `BASE` e reaplicar apenas os três trechos deste card: `'contatos_recebidos'` em `fixar_pedido_titular`, a contagem `'contatos_recebidos'` em `previa_titular` e o ramo `WHEN 'atendimento' THEN` em `apagar_dados_titular_bloco`. Conferir o diff dessas três funções contra `BASE`.
6. Conferir no `drizzle/meta/_journal.json` que os valores de `when` estão estritamente crescentes.
7. Atualizar o número do snapshot em `tests/banco/esquema.test.ts` e, se `BASE` adicionou tabelas, atualizar as listas nos testes de banco e isolamento.

## 7. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: número desconhecido cria contato "desconhecido" sem guardar o texto | Atendido (Meta simulada) | `src/blocos/atendimento/atendimento.test.ts` ("CA1") |
| CA2: mensagem da Carla fica registrada como "Responsável de Ana Souza" | Atendido (montado na leitura, com e sem nono dígito) | `src/blocos/atendimento/atendimento.test.ts` ("CA2") |
| CA3: resposta do dono pelo app do celular muda para respondido com a hora | Atendido (eco `smb_message_echoes` simulado, sem abrir janela 24h) | `src/blocos/atendimento/atendimento.test.ts` ("CA3", "item 1", "item 2"), `src/blocos/integracoes/whatsapp/whatsapp.test.ts` |
| CA4: várias mensagens do mesmo número em menos de 4 horas contam como 1 contato | Atendido (inclui hora da escrita limitada à chegada, limite exato 4h, repetido, fora de ordem e concorrência) | `src/blocos/atendimento/atendimento.test.ts` ("CA4 e regra das 4 horas", "item 3") |
| CA5: ex-aluno (matrícula encerrada) fica registrado como "Ex-aluno" | Atendido (via dicionário `Ex-${t('cliente')}`) | `src/blocos/atendimento/atendimento.test.ts` ("CA5 e reconhecimento") |
| Cadastro sem vínculo nem dependentes distinguível ("Cadastro sem matrícula") | Atendido | `src/blocos/atendimento/atendimento.test.ts` ("item 4") |
| Índices alinhados com `ORDER BY DESC` provados por `EXPLAIN` | Atendido | `src/blocos/atendimento/atendimento.test.ts` ("item 5") |
| Reação, edição e mensagem apagada ignoradas no atendimento sem afetar janela COM.4 | Atendido | `src/blocos/atendimento/atendimento.test.ts` ("item 6") |
| Eco atrasado não marca mensagem mais nova e tarefa termina sem erro | Atendido | `src/blocos/atendimento/atendimento.test.ts` |
| Rota paginada, equipe 403/0 linhas, isolamento 4 usuários e `app_sistema` | Atendido | `src/blocos/atendimento/atendimento.test.ts`, `src/servidor/autorizacao.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |
| LGPD: prévia, exportação e exclusão (reconhecido e desconhecido pelo telefone) | Atendido | `src/servidor/dados-titular.test.ts` |
| Seed com os tipos de reconhecimento independente do dia de hoje | Atendido | `scripts/seed/atendimento.ts`, `tests/banco/seed-demo.test.ts` |

## 8. Verificação local

Preenchido após a integração com o AUT.4 e execução completa dos checks no commit final (ver repasse).
