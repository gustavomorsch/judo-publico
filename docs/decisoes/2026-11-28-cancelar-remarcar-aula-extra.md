# Decisão: Cancelar, remarcar e aula extra (AGD.5)

- **Data:** 2026-11-28
- **Card:** AGD.5 (`t_362af2ce`), bloco `agenda`
- **Status:** Implementada fora da fábrica (Claude local), aguardando o merge do Gustavo
- **Superfície sensível:** gravação pelo serviço, papel, e uma migration pequena (CHECK e chave)

## 1. Motivos de cancelamento

- Domínio fechado, conferido no banco (`compromissos_motivo_cancelamento_valido`): `chuva`, `feriado`, `equipe_ausente`, `evento_parceiro`, `outro` e `remarcada`.
- `remarcada` é só do sistema e nunca aparece na lista de escolha.
- O pacote de artes marciais traz em `configuracao.agenda.motivosCancelamento` os cinco motivos de escolha (`obterMotivosCancelamentoPacote`, com a lista completa como padrão).
- **Códigos sem termos de nicho:** a regra de vocabulário proíbe "professor" e "colégio" no código dos blocos. Por isso os códigos são `equipe_ausente` e `evento_parceiro`. Na tela, o rótulo vem do dicionário: "Professor ausente" e "Evento do colégio parceiro".
- **Motivo vazio:** o CHECK exige `motivo_cancelamento is not null` de forma explícita. Só com `in (...)`, o motivo NULL dava "desconhecido" e o CHECK aceitava (o teste do AGD.4 pegou na primeira versão).
- **Antes deste card:** o motivo era texto livre de 1 a 300 caracteres, mas nenhum código cancelava aula. Por isso o CHECK novo não esbarra em dado existente. O único teste que usava texto livre ("Feriado local") passou a usar `feriado`.

## 2. Ligação da remarcação

- Chave estrangeira composta `compromissos(espaco_id, origem_id)` para `compromissos(espaco_id, id)`: a aula extra só aponta para uma aula do mesmo espaço.
- Índice único parcial `(espaco_id, origem_id)`: uma aula só é remarcada uma vez. Ele também barra duas remarcações simultâneas da mesma aula.

## 3. Serviço (`src/blocos/agenda/acoes-compromisso.ts`)

- **`cancelarCompromisso`:**
  - Só cancela uma aula `prevista`. Uma aula `realizada` (com presença, depois do PRE.1) ou já cancelada devolve 409.
  - O motivo precisa estar na lista do pacote do espaço.
  - A linha fica travada (`for update`) durante a ação.
- **`remarcarCompromisso`:**
  - Na mesma transação, cancela a original com `remarcada` e cria a aula do tipo `extra`, com `origem_id`, o mesmo grupo, o local e a duração da original, no dia e na hora informados.
  - O dia tem de ser hoje ou depois, no fuso do espaço.
- **`criarCompromissoExtra`:**
  - Cria a aula `extra` de um grupo ativo naquele dia, com o local e a duração do grupo.
  - Como a aula leva o `grupo_id`, a chamada vai usar os alunos do grupo. No PRE.1, o gatilho confere o vínculo pelo grupo da aula.
  - O tipo `extra` fica fora do índice único das aulas de turma.
- **Relógio:** as três ações usam o `agora` do app, injetável, como as outras rotas da agenda.
- **Evento:** `agenda.compromisso_cancelado` no cancelamento e na remarcação. Leva só IDs e o código do motivo: `{ motivo }` ou `{ motivo: 'remarcada', novoCompromissoId }`.

## 4. AGD.4 continua respeitado

- **Rotina diária:** o `on conflict ... where tipo = 'grupo' do nothing` não recria a aula cancelada, que continua ocupando o horário.
- **Regeração e encerramento do grupo:** só apagam aula `prevista` do tipo `grupo`. A cancelada e a extra ficam.
- Há teste dedicado para esse comportamento.

## 5. Rotas

| Rota | Papel mínimo |
| --- | --- |
| `POST /api/agenda/compromissos` (aula extra) | dono |
| `POST /api/agenda/compromissos/:id/cancelar` | dono |
| `POST /api/agenda/compromissos/:id/remarcar` | dono |

- O rahz passa pelo papel mínimo dono.
- O professor titular entra só com a EQP.2, como diz a nota do card.
- A RLS de `compromissos` já limita UPDATE e INSERT a dono e rahz.

## 6. Tela

- **Onde ficam as ações:** a única tela de semana da agenda hoje é `/demo/agenda` (desenvolvimento e teste), e as ações entraram nela.
  - O dono vê, em cada aula prevista, "Cancelar" (com o motivo) e "Remarcar" (novo dia e horário), e no topo o botão "Aula extra".
  - A aula cancelada fica riscada, com "Cancelada: chuva" ou "Remarcada para 05/12", e sem ações.
  - A aula extra leva o selo "Aula extra".
  - Os termos de nicho vêm do dicionário.
- **"Sem o botão de chamada" (critério 1):** a chamada ainda não existe, porque chega com o PRE.2. Hoje a aula cancelada não tem nenhuma ação. O PRE.2 deve abrir a chamada só para aula `prevista` ou `realizada`.
- **Hoje:** o Hoje ainda não lista aulas, o que chega com o AGD.6. A conferência do "Como testar" fica na agenda da semana.

## 7. Testes

- **`src/blocos/agenda/acoes-compromisso.test.ts`:** cobre os critérios 1 a 4, as recusas (motivo fora da lista, "remarcada" escolhido à mão, aula realizada, outro espaço, dia passado, grupo inativo), o CHECK e a chave no banco, a rotina e a regeração, e as rotas (403 para a equipe).
- **`src/web/agenda-acoes.test.tsx`:** cobre cancelar com "Cancelada: chuva", remarcar com "Remarcada para", aula extra e a equipe sem ações.
- **`e2e/agenda-acoes.spec.ts`:** testa em 375 px o roteiro do card na semana de demonstração, conferindo o evento gravado.
