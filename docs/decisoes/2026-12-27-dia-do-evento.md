# Decisão: O dia do evento, presença e resultado (EVT.4)

- **Data:** 2026-12-27
- **Card:** EVT.4, blocos `eventos`, `niveis` e `presenca`
- **Status:** Implementado sobre `609edfc` (VND.1, que inclui o EVT.2). Primeira revisão no `d10401d`, com um achado obrigatório, corrigido no commit seguinte. Aguarda a revisão da diferença
- **Superfície sensível:** progressões (histórico de nível), fila sem sinal, dados de criança guardados no celular
- **Migration:** nenhuma
- **Relacionadas:** EVT.1 (`2026-12-26-eventos-e-inscricoes.md`), EVT.2 (`2026-12-26-tela-de-eventos.md`), NIV.3 (`2026-12-26-criterios-do-exame.md`), VND.1 (`2026-12-26-interessados-e-experimental.md`)

## 1. Critérios

| Critério | Situação |
| --- | --- |
| 1. No dia, a tela mostra os confirmados e o professor marca presença e resultado | Pronto para o dono. A equipe não marca (decisão A) |
| 2. Aprovado fica com a faixa nova, origem "exame" e data do evento | Pronto |
| 3. Sem sinal, a marcação fica na fila e aparece quando a rede volta | Pronto, com e2e sem rede. Exige ter aberto o Hoje com internet no dia |
| 4. Cada resultado grava `eventos.resultado_registrado`, que aparece na linha do tempo | Pronto |

O card lista o EVT.3 (inscrição pelo link) como dependência. Ele não existe e não bloqueia: hoje o dono confirma a inscrição na tela do EVT.2. Nada do EVT.3 foi feito aqui.

## 2. O que faz

- **`/eventos/$id/presenca`** lista só quem está confirmado. No exame, as opções são Aprovado, Não aprovado, "Veio, sem resultado" e Não veio. Nos outros eventos, só Veio e Não veio. O dono marca à vontade e toca em Salvar uma vez.
- Chega-se a ela pelo cartão do evento no Hoje (com e sem internet) ou pelo link "Marcar presença" na página do evento, a partir do dia.
- Cada pessoa mostra o que a aprovação faz: faixa nova, já tem a faixa, não há faixa acima ou sem faixa definida.
- A gravação passa pela fila que já existia: `POST /api/fila/evento-resultado`, só para o dono. Inscrição, progressão e histórico ficam no savepoint do item: se um falha, nada daquele item fica gravado, e o resto do lote segue.

## 3. Regras

**Qual marcação vale.** A de horário mais recente. No empate, a de identificador maior. Reenvio e marcação antiga entregue depois voltam como "repetido" e não mudam nada. Celular com relógio adiantado: o horário é limitado ao do servidor. Confirmar a mesma escolha mais tarde grava `eventos.resultado_repetido`, que só guarda a ordem e não aparece na linha do tempo.

**De onde vem a faixa nova.** Primeiro, a que consta na lista confirmada do exame (a data da lista que convidou ou, sem ela, a data do evento). Sem isso, a próxima ativa da ordem do pacote, a partir da faixa que a pessoa tinha antes do dia.

| Caso | O que acontece ao aprovar |
| --- | --- |
| Sem faixa | Recebe a primeira. Se o espaço tiver mais de uma escala, grava só o resultado e a tela pede para registrar na ficha |
| Última faixa | Grava só o resultado |
| Já recebeu a faixa, ou uma acima, por outro caminho | Grava só o resultado. Não sobe duas vezes |
| Bloco de níveis desligado | Grava só o resultado |

**Correção.** Quando "aprovado" vira outra coisa, só a progressão criada por aquela marcação é corrigida, com uma linha `correcao` ligada a ela. Nada é apagado. Progressão posterior feita por outro caminho fica como está. Se a ficha já tinha desfeito a progressão, não corrige de novo. Aprovar outra vez cria outra progressão. Quem não tinha faixa e teve a aprovação corrigida pode receber a primeira pela tela de graduação: `registrarGraduacaoLote` passou a comparar com a faixa vigente, e não com a última linha do histórico, que pode ser uma correção.

