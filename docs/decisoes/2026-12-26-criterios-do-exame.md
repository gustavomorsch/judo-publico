# Decisão: Critérios do exame e lista de aptos (NIV.3)

- **Data:** 2026-12-26
- **Card:** NIV.3, bloco `niveis`
- **Status:** Implementado localmente sobre o AGD.9 (`c4d56d5e3d79d24be24d675edf043c56bdec5b9d`), com as correções da primeira revisão, aguardando nova revisão independente local
- **Superfície sensível:** migrations (`0137` e `0138`), RLS, regras configuráveis e LGPD
- **Relacionadas:** NIV.1 e NIV.2 (níveis e graduação), PRE.7 (frequência), EQP.2 (alcance da equipe), GES.1 (indicadores), AGD.9 (`2026-12-26-aulas-e-calendario.md`), AUT.3 (`2026-12-25-receitas-do-pacote.md`)

## 1. Objetivo

O professor escolhe a data do exame e recebe pronta a lista de quem cumpre tempo na faixa, frequência e idade, com o motivo de cada um e o que falta a quem está perto. Ele confere, muda o que quiser e confirma.

## 2. Regras

- **O critério é da faixa atual (PR-23).** "Mudar o tempo mínimo da Amarela" muda o tempo que a pessoa fica na Amarela antes do exame para a próxima faixa ativa. A última faixa ativa não tem critério.
- **Tempo e idade valem na data do exame, não hoje.** O tempo conta da data da progressão atual em meses de calendário (31/08 mais 6 meses é 28/02). Quem completa no próprio dia está apto.
- **Frequência vai de hoje menos o período até hoje**, com a mesma regra do PRE.7, calculada em lote numa consulta só. O exame é no futuro, e aula que ainda não aconteceu não conta. A comparação é feita sem arredondar: 16 de 23 aulas (69,56%) não alcança 70%, e a tela mostra "69,5%", nunca "70%, mínimo 70%". Ao lado do percentual aparece a contagem ("11 de 20 aulas").
- **Só conta aula realizada.** Aula cancelada, inclusive por recesso (AGD.9), não é falta. Aula com chamada dentro do período do recesso não é cancelada e continua contando. Apagar o recesso devolve as aulas como previstas, inclusive as passadas, e elas só passam a contar se a chamada for feita.
- **Quem entra na lista:** matrícula ativa hoje e na data do exame. Matrícula encerrada, ou com fim marcado para antes do exame, fica fora.
- **Data aceita:** de hoje até 12 meses à frente.

| Situação | O que acontece |
| --- | --- |
| Sem faixa registrada | "Sem avaliação", sem caixa de marcar |
| Última faixa ativa | "Sem avaliação", sem caixa de marcar |
| Faixa sem critério (nem no banco, nem no pacote) | "Sem avaliação", pode ser marcado à mão |
| Sem data de nascimento e critério com idade | Quase apto: "Data de nascimento não informada, mínimo N anos" |
| Nenhuma aula com chamada no período | Quase apto: "Nenhuma aula com chamada de X a Y" (apto só se o mínimo for 0%) |
| Próxima faixa desativada | Usa a seguinte que estiver ativa |
| A data do campo mudou depois de abrir a lista | A lista antiga fica na tela com aviso e não pode ser confirmada até tocar em "Ver lista". A data aparece no título e na mensagem de sucesso |
| A situação ou a faixa de alguém mudou entre abrir e confirmar | A confirmação é recusada (409), nada é gravado e a tela mantém as marcações ao atualizar |

A lista aberta leva uma versão (SHA-256 da data e da situação, faixa atual e próxima faixa de cada pessoa). Mudança que não altera nada disso, como a frequência ir de 55% para 50%, não invalida a lista. Ao confirmar, o servidor avalia de novo e só grava se a versão for a mesma. Quem foi sugerido é sempre calculado no servidor, nunca informado pela tela.

## 3. Modelo de dados

- **`criterios_nivel`** (nome do card): uma linha por nível (`UNIQUE (espaco_id, nivel_id)`), com `meses_minimos`, `frequencia_minima`, `periodo_frequencia_meses` e `idade_minima` (opcional).
- **`listas_elegibilidade`**: `data_avaliacao`, `confirmada_por`, `confirmada_em`.
- **`listas_elegibilidade_itens`**: pessoa, nível atual, próximo nível, `sugerido` e `incluido`. Grava só quem foi sugerido ou incluído, uma vez por pessoa e lista.

