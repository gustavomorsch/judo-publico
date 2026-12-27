# Decisão: Contatos que chegam pelo WhatsApp (ATD.1)

- **Data:** 2026-12-26
- **Card:** ATD.1 (`t_0f6b965c`), bloco `atendimento`
- **Status:** Implementado localmente, aguardando revisão independente local. **Reserva no Hermes pendente** (sem acesso ao Hermes neste ambiente). **Conferência no celular real pendente.**
- **Superfície sensível:** webhook (`messages` e `smb_message_echoes`), dados pessoais (telefone), migration (`0150` e `0151`), RLS, função `SECURITY DEFINER` e LGPD
- **Relacionadas:** COM.3 (conexão e webhook WhatsApp), COM.4 (envio pela API e janela de 24 horas), PES.2 (pessoas e relações), FUN.9 (webhooks), NUC.12 (LGPD). Fora deste card: lista de pendentes (ATD.4), resposta automática (ATD.3), funil (ATD.2), ligações (ATD.7) e guardar conversa.

## 1. Objetivo

Todo contato que chega pelo número oficial do WhatsApp da escola é registrado em `public.contatos_recebidos`, reconhecido pelo telefone canônico (cliente, contato relacionado, ex-cliente ou desconhecido) e marcado como respondido quando chega o eco da resposta humana enviada pelo app do celular (`smb_message_echoes`), sem nunca gravar o texto da mensagem.

## 2. Decisões para o Gustavo

1. **Prazo de limpeza para telefone de desconhecido (proposta):** contatos classificados como `desconhecido` guardam o telefone de alguém sem vínculo com a escola e não podem ficar indefinidamente no banco. Proposta: **apagar automaticamente contatos `desconhecido` cuja `ultima_mensagem_em` tenha mais de 30 dias** (ou 90 dias, se a escola quiser janela trimestral de análise comercial antes de descartar), via rotina diária do agendador, quando não houver oportunidade/cadastro associado (ATD.2). O prazo de 30 dias fica alinhado à retenção já adotada para os corpos de `privado.avisos_recebidos`. Implementar essa rotina antes de ligar um número real em produção, junto com a limpeza de `janelas_whatsapp` apontada no COM.4.
2. **Nova mensagem após resposta dentro das 4 horas e eco atrasado:** se a pessoa escreve de novo depois de o dono responder e em menos de 4 horas da última mensagem dela, continua sendo **1 contato**, `ultima_mensagem_em` avança, o horário da resposta humana anterior permanece preservado em `respondido_humano_em` e `situacao` volta para `pendente`. Um eco antigo que chega atrasado (`enviadaEm < ultima_mensagem_em`) não marca como respondida uma mensagem mais nova. Da mesma forma, uma mensagem antiga da pessoa que chega atrasada com hora anterior ou igual à resposta humana (`enviadaEm <= respondido_humano_em`) não reabre o contato.
3. **Prioridade no reconhecimento quando o telefone corresponde a mais de uma pessoa ou mistura vínculos:**
   1. Cliente com vínculo ativo (`cliente`).
   2. Responsável com pelo menos um dependente ativo (`contato_relacionado`), mesmo que outro dependente tenha saído. Na leitura, o rótulo lista apenas os dependentes ativos (por exemplo, "Responsável de Ana Souza").
   3. Ex-cliente: a própria pessoa tem vínculo encerrado ou é responsável apenas de dependentes com vínculo encerrado (`ex_cliente`).
   4. Responsável de dependente ainda sem vínculo (`contato_relacionado`).
   5. Cadastro existente sem vínculo nem dependentes (`cliente`).
   6. Sem correspondência: `desconhecido` (`pessoa_id = null`).
   Dentro da mesma prioridade, o desempate é determinístico por `criado_em ASC, id ASC`.
