# Decisão: Eventos e inscrições (EVT.1)

- **Data:** 2026-12-26
- **Card:** EVT.1, bloco `eventos`
- **Status:** Implementado localmente sobre `406b55fab973562979d3d45dfc59b684e69103fe`, aguardando revisão independente local
- **Superfície sensível:** migrations (`0141` e `0142`), RLS, função `SECURITY DEFINER` e LGPD
- **Relacionadas:** PES.10 (`2026-12-24-listas-salvas.md`), NIV.3 (`2026-12-26-criterios-do-exame.md`), DOC.4 (termos), DIN.10 (cobrança avulsa)

## 1. Objetivo

Dar base ao exame, à festa e ao campeonato: o evento com data, local, prazo, taxa e termo exigido, e a inscrição de cada pessoa. Este card não tem tela (EVT.2 e EVT.3).

## 2. Nomes

`public.eventos` é o histórico do sistema e não mudou. A tabela nova é `eventos_espaco`; constraints, índices, gatilhos e políticas foram conferidos e nenhum repete nome do histórico. No histórico, a criação aparece como `eventos.evento_criado` (alvo `evento_espaco`), e a inscrição como `eventos.convite_registrado`, `eventos.inscricao_feita` e `eventos.inscricao_confirmada` (alvo `inscricao`). `dados` leva só o ID do evento.

## 3. Regras

- **Confirmação é regra do banco.** O gatilho `inscricoes_confirmacao` recusa "confirmado", em INSERT ou UPDATE, enquanto faltar a autorização ou o pagamento. Vale para a rota de hoje e para o link (EVT.3) e o pagamento (DIN.18) que vêm depois. O serviço traduz a recusa em 409 com `details.pendencias`.
  - **Autorização:** aceite da versão vigente do termo exigido, em nome da pessoa inscrita, por qualquer responsável. Aceite de versão antiga não vale.
  - **Pagamento:** cobrança `paga`, sem estorno pendente, com um item de `referencia_tipo = 'inscricao_evento'` e `referencia_id` igual ao ID da inscrição.
  - Sem termo e sem taxa, basta estar inscrito. Convidado não é confirmado direto.
  - Depois de confirmada, uma versão nova do termo ou um estorno não desfaz a confirmação.
- **Prazo** vale até o fim do dia, no fuso do espaço, para convite e inscrição. Depois, a recusa é "Inscrições encerradas em 05/12". Sem prazo informado, vale o dia do evento. Confirmar depois do prazo é permitido.
- **Uma inscrição por pessoa em cada evento** (UNIQUE). Quem foi convidado passa a inscrito na mesma linha.
- **Público** é uma lista salva, um grupo ou a lista confirmada do exame em uma data. O serviço valida o ID ao criar; não há FK, então uma lista salva apagada depois deixa a referência solta, e a EVT.2 trata. O público não impede inscrever outra pessoa do espaço.
- **Tipos de evento e campos da inscrição** (peso) vêm do pacote de nicho.
- **Papéis:** criar, inscrever e confirmar exigem dono. A equipe consulta o evento sem a taxa e vê só inscritos dos grupos dela (`privado.pode_acessar_pessoa`). Evento, pessoa e espaço de uma inscrição não mudam depois de gravados (`GRANT UPDATE` só em `situacao`, `resultado` e `campos_extras`). Ninguém tem DELETE.
- **LGPD:** a prévia conta, a exportação traz e a exclusão apaga as inscrições da pessoa.

## 4. Renumerar as migrations

`0141` é gerada pelo Drizzle e `0142` é a custom de RLS. O COM.3 e o REP.4 podem usar a mesma faixa. Quem entrar depois na `main`:

1. guarda o SQL da `0142` fora da pasta e apaga `0141`, `0142`, os dois snapshots e as duas entradas do `_journal.json`;
2. atualiza a branch com a `main` nova e roda `pnpm exec drizzle-kit generate --name=eventos_e_inscricoes`;
3. roda `pnpm exec drizzle-kit generate --custom --name=rls_eventos_e_inscricoes_evt1` e cola o SQL guardado;
4. **refaz as três funções LGPD** (`fixar_pedido_titular`, `previa_titular` e `apagar_dados_titular_bloco`) a partir da versão mais recente da `main`, acrescentando só as linhas de `inscricoes`. Colar a versão antiga apagaria, sem erro, o que o outro card incluiu;
5. ajusta o número do snapshot em `tests/banco/esquema.test.ts` e os totais de `tests/banco/checar-tabelas.test.ts` e `tests/isolamento/isolamento.test.ts`.

## 5. Decisões para o Gustavo

1. **Evento com taxa ainda não chega a "confirmado" pelo app.** A regra já lê o pagamento, mas nada liga a cobrança à inscrição até o DIN.18. O bloco `dinheiro` não foi alterado. O texto do DIN.18 fala em `referencia_tipo = 'inscricao'`; o banco já aceita `'inscricao_evento'`, e é esse que a regra usa.
2. **O termo de viagem ainda não pode ser aceito.** Ele exige a confirmação adicional do COM.12, e o banco recusa o aceite até lá (`0123`). O critério 2 foi provado com um termo próprio do espaço. O título no pacote é "Viagem e eventos fora da escola"; o card diz "Viagem e eventos".
3. **Inscrição fora do prazo não tem exceção**, nem para o dono. Se quiser permitir, é uma regra a acrescentar na EVT.2.
4. **O peso fica visível para a equipe** dos grupos da pessoa, como os outros campos da inscrição.
5. **Estorno ou versão nova do termo não desconfirma.** O tratamento fica para o DIN.18 e a EVT.4.

## 6. Fora deste card

Telas, lista e edição de eventos, cancelamento, recusa pela família, presença e resultado no evento, e campeonatos. A coluna `resultado` e as situações `compareceu` e `ausente` já existem para a EVT.4. Ao apagar uma pessoa, `cobranca_itens.referencia_id` pode apontar para uma inscrição que não existe mais (só o ID); o DIN.18 deve considerar isso.
