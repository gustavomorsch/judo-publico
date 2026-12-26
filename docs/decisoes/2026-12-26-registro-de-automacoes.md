# AUT.5: Registro de automações

- Card: AUT.5, `t_fa33a714`.
- Reserva no Hermes pendente, sem acesso.
- Worktree: `/Users/gustavomorsch/Projects/judo-wt/aut5`.
- Branch: `codex/aut5-registro-automacoes`.
- Base: `origin/main`, `f4dffdc20d8329f7167e0e54a403e36d72956f35`.
- Estado: implementação local concluída, com a ressalva de validação abaixo. Aguardando revisão independente. Sem push, PR ou merge.

A base inclui AGD.9 e NIV.3. As rotas e os segmentos de AUT.5 e NIV.3 permanecem em `sanitizar-sentry.ts`, `autorizacao.ts`, `blocos.tsx` e `rotas.tsx`. Esta correção parte do SHA revisado `efa1b7eb1d13992c5938921a7565c084090e7297`, mantido no histórico, sem rebase ou amend.

## Critérios e desenho

1. Configurações > Automações > Registro apresenta receita, destinatário, data e resultado, com carregamento, erro com retentativa, vazio explicativo e sucesso. A receita de teste só aparece em desenvolvimento e teste. O vazio orienta conferir receitas disponíveis e ligadas nas automações e ajustar os filtros, sem presumir uma indisponibilidade permanente do pacote.
2. Filtros por receita e período, incluindo os dois dias informados no fuso do espaço. O padrão são os últimos 30 dias locais. Até 366 dias por consulta, 20 linhas por página por padrão, máximo de 50 na API e página entre 0 e 10.000. Ordenação por data decrescente e ID decrescente resolve os empates. A paginação usa deslocamento; alterações ou exclusões entre pedidos podem mudar a posição de uma linha.
3. `automacoes.resumoDoPeriodo(executarTransacao, contexto, periodo, opcoes)` é exposta no `index.ts`, seguindo a injeção de transação dos serviços existentes. O período tem `inicio` e `fim` como datas locais inclusivas. Retorna fuso, período, total de realizadas e contagens por tipo de receita, com chave técnica e nome do catálogo. A agregação ocorre no banco, sem nomes, destinatários, IDs de pessoas, mensagens ou conteúdo pessoal. Apenas `executada` conta como realizada. Agendada, aguardando aprovação, ignorada, cancelada, bloqueada e falha não contam. Preparar uma mensagem é uma ação realizada, mas não prova envio.
4. Só dono e rahz consultam. Rota classificada com papel mínimo dono, contexto validado pelo middleware e transação de usuário. A equipe recebe 403 na API e zero linhas pela RLS existente. O resumo também recusa a equipe. Os testes usam dono de A, equipe de A, dono de B e membro dos dois espaços, com A e B ativos.

A data do registro é `concluida_em`, ou `criado_em` quando a execução está pendente. Esta mesma data determina o período do resumo e o filtro do registro. Não se usa a data programada como prova de que uma ação aconteceu. A mudança de situação de uma execução pendente pode mudar o período em que ela aparece.

A implementação só lê. Sem migration, alteração de gatilhos ou permissões novas. Comunicação fornece uma porta pública em lote com ID da mensagem, ID da pessoa, canal e situação. Pessoas fornece os nomes em lote pela porta existente. Núcleo fornece metadados e fuso pelas portas existentes. Não há acesso de automações às tabelas dos outros blocos, consulta por linha, telefone ou corpo de mensagem na resposta. As telas importam o contrato compartilhado de `lib`, sem código de servidor no navegador. O cache do registro inclui o espaço e os filtros, e é removido pela limpeza existente na troca de espaço.

A rota `GET /api/automacoes/registro` usa `Cache-Control: no-store`, valida filtros estritos e não aceita espaço ou papel enviados pelo cliente. Erros técnicos devolvem mensagem genérica, com somente código técnico e ID do espaço no log.

## Resultados que os dados comprovam

