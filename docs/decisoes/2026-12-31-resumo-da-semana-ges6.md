# Decisão: Resumo da semana (GES.6)

- **Data:** 2026-12-31
- **Card:** GES.6 (`t_de59730c`), bloco `gestao`, com uma porta nova em `comunicacao`
- **Base:** `fa22a18bc71174db7ccd2076797b2d4f7ee864b3` (`main`, com RET.1)
- **Branch:** `claude/ges6-resumo-da-semana`
- **Superfície sensível:** migration `0173` (duas funções `SECURITY DEFINER`), leitura do e-mail do dono por `app_sistema`, envio de e-mail, agendador, rota nova e destino depois do login.
- **Relacionadas:** FUN.8 (tarefas e agendador), GES.1 (catálogo), GES.4 (metas), GES.5 (atraso no fim do dia), RET.1 (mensagem de cuidado). Fora deste card: fechamento do mês (GES.8), envio pelo WhatsApp da Rahz, resposta em horário de aula (ATD.3) e reprocessamento (AUT.6).

## 1. Como funciona

Na segunda, a partir das 7h do espaço, cada dono recebe um e-mail com o nome da escola, a semana e um link. O link abre `/resumo/semana/AAAA-Snn` dentro do app. Os números são calculados quando a página abre, com a sessão de quem abriu.

A rotina não calcula nada. Assim `app_sistema` não ganha acesso novo a dinheiro, metas ou alunos: só as duas funções da `0173`, que devolvem quem é dono e o e-mail de um dono. O e-mail também não tem de onde tirar esses dados. Não usamos `resumoDoPeriodo` (AUT.5) pelo mesmo motivo: ele depende da sessão do dono.

## 2. Regras

### Semana

- Semana ISO, de segunda a domingo, no fuso do espaço. `2026-S53` vai de 28/12/2026 a 03/01/2027.
- Semana inexistente (`2025-S53`), mal escrita ou futura devolve 400. A semana em andamento abre e conta até hoje.
- `/resumo/semana` sem código abre a última semana completa. É o item "Resumo da semana" do menu do dono.

### Rotina e e-mail

- Usa `quando: 'hora'`. O disparo de "segunda" roda às 9h UTC, 6h em São Paulo. A chave `gestao.resumo_semana:<semana>` faz a rodada das 7h criar a tarefa. Se essa rodada não acontecer, a das 8h cria, e assim por diante até 22h da mesma segunda.
- São duas tarefas: `gestao.resumo_semana`, uma por espaço, e `gestao.enviar_resumo_semana`, uma por dono. A falha de um dono não segura nem repete o e-mail do outro.
- O pedido ao Resend sai depois do commit, com `Idempotency-Key` por espaço, semana e dono. Se a resposta se perder ou o Worker cair, a nova tentativa usa a mesma chave e o Resend não entrega de novo.
- O Resend guarda a chave por 24 horas. Com 23 horas ou mais desde a criação da tarefa, o envio termina com `PRAZO_ENCERRADO` em vez de arriscar um segundo e-mail.
- Resposta 409 `invalid_idempotent_request` conta como enviado: a chave já foi aceita com outro texto, o que acontece se o nome do espaço mudar entre duas tentativas.
- Falha do e-mail segue a FUN.8 (4 tentativas). Para isso, `concluirAposChamada` em `agendador.ts` passou a tratar `ErroTarefaCodigo` lançado pela chamada externa. O envio por API do COM.4 não lança esse erro e não mudou.
- Casos sem envio terminam como feitos, com o motivo em `tarefas.dados` e no log, só com IDs: `CANAL_NAO_CONFIGURADO` (falta chave, remetente ou `APP_URL`), `SEM_DONO`, `SEM_DESTINO`, `ESPACO_RECEM_CRIADO` e `PRAZO_ENCERRADO`.
- O endereço é lido na hora do envio por `privado.email_dono_resumo_semana_sistema`. Não entra em tarefa, evento, log nem mensagem de erro.
- O canal é a interface `CanalResumoSemana`. O WhatsApp da Rahz entra como outra implementação, sem mexer na rotina.

### Números

