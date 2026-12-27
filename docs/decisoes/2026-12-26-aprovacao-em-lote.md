# AUT.4: Aprovação em lote e modo automático

Card `t_4563a8bd`, branch `codex/aut4-aprovacao-em-lote`, pasta `/Users/gustavomorsch/Projects/judo-wt/aut4`. Base `3abcc9153fd6697dc8c5da1d10d4cf47a8a02e98`, com EVT.1 e COM.3. Origin conferido como `gustavomorsch/judo-publico`; autor e committer noreply. O Gustavo informou a reserva local no Hermes. Esta sessão não dispõe de ferramenta do Hermes e não consultou nem alterou o card. Entrega somente em commit local, para revisão independente em outra sessão.

## Comportamento

- `/aprovar`, o cartão do Hoje e as três rotas de aprovação exigem dono ou rahz. Equipe recebe 403 nas rotas e continua sem ler `receitas` ou `execucoes` pela RLS. O encaixe não faz consulta para equipe. A API usa contexto do servidor, corpo estrito, `no-store` e CLASSIFICACAO_ROTAS.
- A tela agrupa por receita, com destinatário e prévia. Tem carregamento, erro com retentativa, vazio e sucesso. Dados são separados por espaço no cache e removidos na troca existente. A perda de autorização oculta a lista. Os testes de navegador cobrem 320 e 375 px, conteúdo sem espaços e fonte em 200%.
- Cada página mostra até 20 pendentes, por início da espera e ID. “Aprovar todas” captura somente os IDs e revisões das prévias visíveis daquela receita, no instante do clique. Não busca IDs adicionais no servidor. Prévia indisponível permite descartar, mas não aprovar; o lote informa que essas prévias ficaram de fora. Havendo mais, o dono decide e atualiza a página.
- Até 20 decisões por pedido, sem duplicatas e com corpo limitado a 8 KiB. Cada item tem sua própria transação. Uma falha de decisão não desfaz as outras nem mantém travas de várias receitas. A resposta informa aceitas e falhas. A tela consulta depois o resultado da fila por até cinco minutos, mostrando preparadas, falhas, ignoradas, canceladas, agendadas e as que precisam de nova aprovação separadamente. Depois do limite, conserva os dados e permite consultar manualmente sem reiniciar o acompanhamento automático. A desistência após as quatro tentativas existentes conta como falha; tentativas ainda possíveis continuam pendentes.
- Aprovar reserva a pendente e grava uma tarefa e um evento na mesma transação. Não prepara a mensagem na requisição. A tarefa usa a fila existente e a mesma idempotência da ação. Clique duplo, duas abas, decisão repetida e disputa entre aprovação e descarte têm somente um vencedor.
- Eventos `automacoes.execucao_aprovada` e `automacoes.execucao_descartada` levam somente IDs da execução e da receita. O gatilho existente fixa `ator_id` pelo contexto do banco. Tarefas levam somente `execucaoId`; nenhuma prévia, nome, telefone ou texto. Logs de erro expõem somente códigos técnicos e ID do espaço. Não há dependência nova.

## Prazo, travas e prévia

A espera começa quando o motor passa para `aguardando_aprovacao`, depois da espera programada e da primeira condição verdadeira. A migration usa `atualizado_em` como início para pendências anteriores. Cada nova espera ganha uma tarefa de vencimento. O despacho horário também recupera até 50 pendências vencidas por espaço, inclusive registros antigos sem tarefa.

Ao completar 48 horas, a execução fica `cancelada`, motivo `SEM_APROVACAO`. A função de decisão usa `clock_timestamp()` depois de obter as travas: aguardar outra transação não estende o prazo. Uma aprovação aceita antes do vencimento pode terminar de preparar depois. A aprovação válida sai da situação de espera, por isso a tarefa de vencimento não a cancela. A lista e o cartão excluem vencidas; o registro AUT.5 mostra “Cancelada. Sem aprovação” desde o prazo, mesmo se o agendador estiver atrasado. A materialização no banco depende da fila ou do despacho seguinte. A data do cancelamento por prazo é o próprio vencimento, não a hora da leitura ou do agendador.