- Situação executada sem detalhe disponível: Realizada.
- Mensagem preparada: Mensagem preparada.
- Mensagem enviada pelo fluxo assistido: Mensagem enviada, conforme confirmação do dono. Não representa confirmação do WhatsApp.
- Mensagem descartada: Mensagem descartada.
- Situações e motivos são traduzidos para português. Código desconhecido tem texto de reserva; nunca é mostrado cru na tela.
- A parte do critério 1 sobre resposta recebida espera COM.4 e ATD.1. Hoje não existe dado de resposta do WhatsApp a apresentar.

## LGPD, regra herdada do AUT.2

Excluir a execução cujo `gatilho_id` é a pessoa excluída é o comportamento correto herdado do AUT.2. O gatilho `pessoas_limpar_execucoes`, definido em `drizzle/0125_rls_receitas_e_execucoes.sql`, permanece inalterado. Isso não é limitação nem defeito.

Nas execuções que continuam armazenadas, a API mantém `destinatario` como nome ou nulo e acrescenta `situacaoDestinatario`, sem IDs de pessoa ou mensagem na resposta. Há três estados: `informado`, `nao_informado` e `dados_removidos`.

- Sem referência registrada: Destinatário não informado. Isso inclui agendada, aguardando aprovação e ignorada por condição falsa, mesmo quando o gatilho aponta para uma pessoa ainda cadastrada.
- Referência registrada que não é encontrada, execução executada com resultado vazio ou motivo `DADOS_REMOVIDOS`: Dados removidos.
- Referência encontrada pela porta pública do bloco: nome do destinatário.

A linha mantém receita, data e resultado em todos esses casos. Não se deduz destinatário a partir de `gatilho_id`. Referências de outro espaço também não revelam nomes. O gatilho de LGPD do AUT.2 permanece inalterado.

O resumo conta apenas o que está armazenado. Uma exclusão pode reduzir as contagens de um período passado. O teste de integração usa `apagarTitular`, o fluxo real de dados do titular, e confere a remoção do alvo do registro e da contagem, a preservação sem nome de outra origem e de uma referência de mensagem apagada, e a leitura da API após a exclusão.

## Demonstração e escopo

O seed acrescenta oito execuções variadas na receita de teste, com IDs próprios e datas relativas ao relógio injetado `ctx.agora`, no dia anterior. Assim os novos exemplos ficam na janela padrão de 30 dias também em instalações posteriores a janeiro de 2027. Inclui mensagem preparada, ignorada, cancelada, falha, aprovação pendente, agendada, bloqueada com motivo desconhecido e resultado vazio. Nenhuma receita real é ligada ou simulada pelo seed. Os exemplos anteriores, de 20/11/2026, permanecem como histórico.

Exportação, reprocessamento de falhas (AUT.6), aprovação (AUT.4) e recebimento de respostas estão fora deste card. Sem dependências novas. CPU no Worker e concorrência na Neon não foram medidas localmente. Revisão independente será feita em outra sessão, sobre o SHA entregue.

## Limites de integração a decidir antes do GES.6

- `resumoDoPeriodo` funciona com o contexto de uma sessão de dono ou rahz. Não funciona como `app_sistema`: a rotina do GES.6 não pode usá-lo nesse contexto na forma atual. A integração exige uma definição própria, sem atribuir artificialmente identidade de dono a uma tarefa do sistema. Esse comportamento não foi alterado nesta correção.
- Uma execução `executada` cuja mensagem foi descartada continua contando como realizada. A métrica contabiliza a ação executada, inclusive preparação de mensagem, sem filtrar a situação atual da mensagem. Essa definição precisa ser decidida antes do GES.6; a contagem permanece inalterada nesta correção.
- O registro só reconhece `mensagemId`, `destinatarioId` e `pessoaId` no resultado para resolver o destinatário. Outras chaves não são interpretadas como referências de destinatário. Essa lista permanece inalterada.

## Reprodução e correção da revisão

Antes de alterar a implementação, a rodada dirigida de serviço e tela, com regressões novas e testes existentes, produziu 7 falhas e 16 aprovações. A reprodução com o motor real produziu agendada, aguardando aprovação e ignorada por condição falsa, mantendo a pessoa cadastrada e sem executar a ação. O serviço não distinguia a ausência de referência da remoção. A tela não apresentava Destinatário não informado.

