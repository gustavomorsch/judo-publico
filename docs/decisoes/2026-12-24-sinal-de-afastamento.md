# Decisão: Sinal de afastamento (RET.2)

- **Data:** 2026-12-24
- **Card:** RET.2 (`t_a560f5f8`), bloco novo `retencao`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** RLS, papel (dinheiro), `app_sistema`, dados do titular (LGPD), migrations `0121` e `0122`
- **Relacionadas:** PRE.6 e PRE.7 (frequência), DIN.9 (`atrasos`), DIN.11 (férias e pausas), COM.2 (LGPD), NUC.6 (Hoje).

## 1. Objetivo

O dono percebe que alguém está se afastando antes de a família decidir sair. Uma rotina diária soma sinais com pesos do pacote e, a partir do limite de risco alto, o Hoje mostra a frase de cada sinal e a sugestão de ligar para o contato principal, com botão de WhatsApp.

## 2. Regra dos sinais

### 2.1 O que o Gustavo decidiu (24/12/2026)

O texto original do card dava 3 pontos à queda de frequência, com risco alto em 4, então a aluna do critério 1 não apareceria sozinha. O Gustavo decidiu:

- a queda de frequência alerta sozinha, sem depender de outro sinal;
- a queda não precisa ser tão grande: de 90% para 70% já é mudança de padrão e conta;
- faltar toda semana no mesmo dia é um sinal novo.

### 2.2 Números propostos (ajustáveis)

Os números abaixo são tradução da decisão, propostos na coordenação, e **não foram ditos pelo Gustavo**. Pesos e limites ficam em `configuracao.retencao` de `src/pacotes/artes-marciais/index.ts`; mudar qualquer um não pede migration.

| Sinal | Quando conta | Pontos | Antes, no card |
| --- | --- | --- | --- |
| Queda de frequência | 20 pontos percentuais ou mais abaixo da média dos 3 meses anteriores, com pelo menos 2 ausências no mês | 4 | mais de 40%, 3 pontos |
| Mesmo dia da semana | falta nas 3 últimas vezes seguidas daquele dia | 4 | não existia |
| Faltas seguidas | 3 ou mais | 4 | 2 pontos |
| Sem presença | 14 dias | 3 | igual |
| Atraso de pagamento | mais de 15 dias, só na visão do dono | 2 | igual |
| **Risco alto** | soma a partir de 4 | | igual |

### 2.3 Como cada sinal se comporta

- **Queda:** limite incluído (90% para 70% conta, para 71% não). A comparação usa os números exatos; só a frase é arredondada.
- **Mesmo dia:** só entram aulas que aconteceram, então feriado e aula cancelada não quebram nem somam. Presença, falta justificada e chamada sem marca interrompem, como nas faltas seguidas. Dia com mais de uma aula só é falta se a pessoa faltou a todas. O sinal vale 4 pontos uma vez, mesmo com dois dias da semana na frase.
- **Sem contagem em dobro:** quando todas as faltas daquele dia já estão dentro das faltas seguidas, o sinal do dia não soma. Isso cobre quem tem uma aula por semana e também quem faltou a tudo.
- **Dia antigo:** o sinal do mesmo dia exige uma aula daquele dia nos últimos 14 dias. Sem isso, quem trocou de turma ou de horário ficaria em alerta por um dia que não tem mais.

## 3. Decisões para o Gustavo

