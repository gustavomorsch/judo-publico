# Decisão: Tela de eventos e convidados (EVT.2, sem envio)

- **Data:** 2026-12-26
- **Card:** EVT.2, blocos `eventos`, `dinheiro`, `niveis` e `documentos`
- **Status:** Implementado localmente sobre `c31854a9a51927ac1f69d6ea0ac34761ff3a2874`, aguardando revisão independente local
- **Superfície sensível:** dinheiro, migrations (`0148` e `0149`), gatilho da confirmação e RLS do histórico
- **Relacionadas:** EVT.1 (`2026-12-26-eventos-e-inscricoes.md`), DIN.18 (`2026-12-26-taxa-do-evento.md`), NIV.3 (`2026-12-26-criterios-do-exame.md`)

## 1. Critérios

| Critério | Situação |
| --- | --- |
| 1. "Usar a lista do exame" cria os convidados | Pronto. Avisa quando a lista está vazia ou não existe |
| 2. Envio do convite | **Pendente.** Depende de COM.8 e EVT.3, que não existem. Os convidados ficam gravados e a tela diz que o convite ainda não é enviado |
| 3. Painel com convidados, inscritos, confirmados, faltas e total recebido | Pronto |
| 4. Equipe vê só os inscritos dos grupos dela, sem valor | Pronto, conferido na resposta da API |

## 2. O que faz

- **`/eventos`** lista próximos e passados. O dono cria o evento escolhendo quem convidar: a lista do exame, um grupo ou uma lista salva. **`/eventos/$id`** mostra o painel, inscreve, confirma, isenta, cancela e decide a devolução. As duas telas são carregadas sob demanda.
- **"Convidados" conta todos os que não foram cancelados**, inclusive quem foi inscrito sem convite. Inscritos inclui os confirmados.
- **"Atualizar convidados"** acrescenta quem entrou na lista depois. Não retira ninguém nem convida de novo quem cancelou.
- **Várias listas para a mesma data:** vale a última de cada pessoa que confirmou. A do dono substitui as anteriores a ela. Se duas listas discordam sobre alguém, vale a decisão mais recente.
- **Equipe:** `GET /api/eventos` e `GET /api/eventos/:id` não trazem a taxa, o total, a falta de pagamento nem as devoluções. No histórico, a RLS esconde dela todo evento `dinheiro.*` (cobrança, recebimento, motivo e valor), inclusive em consulta direta. Nenhuma rota da equipe grava ou lê esses eventos, e `app_sistema` não é alcançado pela política.
- **Quem saiu depois da lista do exame não é convidado.** A tela diz quantos ficaram de fora, ao criar o evento e ao atualizar os convidados. Ativo é quem tem vínculo hoje.
- **"Isentar da taxa"** só aparece quando há taxa em aberto sem nada pago.

## 3. Isenção (decisão do Gustavo em 26/12)

Cobrança da taxa cancelada como "Isenção ou cortesia" vale como paga, no gatilho e no serviço. Outro motivo continua sem confirmar. A isenção não confirma sozinha: o dono confirma, com o termo aceito. Outra cobrança em aberto para a mesma inscrição derruba a isenção. Quem é isento, cancela e volta continua isento.

**Acréscimo que o card não pedia.** Fora da demonstração não existia rota nem tela para cancelar uma cobrança, então a decisão não teria como ser usada. Entrou `POST /api/eventos/inscricoes/:id/isentar`, só do dono, com o botão "Isentar da taxa". Ela só alcança a taxa em aberto daquela inscrição e usa o cancelamento que o bloco `dinheiro` já tinha. Taxa com uma parte paga é recusada.

## 4. Devolução (aprovado pelo Gustavo em 27/12/2026)

As três regras foram recomendadas e **aprovadas pelo Gustavo em 27/12/2026**.

1. O aviso "Taxa paga: decidir devolução" tem botões para encerrar, na tela do evento. O cartão do Hoje leva até lá.
2. Ao encerrar, o dono registra "Devolvi" ou "Fiquei com o valor" (`cobrancas.desfecho_devolucao`). Quem recebeu de volta paga de novo se voltar. Quem não recebeu aproveita o que pagou. A escolha não pode ser desfeita.
3. Quem pagou uma parte e cancelou deixa de dever o restante. A cobrança passa a valer o que foi recebido (`cobrancas.saldo_dispensado_centavos`). Se a pessoa volta, o restante é cobrado de novo. Se o pagador tiver sido apagado nesse meio-tempo, a cobrança recebe o responsável financeiro atual; sem nenhum, a inscrição é recusada com a mensagem de sempre.