Decisão, execução e desligamento usam a ordem de travas receita e depois execução. O despacho recupera vencidas somente no final, sem tentar adquirir trava de receita depois. A função estreita usa a situação atual sob trava; ninguém decide uma execução já agendada, concluída ou cancelada. Desligar cancela imediatamente pendentes e aprovadas ainda na fila, por gatilho. Religá-la não ressuscita essas execuções.

`DefinicaoReceita.previa` é uma consulta, sem chamar a ação. A rota roda em transação somente leitura e em savepoint por prévia, de modo que uma definição que tente escrever não grava nem esconde as demais. A definição retorna nome, texto, ID e destino para a revisão interna; a resposta da API contém somente nome, texto e um digest SHA-256. O digest inclui ID do destinatário, destino, nome, texto, parâmetros atuais e atualização da receita. Só o digest é persistido em `execucoes.previa_aprovada`; a prévia não cria mensagem, tarefa ou evento.

A tarefa volta a conferir receita ligada, ciclo de ativação, blocos necessários e condição com dados atuais. Pagamento real antes ou depois da aprovação impede o lembrete na prova de integração. Antes da ação, o motor refaz a prévia e compara a revisão. Mudança de nome, destino, texto ou ajustes devolve a execução à aprovação, mesmo que a receita esteja agora em automático, sem renovar as 48 horas originais.

A definição recebe `ctx.previaAprovada`. A porta de preparação também aceita uma guarda interna `previaEsperada`, comparando ID, telefone normalizado e texto efetivamente preparados antes de gravar. A definição de teste usa essa guarda. Assim uma mudança entre conferir a prévia e preparar não libera conteúdo diferente. `PREVIA_ALTERADA` desfaz a ação no savepoint e pede nova aprovação. Definições futuras devem usar essa guarda e manter a condição de dinheiro sincronizada com a cobrança no próprio bloco, conforme seu contrato; AUT.4 não implementa DIN.17 ou COM.6.

## Modo automático e demonstração

O formulário permite salvar o modo automático. Para receitas que dependem de dinheiro ou têm `envioEmMassa`, exige confirmação explícita na própria página. A API também exige `confirmarAutomatico: true` na transição, mesmo com a receita desligada. Manter um automático já salvo não pede confirmação novamente. Ativação continua sujeita à disponibilidade e aos blocos necessários.

A mudança de modo preserva o que já esperava aprovação. Somente execuções novas no modo automático seguem sem decisão. O catálogo marca cancelamento e recesso como envio em massa. Os dois lembretes são classificados por dependerem de dinheiro. Cuidado, aniversário e aniversário de vínculo são mensagens individuais por acontecimento.

As oito receitas do pacote continuam `disponivel: false`. `RECEITAS_PRODUCAO` continua vazio. Cuidado, aniversário e lembrete são provados com definições de teste baseadas na receita de teste existente, sem ligar o catálogo nem acrescentar ação de produção. O E2E usa exclusivamente a receita de teste, disponível apenas em desenvolvimento e teste.

“Preparada” é mensagem na fila de envio assistido. A aprovação não prova envio. COM.4 e COM.6 continuam ausentes. O registro preserva o resultado real: aprovada aguardando preparação, mensagem preparada, descarte e cancelamento por prazo. Sem aprovação pela equipe, reprocessamento AUT.6, regras COM.6, envio pela API COM.4 ou mensagens de ocasião COM.9.

## Migration e integração com REP.4

O Drizzle gerou `0145_aprovacao_receitas.sql` nesta base. Ela acrescenta início da espera, ID da aprovação, digest e índice parcial em `execucoes`, além das funções e gatilhos do card. `app_usuario` continua sem INSERT, UPDATE, DELETE ou TRUNCATE em execuções. Recebe somente EXECUTE em `privado.decidir_execucao_receita(uuid,text,text)`, função SECURITY DEFINER com `search_path = ''`, autorização por membro e papel do banco, espaço ativo, validação de decisão e transição restrita. Outros papéis não recebem EXECUTE. `app_sistema` ganha UPDATE apenas nas três colunas do motor. Testes de isolamento cobrem ausência de contexto, dono de A, equipe de A, dono de B e membro de ambos com A e B ativos, além da proibição de escrita direta.