**Quando dá para marcar.** A partir do dia do evento, no fuso do espaço e pelo relógio do servidor. Antes disso é quase sempre engano, e a progressão ficaria com data futura. Corrigir não tem prazo: só o dono grava, e a correção fica no histórico.

**O que é recusado.** Evento cancelado, inscrição cancelada depois de o celular baixar a lista, inscrição sem confirmação e resultado em evento que não é exame. A tela diz de quem é a marcação e o motivo. Evento encerrado aceita. Quem saiu da escola depois de confirmar continua na lista.

**Efeitos no EVT.2.** Quem veio ou faltou continua contado em confirmados, sem pendência, e não pode mais cancelar. Desfazer o recebimento da taxa depois da presença reabre a taxa, mas mantém presença, resultado e faixa.

**No celular.** O preparo do dia leva, só para o dono, os eventos de hoje com nome, situação, resultado e faixa em avaliação. Sai do aparelho na virada do dia, na troca de espaço e na saída, junto com as listas da chamada. A marcação salva também entra na lista guardada, para continuar visível se o sinal cair depois do envio.

**Falha ao baixar os eventos.** As listas da chamada chegam assim mesmo, e o Hoje avisa que os eventos não carregaram. Se o celular já tinha os eventos do dia, eles continuam disponíveis.

**Leitura do nível.** A lista de presença e o preparo do dia mostravam a faixa de uma progressão corrigida. Passaram a ignorar correções, como a ficha já fazia. Sem isso, a correção deste card apareceria errada na chamada.

## 4. Decisões para o Gustavo

- **A. Quem marca.** O card fala em professor, mas só o dono e a Rahz marcam. A equipe não tem permissão na RLS para registrar progressão, e a regra não estava definida: ficou a mais restrita. Liberar para o titular das turmas é outro card, com mudança de RLS.
- **B. Quem pagou e faltou.** Não gera aviso de devolução e não pode ser cancelado depois da falta. Se houver devolução nesse caso, por enquanto ela é combinada fora do sistema.
- **C. Opção "Veio, sem resultado".** Não estava no card. Permite marcar a presença antes de decidir o resultado.

## 5. Limitações

- Sem internet, só abre evento de hoje e com o bloco de presença ligado. Corrigir em outro dia exige internet.
- Não há "desmarcar": depois de marcada, a pessoa só muda para outra opção.
- Quando a pessoa não tinha faixa e a aprovação é corrigida, ela volta a ficar sem faixa, mas a linha de correção na ficha cita a faixa corrigida: a coluna é obrigatória.
- Um lote de 50 aprovados faz 605 consultas, cerca de 12 por pessoa (eram 703 antes de ler o catálogo de faixas e a lista confirmada uma vez por lote). A graduação em lote faz 354 para 50 pessoas. A diferença vem do savepoint de cada item, da leitura das marcações e da gravação da inscrição e do histórico. O tempo de CPU no Worker real não foi medido.
- Se uma marcação for recusada e o sinal cair antes da releitura, a lista guardada mostra a escolha recusada até a próxima leitura com internet. O aviso da recusa, com o nome, aparece junto.
- O PGlite tem uma conexão só: a trava por pessoa não foi provada com duas conexões simultâneas.

## 6. Como testar

1. Como dono, crie um exame com a data de hoje, inscreva e confirme duas pessoas.
2. Abra o Hoje com internet e espere "Listas do dia disponíveis sem internet".
3. Corte a internet, abra o cartão do exame, marque um Aprovado e um Não veio e salve. A tela diz que está na fila.
4. Feche e reabra o app: as marcações continuam lá.
5. Volte a internet. Na ficha do aprovado, confira a faixa nova, com a data do evento, e a linha "Resultado aprovado em".
6. Mude para Não aprovado e salve: a faixa volta à anterior, com a correção no histórico.

Testes: `src/blocos/eventos/resultado.test.ts`, `src/web/evento-presenca.test.tsx`, `tests/isolamento/preparo-dia.test.ts` e `e2e/eventos.spec.ts`.
