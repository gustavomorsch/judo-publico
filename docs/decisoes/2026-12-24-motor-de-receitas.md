# Decisão: Motor de receitas (AUT.2)

- **Data:** 2026-12-24
- **Card:** AUT.2 (`t_886348ac`), bloco `automacoes`
- **Status:** Implementado localmente, corrigido após a 1ª revisão, aguardando a 2ª revisão independente
- **Superfície sensível:** migrations `0121` e `0122` (tabelas, RLS, gatilhos em `tarefas` e `pessoas`), rotina de hora em hora, ações entre blocos, permissões de `app_sistema`
- **Relacionadas:** FUN.8 (agendador e `tarefas`), NUC.1 (`eventos`), AUT.1 (`2026-12-18-registro-das-rotinas.md`), COM.2 (`2026-12-17-envio-assistido.md`)

## 1. Contexto

"Quando acontecer isto, se aquilo, faça isto" vira uma receita declarada em código, que cada espaço liga ou desliga. O motor não cria fila nova: usa `tarefas`, as rotinas e os eventos que já existem. Não há tela nem receita de produção neste card (`RECEITAS_PRODUCAO` está vazia).

## 2. Desenho

### 2.1 Tabelas

- `receitas`: uma linha por espaço e chave (`UNIQUE`). Além do card, `ligada_em` (a partir de quando os acontecimentos valem) e `cursor_em` (último evento lido).
- `execucoes`: uma linha por acontecimento tratado, com `UNIQUE (espaco_id, receita_id, chave_idempotencia)`. A chave é `evento:<id>` ou `horario:<dia>:<alvo>`. Além do card, `concluida_em`, para o registro mostrar a hora em que a ação rodou.

### 2.2 Caminho de um acontecimento

1. A rotina `automacoes.despachar_receitas` cria uma tarefa por espaço e por hora.
2. O despachante trava as receitas ligadas, lê os eventos novos e cria, na mesma transação, a execução `agendada` e a tarefa `automacoes.executar_receita`, marcada para `executar_em` ou para agora, o que for mais tarde. A fila atende primeiro o mais antigo, e um evento passado não pode furar a vez dos outros espaços.
3. A tarefa trava a execução, confere se a receita segue ligada, avalia a condição e roda a ação. A ação e a situação `executada` ficam na mesma transação.

| Situação | Quando |
| --- | --- |
| `agendada` | Criada, esperando a hora ou uma nova tentativa |
| `executada` | A ação rodou |
| `ignorada` | Condição falsa, com o código do motivo, ou dados removidos a pedido do titular |
| `aguardando_aprovacao` | Receita no modo `aprovacao`: para aqui e nunca roda sozinha (AUT.4) |
| `cancelada` | A receita foi desligada antes da hora |
| `falhou` | Quarta tentativa sem sucesso, com o código do erro |
| `bloqueada` | Prevista no banco, sem nenhum código que a produza (regra de envio, COM.6) |

### 2.3 Cursor

- `eventos.ocorrido_em` é gravado antes do commit, então um evento pode aparecer depois de o cursor passar por ele. A leitura volta 24 horas e descarta, no próprio `SELECT`, o que já tem execução. A `UNIQUE` é a garantia final.
- O cursor só avança até o último evento lido, nunca pelo relógio do Worker.
- Ligar ou religar grava `ligada_em` com o relógio do banco (gatilho) e zera o cursor: o histórico e o que aconteceu com a receita desligada não disparam.
- Limite aceito: um evento confirmado mais de 24 horas depois de gravado, com outro evento lido nesse meio tempo, se perderia. As transações do sistema duram segundos. A alternativa (guardar o número da transação em `eventos`) exigiria mudar a tabela mais usada do núcleo.

### 2.4 Falhas

- **Dois despachantes:** o segundo espera a trava do primeiro e não encontra nada novo.
- **Erro no despacho de uma receita** (por exemplo, em `alvos()`, inclusive erro de SQL): cada receita roda no seu savepoint, e as outras seguem criando execuções. A que falhou ganha uma tarefa só dela, do mesmo tipo do despacho, com a chave da receita em `chave_idempotencia` e em `dados`, mais o código do erro. Essa tarefa segue as quatro tentativas da FUN.8 e aparece no registro da AUT.1. O despacho de cada hora continua tentando a receita, mas não abre outra tarefa enquanto houver uma com tentativa pela frente.
- **Queda entre criar e agir:** a tarefa já existe; a recuperação da FUN.8 a retoma depois de 15 minutos.
- **Erro no meio da ação:** o savepoint desfaz o que ela gravou. Por isso a ação só pode gravar no banco; saída para fora é outra tarefa, com chave própria.
- **Desistência:** um gatilho em `tarefas` marca a execução como `falhou`, inclusive quando a desistência vem da recuperação de tarefa interrompida, que não passa pelo executor. "Tentar de novo" (AUT.1) a devolve a `agendada`. O gatilho roda dentro da reserva da fila, que é de todos os espaços, por isso ignora um `execucaoId` inválido em vez de lançar erro.

### 2.5 Acesso e dados pessoais

- A equipe não lê `receitas` nem `execucoes`: a execução pode apontar para evento de dinheiro que ela não vê. Como a equipe lê `tarefas`, a tarefa da execução leva só o ID dela. A tarefa de repetição leva a chave da receita e o código do erro: a equipe pode ver que uma receita falhou, sem saber para quem.
- Dono e rahz leem as duas e ajustam `ligada`, `modo` e `parametros`. Ninguém do app grava execução nem apaga.
- `app_sistema` atualiza só `receitas.cursor_em` e, em `execucoes`, `situacao`, `resultado` e `concluida_em`.
- `resultado` só aceita UUID ou código em maiúsculas; qualquer outro valor derruba a tarefa com `RESULTADO_INVALIDO`.
- Apagar uma pessoa apaga as execuções que a têm como alvo e limpa resultados com o ID dela. É um gatilho próprio em `pessoas`, sem reescrever as funções de LGPD que outros cards também alteram.

### 2.6 Receita e rotas de teste

`src/receitas/index.ts` só inclui a receita de teste quando `AMBIENTE` é `desenvolvimento` ou `teste`. As rotas `/api/demo/automacoes/*` respondem 404 fora desses ambientes. Para conferir na versão de teste, como dono: `POST /receita` com `{"ligada": true}`, `POST /evento` com `{"pessoaId": "..."}`, o disparo do agendador em `POST /api/admin/agendador/disparar` (operador) e `GET /execucoes`.

## 3. Matriz de aceite

| Critério | Prova em `src/blocos/automacoes/receitas.test.ts` |
| --- | --- |
| 1. Um evento cria uma execução e a ação roda uma vez | "CA1", com a receita de teste e a mensagem preparada |
| 2. O mesmo evento duas vezes cria uma execução | "CA2" (cursor voltado e `UNIQUE`) e "dois despachantes ao mesmo tempo" |
| 3. Receita desligada não cria execução | "CA3" e "ligar e religar não disparam para o histórico" |
| 4. Espera até as 9h do dia seguinte | "CA4" (relógio simulado e virada do dia) e o teste com fuso de Manaus |
| 5. Condição falsa fica ignorada com motivo | "CA5" |

Falha isolada por receita, limite de 24 horas do cursor, ordem da fila e tarefa com dados inválidos também têm teste no mesmo arquivo. Isolamento em `tests/isolamento/receitas.test.ts` e no motor genérico. Rotas em `rotas-demo.test.ts`.

## 4. Decisões para o Gustavo

1. **Desligar cancela o que estava agendado**, mesmo que a receita seja religada antes da hora.
2. **A condição é avaliada na hora de agir**, depois da espera, com os dados daquele momento (quem pagou nesse meio tempo não recebe cobrança). Uma execução com condição falsa só aparece como ignorada quando a espera termina.
3. **A aprovação também é pedida depois da espera**, e só para o que passou na condição. Receita nova nasce desligada e no modo `aprovacao`.
4. **Segunda reserva na rodada do agendador:** sem ela, uma receita sem espera só agiria na rodada seguinte, uma hora depois. O total por rodada continua em 50 tarefas.
5. **O limite de 50 tarefas por rodada é de todos os espaços juntos**, e esta rotina soma uma tarefa por espaço por hora. Com dezenas de espaços o limite precisa ser revisto. Cada despacho cria até 50 execuções por espaço; o resto fica para a hora seguinte. No gatilho de horário, o que não couber até as 22h do dia se perde, e o mesmo vale para uma receita que falhe até o fim do dia.
6. **A rotina aparece para o dono** em Configurações > Automações como "Verificar automações", mesmo sem receita ligada.

## 5. Limitações

- O PGlite tem uma conexão só: os testes de dois despachantes rodam em sequência. A proteção em concorrência real vem do `FOR UPDATE` e da `UNIQUE`, padrões do Postgres, e não foi exercitada na Neon.
- O tempo de CPU do despacho não foi medido no Worker. O trabalho é limitado a 50 execuções por tarefa.
- A RET.2, em paralelo, também usa `0121` e `0122`. Quem entrar depois gera de novo as suas: `pnpm db:gerar --name receitas_e_execucoes`, a migration própria com o conteúdo da atual `0122` e o número do snapshot em `tests/banco/esquema.test.ts`.

## 6. Fora do escopo

Receitas prontas do pacote e tela (AUT.3), aprovar e recusar (AUT.4), regra de envio que bloqueia (COM.6), criar receita do zero e passos de IA. Uma receita ainda não confere se o bloco que ela usa está ligado no espaço: isso precisa entrar com a primeira receita de produção.