REP.4 reservou 0145 em outra branch. Não houve salto manual nesta entrega. Quando o revisor avisar que essa migration entrou antes, a AUT.4 deverá ser gerada como 0146 sobre a base integrada:

1. Guardar o trecho SQL próprio da AUT.4, depois das instruções de schema geradas pelo Drizzle.
2. Preservar a 0145 e os metadados integrados do REP.4. Retirar somente os artefatos ainda não aplicados da antiga geração da AUT.4, recuperando journal e snapshots da nova base.
3. Rodar `mise exec -- pnpm db:gerar --name aprovacao_receitas`. Conferir que o Drizzle produziu 0146 somente com o delta de execuções e anexar o trecho SQL próprio revisado.
4. Atualizar o snapshot esperado em `tests/banco/esquema.test.ts` para 0146. Aplicar as migrations do zero e repetir os checks, isolamento e revisão do novo SHA. Não apenas renomear um snapshot antigo, pois isso perderia o schema integrado do REP.4. Não editar migration já aplicada.

## Decisões para o Gustavo

1. Ao desligar, cancelar pendentes e aprovadas ainda não preparadas. Ao passar para automático, preservar pendentes para decisão explícita e aplicar automático somente às novas.
2. Requerer nova aprovação quando o conteúdo ou destino mudarem, mantendo o prazo original. A guarda interna da preparação faz parte do contrato de futuras definições executáveis.
3. O limite de 20 cobre tela, decisão e acompanhamento. Falhas ficam isoladas; resultados são acompanhados por até cinco minutos e podem ser consultados manualmente depois. O registro permanece disponível depois.
4. Cancelamento e recesso pedem confirmação como receitas de envio em massa; lembretes pedem por dinheiro. A confirmação não torna disponível uma receita incompleta.
5. O prazo é garantido na decisão e na leitura. Persistir o cancelamento depende do agendador; indisponibilidade ou acúmulo da fila pode atrasar essa gravação, sem permitir aprovar ou preparar uma execução vencida.
6. A concorrência foi exercitada no PGlite, de conexão única. A serialização real na Neon e os 10 ms de CPU no Worker não foram medidos nesta sessão. O trabalho de ação fica em tarefa individual, com limites de leitura e pedido, sem declarar o G0 resolvido.

## Verificação da entrega revisada, c7778a3

Comandos executados no Mac, com `mise exec --`. Paralelismo limitado a dois workers, sem aumentar tempos limite. Antes das suítes completas foi executado `pgrep -fl vitest`; as suítes de outras sessões foram aguardadas. Nenhum processo alheio foi encerrado.

| Check | Resultado |
| --- | --- |
| `pnpm typecheck` | Passou |
| `pnpm lint` | Passou |
| `pnpm checar:termos` | Passou |
| `pnpm test --maxWorkers=2` | 237 arquivos, 1.629 testes aprovados, sem falhas |
| `pnpm checar:tabelas` | Passou, 60 tabelas públicas |
| `pnpm test:isolamento --maxWorkers=2` | 30 arquivos, 131 testes aprovados |
| `pnpm build` | Passou, telas e Worker, sem exigir variáveis de ambiente |
| `pnpm tamanho` | Passou, 212,32 KB gzip para teto de 250 KB |
| `pnpm test:e2e --workers=2` | 114 cenários aprovados, sem falhas |
| `pnpm db:gerar` | Depois da 0145, nenhuma mudança adicional de schema |
| `uvx --from semgrep==1.185.0 semgrep scan --config p/default --error --metrics=off` | Código 0, nenhum achado em 1.075 arquivos, com os avisos abaixo |

O E2E de AUT.4 prova Hoje, descarte, lote, preparação pela fila real, confirmação na página, estados e dimensões. Os testes dirigidos também provaram repetição de decisões, pagamento real antes e depois de aprovar, vencimento no limite, prévia que tenta escrever, alteração entre prévia e preparo, limitação a 20, falha isolada, autoria e isolamento. A suíte completa e o isolamento separado passaram sem a falha intermitente de Pessoas.

Os testes anteriores que recusavam automático na AUT.3 foram atualizados para o contrato AUT.4, mantendo a recusa de ativação indisponível e acrescentando a confirmação de risco. O registro de encaixes do Hoje inclui o novo cartão. A fixture de AUT.5 que simula uma aprovação ainda no prazo usa início de espera atual, preservando a data de criação usada pelo registro.

