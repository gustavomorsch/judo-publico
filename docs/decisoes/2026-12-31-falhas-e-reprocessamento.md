# AUT.6. Falhas e reprocessamento

31/12/2026, card `t_ca3100ea`, base `fa22a18bc71174db7ccd2076797b2d4f7ee864b3`.

## Levantamento

A fila da FUN.8 tenta quatro vezes. O gatilho da 0125 já marca a execução como `falhou` na desistência e a devolve a `agendada` quando a tarefa volta para `pendente`. A função da 0116 já permite ao operador global da Rahz usar “Tentar de novo” em Rotinas. O resumo diário da AUT.1 consulta as tarefas em `desistiu` com uma chave por data de Brasília.

O motor da AUT.2 prepara a mensagem e termina seu trabalho antes da resposta da API. A Meta pode recusar o envio depois de a fila ter dado a tarefa por concluída. É esse o caso que faltava no registro e no e-mail.

## O que o dono vê

O cartão do Hoje e a opção Só falhas consultam `privado.falhas_espaco()`. Contam falhas abertas dos últimos 30 dias, incluindo hoje no fuso do espaço. O link abre esse mesmo período em `/configuracoes/automacoes/registro?falhas=abertas`. Para ver uma falha antiga, o dono pode mudar as datas. O cartão some quando a última falha sai da lista. A equipe não recebe o cartão nem o registro. A Rahz com vínculo ativo segue a regra de Aprovar.

A consulta considera a tarefa da execução que desistiu, a repetição individual do despacho que desistiu antes de criar uma execução e o envio pela API. O despacho geral da hora pertence à operação. Um despacho individual mais novo substitui a ocorrência anterior só quando termina bem ou quando também desiste. Enquanto ele está pendente ou tentando, a falha anterior continua contando. Para uma falha de envio, a data é a da mudança na mensagem. Se o motor falhou depois, ao reprocessar, valem a data, o motivo e a versão da tarefa do motor. Para a tarefa, vale a conclusão ou a última atualização.

A migration 0172 concentra a classificação em uma consulta no banco. O registro consulta a situação da comunicação em lote pela porta pública do bloco. A consulta técnica cruza o ID da mensagem no mesmo espaço para filtrar antes de paginar e servir também ao resumo entre espaços. O código desconhecido aparece como falha com explicação em português. A falta de aceite, a saída da lista, o limite semanal e as demais regras de envio ficam fora do filtro. O resumo do período continua contando as ações executadas pelo motor.

## Quando é seguro tentar de novo

O dono ou um membro Rahz do espaço ativo pode reprocessar. O operador global continua usando Rotinas para tarefas a que tem acesso. A função `privado.reprocessar_automacao` lê o papel da sessão, exige vínculo ativo e trava receita, execução e tarefa. Se houver mensagem, confere o estado sob trava. O segundo pedido recebe conflito quando a falha saiu da lista ou a versão mudou. O evento `automacoes.reprocessada` usa o ator e o horário definidos pelo banco e guarda somente IDs. A equipe não lê esse evento.

A função reaproveita a tarefa da execução, inclusive a criada por aprovação. O motor volta a conferir a receita, os blocos, o gatilho, a condição e a prévia antes da ação. Uma mudança de prévia pede nova aprovação dentro das 48 horas originais, exceto na retomada de um envio recusado cujo contato ou texto mudou (seção seguinte). Passado o prazo, a execução é cancelada. No gatilho por horário, o alvo precisa estar na lista do dia original e a ocasião ainda precisa ser de hoje. A transação da ação conserva a chave que já identifica cada efeito.

O envio que o canal recusou antes de aceitar pode voltar à fila. O motor confere o contato atual e as regras de comunicação. O canal usa a mesma linha de mensagem, a mesma chave e a tarefa original. A referência de retorno identifica a tentativa para que um aviso antigo não altere o resultado da seguinte. O horário de silêncio adia a saída. O executor volta a consultar as regras antes da chamada externa.

Se houver confirmação de envio, identificador externo, tentativa incerta ou envio em curso, o botão fica indisponível. A mensagem sem confirmação aparece para conferência. Uma confirmação posterior atualiza a situação. A exclusão dos dados do titular remove a execução ou a referência ao alvo, conforme o fluxo já existente.

## Contato ou texto alterado depois da recusa

Versão reduzida, decidida por Gustavo: a mensagem recusada não é reenviada para o contato novo nem com o texto novo. Nenhuma receita real envia pela API hoje.

