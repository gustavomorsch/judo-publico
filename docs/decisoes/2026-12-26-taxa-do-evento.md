# Decisão: Taxa do evento (DIN.18)

- **Data:** 2026-12-26
- **Card:** DIN.18, blocos `dinheiro` e `eventos`
- **Status:** Implementado sobre `3abcc9153fd6697dc8c5da1d10d4cf47a8a02e98` e aprovado na revisão independente em `cfc74b3e26461ddc07d9ccc95872754c6667f99c`. Depois integrou o REP.4 (`38a78014be54728e62badac10d829729b7162562`), com as migrations renumeradas e duas correções da revisão. A diferença aguarda conferência
- **Superfície sensível:** dinheiro, migrations (`0146` e `0147`), RLS de `app_sistema`, funções `SECURITY DEFINER` e LGPD
- **Relacionadas:** EVT.1 (`2026-12-26-eventos-e-inscricoes.md`), DIN.10 (cobrança avulsa), DIN.14 (acordos), INT.3 (baixa automática)

## 1. O que faz

- **Inscrever cobra.** Num evento com taxa, a inscrição e uma única cobrança avulsa são gravadas na mesma transação. O item fica ligado por `referencia_tipo = 'inscricao_evento'` e `referencia_id`, com a descrição "Taxa de exame: Ana" (nome da oferta e primeiro nome). Vence no prazo do evento. Sem prazo informado, o EVT.1 já grava o dia do evento.
- **Pagar confirma.** Quando a cobrança fica `paga`, por baixa manual, por aviso do provedor ou por desconto que quita, a inscrição passa de `inscrito` a `confirmado` na mesma transação. Quem decide continua sendo o gatilho do EVT.1.
- **Cancelar** é a rota nova `POST /api/eventos/inscricoes/:id/cancelar`, só do dono, também depois do prazo. A situação nova é `cancelado`. Cobrança sem recebimento é cancelada junto. Cobrança paga, toda ou em parte, fica como está e recebe a pendência "Taxa paga: decidir devolução". Nada é devolvido automaticamente.

## 2. Casos que o card não descreve

| Caso | O que acontece |
| --- | --- |
| Pedido repetido, em sequência ou ao mesmo tempo | 409, sem segunda cobrança |
| Convidado | Não é cobrado. A cobrança nasce quando vira inscrito |
| Cancelou sem pagar e voltou | Mesma inscrição, cobrança nova |
| Cancelou depois de pagar e voltou | A cobrança paga é aproveitada, o aviso de devolução sai e a inscrição é confirmada se o termo estiver aceito |
| Sem responsável financeiro | Maior de idade paga a própria taxa. Menor, ou pessoa sem data de nascimento, é recusado com "Marque um responsável financeiro". Nada é gravado |
| Oferta inativa ou sem preço no vencimento | Recusa, e nada é gravado. Vale o preço da data de vencimento |
| Pagou e o termo não foi aceito | O recebimento vale e a inscrição fica `inscrito`. Depois do aceite, o dono confirma pela rota de confirmação que já existe. O aceite não confirma sozinho |
| Pagamento parcial | Não confirma. Ao cancelar, conta como taxa paga |
| Recebimento desfeito no dia | A confirmação volta para `inscrito`. Se a inscrição já estava cancelada e nada mais foi recebido, a cobrança é cancelada |
| Estorno do provedor | Não desconfirma (regra do EVT.1). Aparece o aviso de estorno já existente. Se a pessoa cancelar e voltar, é cobrada de novo |
| Pagamento que chega depois do cancelamento | Baixa manual é recusada. Aviso do provedor vira "Pagamento divergente para conferir" |
| Pagar e cancelar ao mesmo tempo | Os dois travam primeiro a cobrança. Se o pagamento vence, fica paga com aviso. Se o cancelamento vence, vale a linha anterior |
| Cobrança cancelada à mão pelo dono | A inscrição segue `inscrito` e não confirma por falta de pagamento. Cancelar e inscrever de novo, dentro do prazo, cobra outra vez |
| Parcelar a taxa | Recusado (409). As parcelas são cobranças novas e perderiam a ligação. Nova data e desconto funcionam |
| Presença ou ausência já registrada | Não cancela (409) |

## 3. Como foi feito