O E2E dirigido também falhou antes da correção, na linha Agendada, por não encontrar Destinatário não informado. A asserção ampla com `.first()` foi substituída pela conferência de cada linha identificada pelo resultado, incluindo a execução realizada com resultado vazio que deve mostrar Dados removidos.

Os mesmos testes reproduziram o filtro com ano 0000 retornando 500 e os exemplos do seed fora da janela padrão com relógios de janeiro de 2027 e fevereiro de 2028. A validação agora recusa o ano 0000 com 400, tanto no registro quanto no resumo, antes de montar o período no banco.

Também foram acrescentadas provas de que a data e o filtro da execução pendente usam `criado_em`, com `executar_em` fora do período, e de que a chave de cache contém o espaço, sem dados armazenados na chave de outro espaço. Esses dois comportamentos já estavam corretos e passaram antes da mudança de implementação.

## Verificação final da correção

Todos os comandos abaixo foram executados dentro da worktree, com `mise exec --`, mantendo os tempos limite existentes. O limite de workers controla somente o paralelismo. As suítes pesadas foram executadas em sequência.

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck` | Passou |
| `pnpm lint` | Passou |
| `pnpm checar:termos` | Passou |
| `pnpm checar:tabelas` | Passou, 56 tabelas |
| `pnpm db:gerar` | Passou, nenhuma alteração de schema ou migration gerada |
| `pnpm test --maxWorkers=2` | Concluiu com 228 arquivos e 1.538 testes aprovados, além de uma falha conhecida em Pessoas |
| `pnpm test:isolamento --maxWorkers=1` | Passou, 29 arquivos e 125 testes |
| `pnpm build` | Passou, telas e Worker |
| `pnpm tamanho` | Passou, 211,42 KB gzip para teto de 250 KB |
| `pnpm test:e2e --workers=2` | Passou, 111 testes, incluindo os dois casos de destinatário em AUT.5 em 320 e 375 px |

Na conferência dirigida após a correção, passaram os 23 testes de serviço e tela e o E2E de AUT.5. O E2E verifica individualmente agendada, aguardando aprovação e ignorada com Destinatário não informado, e a execução realizada com resultado vazio com Dados removidos. Não usa uma ocorrência qualquer da lista como prova.

`tests/isolamento/papeis.test.ts` e `tests/isolamento/pedidos-titular.test.ts` passaram na suíte completa e no isolamento separado, sem alterar seus tempos limite ou asserções.

### Ressalva do teste completo

O teste `src/blocos/pessoas/pessoas.test.ts:384`, atualizado_em por gatilho, comparou dois carimbos iguais a `1798312139032` e falhou no `toBeGreaterThan`. É a intermitência de mesmo milissegundo já registrada no AGENTS.md. O arquivo de Pessoas não foi alterado. A suíte completa permanece registrada com uma falha, sem omissão nem flexibilização de asserções.

### Segurança e entrega local

A varredura da skill de segurança analisou os 8 arquivos da correção em relação ao SHA revisado, sem candidatos. O checklist confirmou que a API acrescenta apenas a classificação do destinatário, sem retornar IDs de pessoa ou mensagem, sem deduzir pelo gatilho e sem mudar permissões. Permanecem a transação de usuário, a RLS existente, o SQL parametrizado e as leituras em lote pelas portas públicas. A exclusão real do titular usa a limpeza de cache de espaço já existente, que inclui a chave do registro.

As varreduras posteriores ao novo commit usam os comandos abaixo. Seus resultados e o SHA completo são registrados no repasse, para vincular a evidência ao commit que foi efetivamente conferido.

- `gitleaks git --exit-code 1 --redact --log-opts="origin/main..HEAD" .`
- `uvx --from semgrep==1.185.0 semgrep scan --config p/default --error --metrics=off`

A entrega é um commit novo sobre o SHA revisado, com autor e committer noreply. Sem amend ou rebase nesta correção. A revisão independente permanece para outra sessão. Não houve push, PR, merge, migration, permissão nova ou acesso a produção.