4. **Tipos ignorados no eco (`smb_message_echoes`):** ecos com `type = 'revoke'` (mensagem apagada no app) ou `type = 'system'` são ignorados como resposta humana. Ecos enviados a um número sem contato prévio registrado (por exemplo, quando o dono inicia uma conversa pelo celular) não criam contato recebido.
5. **Formato oficial da Meta para `smb_message_echoes`:** confirmado na [documentação oficial da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes) (Coexistence, campo `smb_message_echoes`, array `value.message_echoes[]`, telefone do destinatário em `to` ou identificador em `to_user_id`). O webhook aceita apenas lista fechada (`id`, `to`, `to_user_id`, `timestamp`, `type`) e descarta texto, mídia, perfil e demais campos. O eco não abre nem estende a janela de 24 horas do COM.4.
6. **Rota mínima de consulta:** `GET /api/atendimento/contatos` (paginada, com filtros opcionais `situacao` e `tipo`), classificada no bloco `nucleo` com papel mínimo `dono` (acessível a `dono` e `rahz`, negada com 403 à equipe).
7. **Dependências e variáveis de ambiente novas:** nenhuma.
8. **Reserva no Hermes:** pendente por ausência de acesso ao Hermes nesta sessão.

## 3. Decisões técnicas

- **Sem acoplamento entre `integracoes`, `comunicacao` e `atendimento`:** `src/blocos/integracoes/whatsapp/webhook.ts` expõe `aoReceberMensagem` e o novo ouvinte `aoReceberEco`. Quem liga os blocos é `src/servidor/webhooks.ts`, encadeando `abrirJanelaWhatsapp` e `registrarMensagemRecebidaWhatsapp` em `aoReceberMensagem`, e ligando `registrarEcoRespostaWhatsapp` em `aoReceberEco`, tudo na mesma transação `app_sistema`.
- **Regra das 4 horas, fora de ordem e concorrência:** a tabela guarda `recebido_em` (menor `enviadaEm` do contato) e `ultima_mensagem_em` (maior `enviadaEm` do contato), sempre usando o `timestamp` em que a pessoa escreveu, não a chegada do aviso. O agrupamento aplica `< 4 horas` entre a última mensagem (ou a primeira, se chegar fora de ordem) e a nova. Exatamente 4 horas inicia um novo contato. O acesso por `(espaco_id, telefone)` é serializado com `pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(...))`, evitando contato duplicado quando duas mensagens são processadas ao mesmo tempo.
- **Reconhecimento sem leitura direta de tabelas de outro bloco:** `app_sistema` continua sem `SELECT` direto em `public.pessoas`, `public.relacoes` ou `public.vinculos`. O bloco `pessoas` expõe `reconhecerPessoasPorTelefoneSistemaNoBanco` pela função estreita `privado.reconhecer_pessoas_por_telefone_sistema(text, timestamptz)` (`SECURITY DEFINER`, `SET search_path = ''`, `EXECUTE` exclusivo para `app_sistema`), que devolve apenas `pessoa_id`, flags booleanas e `criado_em`, usando `privado.telefone_whatsapp` para equivalência do nono dígito nos dois lados.
- **Identificação montada na leitura:** `contatos_recebidos` grava apenas `pessoa_id` e `tipo_reconhecido` com valores neutros (`cliente`, `contato_relacionado`, `ex_cliente`, `desconhecido`). Na leitura, `listarContatosRecebidos` busca nomes (`listarNomesPessoasNoBanco`) e dependentes em lote (`listarDependentesDosResponsaveisNoBanco`) pela porta pública `src/blocos/pessoas/index.ts` e traduz com `criarTradutorDoEspaco`, respeitando o dicionário de cada espaço.
- **RLS e eventos:** `app_usuario` só tem `SELECT` em `public.contatos_recebidos`, filtrado por espaço e restrito a `dono` e `rahz` (equipe recebe zero linhas). Só `app_sistema` tem `SELECT`, `INSERT` e `UPDATE` (sem `DELETE` nem `TRUNCATE`). Política restritiva `eventos_atd1_leitura_restrita` em `public.eventos` bloqueia também a leitura de `atendimento.contato_recebido` e `atendimento.contato_respondido` pela equipe. Os eventos nunca levam nome, telefone nem texto.
- **LGPD (sobre a `0149`):** `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco` partem integralmente da `0149` e acrescentam apenas `contatos_recebidos` e o bloco `atendimento`. Prévia, exportação e exclusão alcançam tanto contatos com `pessoa_id = p` quanto contatos `desconhecido` (`pessoa_id IS NULL`) com o telefone canônico do titular (`privado.telefone_whatsapp`), preservando contatos explicitamente vinculados a outra pessoa e outros espaços.

