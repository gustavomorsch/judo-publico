# Decisão: "Não é interessado" para descartar contatos do WhatsApp (ATD.8)

- **Data:** 2026-12-28
- **Card:** ATD.8 (`t_e2b0ad8e`), blocos `vendas` e `atendimento`
- **Status:** Implementado localmente sobre `256b72f00188f0ae31011ef5debd7947db23e869` (`main`), aguardando revisão independente local antes de push e PR.
- **Superfície sensível:** migrations (`0161` e `0162`), função `SECURITY DEFINER` para `app_sistema`, rotas de mutação do bloco `vendas`, classificação em `src/servidor/autorizacao.ts`, sanitização do Sentry, RLS, isolamento entre espaços e LGPD.
- **Relacionadas:** VND.1 (`docs/decisoes/2026-12-26-interessados-e-experimental.md`), ATD.2 (`docs/decisoes/2026-12-27-interessado-whatsapp-atd2.md`), ATD.1 e NUC.12 (LGPD).

## 1. Objetivo e decisão de produto

Todo número desconhecido que escreve no WhatsApp continua entrando na lista de interessados, para nenhum aluno em potencial se perder. Quando o contato é fornecedor, engano ou propaganda, o dono tira o cartão da lista com um toque em **"Não é interessado"** (botão único, sem separar por tipo, aprovado por Gustavo em 27/12/2026), com opção imediata de **"Desfazer"** no aviso de sucesso. Depois de marcado, novas mensagens daquele número continuam registradas em `contatos_recebidos`, mas não criam outro interessado nem gravam o nome do perfil de volta.

## 2. Regras implementadas

### Banco de dados (`0161` e `0162`)

- **Coluna e restrição em `public.oportunidades`:** coluna `nao_interessado_em` (`timestamptz`, aceita nulo) sem criar nova etapa no funil. O CHECK `oportunidades_nao_interessado_coerente` garante que a marca só existe com `etapa = 'perdido'` e `responsavel_nome IS NULL` (combinado ao CHECK anterior `oportunidades_responsavel_nome_a_confirmar_coerente`, isso também força `responsavel_nome_a_confirmar = false`).
- **Índice de consulta:** `oportunidades_espaco_telefone_criado_idx` em `(espaco_id, telefone, criado_em DESC, id DESC)`, cobrindo também registros encerrados e marcados (o índice parcial anterior `oportunidades_aberta_unica_uidx` cobre apenas abertos).
- **Função `privado.garantir_interessado_whatsapp_sistema` (`0162`):** parte integralmente do texto da `0160`, preservando assinatura, `SECURITY DEFINER`, `SET search_path = ''` e `GRANT EXECUTE` exclusivo para `app_sistema`. Depois de conferir que não existe interessado aberto e antes do `INSERT`, lê o registro mais recente do telefone (com e sem o nono dígito) naquele espaço ordenado por `(criado_em DESC, id DESC)`. Se `nao_interessado_em IS NOT NULL`, não insere nada e não devolve linha.
- **`'perdido'` comum:** um interessado encerrado sem `nao_interessado_em` continua recriando novo interessado em `'novo'` quando a pessoa volta a escrever.
- **Coerência de `criado_em`:** no WhatsApp, `garantir_interessado_whatsapp_sistema` grava `GREATEST(p_escrita_em, COALESCE(p_recebida_em, p_escrita_em))`; no cadastro manual (`criarNaTransacao`), `criado_em` e `atualizado_em` recebem explicitamente o `agora` da operação em vez de depender apenas do `DEFAULT now()` do Postgres. Assim, um interessado aberto à mão depois da marca fica sempre à frente na ordenação por `(criado_em DESC, id DESC)`.

### Serviço, travas e rotas (bloco `vendas`)

