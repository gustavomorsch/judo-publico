# Decisão: Painel de clientes (GES.3)

- **Data:** 2026-12-25
- **Card:** GES.3 (`t_81167681`), blocos `gestao`, `pessoas` e `retencao`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** Papel (só o dono), dados de criança e sinal de pagamento na lista de risco
- **Relacionadas:** GES.1 (catálogo de indicadores), GES.2 (painel financeiro), RET.2 (sinal de afastamento), PES.10 (lista de alunos), PRE.7 (frequência), AGD.3 (ocupação).

## 1. Objetivo

O dono abre `/painel/clientes` e vê, do mês atual: ativos com a variação, entradas, saídas, em risco, saídas por motivo e uma tabela por turma e por local. Cada número abre as pessoas por trás dele.

## 2. O que é entrada e o que é saída

O card não define. A regra usada:

- Vínculos que se sobrepõem ou se emendam formam uma **permanência**. Entrada é o começo de uma permanência; saída é o fim.
- O dia da saída é o primeiro dia sem vínculo ativo (`fim_em` é exclusivo), a mesma regra de "Alunos ativos".
- Por isso a conta sempre fecha: ativos hoje, menos ativos na véspera do mês, é igual a entradas menos saídas. O "+4 no mês" sai dos ativos, e o teste confere a igualdade em cada caso abaixo.

| Situação | Como conta |
| --- | --- |
| Trocou de turma, sem intervalo | Nem entrada nem saída |
| Estava em duas turmas e saiu de uma | Nem entrada nem saída |
| Entrou em duas turmas no mesmo dia | Uma entrada |
| Saiu meses atrás e voltou | Entrada, com "Voltou em" na lista |
| Saiu e voltou no mesmo mês, com intervalo | Uma saída e uma entrada |
| Matrícula aberta e encerrada no mesmo dia | Não conta |
| Início ou fim marcado para depois de hoje | Só conta no dia |
| Saiu de duas turmas no mesmo dia, com motivos diferentes | Uma saída; motivo real prevalece sobre "Troca de turma" |
| Encerrou com motivo "Troca de turma", mas sem entrar em outra no mesmo dia | Saída, com esse motivo |

## 3. Decisões para o Gustavo

1. **Confirmar a regra da seção 2.** Em especial: quem volta conta como entrada, e não há número separado de retornos no topo.
2. **Alunos importados contam como entrada na data de início da matrícula.** Se a importação gravar a data do dia, o mês da implantação mostra todos como entradas.
3. **O painel mostra só o mês atual.** "Em risco" é o retrato de hoje e não existe para meses passados, então um seletor de mês misturaria datas. Entradas e saídas de outros meses estão no catálogo de indicadores.
4. **Quem saiu depois do último cálculo ainda aparece em risco até a manhã seguinte.** É igual no Hoje, e manter a mesma regra garante o mesmo número nos dois lugares. Essa pessoa conta no topo e pode não estar em nenhuma linha da tabela.
5. **Cálculo com mais de 27 horas é dado como desatualizado.** A rotina roda uma vez por dia, de manhã, e as novas tentativas somam menos de 3 horas. O número continua na tela, com aviso e a data. Sem nenhum cálculo, a tela diz "ainda não calculado", nunca zero.
6. **Quais indicadores novos servem como meta (GES.4).** Nada de metas foi alterado aqui.
   - `pessoas.entradas`: sim, bom quando sobe.
   - `pessoas.saidas`: sim, bom quando desce.
   - `retencao.em_risco`: só como limite do dia ("no máximo 5"), bom quando desce. Sem histórico: em mês passado o valor é vazio, então não serve para meta mensal encerrada.
7. **Nome no menu:** "Painel de alunos", ao lado do "Painel" (financeiro), que não mudou. Talvez valha renomear o outro para "Painel financeiro", em outro card.
8. **A demonstração mostra 0 entradas e 0 saídas.** As matrículas do seed começam em fevereiro e nenhuma foi encerrada. O seed não foi alterado, porque outros testes dependem desses números. "Em risco" funciona na demonstração.
9. **Dependências novas:** nenhuma. **Migration:** nenhuma.
10. **O filtro de local em `/clientes` usa o local gravado na matrícula, não o local atual da turma.** Se a turma muda de local depois da matrícula, os dois divergem (caso reproduzido na revisão: 3 pessoas no painel e 0 na lista). Por isso o total do local no painel não tem link; cada turma mantém o seu. O filtro não foi alterado neste card: decidir se ele deve passar a usar o local atual da turma, em outro card.