- No clique, `reprocessarFalhaNoBanco` compara o contato atual com o da mensagem. Quando a execução depende de aprovação, compara também a prévia. Se algo mudou, responde com conflito e o motivo, e nada muda na fila.
- Se a mudança vier depois do clique, o motor confere antes de pedir aprovação e antes de liberar o canal. A execução volta para `falhou` com `CONTATO_ALTERADO` ou `TEXTO_ALTERADO` e continua no Hoje, no registro e no e-mail.
- Se o reenvio estiver esperando o fim do silêncio, o canal confere o contato outra vez antes de chamar a Meta. Essa conferência vale só para o reenvio. O primeiro envio segue como antes.
- Se o contato ou o texto voltar ao que era, o botão volta a funcionar. “Dados removidos” fica só para quando o evento, a mensagem ou a pessoa não existem mais.
- No modo automático não há prévia a comparar: sem mudança de telefone, sai o texto já gravado na mensagem.
- Se a mudança acontecer enquanto a retomada espera aprovação, a tela de aprovação ainda mostra o item. Ao aprovar, nada sai e a falha reaparece com o motivo.

## Resumo da operação

Em produção, o agendador fecha o resumo às 20h de Brasília. As rodadas das 21h e 22h podem retomar o alerta se o provedor de e-mail falhar. A operação usa a fila de alertas da AUT.1 e a mesma chave diária nas retomadas e no disparo manual. A lista reúne as desistências e as mensagens que falharam mesmo com tarefa concluída. Os IDs da tarefa do envio e da tarefa da execução permitem eliminar repetições: cada execução sai em uma linha. Para automações, a identificação usa IDs, rotina, erro e horário, sem contato ou conteúdo.

O corte cobre as falhas abertas até a rodada das 20h. As posteriores aparecem imediatamente no registro e entram no próximo resumo se continuarem abertas. Uma falha que se resolve entre dois fechamentos pode aparecer só no registro. Para incluir uma ocorrência das 22h no próprio dia seria preciso abrir mão das rodadas de recuperação ou mudar a programação da operação.

## Matriz de aceite

| Critério | Prova |
| --- | --- |
| 1. Falha da Meta no registro | `falhas.test.ts` usa uma definição de teste, a fila real e a recusa simulada da Meta. Também cobre bloqueios por regra, envio incerto e erro desconhecido. |
| 2. Contagem no Hoje | `e2e/automacoes.spec.ts` navega do plural ao registro filtrado e volta ao singular. `hoje.test.ts` confere o conjunto de cartões. |
| 3. Reprocessamento sem duplicação | `falhas.test.ts` cobre disputa pela mesma versão, outra falha, despacho sem execução, prévia, condição, remoção de dados, duas chaves, entrega e aviso tardio. `tests/isolamento/falhas-automacoes.test.ts` verifica papéis e espaço ativo. |
| 4. E-mail | `falhas.test.ts` confere a recusa da API no resumo, erro do provedor, retomada e envio único. `automacoes.test.ts` cobre a fila existente e a virada do dia. |
| Celular | `registro-automacoes.test.tsx` e `e2e/automacoes.spec.ts` cobrem estados, texto longo, filtro e reprocessamento em 375 px. |

## Decisões para o Gustavo

- A janela do Hoje é de 30 dias. O histórico permite buscar períodos de até 366 dias por consulta.
- A Rahz pode reprocessar com o mesmo papel local que permite aprovar. Só o dono e a Rahz com vínculo no espaço veem a auditoria.
- O horário de corte deixa duas rodadas de recuperação. O disparo manual da operação pode antecipar o resumo daquele dia.
- A demonstração da linha de comando inclui uma tarefa que desistiu e um envio sem confirmação. Testes podem ativar os exemplos com `falhasAutomacoes: true`. A receita de teste só roda em teste e desenvolvimento. Os testes simulam a Meta e o provedor de e-mail.
- A migration foi gerada com Drizzle Kit sobre a 0171. O número 0172 depende da ordem de integração. Se a base avançar, gere outra migration sobre os metadados novos e confira o relógio do journal.
- Validação local com PGlite e Chromium. A concorrência na Neon, o consumo de CPU do Worker e a entrega por canais reais seguem sem medição.


## Reprodução e regressões

O teste de implantação contou cinco chamadas SQL explícitas do dono no Hoje, com quatro previstas. No caso isolado também deram cinco. Na base, o mesmo caso passou com quatro. A consulta do cartão novo explica a diferença. A medição agora identifica a chamada de `privado.falhas_espaco()` pelo SQL gerado. Continua exigindo as quatro leituras anteriores do dono, as três da equipe e as três da Rahz. Para AUT.6 exige mais uma leitura do dono, uma da Rahz e zero da equipe.

A 0113 já permite UPDATE de mensagens no envio assistido. A primeira prova de isolamento pressupunha revogação desse privilégio na tabela inteira. A prova corrigida tenta recolocar a mensagem da API na fila nos cinco contextos, incluindo a troca do espaço ativo, e exige zero linhas alteradas. O teste também verifica as permissões de tarefas, execuções, funções e consulta interna. A segunda rodada de isolamento passou nos 160 testes.

A suíte completa encontrou falhas de DOC.3 e AGD.3. Cada caso também falhou sozinho e no código da base, extraído com `git archive` na mesma worktree, com build próprio antes do Playwright.