| Número | De onde vem | Semana passada muda? |
| --- | --- | --- |
| Entradas e saídas | Indicadores de `pessoas`, com o período da semana | Só se alguém corrigir a data do vínculo |
| Frequência | Indicador de `presenca` (exige também `agenda`) | Só se a chamada for corrigida |
| Recebido | Indicador de `dinheiro` | Só com recebimento lançado com data retroativa |
| Em atraso | `obterEmAtrasoNoFimDoDiaNoBanco` (GES.5), no domingo | Não. Sem reconstrução confiável, mostra "Sem histórico" |
| Contatos respondidos em 24 h | `calcularRespostasEm24hNoBanco` de `atendimento`, congelado | Só até 24 h depois do domingo. Resposta, resolução e "Não é interessado" posteriores não contam |
| Em risco | Último cálculo de `retencao` | O sistema só guarda o último. Aparece com data e hora, e só se o cálculo caiu entre a segunda da semana e sete dias depois do domingo. Fora disso, "Sem histórico" |

"Respostas em horário de aula" depende do ATD.3 e não aparece na tela.

### Metas

Cada meta é avaliada como estava no domingo. Meta criada depois fica de fora. Meta editada ou encerrada depois volta ao alvo, ao prazo e à situação daquele dia, lidos do primeiro evento gravado após a semana. O valor segue a mesma regra dos números:

- "Ativos com pagamento em dia" e "Pagos até o vencimento" mostram "Sem histórico" em semana passada. Os dois leem a situação e o vencimento atuais da cobrança, que mudam com cancelamento e acordo. Reconstruir ficou para outro card.
- "Contatos com resposta humana em até 24 horas" usa o mesmo corte do número da página: domingo mais 24 horas.

### Contatos depois do corte

O painel do ATD.4 e o cartão do GES.5 continuam olhando a situação de hoje. Só o resumo congela a conta:

- Resolução com `resolvido_em` depois do corte é ignorada.
- Resposta depois do corte também. Sem isso, um contato resolvido na semana e respondido meses depois voltaria para a conta.
- "Não é interessado" vale como estava no corte. A marca tem hora em `nao_interessado_em`; quando foi desfeita depois, a situação anterior sai do último evento de `vendas` gravado até o corte.

### O que o sistema fez por você

`contarEnviosDoSistemaNoBanco` conta mensagens preparadas por `dinheiro`, `automacoes`, `retencao` e `reputacao` com situação enviada, entregue ou lida e `enviada_em` dentro da semana. Preparada, descartada, na fila, com falha ou sem confirmação não conta. Modelo ainda sem nome próprio entra em "outras mensagens".

### Tela e login

- Cada número, as metas e as contagens rodam em savepoint próprio. A parte que falha aparece como erro e o resto continua.
- O link leva `?espaco=`. Quem está com outro espaço aberto vê um aviso e um botão para trocar, sem números do espaço errado.
- Quem abre o link sem login volta ao resumo depois do código, inclusive quando ainda precisa do segundo fator. O caminho fica em `sessionStorage`, só no formato exato do resumo, e é apagado ao ser usado: vale para uma navegação.
- Na tela Automações, a rotina aparece como "Toda segunda-feira" (`frequenciaNaTela`), embora dispare de hora em hora.

## 3. Medições

- **CPU:** 0,67 ms por pedido, média de 30, com 400 pessoas, três aulas e 400 mensagens na semana, 17 consultas distintas. Medido no Mac, com o código já aquecido, sem HTTP e sem o tempo do banco (`resumo-semana-cpu.test.ts`). O Worker em produção não foi medido.
- **Tarefas:** cada segunda soma uma tarefa por espaço e uma por dono. A rodada processa 50 de todos os espaços juntos. As rotinas que já rodam de hora em hora criam três tarefas por espaço e sozinhas passam de 50 a partir de 17 espaços. Desse ponto em diante a fila cresce a cada hora e o e-mail da segunda atrasa sem hora certa para sair: numa simulação da revisão com 42 espaços, nenhum saiu entre 7h e 10h. O limite precisa de card próprio antes disso; este não mexe nele.
- **Pedidos externos:** um por dono, no máximo 50 por rodada. O limite de subpedidos do plano da Cloudflare não foi conferido.
- **Suíte completa:** a primeira rodada de `pnpm test` teve 17 falhas em 13 arquivos que este card não alterou, com a carga do Mac acima de 16. Os 13 passaram à parte (148 testes) e a suíte inteira passou com `--maxWorkers=5` (2.136 testes), sem mudar limite de tempo nem asserção.
- **Depois da revisão, em 01/01/2027:** `pnpm test` teve 2.144 aprovados e 2 falhas em `src/blocos/documentos/pendencias.test.ts`; o e2e teve 131 aprovados e 2 falhas (`termos-pendentes.spec.ts` e `turmas.spec.ts`). As quatro se repetem na base `fa22a18`, sem este card, porque esses testes dependem do dia em que rodam: os de aceite fixam 02/12/2026 e o link de 30 dias venceu em 01/01/2027; o de turmas falha às sextas, quando o seed põe outra turma na segunda. Não foram alterados aqui.