## 4. Decisões técnicas

- **Cada bloco entrega a sua consulta, e `gestao` só junta.** `pessoas/movimentacoes.ts` (entradas e saídas), `retencao` (`consultarRiscosAltosNoBanco` e `obterUltimoCalculoRiscosNoBanco`), `agenda` (`listarGrupos`) e `presenca` (`listarFrequenciaGrupos`).
- **Em risco:** a consulta e o limite de pontos saíram do cartão do Hoje para `consultarRiscosAltosNoBanco`, usada pelo cartão (10 pessoas), pelo painel (todas) e pelo indicador. O comportamento do Hoje não mudou.
- **Uma resposta só** (`GET /api/painel/clientes`, sem parâmetros) traz os números e as listas. O número tocado e a lista aberta não divergem, e nenhum dado de pessoa vai para o endereço.
- **Onde cada número abre.** Ativos e a ocupação de cada turma abrem `/clientes` com os filtros que a PES.10 já aceita (`situacao=ativos`, `grupo`). A ocupação do total do local é só texto (ver decisão 10). Entradas, saídas e em risco abrem uma lista dentro do painel, porque a PES.10 não tem esses filtros. `src/web/clientes.tsx` não foi editado.
- **Turma sem limite de vagas** mostra "12 (sem limite de vagas)", sem percentual, e fica fora do percentual do local, com aviso na linha do total.
- **Frequência do local** é a razão agregada (presenças sobre aulas), como na PRE.7, não a média das médias.
- **Duas turmas:** a pessoa aparece nas duas linhas e conta uma vez no total do local e no topo.
- **Turma encerrada** só aparece enquanto tiver alguém ativo, para a tabela explicar todos os ativos.
- **Entradas e saídas exigem papel dono no catálogo.** A equipe só enxerga as suas turmas (EQP.2) e contaria uma troca como saída.
- **Papel:** `exigirPapel('dono')` na rota e verificação no serviço antes de abrir a transação. O papel `rahz` segue a mesma regra do painel financeiro.
- **Rótulo do menu:** `RotaBloco` ganhou `termoPrefixo`, para "Painel de" mais o termo do dicionário. Cinco seletores de e2e vizinhos que buscavam o link "Alunos" por trecho passaram a usar `exact: true`, porque o item novo também contém "alunos".

## 5. Pior caso

- 1.234 pessoas em risco, nome de 200 caracteres e turma com 120 caracteres sem espaço: a tela não rola na horizontal em 375 e 320 px, inclusive as tabelas. A lista abre de 50 em 50.
- Todas as pessoas em risco vão numa resposta só. Não foi medida a CPU no Worker real.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: "Ativos: 182 (+4 no mês) · Entradas: 9 · Saídas: 5 · Em risco: 7" | `src/blocos/gestao/painel-clientes.test.ts` (números a partir do banco) e `src/web/painel-clientes.test.tsx` (frase exata) |
| CA2: saídas por motivo | Os mesmos dois arquivos |
| CA3: ocupação, frequência média e em risco por turma | Os mesmos dois arquivos |
| CA4: "Em risco: 7" abre os 7 com o sinal | `src/web/painel-clientes.test.tsx` e `e2e/painel-clientes.spec.ts` |
| Em risco igual ao Hoje do dono | `painel-clientes.test.ts`, com 12 pessoas e uma que só chega ao limite pelo pagamento |
| Regra de entradas e saídas | `src/blocos/pessoas/movimentacoes.test.ts` |
| Só o dono; isolamento | `painel-clientes.test.ts` (401, 403, serviço e log) e `tests/isolamento/painel-clientes.test.ts` (quatro usuários) |

## 7. Fora do escopo

- Comparação com outras escolas, metas (GES.4) e histórico de risco.

## 8. Verificação local

Base: `main` em `7929cf103998547f33332d75ff3e36e4aeb8a2ed`. Comandos no Mac, via `mise exec --`. Depois deles só este documento mudou.

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (46 tabelas) |
| `pnpm test`, rodado por projeto (unidade, componente e isolamento) | Aprovado (201 arquivos, 1.241 testes) |
| `pnpm test:isolamento` (incluído no total acima) | Aprovado (25 arquivos, 115 testes) |
| `pnpm build` | Aprovado |
| `pnpm tamanho` | Aprovado (207,74 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (102 testes) |
