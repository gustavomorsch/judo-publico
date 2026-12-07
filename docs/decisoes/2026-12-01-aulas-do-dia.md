# AGD.6: aulas do dia no Hoje

## Plano e decisões

- Um cartão por compromisso do dia, usando o contrato atual de lista e ação. Não há tipo novo de cartão, rota ou migration. Cada cartão tem horário HH:MM, grupo, local, quantidade de vínculos ativos no dia e situação. O botão abre diretamente a chamada existente.
- O encaixe usa `ContextoEncaixe.dataHoje`. A RLS da migration 0072 filtra a equipe pelas alocações vigentes; dono e Rahz veem todos os compromissos do espaço. Não há filtro paralelo na aplicação.
- A consulta estruturada `listarCompromissosHoje`, pública pelo bloco agenda, devolve IDs, dia, horário, duração, situação e total de clientes. PRE.3 poderá reaproveitá-la. Este card não guarda os dados no aparelho nem implementa chamada sem sinal.
- A contagem vem do serviço público de pessoas, numa segunda consulta agregada, sem acesso direto a tabelas de outro bloco e sem N+1. Considera início inclusivo e fim exclusivo do vínculo. Chamada feita significa presença registrada, consultada na view presenca_atual pela projeção pública do bloco presença na mesma SQL. A agenda semanal usa a situação atualizada pelo gatilho; o Hoje confere a existência para cobrir também registros anteriores sem situação sincronizada. Cancelamento prevalece e nunca oferece chamada.
- Futuro significa outro dia, conforme PRE.2 e seu gatilho. Os horários posteriores do dia atual continuam disponíveis para chamada, como na agenda semanal.
- O resumo `agenda.grupos_alocados` continua apenas nos dias sem compromissos visíveis. Nos dias com compromissos, não repete as turmas dos cartões. Sem compromissos para o dono, preserva-se o estado vazio e os demais encaixes.
- A linha Próximo local compara o próximo compromisso não cancelado. Não anuncia deslocamento para compromisso cancelado nem a partir de um cancelado. Horários usam 18:30, seguindo AGENTS.md, em vez do 18h30 do contexto do card.
- O seed acrescenta dois exemplos no dia para Rodolfo, em locais distintos, e um grupo de demonstração sem alocação, encerrado no dia seguinte. Datas seguem o relógio recebido pelo seed. Inserções são idempotentes.
- O card não estava no board do Hermes em 01/12/2026. Gustavo autorizou executar sem reserva e sem criar ou alterar cards. A execução e os checks são locais no Mac, conforme instrução explícita, substituindo as orientações históricas de container da main.
- Sem dependências novas. Revisão independente em outra sessão; merge fica com Gustavo.

## Matriz de verificação

1. Horários, locais e quantidades em ordem: `tests/isolamento/agenda-hoje.test.ts` e `e2e/hoje.spec.ts`.
2. Chamada a fazer, chamada feita por presença real e cancelada sem ação: teste de banco do encaixe.
3. Equipe alocada, dono, dono de B e membro dos dois com A e B ativos: teste de isolamento do encaixe na transação somente leitura.
4. Destino individual, bloco presença desligado e virada do dia no fuso: teste do encaixe; abertura por um toque: Playwright.
5. Nomes longos, singular e texto completo: componente. Zero rolagem horizontal com fonte 200%, em 320, 375, 768 e 1280 px: Playwright para dono e equipe. Estados carregando, vazio e erro preservados pelos testes da tela Hoje.