## 4. Decisões para o Gustavo

1. **O e-mail só avisa.** Números, alunos e dinheiro ficam atrás do login.
2. **Quem recebe:** todo dono em atividade. A Rahz abre a página, mas não recebe e-mail. Espaço criado depois do domingo só recebe na segunda seguinte.
3. **Envio assistido conta quando alguém marca como enviada.** O sistema preparou a mensagem e uma pessoa a enviou pelo WhatsApp. A tela explica isso.
4. **Bloco desligado some dos números, mas as mensagens que ele já enviou continuam na contagem**, porque aconteceram naquela semana.
5. **Para funcionar em produção** são necessários `APP_URL`, `RESEND_API_KEY` e `EMAIL_REMETENTE`, as mesmas do login por código e do resumo de falhas. `APP_URL` e `EMAIL_REMETENTE` estão no `wrangler.toml`; não conferi a chave de produção. Não há variável nem dependência nova.

## 5. Limitações

- O cron roda das 10h à 1h UTC. Em fusos distantes do brasileiro, o e-mail pode sair depois das 7h locais.
- Apagar um interessado ou os dados de uma pessoa a pedido dela muda os números de semanas passadas, porque o registro deixa de existir. Trocar o telefone de um interessado também pode mudar os contatos respondidos.
- Um aviso de resposta do WhatsApp que chegue atrasado, mas com hora dentro do prazo, corrige o número.
- A lista de metas da página para em 100, o mesmo limite de `/metas`.
- Migration `0173` gerada sobre a `0172` (AUT.6) com `drizzle-kit generate --custom`. Se a `main` avançar com outra migration, gerar de novo, sem renomear.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: segunda às 7h, o dono recebe a mensagem com o link | `resumo-semana-rotina.test.ts`, `e2e/resumo-semana.spec.ts` (abre o link do e-mail) |
| CA2: números de cada bloco ligado e ritmo de cada meta | `resumo-semana.test.ts`, `src/web/resumo-semana.test.tsx` |
| CA3: contagens reais do que o sistema fez | `resumo-semana.test.ts` (enviadas contra preparadas, descartadas e com falha) |
| CA4: rodar duas vezes na mesma segunda não envia duas vezes | `resumo-semana-rotina.test.ts` |
| Outro fuso, virada de ano, semana 53, futura e inválida | `src/lib/resumo-semana.test.ts`, `resumo-semana.test.ts`, `resumo-semana-rotina.test.ts` |
| Falha do e-mail, nova tentativa, falha depois do envio, dois donos | `resumo-semana-rotina.test.ts` |
| Bloco desligado, sem metas, sem dados, pagamento depois da semana | `resumo-semana.test.ts` |
| Meta editada, encerrada ou criada depois da semana, inclusive com início retroativo | `resumo-semana.test.ts` |
| Cancelamento, acordo, resolução, resposta e "não é interessado" depois da semana não mudam o resumo | `resumo-semana.test.ts` (lê, altera e lê de novo; confere que o painel continua mudando) |
| Destino do login usado uma vez, com equipe e com segundo fator | `src/web/destino-login.test.tsx` |
| Equipe 403, quatro usuários, privilégios da `0173` | `resumo-semana.test.ts`, `tests/isolamento/resumo-semana.test.ts` |
| Valores e nomes longos em 375 px e 320 px, sem rolagem horizontal | `e2e/resumo-semana.spec.ts` |