As listas são só de acréscimo. Confirmar de novo cria outra lista, e a anterior fica como registro.

**Como EVT.1 e EVT.2 devem ler:** para uma data, vale a lista mais recente de cada `confirmada_por`; dela, convidar os itens com `incluido`. Se listas de duas pessoas tratarem o mesmo aluno, vale a decisão mais recente. Este card não cria evento nem inscrição.

**Espaços que já existem:** nada é gravado por eles. Sem linha em `criterios_nivel`, vale o valor inicial do pacote, encontrado pela escala e pelo nome da faixa. Ler nunca grava; o dono salva e o valor passa a ser do espaço. Enquanto houver valor inicial em uso, as telas mostram "Valor inicial, a conferir".

**Indicador** `niveis.sugestoes_aceitas` (só dono): das sugestões das listas confirmadas no mês, no fuso do espaço, o percentual que ficou. Lista refeita não conta duas vezes. Sem lista no mês, fica sem valor.

**LGPD:** os itens entram na prévia, na exportação e na exclusão, junto do bloco `niveis`. A `0138` recria as três funções da `0134` com esse acréscimo.

## 4. Permissões

| Ação | Dono e Rahz | Equipe titular | Equipe auxiliar |
| --- | --- | --- | --- |
| Montar e confirmar lista | Todos os alunos | Só os das turmas em que é titular | Lista vazia, não confirma |
| Reler lista confirmada | Todas | Só as próprias | Só as próprias, sem itens de turmas em que não é titular |
| Ver e mudar critérios | Sim | 403 | 403 |

O card não diz o que o professor não titular pode fazer. Foi adotado o mais restrito. As regras valem também no banco, por RLS.

## 5. Decisões para o Gustavo

1. **Conferir os valores iniciais com o professor.** São provisórios, escritos por mim sem fonte oficial, e aparecem na tela como "a conferir". Todos usam frequência de 70% em 3 meses:

   | Faixa atual | Meses | Idade |
   | --- | --- | --- |
   | Branca / Branca ponta cinza | 3 / 3 | 4 / 5 |
   | Cinza / Cinza ponta azul | 4 / 4 | 6 / 7 |
   | Azul / Azul ponta amarela | 4 / 4 | 8 / 9 |
   | Amarela / Amarela ponta laranja | 6 / 6 | 10 / 11 |
   | Laranja / Laranja ponta verde | 6 / 6 | 12 / 13 |
   | Verde / Roxa / Marrom | 12 / 12 / 12 | 14 / 15 / 16 |

2. **Nomes novos para a seção 5 do planejamento:** `listas_elegibilidade` e `listas_elegibilidade_itens`. O card só nomeava `criterios_nivel`.
3. **Critério ligado à faixa atual**, não à faixa pretendida.
4. **Professor titular confirma sozinho a lista das turmas dele**, e o não titular não vê ninguém.
5. **Frequência apurada até hoje**, e não até a data do exame.
6. **Dependências novas:** nenhuma.

## 6. Limitações

- O titular vê a frequência só das aulas a que tem acesso. Se o aluno treina também em turma de outro professor, o percentual e a situação podem ser diferentes do que o dono vê (20 de 20 aulas para um, 20 de 40 para o outro). A equipe vê um aviso junto da lista, sem dado da outra turma.
- Com o bloco de presença sem chamadas, ninguém fica apto por frequência, a menos que o mínimo seja 0%.
- Acima de 500 pessoas ao alcance de quem abre, a lista é recusada com aviso (seção 7).
- Em 320 px com a letra do aparelho em 200%, o botão "Desativar" de Configurações > Faixas (NIV.1) passa da largura. Já era assim e não foi alterado.

## 7. Desempenho

**Banco.** Medido no PGlite, que é bem mais lento que o Postgres da Neon; serve para comparar antes e depois.

| Consulta | Antes | Depois |
| --- | --- | --- |
| Frequência em lote, 50 pessoas e 174 aulas (medida da revisão) | 101 s | não repetida |
| Frequência em lote, 100 pessoas e 170 aulas | não terminou em 1 hora | 0,7 s |
| Lista inteira, 494 pessoas, banco sem estatísticas (logo após importar) | 19 s | 0,2 s |
| Lista inteira, 494 pessoas, com estatísticas | 0,3 s | 0,1 s |