## 4. Limitações

- Nenhuma chamada real à Meta foi feita; todos os fluxos de mensagem e eco foram testados com avisos simulados e assinados com HMAC SHA-256.
- Mensagens que chegam sem telefone (usuário apenas com `from_user_id` / BSUID) e ecos sem `to` ainda são ignorados no registro de `contatos_recebidos`.
- Se uma mensagem atrasada preencher uma lacuna exatamente no meio entre dois contatos já separados (por exemplo, 10:00, depois 15:00 e depois 12:30), ela se junta a um dos dois contatos sem fundir nem apagar o outro, preservando os IDs e eventos já emitidos.
- Se um eco chegar antes da própria mensagem do cliente (inversão extrema de rede sem contato prévio no banco), esse eco é descartado.
- A limpeza automática por prazo de contatos `desconhecido` fica pendente de decisão do Gustavo (decisão 1) e de rotina própria antes da produção.

## 5. Como conferir na versão de teste

Com o WhatsApp ligado em `/rahz/espacos/:id/conexoes` e o campo `smb_message_echoes` assinado na Meta (além de `messages`), entre como dono e rode no console do navegador:

```js
await (await fetch('/api/atendimento/contatos?pagina=0&limite=20')).json()
```

A resposta lista os contatos ordenados da última mensagem mais recente para a mais antiga, com `tipoReconhecido`, `identificacao` (por exemplo, `"Responsável de Ana Souza"`, `"Ex-aluno"`, `"Aluno"`, `"Desconhecido"`), `situacao` e `respondidoHumanoEm`.

## 6. Como refazer as migrations depois do AUT.4 (`0150`)

Este card gerou `0150_contatos_recebidos.sql` e `0151_rls_atendimento_atd1.sql` sobre a base `36bfbbf39c2f08e340d78ddefbc6c832a7b3f9e3`. Como o AUT.4 vai ocupar a `0150`, estas duas migrations precisarão ser geradas de novo ao integrar. **Sempre gerar de novo, nunca só renomear:** o campo `when` no `drizzle/meta/_journal.json` precisa ser estritamente maior que o da última migration já integrada, senão o Drizzle pula a migration em bancos já existentes sem acusar erro.

Com `SHA` igual ao commit desta branch e `BASE` igual ao commit que entrou antes (incluindo AUT.4):

1. Trazer `BASE` e restaurar `drizzle/meta` inteiro com `git checkout BASE -- drizzle/meta`. Apagar os arquivos `drizzle/0150_contatos_recebidos.sql`, `drizzle/0151_rls_atendimento_atd1.sql` e quaisquer snapshots deste card que `BASE` não tenha, até `git diff BASE -- drizzle` ficar vazio.
2. Rodar `mise exec -- pnpm db:gerar --name contatos_recebidos` para gerar a nova migration da tabela a partir dos `esquema.ts` (com novo número e novo `when`).
3. Rodar `mise exec -- pnpm exec drizzle-kit generate --custom --name rls_atendimento_atd1` para gerar a nova migration custom com `when` posterior.
4. Copiar de `git show SHA:drizzle/0151_rls_atendimento_atd1.sql` **tudo até o fim da função `privado.reconhecer_pessoas_por_telefone_sistema`**.
5. Para as três funções de LGPD (`privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco`), partir da versão mais recente presente em `BASE` (e não copiar cegamente da `0151` antiga se `BASE` tiver mexido nelas) e reaplicar apenas os três trechos deste card: `'contatos_recebidos'` em `fixar_pedido_titular`, a contagem `'contatos_recebidos'` em `previa_titular` e o ramo `WHEN 'atendimento' THEN` em `apagar_dados_titular_bloco`. Conferir o diff dessas três funções contra `BASE`.
6. Conferir no `drizzle/meta/_journal.json` que os valores de `when` estão estritamente crescentes.
7. Atualizar o número do snapshot em `tests/banco/esquema.test.ts` e, se `BASE` adicionou tabelas, atualizar a contagem em `tests/banco/checar-tabelas.test.ts` e as listas em `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` e `tests/banco/seed-demo.test.ts`.
8. Rodar `pnpm db:gerar` (sem pendências), `pnpm checar:tabelas`, `atendimento.test.ts`, `dados-titular.test.ts` e `pnpm test:isolamento`.