1. **Confirmar os números da seção 2.2.** São proposta, não decisão.
2. **Quem volta nem sempre sai do alerta no dia seguinte.** O critério 3 do card pede isso. Vale para faltas seguidas, mesmo dia e 14 dias sem presença: uma presença basta. A queda é acumulada no mês: a pessoa só sai quando o percentual volta a ficar a menos de 20 pontos da média, ou quando o mês vira. É consequência de a queda agora alertar sozinha. Se incomodar, dá para calcular a queda numa janela móvel, em outro card.
3. **"Próxima ação para o dono" não foi criada.** Esse conceito não existe na `main` (nem tabela, nem serviço). Quando existir, a passagem para risco alto é o ponto de encaixe.
4. **O dono passa a ver atraso de pagamento no Hoje.** A DIN.9 deixava o atraso fora do Hoje. Aparece só para dono e Rahz, sem valor, e só junto de outro sinal.
5. **Quem entra na comparação de frequência.** Só quem tem vínculo desde o início dos 3 meses de base e pelo menos 3 aulas realizadas no mês e na base. Nos primeiros dias do mês a queda fica em silêncio; os outros sinais continuam valendo.
6. **Falta justificada** conta como ausência no percentual (regra da PRE.7), mas interrompe as sequências.
7. **A frequência é da pessoa, somando todas as turmas.** O titular de uma delas vê o percentual total e os dias da semana das outras.
8. **Cobrança avulsa não identifica o aluno.** Atraso conta para quem é atendido pela assinatura cobrada (inclusive parcela de acordo) e para quem paga por si mesmo. Cobrança avulsa em nome do responsável, sem assinatura, não gera sinal.
9. **O recurso segue o bloco `presenca`.** `retencao` não ganhou chave própria de liga e desliga.
10. **O cartão lista até 10 pessoas**, das com mais pontos, com o total no título. Não há tela com a lista completa.
11. **Artigo do nome.** "Ligar para a Carla" usa artigo só quando o parentesco o informa (mãe, avó, pai, avô). Nos outros casos fica "Ligar para Carla", para não deduzir gênero pelo nome.
12. **Dependências novas:** nenhuma.

## 4. Decisões técnicas

### 4.1 Pagamento em tabela separada

- `riscos` guarda só os sinais de frequência; `riscos_financeiros` guarda só o de pagamento. As duas têm uma linha por pessoa com vínculo ativo, com ou sem sinal.
- **Por quê:** com uma tabela só, o total de pontos ou a existência da linha entregaria o atraso à equipe. Separadas, a RLS nega `riscos_financeiros` inteira a quem não passa em `privado.pode_ver_dinheiro()`, e a linha que o titular lê em `riscos` é igual com ou sem atraso (provado em `tests/isolamento/retencao.test.ts`).
- O titular é avaliado só pelos pontos de `riscos`. Quem só chega a 4 pontos somando o pagamento aparece para o dono e não para o titular.
- A leitura de `riscos` usa `privado.pode_acessar_pessoa(pessoa_id, true)`: dono, Rahz e o titular das turmas com vínculo ativo. Auxiliar não vê.
- **Efeito indireto conhecido:** pausas combinadas da DIN.11 saem da conta de frequência, então o percentual que o titular vê as reflete. Nenhum dado de pagamento aparece.

### 4.2 `app_sistema` com o mínimo

- `app_usuario` só lê as duas tabelas; ninguém grava pela sessão. `app_sistema` tem `SELECT`, `INSERT` e `UPDATE` nelas, sem `DELETE`.
- Vínculos, presenças e pausas são lidos por três funções `SECURITY DEFINER` estreitas (`vinculos_ativos_retencao_sistema`, `marcacoes_retencao_sistema`, `pausas_retencao_sistema`), com `search_path` vazio, filtro por `app.espaco_id` e `EXECUTE` só para `app_sistema`. Não devolvem nome nem contato.
- `acordos` ganhou `SELECT` por coluna (`espaco_id`, `cobranca_id`, `tipo`, `detalhes`) para achar a assinatura de uma parcela em atraso. `pagador_id` continua negado.

### 4.3 Cálculo

