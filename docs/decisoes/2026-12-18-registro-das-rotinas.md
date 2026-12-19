# Decisão: Registro e falhas das rotinas (AUT.1)

- **Data:** 2026-12-18
- **Card:** AUT.1 (`t_d547ecdb`), bloco `automacoes`
- **Status:** Implementado localmente, corrigido após 1ª revisão local, aguardando 2ª revisão independente
- **Superfície sensível:** Papel (operador global da Rahz e restrição de equipe), envio de e-mail diário de falhas, leitura entre espaços de `public.tarefas`, reenvio de tarefa com `UPDATE` via função `SECURITY DEFINER` e migration `0116`.
- **Relacionadas:** FUN.8 (`agendador.ts` e `public.tarefas`), FUN.11 (`monitoramento-consumo.ts` e `privado.alertas_operacao`), NUC.5 (`2026-11-27-criar-espaco.md`), NUC.9 (`2026-11-28-acesso-de-suporte.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.13 (`2026-12-14-contas-a-pagar.md`).

## 1. Contexto

O card AUT.1 implementa AUT-05 (V1) e a base de AUT-04 e AUT-07: toda rotina que o sistema executa fica visível no registro, a Rahz acompanha por espaço a última execução e as falhas em aberto da semana em `/rahz/rotinas` com a ação "Tentar de novo", recebe um e-mail diário de resumo com todas as tarefas atualmente em `desistiu` (enviado na primeira rodada do agendador do dia em que houver pendência, incluindo desistências abertas de dias anteriores), e o dono consulta em `Configurações > Automações` a lista das rotinas do próprio espaço e a última execução de cada uma, em modo somente leitura.

## 2. Decisões tomadas

### 2.1 Migration `0116_funcoes_automacoes.sql` e escolha de `SECURITY DEFINER` em `privado` para "Tentar de novo"

- **Decisão para "Tentar de novo":** entre uma função `SECURITY DEFINER` estreita em `privado` conferindo `privado.e_operador_rahz()` e uma transação de `app_sistema` autorizada apenas na rota HTTP, escolhemos a função `SECURITY DEFINER` (`privado.reenfileirar_tarefa_operador`), executada sob `app_usuario` via `comTransacaoUsuario`, seguindo o mesmo padrão de NUC.5 e NUC.9.
  - **Motivo:** defesa em profundidade no banco (mesmo sem o middleware HTTP, o Postgres recusa não operadores com `42501`), mantém `app_usuario` sem nenhum privilégio direto de `INSERT`, `UPDATE` ou `DELETE` em `public.tarefas` e grava na mesma transação a atualização da tarefa e o evento `automacoes.tarefa_reenfileirada`.
  - **Comportamento:** aceita apenas tarefas em `desistiu` ou `falhou` (devolve `55000` -> HTTP `409` em `pendente`, `rodando` ou `feita`; `P0002` -> HTTP `404` se não existir), redefine `situacao = 'pendente'`, `tentativas = 0`, `proxima_tentativa_em = p_agora`, `iniciada_em = NULL`, `ultimo_erro = NULL`, `concluida_em = NULL` e **preserva `chave_idempotencia` e `dados`**.
  - **Evento sem dados pessoais:** grava `automacoes.tarefa_reenfileirada` em `public.eventos` com `dados = { operadorId, tipoTarefa, situacaoAnterior, chaveIdempotencia }`. Quando o operador global não possui linha em `public.membros` naquele espaço, limpa `app.usuario_id` apenas durante o `INSERT` do evento (restaurando logo em seguida) para não violar a FK `eventos_espaco_ator_fk` nem criar vínculo fantasma em `public.membros`.
  - **Restrição para equipe:** política `RESTRICTIVE` `eventos_aut1_leitura_restrita` em `public.eventos` garante que apenas `dono` e `rahz` leiam `automacoes.tarefa_reenfileirada`.
- **Leitura entre espaços para operadores da Rahz (`app_usuario`):** três funções `STABLE SECURITY DEFINER` com `SET search_path = ''`, conferência imediata de `privado.e_operador_rahz()` (`42501`) e `EXECUTE` exclusivo para `app_usuario`:
  - `privado.listar_espacos_rotinas_operador()` (limite 200 espaços; apenas `id`, `nome`, `fuso`, `pacote_id`, `blocos_ligados`, `dicionario`, sem dados pessoais);
  - `privado.resumo_tarefas_operador(p_agora timestamptz)` (agregação única por `(espaco_id, tipo)` com `falhas_semana` calculado nos últimos 7 dias corridos no fuso de cada espaço, usando `((p_agora AT TIME ZONE fuso)::date - 6)::timestamp AT TIME ZONE fuso`, evitando erro em virada de dia UTC);
  - `privado.listar_tarefas_falhas_operador(p_limite integer)` (até 200 tarefas em `desistiu` ou `falhou`, sem ler `dados`).
- **Leitura e reserva de alertas para o resumo diário (`app_sistema`):**
  - `privado.listar_tarefas_desistiram_sistema(p_limite integer)` com `SECURITY DEFINER`, `SET search_path = ''` e `EXECUTE` exclusivo para `app_sistema`, retornando somente dados do espaço e metadados usados no e-mail (`ultimo_erro` já sanitizado pela constraint `^[A-Z0-9_.:-]+$`, sem `chave_idempotencia` nem `dados`);
  - `privado.reservar_alertas_operacao_por_medida(p_medida, p_agora, p_limite, p_expiracao)` e atualização compatível de `privado.reservar_alertas_operacao_pendentes(p_agora, p_limite, p_expiracao)` para filtrar por `medida = 'cloudflare_workers_requisicoes_dia'`, permitindo reaproveitar `privado.alertas_operacao` sem interferir nos alertas de consumo da FUN.11.

### 2.2 Bloco `src/blocos/automacoes` sem alterar `espacos.blocos_ligados`

- Seguindo o padrão dos blocos `comunicacao` (COM.1/COM.2) e `gestao` (GES.1), `src/blocos/automacoes` expõe apenas `index.ts` como porta pública e recebe `ROTINAS_PRODUCAO` por injeção de dependência a partir de `src/servidor/app.ts`, evitando qualquer ciclo entre blocos (`tests/ciclos-blocos.test.ts` e `blocos/entrada-publica`).
- Não foi necessário adicionar uma entrada em `BLOCOS` nem alterar a constraint `espacos_blocos_ligados_validos`: a rota do dono (`GET /api/automacoes/rotinas`) usa `{ bloco: 'nucleo', papelMinimo: 'dono' }` (e reforça `exigirPapel('dono')` na rota), enquanto as rotas globais da Rahz (`/api/rahz/rotinas`, `/api/rahz/rotinas/tarefas/:id/tentar-novamente` e `/api/rahz/rotinas/resumo-diario`) usam `{ operadorRahz: true, motivo }`.

### 2.3 E-mail diário de falhas para a Rahz (idempotente e sem PII)

- Reaproveita a fila operacional `privado.alertas_operacao` (`conta_id = 'operacao-rahz'`, `medida = 'falhas_rotinas_dia'`), o remetente `EMAIL_REMETENTE`, o destinatário `EMAIL_ALERTAS_OPERACAO` e a chave `RESEND_API_KEY` da FUN.11, sem criar variável de ambiente nova.
- Chave de idempotência: `operacao:falhas_rotinas_dia:<AAAA-MM-DD>` no fuso `America/Sao_Paulo`, garantindo no máximo 1 e-mail de resumo por dia e repassando o mesmo valor no cabeçalho `Idempotency-Key` do Resend.
- Roda ao final de cada rodada do agendador (`executarRodadaAgendadorNoBanco`) quando as variáveis de e-mail operacional estão configuradas, além do disparo manual idempotente em `POST /api/rahz/rotinas/resumo-diario`. O envio acontece na primeira rodada do dia em que existir alguma tarefa em `desistiu` e lista todas as tarefas atualmente em `desistiu` no momento do envio (inclusive pendências ainda abertas de dias anteriores, cada uma com seu momento original de desistência). Uma tarefa que chegue a `desistiu` depois do envio daquele dia só entra no e-mail do dia seguinte, ficando visível imediatamente em `/rahz/rotinas`.
- O envio HTTP ao Resend ocorre sempre fora da transação do banco. Se falhar, retenta em 5 min, 30 min e 2 h (até 4 tentativas) mantendo a mesma `Idempotency-Key`.
- O corpo em texto puro lista apenas nome/ID do espaço, nome/tipo da rotina, código de erro sanitizado, ID da tarefa, tentativas e data/hora no fuso do espaço (zero nome, e-mail ou telefone de pessoas).

### 2.4 Nomes de rotinas, fuso do espaço e telas

- `src/lib/automacoes.ts` centraliza tipos compartilhados, tradução de nomes de rotina via dicionário (`resolverNomeRotina`, por exemplo `Gerar ${t('cobranca', { plural: true })}` -> `"Gerar mensalidades"`), formatação no fuso do espaço (`"rodou hoje às 06:00"`, `"rodou ontem às HH:MM"`, `"rodou em DD/MM/AAAA às HH:MM"`, `"ainda não rodou"`) e concordância de falhas na semana.
- **Tela `/rahz/rotinas` (`src/web/rahz-rotinas.tsx`, `React.lazy`):** protegida por `GuardaOperadorRahz`, com os quatro estados (carregando, vazio, erro com retentativa, sucesso), botão `"Tentar de novo"` por tarefa com falha, botão `"Enviar resumo diário"` e atalho a partir de `/rahz/espacos`.
- **Tela `/configuracoes/automacoes` (`src/web/configuracoes-automacoes.tsx`, `React.lazy`):** registrada em `REGISTRO_BLOCOS.nucleo` como `"Configurações > Automações"` com `papelMinimo: 'dono'`, somente leitura, sem exibir falhas (AUT.6 é V2), nos quatro estados e sem rolagem horizontal em 375 px.
- **Sentry (`src/lib/sanitizar-sentry.ts`):** incluídos `falhas_rotinas_dia` em `MEDIDAS_PERMITIDAS`, `dinheiro.inicializar_categorias` em `TIPOS_TAREFA_PERMITIDOS` e `automacoes`, `rotinas`, `tarefas`, `tentar-novamente` e `resumo-diario` em `SEGMENTOS_ROTA_PERMITIDOS`.
- **Seed (`scripts/seed/nucleo.ts` e `scripts/seed/tipos.ts`):** acrescentadas tarefas determinísticas derivadas de `agora` (feitas de `dinheiro.gerar_cobrancas` e `agenda.gerar_compromissos` às 06:00 local, além de `tarefaDesistiuA` em `desistiu` de `dinheiro.gerar_contas_pagar` com erro `CONEXAO_BANCO_ERRO`).

## 3. Matriz de aceite

| Critério | Prova |
| --- | --- |
| 1. `/rahz/rotinas` mostra, por espaço, cada rotina com a última execução e o número de falhas da semana. | `src/blocos/automacoes/automacoes.test.ts` (PGlite + HTTP, incluindo cálculo no fuso local na virada do dia e recusa `403` para dono, equipe e membro `rahz` não operador), `src/web/automacoes.test.tsx` e `e2e/automacoes.spec.ts` (375 px sem rolagem horizontal). |
| 2. O e-mail diário da Rahz lista cada tarefa que chegou a "desistiu", com o espaço, a rotina e o erro. | `src/blocos/automacoes/automacoes.test.ts` (conteúdo sem PII, `Idempotency-Key` por dia local, retomada após falha 503, convivência com FUN.11 e disparo integrado ao agendador na 4a falha) e `e2e/automacoes.spec.ts`. |
| 3. "Tentar de novo" muda a tarefa para pendente, e ela roda outra vez sem duplicar o que já tinha feito. | `src/blocos/automacoes/automacoes.test.ts` (reenvio via `POST /api/rahz/rotinas/tarefas/:id/tentar-novamente` mantendo `chave_idempotencia`, evento `automacoes.tarefa_reenfileirada` restrito a dono/rahz e reexecução real de `dinheiro.gerar_cobrancas` sem duplicar `cobrancas` nem `cobranca_itens`), `src/web/automacoes.test.tsx` e `e2e/automacoes.spec.ts` (com `expect.poll`). |
| 4. O dono vê em Configurações > Automações "Gerar mensalidades: rodou hoje às 06:00". | `src/blocos/automacoes/automacoes.test.ts` (`GET /api/automacoes/rotinas` com isolamento entre espaços A/B e `403` para equipe), `src/web/automacoes.test.tsx` (modo somente leitura e quatro estados) e `e2e/automacoes.spec.ts` (375 px, bloqueio para equipe). |

## 4. Decisões para o Gustavo

1. **Migration aditiva `0116_funcoes_automacoes.sql`:** o texto original do card não previa migration, porém a leitura entre espaços e o `UPDATE` de "Tentar de novo" em `public.tarefas` (onde `app_usuario` tem apenas `SELECT` no espaço ativo) exigiram funções estreitas `SECURITY DEFINER` em `privado`, além da filtragem por `medida` em `privado.reservar_alertas_operacao_pendentes` e da política `RESTRICTIVE` no evento `automacoes.tarefa_reenfileirada`. Nenhuma tabela nova foi criada.
2. **Reaproveitamento de `privado.alertas_operacao` e `EMAIL_ALERTAS_OPERACAO`:** nenhuma variável de ambiente nova foi introduzida. O resumo diário usa `EMAIL_ALERTAS_OPERACAO`, `EMAIL_REMETENTE` e `RESEND_API_KEY` (os mesmos da FUN.11).
3. **Janela de "falhas em aberto na semana":** adotada a janela dos últimos 7 dias corridos no fuso de cada espaço (`[hoje_local - 6 dias 00:00, agora]`), contando tarefas atualmente em `falhou` ou `desistiu` (exibido na tela como `"falhas em aberto na semana"`). Se preferir contar também falhas já recuperadas depois de um "Tentar de novo", isso exigiria uma tabela de histórico de execuções (AUT.2).
4. **Troca entre "um resumo por dia" e "fica sabendo no mesmo dia":** o envio atual é estritamente um e-mail por dia (chave `operacao:falhas_rotinas_dia:<AAAA-MM-DD>` em `America/Sao_Paulo`), disparado na primeira rodada do agendador em que houver tarefa em `desistiu`, listando todas as tarefas atualmente em `desistiu` (inclusive pendências abertas de dias anteriores). Como consequência, se uma tarefa desistir depois que o e-mail do dia já foi enviado, ela só entra no e-mail do dia seguinte (enquanto `/rahz/rotinas` a mostra imediatamente). Se preferir outra política para o aviso diário, as alternativas diretas são: (a) disparar o resumo apenas em um horário fixo no fim do dia (por exemplo, às 22h de Brasília, última rodada da janela horária), agrupando todas as desistências do dia em um único e-mail; ou (b) permitir um segundo e-mail no mesmo dia quando surgir uma desistência nova após o primeiro envio. Também foi exposta a rota `POST /api/rahz/rotinas/resumo-diario` (somente operador da Rahz, igualmente idempotente por dia) para disparo manual em teste e operação.
5. **Ajuste de teste acoplado ao seed (`src/blocos/dinheiro/geracao-cobrancas.test.ts`):** a consulta da etapa 2 do teste de rotina diária passou a filtrar pela chave `dinheiro.gerar_cobrancas:2026-12-06` para não colidir com as novas tarefas semeadas em `scripts/seed/nucleo.ts`.
6. **Dependências novas:** nenhuma.

## 5. Fora do escopo

- Receitas configuráveis pelo dono (AUT.2, V2).
- Aviso de falha ao dono (AUT.6, V2).