Semgrep manteve os limites originais e informou três timeouts: `express-ssrf` em `src/blocos/dinheiro/geracao-cobrancas.test.ts` e `src/blocos/dinheiro/lembretes-pagamento.test.ts`; `unknown-value-with-script-tag` em `src/web/rotas.tsx`. Essas três combinações de arquivo e regra não concluíram a análise. O comando encerrou com 0 achados e código 0; isso não equivale a análise integral sem limitações. Os arquivos novos de serviço, rotas e tela da aprovação foram conferidos na lista de alvos do Semgrep.

Segurança no diff: contexto e papel vêm do servidor; função estreita com espaço e papel conferidos no banco; nenhum UPDATE de execuções para usuário; SQL parametrizado; trava compartilhada entre decisão e ação; corpo e lote limitados; nenhuma saída de rede na ação; sem dados pessoais em eventos, tarefas e logs. Os testes negativos cobrem todos os quatro usuários, falta de contexto e escrita direta negada. A varredura da skill e o Gitleaks do commit local ficam vinculados ao SHA no repasse final. O Gitleaks usa, sem pipe, `gitleaks git --exit-code 1 --redact --log-opts="3abcc9153fd6697dc8c5da1d10d4cf47a8a02e98..HEAD" .`.

Limites restantes: concorrência real na Neon, CPU do Worker e revisão independente não realizadas nesta sessão. Sem push, PR, merge, deploy, alteração de credenciais ou acesso a produção.


## Correção da revisão independente, rodada 1

Correção sobre `c7778a3f50946adc6ed86314968244283ede499d`, mantendo a base original, a pasta e a branch. O parecer pediu mudanças e aprovou permissões, isolamento, prazo e migration. Esses mecanismos não foram refeitos. A única alteração na 0145 é o acréscimo da política de leitura recomendada no item 3, autorizado expressamente pelo Gustavo para esta migration ainda não publicada. Sem renumeração.

1. **Acompanhamento limitado:** a preparação continua na fila existente. A tela avisa que não é imediata e informa as rodadas às 6h e de hora em hora das 7h às 22h, no horário de Brasília. A janela automática dura no máximo cinco minutos desde a confirmação da aprovação na tela, também quando a consulta falha desde o início ou depois de um resultado válido. Não há retentativa automática por foco, reconexão ou montagem do observador. Após o limite, o último resultado válido fica visível, erros permanecem explícitos e “Consultar resultado de novo” faz uma consulta manual sem abrir outra janela automática. Nenhuma mudança no agendador ou no preparo das mensagens.
2. **Nova aprovação separada da fila:** `pendentes` conta somente `agendada`. O campo `aguardandoAprovacao` conta `aguardando_aprovacao`. A tela explica, no singular ou plural, que a mensagem mudou e exige nova aprovação. Ao detectar uma contagem positiva nova, invalida as prévias e o Hoje. Respostas repetidas com a mesma contagem não repetem essa invalidação. Sem agendadas, o acompanhamento para imediatamente, mesmo quando há mensagens devolvidas à aprovação.
3. **Eventos restritos:** a política `eventos_aut4_leitura_restrita`, na 0145, é RESTRICTIVE para SELECT de `app_usuario`, como a AUT.1. Somente dono e rahz leem os dois tipos de evento da decisão. A política não amplia os grants nem altera as políticas que delimitam o espaço ativo. Testes provam as duas leituras autorizadas, equipe sem leitura e ausência de leitura cruzada entre espaços.
4. **Nome da rotina:** `automacoes.expirar_aprovacao` passa a aparecer como “Cancelar aprovações vencidas”.
5. **Confirmação como alerta:** falta de confirmação para automático é exibida com papel `alert` e token `warning`. A cor de sucesso fica reservada a ajustes salvos. O alerta desaparece ao confirmar ou mudar o modo. O teste de tela e o E2E conferem o papel correto.
6. **Falha de decisão observável:** o serviço recebe o ID do espaço do contexto validado e registra somente esse ID e o código técnico extraído do erro. Não registra mensagem, SQL, telefone, nome, prévia ou corpo do pedido. A falha continua isolada por item. O teste verifica exatamente as duas chaves do log e a continuação do lote.
7. **Lote com A e B:** o teste envia dois IDs reais, um de cada espaço. Como dono de A, recebe uma decisão aceita e `NAO_ENCONTRADA` para B. A execução de B permanece integralmente igual à anterior.