- DOC.3, `src/blocos/documentos/pendencias.test.ts`, casos “CA2 e segurança” e “gerarLinkAceite com escopo familia”. O primeiro recebeu 500 em vez de 201. O segundo sofreu rollback no PGlite. A base teve as mesmas duas falhas entre sete testes. O Playwright de `e2e/termos-pendentes.spec.ts` também não encontrou o link para abrir o WhatsApp nos dois códigos. O relógio injetado é 02/12/2026 às 15h UTC. O prazo de 30 dias já tinha passado no relógio real do banco, que fixa `criado_em` pelo gatilho da 0025. A 0167 exige que o vencimento fique depois da criação.
- AGD.3, `e2e/turmas.spec.ts`, cenário do dono em 375 px. O navegador encontrou uma atividade das 16h na segunda-feira, além das duas previstas às 19h e 19h30. O caso repetiu o mesmo resultado sozinho e na base.

A comparação preservou as asserções de documentos e agenda. Os exemplos de AUT.6 são opcionais no seed programático. A demonstração de linha de comando os ativa. O build aprovou 214,97 KB gzip e a verificação do banco contou 65 tabelas. A prova da API usa a porta de envio real com resposta simulada. A disputa local usa duas requisições contra PGlite, que serializa as transações. A prova de concorrência em conexões físicas distintas continua pendente.


## Verificação no Mac

Os comandos rodaram com `mise exec --`, trava por PID, limite de carga e conferência da porta 8787. Cada rodada terminou antes da próxima. O lint identificou uma tradução duplicada e a conferência de consultas do Hoje precisou medir o cartão novo nos três perfis. Os dois casos passaram depois dos ajustes.

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck` e `pnpm lint` | Passaram após os ajustes finais |
| `pnpm checar:termos` e `pnpm checar:tabelas` | Passaram |
| `pnpm test:isolamento --maxWorkers=2` | 160 de 160 |
| `pnpm test --maxWorkers=3` | 2.095 de 2.097. As duas falhas de DOC.3 também ocorreram na base |
| `pnpm build` e `pnpm tamanho` | Passaram |
| `pnpm test:e2e --workers=2` | 131 de 133. DOC.3 e AGD.3 também falharam na base |
| `pnpm test:e2e e2e/automacoes.spec.ts -g AUT.6 --workers=1` | Passou em 375 px, com banco real de teste, navegação pelo Hoje, retorno ao singular e conferência da largura |
| `git diff --check` | Passou |

O Drizzle Kit gerou a migration com `generate --custom`. A execução local aplicou as migrations do zero. A varredura de backend registrou zero obrigatórios e zero alertas. A leitura de alguns arquivos auxiliares das skills retornou erro 60 do macOS. A conferência local cobriu a autorização da rota, os privilégios das funções, o filtro de dados pessoais e o bloqueio de envio duplo. O resultado do Gitleaks pertence ao SHA da entrega e fica no repasse após o commit.

## Correções depois da revisão independente

Feitas sobre `ce8ee4c00862661170d0150d096aea6e03e69ef1`, na nuvem. A 0172 foi alterada no lugar, porque ainda não tinha sido aplicada em nenhum banco. Journal e snapshot continuam iguais e `pnpm db:gerar` não cria arquivo.

| Item | Mudança | Prova em `falhas.test.ts` |
| --- | --- | --- |
| 1. Despacho que falha sempre | A tarefa mais nova só substitui a antiga se terminou como `feita` ou se já desistiu. Reprocessar a mais nova não traz a antiga de volta | Dez rodadas do agendador com o despacho quebrado e uma com ele consertado |
| 2. Contato ou texto alterado | Recusa no clique e volta para falha no motor | Troca antes, depois e durante a fila, nos dois modos, contando os pedidos à Meta |
| 3. Linha repetida no e-mail | Elimina também pela tarefa da execução | Recusa, reprocessamento e desistência do motor, com uma linha |
| 4. Segunda falha | Erro, data e versão da tarefa do motor quando ela é a mais recente | Mesmo cenário, com a aba antiga recebendo `INDISPONIVEL` |
| 5. Testes que faltavam | Corte das 20h, janela de 30 dias, aceite seguido de falha, horário em outro dia, prazo de 48 horas e aprovação na retomada | Cada regra foi desfeita por um instante e o teste correspondente falhou |

Continuam sem decisão: a falha sem saída que se repete todo dia no e-mail e o botão “Dar por resolvida”.

Verificação na nuvem, com Node 26.12.1 e pnpm 12.15.0:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos`, `pnpm checar:tabelas` | Passaram, 65 tabelas |
| `pnpm db:gerar` | Nenhuma mudança a gerar |
| `pnpm test` | 2.118 de 2.120. As duas falhas são as de DOC.3, já conhecidas |
| `pnpm test:isolamento` | 160 de 160 |
| `pnpm build` e `pnpm tamanho` | Passaram, 214,96 KB gzip |
| `pnpm test:e2e e2e/automacoes.spec.ts` | 5 de 5, com o Chromium 1243 instalado na nuvem, e não o 1255 fixado pelo Playwright do projeto |
