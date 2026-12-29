# Decisão: Sair da lista (COM.7)

- **Data:** 2026-12-28
- **Card:** COM.7 (`t_43acc96f`), bloco `comunicacao`
- **Base:** `0b5693eb299d0dca7c3ed1598cf5baf8b58b14df` (`main`, com ATD.8)
- **Branch:** `gemini/com7-sair-da-lista`
- **Superfície sensível:** tabela nova com RLS (`preferencias_envio`), coluna de exceção em `mensagens`, webhook do WhatsApp, rotas de API, política restritiva de eventos e funções LGPD (`0163` e `0164`)
- **Relacionadas:** COM.4 (envio pela API e janela 24h), COM.6 (regras de envio), ATD.1/ATD.2/ATD.8 (contatos e funil do WhatsApp), NUC.12 (LGPD). Fora deste card: página de preferências do responsável (COM.10), palavra para voltar a receber, catálogo aprovado na Meta (COM.5), aviso em massa (COM.8) e cancelamento automático na baixa.

## 1. Objetivo

Quem não quer receber mensagens automáticas sai com uma palavra no WhatsApp ("SAIR" ou "PARAR"), recebe uma única confirmação e o sistema deixa de mandar mensagens automáticas para aquela pessoa. No envio assistido, o dono é avisado antes do envio e só prossegue se confirmar explicitamente.

## 2. Regras implementadas

1. **Modelo de dados (`public.preferencias_envio`):**
   - Colunas: `id`, `espaco_id`, `pessoa_id`, `tipo`, `recebe`, `alterado_em`, `canal`, `criado_em`, `atualizado_em`.
   - Chave natural `UNIQUE (espaco_id, pessoa_id, tipo)` além de `(espaco_id, id)` e FKs compostas para `espacos` e `pessoas`. Sem linha significa que a pessoa recebe aquele tipo.
   - Cinco tipos com chaves neutras e CHECK obrigatório: `avisos`, `lembretes_pagamento`, `cuidado`, `aniversario` e `avaliacao`.
   - Três canais com CHECK obrigatório: `whatsapp`, `dono` e `link`.
   - RLS: `dono` e `rahz` leem; apenas `dono` insere e atualiza via `app_usuario`; `equipe` não lê nem grava. `app_sistema` tem `SELECT`, `INSERT` e `UPDATE`, restrito por política a gravar apenas `canal = 'whatsapp' AND recebe = false` no espaço ativo (nunca religa nem forja outro canal). Nenhum papel do app tem `DELETE` ou `TRUNCATE`.
2. **Reconhecimento de "SAIR" no webhook sem gravar o texto:**
   - Em `separarAvisosWhatsapp` (`src/blocos/integracoes/whatsapp/webhook.ts`), o campo `text.body` é lido apenas em memória quando `type === 'text'`.
   - `ehPedidoSaidaWhatsapp` recusa textos acima de 64 caracteres antes de qualquer `replace` ou `normalize`, evitando custo quadrático com entradas longas e mantendo o orçamento de 10 ms de CPU.
   - Vale somente conteúdo inteiro igual a `SAIR` ou `PARAR`, ignorando maiúsculas, acentos, espaços/invisíveis nas pontas e pontuação no fim. Frases como `"Vou sair mais cedo hoje"` e mensagens não-texto não contam.
   - O aviso salvo em `privado.avisos_recebidos` guarda apenas o sinal booleano `pedido_saida: true` calculado pelo servidor, nunca aceito do JSON recebido. O texto original não entra em `avisos_recebidos`, `tarefas`, `eventos`, logs ou mensagens de erro.
3. **Gravação da saída e proteção contra corrida e atraso:**
   - A ligação entre `integracoes` e `comunicacao` fica em `src/servidor/webhooks.ts`, sem criar ciclo de imports e mantendo intactos o registro do contato (ATD.1), a janela de 24 horas (COM.4) e o funil (ATD.2 e ATD.8).
   - `registrarSaidaPorWhatsappNoBanco` reutiliza `reconhecerPessoasPorTelefoneSistemaNoBanco`, desligando os cinco tipos para todas as pessoas do espaço com aquele telefone (com e sem nono dígito), adquirindo `travarEnvioPessoa` em ordem crescente de `pessoa_id`.
   - Aviso repetido não duplica linhas nem eventos. Aviso atrasado compara a hora em que a pessoa escreveu (limitada à chegada) com `alterado_em` e não desfaz uma mudança igual ou mais nova.
   - Se todas as pessoas com aquele telefone já estavam fora de todos os tipos, nada é regravado e nenhuma nova confirmação sai, evitando laço de conversa com outro robô.