**Exclusão dos dados da pessoa.** Enquanto a devolução espera decisão, a exclusão é impedida com "Primeiro decida a devolução da taxa do evento". É a mesma trava que já existe para cobrança em aberto. Encerrar o aviso sozinho escolheria pelo dono entre devolver e ficar com o valor. A checagem fica em `src/servidor/dados-titular.ts`, depois que `previa_titular` trava a cobrança, e não refaz nenhuma função da LGPD.

`POST /api/cobrancas/:id/conferir-pendencia` passa a exigir `{ "desfecho": "devolvida" | "mantida" }` quando o aviso é de devolução. Os avisos do provedor seguem sem corpo.

## 5. Confirmar trava a cobrança (risco 3 do DIN.18)

`confirmarInscricao` trava a cobrança antes da inscrição, na mesma ordem do recebimento. Só o dono chega ali, e ele tem a política de UPDATE em `cobrancas`, então a armadilha do `FOR UPDATE` não se aplica. O PGlite tem uma conexão só: o teste prova que a trava foi tomada (`xmax` da linha), **não a corrida com duas conexões**.

Evento já cancelado não confirma mais inscrição, também por regra do gatilho (`inscricoes_evento_nao_cancelado`). Nenhuma rota cancela evento hoje.

## 6. Renumerar as migrations

O COM.4 (PR 31) entra antes, com as migrations `0148` e `0149`: as deste card mudam de número na integração, e o revisor dá o número final. **Gere de novo, nunca só renomeie:** o Drizzle pula, sem erro, uma migration com data anterior à última aplicada.

1. guarde fora da pasta o SQL da `0149_rls_evento_isencao_e_devolucao_evt2` e apague só as duas migrations deste card (`*_evt2.sql`), os dois snapshots delas e as duas entradas do `_journal.json`;
2. atualize a branch com a `main` nova e rode `pnpm exec drizzle-kit generate --name=evento_isencao_e_devolucao_evt2`;
3. rode `pnpm exec drizzle-kit generate --custom --name=rls_evento_isencao_e_devolucao_evt2` e cole o SQL guardado;
4. se outro card tiver mudado `privado.conferir_confirmacao_inscricao`, refaça a função a partir da versão mais nova da `main`;
5. ajuste o número do snapshot em `tests/banco/esquema.test.ts`.

Nenhuma função da LGPD foi refeita aqui. Se a integração precisar refazer `previa_titular`, `apagar_dados_titular_bloco` ou `fixar_pedido_titular`, parta da versão da `0149` do COM.4. Partir da base deste card (`c31854a`) apagaria, sem erro, o trecho de `janelas_whatsapp`.

## 7. Limitações

- "Devolvi" sai do total do evento, mas **não muda o painel financeiro**: o recebimento continua lá.
- Taxa paga em parte e cancelada antes desta migration não é ajustada.
- A coluna guarda um aviso por vez: "Pagamento divergente" continua valendo sobre a devolução.
- A lista mostra os 50 eventos passados mais recentes, e um evento mais antigo com devolução pendente some dela. O cartão do Hoje continua contando a pendência. Não há edição de evento.
- **Critério para o DIN.16:** se o provedor estornar o pagamento antes da decisão, o aviso de estorno substitui o de devolução, e a pessoa pode voltar e entrar sem pagar.
- A rota de inscrição aceita convidar de novo quem cancelou com uma parte paga. A pessoa fica como convidada e o restante só volta a ser cobrado quando for inscrita. A tela não oferece isso.
- A tela não inscreve alguém de fora do público. A rota aceita, mas não há busca de pessoa.
- Adulto sem responsável ligado não consegue aceitar termo (regra anterior, de `aceites`), então não confirma em evento que exige autorização.

## 8. Em aberto com o Gustavo

Aceite do termo depois do pagamento: continua com o dono confirmando.

## 9. Fora deste card

Envio, link e simulação do convite, cancelamento do evento inteiro, peso em campeonato (o Gustavo decidiu não tratar), inscrição pelo link, presença e resultado.