A causa era a mesma: a junção relia a tabela ou a visão, com as funções de acesso, para cada par. Agora cada tabela é lida uma vez por consulta. `src/blocos/presenca/frequencia-volume.test.ts` reprova a consulta antiga.

**CPU do código por pedido**, com as respostas do banco gravadas e repetidas num cliente falso, mais a leitura das linhas recebidas. Mediana de 200 repetições, em ms, num Mac livre:

| Pessoas | Montar, antes | Montar, depois | Confirmar, antes | Confirmar, depois |
| --- | --- | --- | --- | --- |
| 200 | 1,6 | 1,0 | 4,4 | 1,1 |
| 300 | 2,2 | 1,4 | 6,4 | 1,5 |
| 490 | 3,6 | 2,1 | 10,3 | 2,3 |
| 990 | 7,3 | recusado | 21,5 | recusado |

A revisão mediu valores cerca de quatro vezes maiores para o código antigo (17 ms com 200 pessoas). Nessa escala, confirmar 490 pessoas fica perto de 9 ms. Por isso o limite passou de 1.000 para 500, dentro dos 10 ms do Worker. Não foi medido num Worker publicado.

## 8. Integração com a `main`

Este card está sobre o AGD.9 (`c4d56d5e3d79d24be24d675edf043c56bdec5b9d`), que usa a `0135` e a `0136`. Se outra migration entrar antes destas, com `SHA` igual ao commit desta branch:

1. No conflito, ficar com o `drizzle/meta/_journal.json` e os snapshots da `main` nova. Apagar os dois `.sql` e os dois snapshots deste card.
2. `mise exec -- pnpm db:gerar --name=niveis_criterios_elegibilidade`.
3. `mise exec -- pnpm exec drizzle-kit generate --custom --name=rls_niveis_criterios_niv3` e copiar o conteúdo de `git show SHA:drizzle/0138_rls_niveis_criterios_niv3.sql`. Se alguma migration nova mudou `privado.fixar_pedido_titular`, `privado.previa_titular` ou `privado.apagar_dados_titular_bloco`, partir da versão nova delas.
4. Ajustar o snapshot citado em `tests/banco/esquema.test.ts` e as contagens de tabelas, e repetir os checks.

## 9. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: aptos por tempo, frequência e idade na data | `src/blocos/niveis/elegibilidade.test.ts`, `src/web/montar-exame.test.tsx` |
| CA2: "Frequência de 55%, mínimo 70%" em quase aptos | os dois acima e `src/lib/elegibilidade.test.ts` |
| Aviso de alcance só para a equipe; data trocada não confirma a lista antiga | `src/web/montar-exame.test.tsx`, `e2e/montar-exame.spec.ts` |
| Volume e limite de 500 pessoas | `src/blocos/presenca/frequencia-volume.test.ts`, `src/blocos/niveis/elegibilidade.test.ts` |
| CA3: desmarcar e marcar grava as duas mudanças | os dois primeiros e `e2e/montar-exame.spec.ts` |
| CA4: tempo novo da Amarela vale na lista seguinte | `src/blocos/niveis/elegibilidade.test.ts`, `src/web/niveis-criterios.test.tsx`, `e2e/montar-exame.spec.ts` |
| Aula cancelada por recesso não é falta | `src/blocos/niveis/elegibilidade.test.ts`, pela rota do calendário |
| Isolamento, papéis e RLS | `src/blocos/niveis/elegibilidade.test.ts`, `tests/isolamento/` |

## 10. Verificação local

No Mac, sobre o AGD.9 (`c4d56d5`), depois das correções da revisão:

- `pnpm typecheck`, `pnpm lint` e `pnpm checar:termos`: aprovados.
- `pnpm checar:tabelas`: 56 tabelas no schema `public`.
- `pnpm db:gerar`: sem mudança pendente.
- `pnpm test`: 226 arquivos, 1.515 testes.
- `pnpm test:isolamento`: 28 arquivos, 124 testes.
- `pnpm build`: aprovado. `pnpm tamanho`: 210,95 KB gzip, teto de 250 KB.
- `pnpm test:e2e`: 110 testes em 375 x 812.
- Semgrep 1.185.0 (`p/default`): nenhum achado em 1.010 arquivos, sem estouro de tempo. Na entrega anterior, com o Mac ocupado, algumas regras tinham estourado o tempo em 10 arquivos, entre eles `src/web/rotas.tsx`, deste card.