## 7. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: número desconhecido cria contato "desconhecido" sem guardar o texto | Atendido (Meta simulada) | `src/blocos/atendimento/atendimento.test.ts` ("CA1") |
| CA2: mensagem da Carla fica registrada como "Responsável de Ana Souza" | Atendido (montado na leitura, com e sem nono dígito) | `src/blocos/atendimento/atendimento.test.ts` ("CA2") |
| CA3: resposta do dono pelo app do celular muda para respondido com a hora | Atendido (eco `smb_message_echoes` simulado, sem abrir janela 24h) | `src/blocos/atendimento/atendimento.test.ts` ("CA3"), `src/blocos/integracoes/whatsapp/whatsapp.test.ts` |
| CA4: várias mensagens do mesmo número em menos de 4 horas contam como 1 contato | Atendido (inclui hora da escrita, limite exato 4h, repetido, fora de ordem e concorrência) | `src/blocos/atendimento/atendimento.test.ts` ("CA4 e regra das 4 horas") |
| CA5: ex-aluno (matrícula encerrada) fica registrado como "Ex-aluno" | Atendido (via dicionário `Ex-${t('cliente')}`) | `src/blocos/atendimento/atendimento.test.ts` ("CA5 e reconhecimento") |
| Nova mensagem pós-resposta dentro de 4h reabre como pendente; eco atrasado não marca | Atendido | `src/blocos/atendimento/atendimento.test.ts` |
| Prioridades de reconhecimento e nono dígito | Atendido | `src/blocos/atendimento/atendimento.test.ts` |
| Rota paginada, equipe 403/0 linhas, isolamento 4 usuários e `app_sistema` | Atendido | `src/blocos/atendimento/atendimento.test.ts`, `src/servidor/autorizacao.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |
| LGPD: prévia, exportação e exclusão (reconhecido e desconhecido pelo telefone) | Atendido | `src/servidor/dados-titular.test.ts` |
| Seed com os 4 tipos independente do dia de hoje | Atendido | `scripts/seed/atendimento.ts`, `tests/banco/seed-demo.test.ts` |

## 8. Verificação local

Base: `36bfbbf39c2f08e340d78ddefbc6c832a7b3f9e3`. Executado no Mac em 26/12/2026 via `mise exec --`, uma suíte pesada por vez:

| Check | Resultado |
| --- | --- |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado (0 alertas) |
| `pnpm checar:termos` | Aprovado (0 alertas) |
| `pnpm checar:tabelas` | Aprovado (62 tabelas no schema `public`) |
| `pnpm db:gerar` | Sem mudanças pendentes |
| `pnpm test --maxWorkers=4` | Aprovado (239 arquivos, 1.675 testes) |
| `pnpm test:isolamento --maxWorkers=3` | Aprovado (29 arquivos, 128 testes). Rodada anterior sem limite de workers teve timeouts de 15 s por contenção de PGlite no Mac |
| `pnpm build` | Aprovado |
| `pnpm tamanho` | Aprovado (212,80 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (114 testes) |
| `gitleaks` e `semgrep` (`p/default`) | Verificados sobre o commit final (resultado no repasse) |
