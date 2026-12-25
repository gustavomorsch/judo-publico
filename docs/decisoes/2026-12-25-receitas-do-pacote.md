# Decisão pendente: Receitas do pacote (AUT.3)

- **Data:** 2026-12-25
- **Card:** AUT.3 (`t_a756bc63`), bloco `automacoes`
- **Status:** Bloqueado antes da implementação, aguardando decisão sobre migration aditiva
- **Base:** `c4097161734174d39daed184f624a10e7a365da0`
- **Branch:** `codex/aut3-receitas-do-pacote`
- **Superfície sensível:** Papel e configuração por espaço; permissão do sistema para acrescentar receitas aos espaços existentes
- **Relacionadas:** AUT.2 (`2026-12-24-motor-de-receitas.md`), AUT.1 (`2026-12-18-registro-das-rotinas.md`), COM.2 (`2026-12-17-envio-assistido.md`), DIN.15 (`2026-12-17-lembretes-de-pagamento.md`)

## 1. Contexto

O AUT.3 declara oito receitas do pacote, permite ao dono ajustar parâmetros e acrescenta as receitas aos espaços existentes por uma tarefa idempotente. A instrução desta execução determina parar e registrar o motivo se for necessária uma migration. A leitura da base confirmou essa necessidade antes de qualquer alteração de código.

## 2. Capacidade das oito receitas na base

Esta tabela registra o levantamento anterior à implementação. Nenhuma receita de produção foi acrescentada ao registro. A disponibilidade abaixo é a proposta para a futura tela, ainda não implementada.

| Receita | O que existe hoje | O que falta para a receita funcionar | Disponibilidade proposta |
| --- | --- | --- | --- |
| Aula cancelada | A porta de agenda expõe `cancelarCompromisso` (AGD.7); comunicação expõe preparação assistida de mensagem. | AGD.8 e AGD.9 completam calendário e recessos; AGD.10 implementa seleção dos responsáveis, janela de 48 horas, motivo e deduplicação por família; COM.6 aplica regras de envio. | Disponível em breve, desligada |
| Recesso em 7 dias | Existem locais e compromissos; o motor aceita gatilho por horário. | Calendário e recessos (AGD.8 e AGD.9), seleção por local e aviso com datas (AGD.10), regras de envio (COM.6). | Disponível em breve, desligada |
| Cuidado depois de faltas | A porta de presença expõe `ausenciasSeguidas`; o motor recebe parâmetros e avalia condição antes da aprovação. | RET.1 implementa a condição completa, intervalo de 14 dias e mensagem ao contato principal; COM.6 aplica regras de envio; ATD.4 recebe a resposta como pendente. | Disponível em breve, desligada |
| Aniversário | Existem dados cadastrais e gatilho por horário no motor. | COM.9 implementa seleção no dia, mensagem ao contato principal e encaixe no Hoje; COM.6 aplica regras de envio; AUT.4 implementa Aprovar. | Disponível em breve, desligada |
| 1 ano de matrícula | Existem vínculos e gatilho por horário no motor. | COM.9 implementa seleção pela matrícula aberta mais antiga e mensagem; COM.6 aplica regras de envio; AUT.4 implementa Aprovar. | Disponível em breve, desligada |
| Lembrete antes do vencimento | A DIN.15 já prepara mensagens assistidas três dias antes, com idempotência por cobrança e vencimento. | DIN.17 transfere a rotina para receitas e escolhe API ou assistido; COM.5 e COM.6 completam modelo e regras. Executar uma segunda rotina neste card arriscaria duplicar lembretes. | Disponível em breve, desligada |
| Lembrete depois do vencimento | A DIN.15 já prepara mensagens assistidas um dia depois, sem recebimento e com descarte ao pagar, cancelar ou renegociar. | DIN.17 transfere a rotina para receitas, preservando idempotência e rechecagem da cobrança; COM.5 e COM.6 completam modelo e regras. | Disponível em breve, desligada |
| Contato pendente | O motor tem fila, idempotência e gatilho por horário. | ATD.4 fornece os pendentes; ATD.5 conta duas horas de trabalho e avisa o dono pelo número da Rahz; AGD.7 descreve o contrato de horário de trabalho, ainda ausente da porta pública na base. | Disponível em breve, desligada |

O modo inicial proposto para todas é `aprovacao`. Não há ação completa disponível para ser ligada nesta base. A implementação não deve substituir essas ações por funções vazias nem mostrar uma execução como realizada sem a ação correspondente. Os nomes e descrições da futura tela deverão usar o dicionário do espaço.

## 3. Bloqueio confirmado na estrutura de permissões

As tarefas rodam em `comTransacaoSistemaNoBanco`, como `app_sistema`, com o espaço da tarefa definido na sessão (`src/servidor/agendador.ts` e `src/servidor/transacao.ts`).