4. **Confirmação pela fila do COM.4 com execução imediata pós-webhook e exceção estreita:**
   - Texto livre: `"Pronto, você não vai mais receber mensagens automáticas da <nome do espaço>."`, enviado uma única vez por pedido mesmo quando várias pessoas compartilham o telefone, com chave de idempotência ligada ao aviso (`comunicacao:confirmacao_saida:<avisoId>`).
   - Logo após o commit da tarefa `webhook.whatsapp`, no mesmo segundo plano (`waitUntil`) de `src/servidor/webhooks.ts`, o servidor executa imediatamente a tarefa `tarefaConfirmacaoId` ligando `criarExecutoresEnvioApi` a `abrirEnvioWhatsappNoBanco` sem importar `comunicacao` em `integracoes` nem vice-versa. Assim a confirmação sai na hora, inclusive na versão de teste onde não há cron.
   - A coluna `mensagens.confirmacao_saida` (default `false`), com CHECK exigindo `canal = 'api'`, `modelo_chave = 'texto_livre'` e `origem_bloco = 'comunicacao'`, só pode ser gravada internamente pelo servidor. `app_usuario` não grava mensagens de `canal = 'api'`, `app_sistema` não tem `UPDATE` nessa coluna e `esquemaEnviarPelaApi` é `.strict()` (recusa o campo em rotas).
   - Na confirmação de saída, `podeEnviar` dispensa saída, aceite e limite semanal. O silêncio só é dispensado na tentativa imediata logo após o webhook (`dispensarSilencioConfirmacao: true`). Se a confirmação sobrar para o agendador (por exemplo, queda do segundo plano ou lote acima do limite imediato), o executor padrão respeita o horário de silêncio e agenda para o fim do silêncio. A janela de 24 horas continua obrigatória nos dois casos.
   - O enfileiramento da confirmação corre isolado em `SAVEPOINT com7_confirmacao_saida` (no padrão do ATD.2), e o envio imediato acontece após o commit da saída: falha ao enfileirar, erro da Meta ou conexão desligada preservam integralmente a saída gravada.
5. **Regras em `podeEnviar` e mapa único de modelos:**
   - A saída é conferida antes do aceite: na API, tipo desligado devolve `{ decisao: 'bloqueado', codigo: 'PESSOA_SAIU', motivo: 'pessoa saiu' }`, com ou sem aceite e mesmo com urgência aprovada pelo dono.
   - Mensagens já `na_fila` antes do pedido de saída falham na execução com `falha_codigo = 'PESSOA_SAIU'`, sem chamar a Meta, com frase própria em `src/lib/whatsapp.ts`.
   - O mapa único em `src/lib/preferencias-envio.ts` cobre `boas_vindas`, `campanha_avaliacao`, `consentimento`, `lembrete_antes`, `lembrete_depois`, `pesquisa_saida`, `reativacao`, `hello_world` e `texto_livre`; modelo ausente cai em `avisos`. Um teste percorre todos os modelos dos pacotes e falha se surgir modelo sem mapa.
6. **Envio assistido:**
   - `listarMensagens` sinaliza `pessoaSaiu: true` para mensagens preparadas cujo tipo está desligado para a pessoa.
   - A tela `/mensagens` mostra `"Esta pessoa pediu para não receber mensagens."` antes do envio e exige caixa de confirmação explícita do dono, revalidada no servidor (`confirmarSaida: true` somente para papel `dono`).
   - Horário de silêncio e limite semanal continuam valendo; a aba em branco segue nascendo no clique e fecha se o servidor recusar.
7. **Rotas e serviço de preferências:**
   - `GET` e `PUT /api/comunicacao/pessoas/:pessoaId/preferencias`, registrados em `CLASSIFICACAO_ROTAS` (bloco `nucleo`, papel mínimo `dono`) e com segmento `preferencias` em `src/lib/sanitizar-sentry.ts`. `PUT` aceita somente `dono` (equipe e Rahz recebem 403).
   - O serviço `atualizarPreferenciaEnvioNoBanco` recebe `canal` do chamador para atender tanto ao dono (`dono`) quanto à futura página do responsável (`link`, COM.10).
   - Mudanças geram evento `comunicacao.preferencia_envio_alterada` apenas com IDs, tipo(s), `recebe` e `canal`, protegido da leitura pela equipe pela política restritiva `eventos_com7_leitura_restrita`.
8. **LGPD (`0164` sobre `0156`):**
   - `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco` partem integralmente das versões da `0156`, acrescentando apenas `preferencias_envio`. `dadosDaPessoa` e `ROTULOS_CONTAGENS_TITULAR` incluem a coleção na exportação JSON e CSV.

## 3. Decisões para o Gustavo