- O dia vem do relógio da execução no fuso do espaço, não da tarefa: uma tentativa atrasada não regrava o retrato de ontem.
- Reaproveita as funções puras de `src/lib/frequencia.ts`, `listarCompromissosRealizadosNoBanco` (agenda) e `obterReferenciasEmAtrasoNoBanco` (dinheiro), sempre pelo `index.ts`.
- 14 dias sem presença exige vínculo ativo há 14 dias e ao menos uma aula realizada no intervalo: recesso não gera alerta e não há divisão por zero.
- Atraso conta a partir do 16º dia. Peso zero no pacote desliga o sinal. Pacote sem configuração de retenção não roda o cálculo.
- Quem perde o vínculo ativo tem os pontos zerados no cálculo seguinte.
- Sem evento por cálculo: a tabela já é o retrato do dia. Nenhum nome, telefone ou texto vai para log ou tarefa.

### 4.4 LGPD

As duas tabelas entram na prévia, na exportação e na exclusão do titular. As funções da `0113` foram recriadas na `0122`; a `0113` não foi editada.

### 4.5 Seed

36 aulas extras em 18 semanas, com datas a partir do dia real. Ana faltou às 4 últimas; Bento veio a todas e serve de controle. Com a regra nova o dono vê 1 ou 2 alertas, conforme o dia: Ana sempre, e Davi por volta do meio do mês, pela queda que as presenças da PRE.7 já semeavam. O espaço B não mostra nenhum (24 datas simuladas em 4 meses). O seed não aloca titular na turma deles: para ver a visão do professor, o dono põe Rodolfo como titular pela tela de equipe.

## 5. Pior caso

- 1.234 alertas, nome de 200 caracteres e primeiro nome do contato com 200 caracteres sem espaço: o cartão mostra 10, avisa o total, e a tela não rola na horizontal em 320 e 375 px com fonte a 200%.
- **CPU da rotina** com 104 pessoas, 3.400 presenças e 4 meses, medida no Mac com perfil de amostragem: cerca de 2,6 ms por espaço no código da rotina. O total fora do PGlite, que inclui a conversão feita pelo driver de teste, ficou entre 4 e 6 ms de mediana, com pico de 11 ms. O custo cresce com o número de pessoas: acima de umas 300 por espaço vale medir no Worker e dividir a tarefa em lotes. Não foi medido no Worker real.
- **CPU do Hoje:** de 2 a 7 ms fora do PGlite para montar o cartão, incluindo o driver de teste e até 10 leituras de contato.
- Contatos são lidos um a um, até 10 por abertura do Hoje, para reaproveitar `familia()` sem alterar o bloco `pessoas`.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: média 90% e mês 40% aparece no Hoje do dono com "Frequência caiu de 90% para 40%" | `src/blocos/retencao/retencao.test.ts` (a queda é o único sinal) e `calculo.test.ts` |
| CA2: titular vê o alerta sem o atraso de pagamento | `retencao.test.ts`, `tests/isolamento/retencao.test.ts` e `e2e/hoje.spec.ts` |
| CA3: sem sinais não aparece; quem voltou sai no cálculo seguinte | `retencao.test.ts` (para a queda acumulada, ver decisão 2) |
| CA4: "Ligar para a Carla" com o WhatsApp dela | `retencao.test.ts`, `src/web/hoje.test.tsx` e `e2e/hoje.spec.ts` |
| CA5: pesos diferentes no pacote de teste mudam a lista | `retencao.test.ts` (pesos e limites) |
| Regra nova: limites da queda, mínimo de ausências, mesmo dia da semana, sem dobro | `calculo.test.ts` e `retencao.test.ts` |

## 7. Fora do escopo

- Mensagem ao responsável (RET.1) e modelo estatístico.
- Tela com a lista completa de pessoas em risco.

## 8. Verificação local

Base: `main` em `f0d63084ac79f83453b0a656fd9d400028eb4e5a`. Comandos no Mac, via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (46 tabelas) |
| `pnpm test --maxWorkers=4` | Aprovado (195 arquivos, 1.186 testes) |
| `pnpm test:isolamento --maxWorkers=4` | Aprovado (24 arquivos, 113 testes) |
| `pnpm build` | Aprovado, sem variáveis de ambiente |
| `pnpm tamanho` | Aprovado (207,46 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (101 testes) |