- **Rotas novas:** `POST /api/interessados/:id/nao-interessado` e `POST /api/interessados/:id/voltar`, ambas com papel mínimo `dono`, bloco `pessoas`, classificadas em `src/servidor/autorizacao.ts` e com segmentos liberados em `src/lib/sanitizar-sentry.ts`.
- **Marcar (`marcarNaoInteressado`):** aceita apenas origem `'WhatsApp'`, etapa `'novo'` e `crianca_nome IS NULL`. Fora disso, devolve `409` com mensagem clara. Grava `etapa = 'perdido'`, `nao_interessado_em = agora`, limpa `proxima_acao`, `proxima_acao_em`, `responsavel_nome`, `responsavel_nome_a_confirmar`, `tipo_relacao` e `crianca_idade`, mantendo `telefone`, `origem` e `criado_em`.
- **Voltar (`voltarInteressado`):** limpa `nao_interessado_em` e reabre em `etapa = 'novo'` com `proxima_acao = 'responder'` e `proxima_acao_em` para hoje no fuso do espaço. Se já existir outro interessado aberto com o mesmo telefone (com ou sem o nono dígito), devolve `409` e a tela exibe o aviso.
- **Idempotência:** repetir `POST /nao-interessado` em registro já marcado ou repetir `POST /voltar` em registro já reaberto em `'novo'` devolve `200` sem gravar novo evento.
- **Eventos próprios:** `vendas.nao_interessado` e `vendas.nao_interessado_desfeito` em `TIPOS_EVENTO_VENDAS`, distintos de `vendas.perdido`, gravados apenas com IDs (`dados: {}`). O prefixo `vendas.` mantém a ocultação automática pela política `eventos_vendas_leitura_restrita` da `0160` para o papel `equipe`.
- **Ordem de travas:** tanto marcar quanto voltar leem o telefone sem travar, adquirem `pg_advisory_xact_lock(hashtextextended(espaco_id || ':' || telefone_canonico, 4101))` antes do `FOR NO KEY UPDATE` na linha e conferem se o telefone canônico não mudou no intervalo (usando `SAVEPOINT` para soltar a trava de linha e tentar de novo se o telefone tiver mudado). Essa ordem coincide com o ATD.1, o ATD.2 e o cadastro manual, evitando deadlock com o webhook.
- **Bloqueios enquanto marcado:** `PATCH /api/interessados/:id`, `POST /api/interessados/:id/experimental` e `POST /api/interessados/:id/perder` devolvem `409` pedindo para voltar à lista antes. Se o registro marcado for ligado a um cadastro (`usar-cadastro` ou `cadastro-rapido`), `concluirCadastroNaTransacao` limpa `nao_interessado_em` na mesma gravação.
- **Listas e contagens:** `GET /api/interessados` aceita `situacao` em `abertos`, `encerrados` e `nao_interessados`, devolvendo também `fuso` e `contagens` (`abertos`, `encerrados`, `naoInteressados`). Os marcados ficam fora de `abertos` e `encerrados`, tanto nos itens quanto nas contagens.

### Quando o bloqueio termina

1. **Voltar para a lista:** limpa a marca e reabre o registro em `'novo'`.
2. **Interessado aberto à mão depois da marca:** passa a ser o registro mais recente daquele telefone na escola. Mesmo que seja encerrado depois como `'perdido'` comum, o bloqueio acabou.
3. **Pessoa cadastrada com aquele telefone:** `privado.garantir_interessado_whatsapp_sistema` reconhece o número em `public.pessoas` antes de verificar `oportunidades`, e o ATD.1 já classifica o contato como cadastro/cliente/responsável/ex-cliente. O bloco `pessoas` não passa a depender de `vendas` só para limpar `nao_interessado_em`. A marca só é limpa automaticamente na tabela quando o cadastro parte do cartão do interessado (`usar-cadastro` ou `cadastro-rapido` ligado à oportunidade); no cadastro separado da pessoa, a marca continua em "Não são interessados" e o bloqueio volta se a pessoa trocar de telefone.

### Tela `/interessados` e LGPD

- O botão **"Não é interessado"** aparece diretamente no cartão apenas quando `podeMarcarNaoInteressado` é verdadeiro (`origem === 'WhatsApp'`, `etapa === 'novo'`, `criancaNome === null` e sem marca).
- Depois do toque, um aviso `role="status"` recebe foco e oferece **"Desfazer"** (chamando `POST /:id/voltar`). Erros de conflito (409) aparecem em `role="alert"`. Ao desfazer ou voltar para a lista, a mensagem avisa que nome, relação e idade anteriores não são restaurados.
- O terceiro filtro **"Não são interessados"** exibe telefone clicável, origem, data da marca formatada no fuso do espaço (`dd/mm/aaaa hh:mm`), **"Voltar para a lista"** e **"Apagar dados"** (apenas para `dono`, oculto para `rahz` em suporte). Quando há mais de 200 registros descartados, o rodapé informa apenas que a lista mostra os mais recentes, sem orientar a apagar registros antigos.
- Antes de confirmar **"Apagar dados"** de um contato marcado, a tela avisa que o número pode voltar para a lista se escrever de novo no WhatsApp.
- **LGPD:** `src/blocos/vendas/dados-titular.ts` já lê todas as colunas de `oportunidades` via `privado.oportunidades_titular(p)`, então a exportação inclui `naoInteressadoEm` automaticamente e `apagarTitular` / `apagarInteressado` apagam o registro e a marca sem alterar a migration `0156`.

## 3. Limitações conhecidas