- **Sem ciclo entre blocos.** `eventos` usa `dinheiro` pelo `index.ts`. `dinheiro` não conhece `eventos`: aceita um `OuvinteCobranca`, ligado em `src/servidor/app.ts`. A origem de webhook do pagamento chama o mesmo ouvinte. `src/servidor/webhooks.ts` não mudou.
- **Falha desfaz tudo.** Uma falha da cobrança dentro da inscrição lança erro interno, que desfaz a transação e volta ao cliente como a recusa original.
- **Migration foi necessária**, ao contrário do que a história previa. A `0146` acrescenta `cancelado` às inscrições e `devolucao` às pendências da cobrança. A `0147` dá a `app_sistema` leitura de cinco colunas de `inscricoes` e a mudança de `inscrito` para `confirmado`, nada mais, e atualiza duas funções da LGPD.
- **O aviso reaproveita `pendencia_provedor`**, embora a devolução não venha do provedor. Assim ele já aparece no cartão do Hoje, que é só do dono, e sai pela rota `POST /api/cobrancas/:id/conferir-pendencia`. A resposta do cancelamento também traz `avisoTaxa`. A coluna guarda uma pendência por vez: um estorno posterior substitui a devolução, e uma cobrança que já tinha pagamento divergente mantém esse aviso.
- **Equipe** não cancela, não recebe valor, cobrança nem aviso. Vê só que a inscrição está cancelada.
- **Histórico:** `eventos.inscricao_cancelada` e `eventos.confirmacao_desfeita`, com o ID do evento. Os registros do dinheiro não levam o ID da inscrição.
- **LGPD:** cobrança em aberto da taxa impede apagar a pessoa inscrita, mesmo quando outra pessoa paga. Na exclusão, o item perde a referência e a descrição vira "Dados removidos a pedido do titular". A cobrança e o valor ficam. A exportação traz a taxa dentro de cada inscrição.

## 4. Renumerar as migrations

Já renumeradas uma vez, de `0145` e `0146` para `0146` e `0147`, porque a `0145` é do REP.4. AUT.4 e COM.4 podem usar a mesma faixa. Se for preciso de novo:

1. guarde o SQL da `0147` fora da pasta e apague `0146`, `0147`, os dois snapshots e as duas entradas do `_journal.json`;
2. atualize a branch com a `main` nova e rode `pnpm exec drizzle-kit generate --name=taxa_do_evento_din18`;
3. rode `pnpm exec drizzle-kit generate --custom --name=rls_taxa_do_evento_din18` e cole o SQL guardado;
4. **refaça `previa_titular` e `apagar_dados_titular_bloco`** a partir da versão mais recente da `main`. Acrescente só os trechos com `inscricao_evento`: seis na prévia e um no ramo `eventos` da exclusão. Colar a versão antiga apagaria, sem erro, o que outro card incluiu. Na integração do REP.4 a versão mais recente ainda era a da `0142`, e a comparação mostrou só esses sete trechos;
5. ajuste o número do snapshot em `tests/banco/esquema.test.ts`.

## 5. Decisões para o Gustavo

1. **Pix pelo provedor não existe ainda (DIN.16).** A cobrança nasce sem Pix. Hoje a taxa é paga por baixa manual. O caminho automático foi provado com o provedor falso.
2. **Isentar da taxa: decidido.** Gustavo decidiu que a isenção conta como taxa paga (registrado na revisão, em 26/12/2026). A implementação fica para um ajuste depois deste card, na EVT.2 ou em card próprio, para não atrasar o PR. Até lá, cancelar a cobrança como "Isenção ou cortesia" não confirma a inscrição.
3. **Botão para encerrar o aviso de devolução.** A rota existe, mas nenhuma tela a chama, nem para os avisos do provedor. Até lá o cartão fica no Hoje. Sugestão: incluir na EVT.2 ou em um card de cobranças.
4. **Voltar depois de uma devolução feita por fora.** O sistema não registra a devolução. Se o dono devolveu o dinheiro e encerrou o aviso, a cobrança continua paga e uma nova inscrição a aproveita.
5. **Aceite depois do pagamento.** O dono confirma. Se preferir confirmar sozinho no aceite, o lugar é o link da EVT.3.
6. **Inscrições anteriores a este card** em evento com taxa não têm cobrança, inclusive as da demonstração. A saída é cancelar e inscrever de novo dentro do prazo.

## 6. Riscos conhecidos, apontados na revisão

1. **Evento cancelado.** Nenhuma rota cancela evento hoje. O card que criar isso precisa encerrar as inscrições e as cobranças, impedir a confirmação e transformar pagamento tardio em aviso de devolução.
2. **Taxa paga em parte por quem cancelou** continua contando como dívida em atraso.
3. **Confirmar a inscrição e desfazer o recebimento no mesmo instante** pode deixar a inscrição confirmada com a cobrança aberta. Correção futura: travar a cobrança em `confirmarInscricao`.

## 7. Fora deste card

Devolução automática, telas de eventos (EVT.2), Pix (DIN.16) e cancelamento de todas as inscrições quando o evento é cancelado.
