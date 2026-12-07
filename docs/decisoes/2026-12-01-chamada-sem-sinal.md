# PRE.3: chamada sem sinal

## Decisão

Ao abrir o Hoje com internet, o app prepara todas as listas do dia em uma requisição a `GET /api/presencas/preparo-dia`. A rota exige equipe, bloco presenca e contexto revalidado. Executa uma única consulta SQL na transação somente leitura sob RLS, com filtro explícito de espaço e data no fuso do espaço. Responde `Cache-Control: no-store`. Nenhuma migration nem dependência nova.

A projeção transversal fica em `src/servidor/preparo-dia.ts`, junto da expressão SQL do alerta, sem fazer o bloco presença ler novas tabelas de outros blocos. A preparação é separada dos encaixes do Hoje: a falha de um encaixe não impede baixar as listas. O Hoje só anuncia disponibilidade depois de a gravação local terminar. O espaço ativo é persistido antes da preparação, evitando a corrida detectada pelo primeiro teste real de navegador.

## Campos no IndexedDB

O banco continua `rahz-escola-local`. A versão Dexie 2 acrescenta `dias`, com chave composta `[usuarioId+espacoId]`. As tabelas v1 `fila` e `meta` são preservadas. A atualização real de v1 para v2 é testada com as APIs nativas de IndexedDB no Chromium.

Cada registro de `dias` guarda:

- `usuarioId`, `espacoId`: escopo local, nunca escolhidos para autorizar a API.
- `dia`: data civil YYYY-MM-DD calculada no servidor no fuso do espaço.
- `fuso`: identificador IANA do espaço, usado para expirar no aparelho sem usar o fuso do dispositivo.
- `listas`: compromissos visíveis ao usuário, em ordem de horário e ID.

Cada lista guarda:

- `compromisso`: `id`, `grupoId`, `grupoNome`, `localId`, `localNome`, `dia`, `horaInicio`, `duracaoMin`, `situacao`, `tipo`. `motivoCancelamento` é sempre null nessa projeção, sem texto livre no preparo.
- `padraoSituacao`: configuração do pacote para a primeira marcação.
- `pessoas`: exclusivamente `pessoaId`, `nome`, `nivel` e `temAlerta`. `nivel` é null ou `{ id, nome, cor }`. A redução acontece na SQL, antes da resposta HTTP. Nada de telefone, nascimento, contato, observação ou texto de saúde.
- `registros`: projeção técnica das marcações já aceitas, com `pessoaId`, `situacao` e `marcadoEm`, para reabrir uma chamada sem reenviar tudo ou sobrescrever faltas anteriores. Não leva nomes nem observações.

`fila` mantém seu contrato anterior: IDs, tipo, contexto, situação e carimbo das marcações, contadores de tentativa e eventual motivo de recusa. Nome do participante não entra no item. A sessão e o dicionário mínimos continuam em `meta`, segundo o contrato da FUN.10.

## Tem alerta

Conta como alerta a existência de pelo menos uma observação marcada `saude = true` para aquela pessoa no espaço ativo. Observações comuns não geram alerta. Não se tenta inferir gravidade pelo texto e não se copia seu conteúdo.

Dono e Rahz podem receber true. Equipe só recebe true quando é titular do grupo daquele compromisso e a observação é visível pela RLS. Ser titular de outro grupo da pessoa não concede o alerta no compromisso em que atua como auxiliar. Auxiliar recebe false. Em compromisso avulso sem grupo, equipe não ganha essa permissão.

A consulta de existência não lê conteúdo de saúde e não produz auditoria de leitura de texto, seguindo a distinção da PES.7. A tela mostra somente “Tem alerta, ver ficha”. O teste de isolamento exercita dono A, equipe A, dono B, membro dos dois com A e B ativos, titular e auxiliar da mesma turma. A leitura online da lista aplica a mesma regra.

## Ciclo de vida e aparelho compartilhado

Listas antigas são apagadas ao abrir o app, ao recuperar visibilidade e na verificação a cada 30 segundos enquanto ele está aberto. Toda leitura local também verifica a data. O dia atual é calculado com o fuso salvo do espaço, inclusive na virada entre UTC e São Paulo. App fechado não executa JavaScript: a limpeza ocorre na próxima abertura.

Limpar contexto (401), limpar espaço ativo ou salvar outro usuário/espaço apaga todas as listas baixadas, na mesma transação IndexedDB da troca de contexto. A resposta da API identifica usuário e espaço autorizados no servidor. O download compara esse escopo com o contexto capturado e a gravação confere novamente o contexto atual na transação IndexedDB. Resposta atrasada ou de outro escopo não repõe listas após a troca. Essas limpezas não apagam itens da fila. O logout explícito mantém a regra existente da FUN.10, que confirma pendências e apaga o banco local.