Antes da correção, os testes novos e as novas asserções reproduziram oito falhas. Depois, passaram 35 testes dirigidos de serviço, isolamento e tela. Os cinco casos com relógio simulado cobrem pendente, erro depois de um resultado válido, erro desde o primeiro pedido, consulta manual depois do limite e retorno à aprovação no singular e plural. Verificam ausência de pedidos após o prazo por mais uma hora, preservação do último resultado sob erro, recarga das prévias e do Hoje sem ciclo e parada sem agendadas. O serviço usa o motor e a fila reais para devolver mensagens à aprovação depois da troca de modelo e de telefone.

### Decisões para o Gustavo nesta rodada

Preparação imediata continua fora desta correção. O dono é informado sobre a cadência real da fila e pode atualizar o resultado manualmente depois dos cinco minutos. A migration permanece 0145 até pedido separado. A leitura dos eventos ficou mais restrita; nenhuma permissão de execução ou alteração de dados foi ampliada.

### Verificação da rodada 1

Todos os comandos do projeto foram executados com `mise exec --`. As suítes pesadas rodaram em sequência, com dois workers, depois da checagem de processos via `pgrep -fl vitest`. Suítes de outras sessões foram aguardadas; nenhum processo alheio foi encerrado e nenhum tempo limite foi aumentado.

| Check | Resultado nesta correção |
| --- | --- |
| `pnpm typecheck` | Passou |
| `pnpm lint` | Passou |
| `pnpm checar:termos` | Passou |
| `pnpm test --maxWorkers=2` | 238 arquivos, 1.636 testes aprovados, sem falhas |
| `pnpm checar:tabelas` | Passou, 60 tabelas públicas |
| `pnpm test:isolamento --maxWorkers=2` | 30 arquivos, 133 testes aprovados |
| `pnpm build` | Passou, telas e Worker |
| `pnpm tamanho` | Passou, 212,32 KB gzip para teto de 250 KB |
| `pnpm test:e2e --workers=2` | 114 cenários aprovados depois do build |
| `uvx --from semgrep==1.185.0 semgrep scan --config p/default --error --metrics=off` | Código 0, nenhum achado em 1.076 arquivos; um timeout abaixo |

Nesta rodada o Semgrep não concluiu a regra `javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag` em `src/web/rotas.tsx`, arquivo não alterado pela correção. O limite foi mantido. Essa combinação de regra e arquivo continua sem análise concluída, apesar do código de saída 0. Os demais dois timeouts da entrega inicial não se repetiram neste comando.

A política restritiva foi aplicada do zero no PGlite pelos testes de isolamento. A função de decisão, grants de execuções, prazo de 48 horas, motor e fila não foram alterados. O E2E confirma o aviso de cadência, o botão manual, a confirmação com papel de alerta e a ausência de rolagem horizontal. Não há dependência nova nem mudança em AGENTS.md, workflows, fabrica.toml, regras de segredo, reputação, integrações, webhook ou frequência.

A varredura da skill de segurança e o Gitleaks do commit novo são vinculados ao SHA final no repasse. O comando do Gitleaks, sem pipe, é `mise exec -- gitleaks git --exit-code 1 --redact --log-opts="c7778a3f50946adc6ed86314968244283ede499d..HEAD" .`, apenas no intervalo desta correção. As evidências históricas acima pertencem ao SHA revisado; os checks desta seção foram executados novamente sobre o conteúdo da correção.

Todos os sete itens pedidos foram atendidos. Preparar mensagens imediatamente continua fora do escopo, conforme o pedido, pois exige decisão do Gustavo. Permanecem sem nova aferição a concorrência na Neon e a CPU do Worker, além da regra do Semgrep que atingiu seu tempo limite. O novo commit preserva `c7778a3f50946adc6ed86314968244283ede499d` como pai e exige novo parecer independente. Sem push, PR ou merge.