1. **Sem rota pública de preferências agora:** a finalidade de link da página do responsável ainda não existe (será criada no COM.10). O serviço `atualizarPreferenciaEnvioNoBanco` e o CHECK de `preferencias_envio.canal` já aceitam `canal = 'link'`, mas o COM.10 ainda precisará de migration própria porque `app_publico` hoje não tem privilégio em `preferencias_envio` (além de incluir a nova finalidade em `links_acesso`).
2. **Mapeamento inicial dos modelos aos cinco tipos:** `boas_vindas`, `consentimento`, `hello_world` e `texto_livre` em `avisos`; `lembrete_antes` e `lembrete_depois` em `lembretes_pagamento`; `reativacao` e `pesquisa_saida` em `cuidado`; `campanha_avaliacao` em `avaliacao`. `aniversario` já existe como tipo válido e pronto para futuros modelos.
3. **Evento de mudança no webhook:** quando "SAIR" desliga vários tipos de uma pessoa de uma só vez, grava um único evento `comunicacao.preferencia_envio_alterada` por pessoa com a lista de tipos desligados, reduzindo ruído na linha do tempo. Alterações pela rota `PUT` gravam um evento por tipo alterado.
4. **Sem dependência nova e sem variável de ambiente nova.**

## 4. Limitações

- **Teste no celular real pendente:** não houve chamada real à Meta. Todos os fluxos de webhook e confirmação imediata foram testados com o provedor simulado e assinatura HMAC SHA-256 local.
- **Confirmação que sobra para o agendador durante o silêncio:** se a tentativa imediata logo após o webhook não concluir (por exemplo, queda do segundo plano ou lote acima de 10 avisos) e o cron rodar ainda no horário de silêncio (como às 6h), a confirmação aguarda o fim do silêncio (8h) e só sai se a janela de 24 horas continuar aberta.
- **Número sem cadastro:** quando alguém que não está em `public.pessoas` envia "SAIR", não há pessoa para gravar a preferência e nada automático é enviado para esse número. O aviso segue o fluxo normal do webhook (janela 24h e contato desconhecido ATD.1/ATD.2), sem enviar confirmação. Se essa pessoa for cadastrada depois, nasce recebendo por padrão até nova preferência.
- **Voltar a receber por palavra-chave** e **tela de preferências do responsável** ficam fora do escopo (COM.10 e cards futuros). Hoje a reativação por tipo é feita pelo dono via `PUT /api/comunicacao/pessoas/:pessoaId/preferencias`.
- **Concorrência no PGlite:** os testes provam a ordem fixa de `travarEnvioPessoa`, mas o PGlite serializa transações na mesma conexão; a proteção entre conexões concorrentes no PostgreSQL depende também da revisão da trava transacional.
- **Migrations provisórias:** geradas como `0163` e `0164`. Se a `main` avançar antes do merge, gerar novamente a partir da nova base com `pnpm db:gerar` (nunca só renomear) e reaplicar as três adições de LGPD sobre a versão mais recente das funções.

## 5. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: "SAIR" grava saída de todos os tipos e envia "Pronto, você não vai mais receber mensagens automáticas da Judô Exemplo." na hora (inclusive às 22h05) | Atendido (webhook completo com Meta simulada, sem rodar fila à mão; celular pendente) | `src/blocos/comunicacao/sair-da-lista.test.ts` ("CA1", "SAIR às 22h05 pelo webhook completo") |
| CA2: `podeEnviar` devolve "bloqueado: pessoa saiu" para envio automático, com ou sem aceite | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` ("CA2") |
| CA3: Rota de preferências muda cada tipo e registra data e canal | Atendido (inclui 403 equipe/Rahz e canal `link` no serviço) | `src/blocos/comunicacao/sair-da-lista.test.ts` ("CA3") |
| CA4: No assistido para quem saiu, tela mostra "Esta pessoa pediu para não receber mensagens" e dono decide | Atendido (unidade, componente e E2E 375 px) | `src/blocos/comunicacao/sair-da-lista.test.ts` ("CA4"), `src/web/mensagens-enviar.test.tsx`, `e2e/mensagens-enviar.spec.ts` |
| Frases com "sair", tipos não-texto, sinal forjado e texto nunca persistido | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Aviso repetido, já saiu de tudo (sem laço) e aviso atrasado | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Duas pessoas no mesmo telefone (com e sem nono dígito), trava em ordem fixa, 1 confirmação e outro espaço intacto | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Mensagem na fila antes do SAIR falha com `PESSOA_SAIU` e frase própria | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts`, `src/lib/whatsapp.test.ts` |
| Confirmação às 22h e no limite semanal (sem aceite), exigindo janela 24h | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Conexão desligada preserva a saída; número sem cadastro segue fluxo normal | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Mapa de modelos cobre todos os modelos dos pacotes | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
| Isolamento 4 usuários, Rahz sem escrita, `app_sistema` restrito e evento restrito à equipe | Atendido | `tests/isolamento/preferencias-envio.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |
| LGPD: prévia, exportação (JSON e CSV) e exclusão incluem `preferencias_envio` | Atendido | `src/blocos/comunicacao/sair-da-lista.test.ts` |