Na migration aplicada `drizzle/0125_rls_receitas_e_execucoes.sql`:

- A linha 6 revoga os privilégios anteriores de `app_sistema` sobre `public.receitas`.
- As linhas 56 a 63 criam políticas de leitura e atualização para o espaço ativo, sem política de inserção do sistema.
- As linhas 78 e 80 concedem somente `SELECT` e `UPDATE (cursor_em)` a `app_sistema`.
- As linhas 50 e 52 concedem inserção e ajuste a `app_usuario`, limitado pelas políticas a dono e rahz. Isso permite o gancho de criação do espaço, mas não a tarefa de carga dos espaços existentes.

O teste existente `tests/isolamento/receitas.test.ts`, no caso "app_sistema só atualiza as colunas do motor, não cria receita, não apaga e não alcança outro espaço", exige SQLSTATE `42501` para a tentativa de inserir uma receita pelo sistema. Esse teste foi lido, não executado nesta sessão.

Portanto, `INSERT ... ON CONFLICT DO NOTHING` dentro da tarefa não basta: a operação é recusada antes de acrescentar qualquer receita. Não há função pública existente para acrescentar receitas com privilégio restrito. Uma alteração só em TypeScript não atende ao critério 4 sob as permissões atuais.

## 4. Decisões para o Gustavo

1. **Autorizar uma migration aditiva para a carga idempotente dos espaços existentes.** Recomenda-se uma função estreita em `privado`, `SECURITY DEFINER`, com `search_path = ''`, execução exclusiva de `app_sistema` e espaço obtido da sessão. Ela deverá limitar as receitas ao pacote do espaço, validar os parâmetros, inserir somente receitas ausentes, desligadas e em `aprovacao`, e usar a chave única `(espaco_id, chave)` sem atualizar linhas existentes. A proposta ainda não foi implementada. O desenho e seus testes devem preservar a proibição de inserção direta por `app_sistema`, sem conceder ajuste de receitas a esse papel. A migration aplicada `0125` permanece imutável.
2. **Critério 2, cuidado.** É possível testar gravação e leitura do valor 3 e exercitar a passagem dos parâmetros pelo motor real com uma definição de teste. A execução real da mensagem de cuidado depende de RET.1 e COM.6. Não seria prova do critério completo usar uma ação vazia com a chave da receita de produção.
3. **Critério 3, aniversário.** O motor já impede despacho de receita desligada e cancela execuções agendadas ao desligar. A ausência de novas mensagens na tela Aprovar a partir do dia seguinte depende de COM.9 e AUT.4. A implementação futura deve testar o desligamento com o motor real e registrar essa parte pendente.
4. **Lembretes de pagamento.** Os dois ficam indisponíveis até DIN.17 assumir a substituição da DIN.15. Não criar uma segunda fonte de mensagens neste card.
5. **Bloco desligado e parâmetros.** A futura integração deve conferir os blocos necessários tanto no despacho quanto na execução e validar parâmetros estritos com limites por receita ao gravar e ao executar. A pendência conhecida do AUT.2 não foi alterada durante esta parada.

## 5. Estado dos critérios e verificações

| Critério | Estado nesta sessão |
| --- | --- |
| 1. Tela lista oito receitas e seu estado | Levantamento concluído; tela não implementada por causa da parada exigida. |
| 2. Ajuste de duas para três faltas usado na próxima execução | Não implementado; separação entre teste do contrato e entrega de RET.1 descrita acima. |
| 3. Aniversário desligado deixa de aparecer em Aprovar | Não implementado; dependências de COM.9 e AUT.4 descritas acima. |
| 4. Tarefa acrescenta receitas desligadas sem alterar ajustes | Bloqueado pela ausência de permissão de inserção do sistema. |

- `mise exec -- pnpm install --frozen-lockfile`: passou, sem alteração do lockfile.
- Branch, base, worktree limpa na entrada, origin público e `git config user.email` conferidos. E-mail: `66748607+gustavomorsch@users.noreply.github.com`.
- `pgrep -fl vitest`: encontrou outra suíte em andamento. Nenhum processo alheio foi encerrado.
- `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos`, `pnpm test`, `pnpm checar:tabelas`, `pnpm test:isolamento`, `pnpm build`, `pnpm tamanho` e `pnpm test:e2e`: não executados, pois a implementação parou antes de alterar código. Não há alegação de aprovação desses checks nem de isolamento validado nesta sessão.
- Sem mudança de motor, schema, permissões, seed, interface ou dependências. Sem acesso ao Hermes, push, PR ou merge.
- Este documento registra o bloqueio; o AUT.3 ainda não está pronto para revisão de implementação.