- **Cadastro separado de pessoa não limpa a marca em `oportunidades`:** o card pede que cadastrar a pessoa limpe a marca, mas isso só acontece quando o cadastro parte do cartão do interessado (`usar-cadastro` ou `cadastro-rapido` ligado à oportunidade). Como o bloco `pessoas` não depende de `vendas` só para limpar `nao_interessado_em`, no cadastro separado a marca continua aparecendo em "Não são interessados" e o bloqueio volta se essa pessoa trocar de telefone depois.
- **"Desfazer" e "Voltar para a lista" não restauram dados apagados na marcação:** ao marcar como "Não é interessado", `responsavel_nome` (inclusive nome confirmado pelo dono), `tipo_relacao` e `crianca_idade` são limpos no banco por minimização de dados. Desfazer reabre em `'novo'` com `'Responder'` para hoje, sem restaurar esses campos (a tela avisa o dono na mensagem de retorno; se o contato escrever de novo no WhatsApp, o nome do perfil volta como `'a confirmar'`).
- **Concorrência real no PGlite:** o PGlite roda em conexão única, sem executar duas transações paralelas simultaneamente. A aquisição da trava transacional `pg_advisory_xact_lock` (semente `4101`) com a mesma chave do webhook antes do `FOR NO KEY UPDATE` na linha foi comprovada em `pg_locks` e pela ordem de execução, e as duas ordens de intercalação foram cobertas, mas bloqueio simultâneo real entre conexões só pode ser exercitado contra Postgres multi-conexão.
- **Contatos recebidos e janelas do WhatsApp sem cadastro:** apagar os dados de um contato descartado em `/interessados` não apaga `contatos_recebidos` nem `janelas_whatsapp` daquele telefone. Esse descarte permanece fora deste card, para a limpeza por prazo.
- **Itens fora do escopo:** separação por tipo (fornecedor, engano, propaganda), resposta automática (ATD.3), lista de pendentes (ATD.4), limpeza por prazo e chamada real à API da Meta.

## 4. Migrations (`0161` e `0162` provisórias)

As migrations `0161_nao_interessado_atd8.sql` e `0162_rls_nao_interessado_atd8.sql` foram geradas com `pnpm db:gerar`. Se a `main` avançar com outras migrations antes do merge, gere novamente com o Drizzle Kit (nunca apenas renomeie, porque o migrador ignora silenciosamente arquivos com `when` anterior ao último aplicado).

## 5. Decisões para o Gustavo

1. **Cadastro separado da pessoa e CA5:** o card pede "Cadastrar a pessoa limpa a marca", e nesta entrega isso só acontece quando o cadastro parte do cartão do interessado. Para não fazer `pessoas` depender de `vendas`, no cadastro separado a marca continua em "Não são interessados", e o bloqueio volta se a pessoa trocar de telefone depois. Confirmar se essa simplificação fica aceita ou se prefere um gancho de `pessoas` para `vendas` em card futuro.
2. **Ordem de `criado_em` entre WhatsApp e cadastro manual:** `garantir_interessado_whatsapp_sistema` grava `GREATEST(p_escrita_em, COALESCE(p_recebida_em, p_escrita_em))` e o cadastro manual grava `criado_em = agora`, mantendo o registro manual sempre à frente na ordenação `(criado_em DESC, id DESC)`.
3. **Dados limpos ao marcar não voltam no "Desfazer":** nome (mesmo confirmado), relação e idade são apagados ao marcar como não interessado; ao desfazer, o cartão volta só com telefone e origem, com aviso na mensagem da tela.

## 6. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: "Não é interessado" tira da lista e não conta como interessado nem como perdido | Atendido | `src/blocos/atendimento/atd8.test.ts`, `src/blocos/vendas/vendas.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| CA2: nova mensagem (com ou sem 9º dígito) entra em `contatos_recebidos`, não cria interessado, não grava nome de perfil e limpa `privado.avisos_recebidos` inclusive na repetição | Atendido | `src/blocos/atendimento/atd8.test.ts`, `e2e/interessados.spec.ts` |
| CA3: "Voltar para a lista" reabre em `novo` com `Responder` hoje e nova mensagem volta ao fluxo normal; 409 com outro aberto | Atendido | `src/blocos/atendimento/atd8.test.ts`, `src/blocos/vendas/vendas.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| CA4: mesmo número em outra escola não é afetado | Atendido | `src/blocos/atendimento/atd8.test.ts` |
| CA5: interessado aberto à mão ou pessoa cadastrada depois da marca encerra o bloqueio | Atendido em parte (interessado aberto à mão encerra o bloqueio e cadastro a partir do cartão limpa a marca; no cadastro separado de pessoa, a pessoa é reconhecida antes da marca, mas a marca continua em "Não são interessados" e o bloqueio volta se a pessoa trocar de telefone) | `src/blocos/atendimento/atd8.test.ts`, `src/blocos/vendas/vendas.test.ts` |
| CA6: equipe recebe 403 ao marcar e ao desfazer, e não vê eventos `vendas.*` | Atendido | `src/blocos/atendimento/atd8.test.ts`, `src/blocos/vendas/vendas.test.ts`, `src/servidor/autorizacao.test.ts` |
| CA7: exportação inclui a marca, exclusão a apaga e tela avisa antes de "Apagar dados" | Atendido | `src/blocos/atendimento/atd8.test.ts`, `src/web/interessados.test.tsx`, `e2e/interessados.spec.ts` |
| Extras: isolamento 4 usuários, trava 4101 antes do `FOR NO KEY UPDATE` e intercalação durante marcação (limite PGlite registrado), `'perdido'` comum recriando, idempotência sem evento duplicado, `app_sistema` sem acesso direto a `oportunidades` | Atendido | `src/blocos/atendimento/atd8.test.ts`, `src/blocos/vendas/vendas.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |
