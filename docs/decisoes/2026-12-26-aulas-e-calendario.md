# Decisão: Aulas que respeitam o calendário (AGD.9)

- **Data:** 2026-12-26
- **Card:** AGD.9, bloco `agenda`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** migrations `0135` e `0136`, RLS (leitura nova para `app_sistema`), alteração em lote de `compromissos`
- **Relacionadas:** AGD.4 (geração de aulas), AGD.5 (cancelar e remarcar), AGD.8 (feriados e recessos), AGD.10 (avisar responsáveis, fora deste card).

## 1. Objetivo

A rotina que gera as aulas pula feriados e períodos "sem aula". Cadastrar um período depois cancela as aulas já geradas, com o motivo "Recesso: nome do período". Apagar o período devolve essas aulas. Aula com chamada nunca é cancelada, e a tela avisa.

## 2. Decisões para o Gustavo

1. **O card dizia "sem migration", mas foram necessárias duas.** Sem guardar qual período cancelou cada aula, não há como devolver só as dele (critério 3). E a rotina, que roda como `app_sistema`, não tinha leitura do calendário.
2. **A aula volta com o mesmo registro**, não é criada outra. Ao apagar, a geração também cria as que a rotina tinha deixado de criar por causa do período.
3. **O que já passou não volta.** Apagado o período no meio do recesso, as aulas anteriores continuam canceladas. Como o período não existe mais, a agenda mostra só "Cancelada: recesso".
4. **Período com data passada também cancela** as aulas previstas que ficaram sem chamada, e elas não voltam ao apagar.
5. **Aula extra prevista dentro do período também é cancelada** e também volta. Criar uma extra ou remarcar para um dia fechado continua permitido, porque é escolha de quem está na tela.
6. **"Horário especial" não cancela nada.**
7. **Marcar ou desmarcar um feriado e mudar a cidade refaz a grade na hora.** Se a data passa a ser feriado, as aulas recorrentes previstas dos dias seguintes são apagadas, como se a rotina rodasse naquele momento. Ficam as de hoje, as extras, as que têm chamada e as já canceladas.
8. **Mudar o horário ou o local do grupo durante o recesso** tira da agenda as aulas dele que o recesso cancelou. Ao apagar o período, volta só a grade nova.
9. **Aula já gerada em feriado antes desta versão** continua na agenda até uma mudança de calendário, de grade ou cancelamento manual. Nada é apagado na publicação.
10. **"Recesso" não aparece na lista de motivos** do cancelamento manual: só o sistema usa.
11. **Dependências novas:** nenhuma.

## 3. Decisões técnicas

- **`compromissos.excecao_id`** (`0135`): nulo, com FK composta por `espaco_id` e `ON DELETE RESTRICT`. O serviço solta as aulas antes de apagar o período, na mesma transação. Dois `CHECK`: `recesso` entra na lista de motivos, e a ligação só existe com esse motivo.
- **Leitura para `app_sistema`** (`0136`): `SELECT` em `feriados`, `excecoes_local` e `feriados_ignorados`, as duas últimas com política do espaço ativo. Nenhuma gravação.
- **Em lote no banco.** Cancelar, devolver e apagar são uma instrução cada, sem laço no Worker.
- **Trava por espaço** (`pg_advisory_xact_lock`), em instrução própria antes de gravar, na geração, nas mudanças de calendário e nas de grade. Sem ela, a rotina e a criação de um período ao mesmo tempo deixariam uma aula prevista num dia fechado.
- **Períodos sobrepostos.** Se outro período ainda fecha o dia, a aula passa a pertencer a ele. Se o dia virou feriado, a recorrente continua cancelada, com o motivo "feriado".
- **Eventos.** Cada aula cancelada grava `agenda.compromisso_cancelado` com `{ motivo, excecaoId }`, só IDs. A receita que avisa os responsáveis está desligada (`disponivel: false`), então nada é enviado.
- **CPU do Worker.** Medido no Mac, montar o lote de eventos levou de 2 a 6 ms para 120 aulas, 6 a 9 ms para 300, 22 ms para 1.000 e 79 ms para 3.000. O volume esperado é o da janela de 14 dias, dezenas de aulas. Só um período retroativo de meses, com centenas de aulas sem chamada, passaria dos 10 ms.

## 4. Limitações

- Entre salvar uma chamada e cancelar a mesma aula existe uma janela de milissegundos, que já existia no cancelamento manual.
- O PGlite tem uma conexão só: os testes provam que a trava é pedida antes de gravar, não a disputa real entre duas transações.
- Um app antigo em cache pode não reconhecer o motivo novo até se atualizar.
- `listarDiasFechadosNoBanco` (AGD.8) continua exportada, mas a geração usa a mesma regra em SQL. Um teste compara as duas.

## 5. Como refazer as migrations se a `main` andar

Com `SHA` igual ao commit desta branch:

1. Trazer a `main` nova e, no conflito, ficar com o `drizzle/meta/_journal.json` e os snapshots dela. Apagar os dois `.sql` e os dois snapshots deste card.
2. `pnpm db:gerar --name compromissos_excecao_agd9` recria a primeira a partir dos `esquema.ts`.
3. `pnpm exec drizzle-kit generate --custom --name rls_sistema_calendario_agd9` e copiar o conteúdo de `git show SHA:drizzle/0136_rls_sistema_calendario_agd9.sql`.
4. Atualizar o número do snapshot em `tests/banco/esquema.test.ts`.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: a rotina não cria aulas em 20/11 nem nas férias do Colégio X, para os grupos daquele local | `src/blocos/agenda/aplicar-calendario.test.ts`, com o papel `app_sistema` |
| CA2: exceção criada depois cancela as aulas, com "Recesso: Férias do Colégio X" | `aplicar-calendario.test.ts`, `src/web/agenda-acoes.test.tsx` (texto) e `e2e/calendario.spec.ts` |
| CA3: apagar a exceção devolve as que ela cancelou; as outras canceladas continuam | `aplicar-calendario.test.ts` e `e2e/calendario.spec.ts` |
| CA4: aula com chamada não é cancelada, e a tela mostra "1 aula com chamada ficou fora do recesso" | `aplicar-calendario.test.ts` (chamada gravada em `presencas`), `src/web/calendario.test.tsx` e `e2e/calendario.spec.ts` |
| Isolamento e papéis | `aplicar-calendario.test.ts`, `tests/isolamento/isolamento.test.ts` e `tests/isolamento/papeis-sistema.test.ts` |

## 7. Verificação local

Base: `694c50cb778dd977c05cd584fa75641fd1551e17`. Comandos no Mac, via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (53 tabelas) |
| `pnpm test --maxWorkers=4` | Aprovado (221 arquivos, 1.481 testes) |
| `pnpm test:isolamento --maxWorkers=4` | Aprovado (28 arquivos, 124 testes) |
| `pnpm build` | Aprovado |
| `pnpm tamanho` | Aprovado (210,71 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=3` | Aprovado (108 testes) |

- A primeira rodada de `pnpm test`, sem limite de processos, teve dois tempos esgotados ao preparar o banco (`graduacao.test.ts` e `campos-extras.test.ts`), com o Mac em carga 23. Os dois passam sozinhos e na rodada da tabela.
- O seed tem recesso do Colégio X em julho e da filial no fim de dezembro, e agora não gera aulas nesses dias. Para achar testes que dependessem da época do ano, os 80 arquivos de banco que usam o seed e o e2e inteiro rodaram com o relógio do Node em 13/07/2027. Um teste dependia (`acoes-compromisso.test.ts`) e foi corrigido depois da rodada completa; o arquivo passou nas duas datas. Outras sete falhas (três em `documentos`, quatro no e2e) se repetem com o relógio em março, fora de recesso: são efeito do relógio deslocado, não deste card.