O service worker mantém somente o precache existente. Nenhuma resposta `/api/` vai ao Cache Storage, conferido pelo teste de navegador. O Hoje offline mostra somente os compromissos baixados. Sem as listas válidas, Hoje e chamada mostram “Abra o app com internet uma vez hoje para baixar as chamadas”. Erros HTTP de autorização e servidor não são tratados como sucesso offline.

## Gravação e recusas

Fechar a chamada continua usando exclusivamente a fila da FUN.10 e os mesmos UUIDs de idempotência. Sessenta pessoas são enviadas em lotes de 50 e 10. Falta de rede informa pendências, sem afirmar chamada feita. Reabrir offline sobrepõe as escolhas pendentes aos registros baixados, preservando faltas depois de fechar o app. As novas correções recebem carimbo posterior ao último registro local.

Ao reconectar com o app aberto, o envio forçado aguarda a trava do motor existente, em vez de perder o gatilho quando um envio automático já está rodando. O padrão das chamadas que não pedem espera continua pulando a trava ocupada. O provedor também guarda o evento online quando usuário/espaço estão temporariamente ausentes durante a revalidação e retoma o envio ao recuperar o contexto. Uma reprodução unitária falhou antes da correção e passou depois. O motor existente envia as pendências e atualiza o rodapé. Só o servidor aceita a gravação e altera a situação do compromisso. A janela PRE01 e as recusas existentes não são contornadas. Não há envio em segundo plano no iPhone nem outras telas de negócio offline.

## Matriz de evidências

| Critério | Prova |
| --- | --- |
| CA1: abrir cada compromisso do Hoje offline e marcar faltas | `e2e/preparo-dia.spec.ts`, equipe e dono, várias listas, reabertura da página pelo service worker |
| CA2: reenviar sem duplicar e mostrar Tudo enviado | Mesmo e2e, consulta real ao PGlite por IDs da fila e repetição explícita do mesmo lote |
| CA3: apenas campos mínimos por pessoa | Leitura nativa de IndexedDB no e2e e projeção HTTP no teste de isolamento |
| CA4: aviso sem lista válida | Teste unitário e e2e após expiração e abertura direta da chamada |
| CA5: apagar ontem e preservar fila | Teste unitário na meia-noite do espaço e e2e com `page.clock` |
| Privacidade e papéis | `tests/isolamento/preparo-dia.test.ts`, quatro usuários mais titular/auxiliar, 403 antes de consultar e no-store |
| Aparelho compartilhado e resposta atrasada | `src/web/preparo-dia.test.ts`, mudança de usuário/espaço e 401 |
| Atualização Dexie | E2E cria banco v1 real e confere item preservado na v2 |
| Pior caso | Fixture `tests/fixtures/preparo-dia.pior-caso.ts`, 60 pessoas, nome longo, 375 px e fonte 200% |

## Decisões para o Gustavo

O card PRE.3 não estava no board judo do Hermes. O pedido autoriza executar sem reserva e sem criar ou alterar cards. Implementação e checks no Mac, em worktree exclusiva. Revisão independente fica para outra sessão; merge é do Gustavo.

A lista inteira de 60 pessoas permanece visível para fazer a chamada, sem paginação que esconda participantes. Nomes quebram linhas e o alvo de toque existente é preservado. Na conferência visual com fonte em 200%, o selo espremia o nome longo. A linha agora permite que o selo passe para baixo, dando ao nome a largura disponível, com asserção e captura no e2e. O contador de registros pendentes permanece no rodapé da FUN.10.

O teste de campo com Rodolfo em modo avião e o portão G1 continuam pendentes. O G0 de CPU continua aberto para usuários reais; a consulta única não substitui medição na Cloudflare. Não há acesso a produção nem publicação em produção neste card.

## Retorno da revisão independente, rodada 1

Card Hermes `t_0daa4cd0`, criado durante a revisão independente do SHA `d76e550c5a20dd320f8cdcf78c596b32f26b5932`. O único obrigatório era retirar as consultas periódicas online, para permitir que a Neon durma. Os intervalos de 30 segundos agora se aplicam somente quando o caminho de leitura é local. A atualização online ocorre por montagem, foco e reconexão. A reconexão foi declarada explicitamente porque o TanStack Query desliga esse padrão quando `networkMode` é `always`.

A chamada sem conexão vai direto ao IndexedDB, sem tentar um GET a cada intervalo. A expiração no ProvedorFila permanece intacta. Os testes de componente do Hoje e da chamada avançam 65 segundos no relógio controlado e conferem que cada endpoint teve somente o pedido inicial. Ambos reproduziram três pedidos antes da correção. O e2e existente da virada do dia continua sendo a prova da limpeza offline com preservação da fila.

A sugestão de acessibilidade também foi aplicada: o nome acessível do botão anuncia “Tem alerta, ver ficha” quando o booleano é verdadeiro, sem acrescentar conteúdo de saúde. Há teste positivo e negativo do rótulo. A projeção transversal no servidor foi preservada; sua decisão fica com Gustavo. O novo commit exige outra revisão independente.
