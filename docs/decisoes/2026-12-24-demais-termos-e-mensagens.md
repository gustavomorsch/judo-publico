# Decisão: Demais termos e aceite de mensagens (DOC.4)

- **Data:** 2026-12-24
- **Card:** DOC.4 (`t_9fad5f23`), bloco `documentos`
- **Status:** Implementado para revisão independente local
- **Base atual:** `origin/main`, `7929cf103998547f33332d75ff3e36e4aeb8a2ed`
- **Base original:** `f0d63084ac79f83453b0a656fd9d400028eb4e5a`
- **Superfície sensível:** registro de aceite, rota pública existente, função SQL restrita e migration.

## 1. O que entra

O pacote passa a trazer consentimento de dados, mensagens, uso de imagem e viagem. Somente o consentimento é obrigatório por padrão. A criação do espaço e o seed usam a mesma configuração. Todos os textos novos são provisórios e entram na pendência F-8 de revisão jurídica antes da produção.

O dono cria um termo de tipo `outro`, com título, texto e escolha de obrigatoriedade. A criação publica a versão 1 na mesma transação, com evento que contém somente IDs e número da versão. A publicação das versões seguintes usa o fluxo existente. Equipe pode ler, mas recebe 403 ao criar ou publicar.

A lista de pendências mantém os termos obrigatórios como filtro inicial. Selecionar um termo inclui também os opcionais. Uso de imagem conta pessoas com vínculo ativo hoje, no fuso do espaço. Mensagens conta famílias pelo contato principal, sem duplicar irmãos; o aceite pessoal do contato é conferido mesmo que sua referência técnica seja outro filho. O filtro não altera a situação de consentimento, o cartão Hoje nem o checklist de implantação. A lista mantém o limite de 500 pessoas do DOC.3.

## 2. Decisões para o Gustavo

1. **Aceite pessoal sem alterar a FK:** o tipo `mensagens` e o texto da versão definem que a autorização é do próprio `aceito_por`, para seu contato. A tela mostra uma única seção "Para você", com a ação "Li e aceito ... para mim". `em_nome_de` continua obrigatório e continua sujeito à FK composta de relação; neste tipo ele é somente uma referência técnica da relação que deu acesso ao link. Escolhemos a criança de menor ID do responsável, independentemente da criança enviada no pedido. Repetições via irmãos convergem para o mesmo registro. Nenhuma relação fictícia consigo mesmo é criada, e nenhum aceite é copiado aos demais responsáveis. Esta interpretação deve fazer parte da revisão jurídica F-8. Responsável sem relação cadastrada continua sem poder aceitar por esse fluxo.
2. **Termos próprios obrigatórios por padrão:** a opção "Obrigatório para todas as famílias" começa marcada e fica explícita antes da publicação. Assim, o regulamento criado no CA3 aparece para todas as famílias de pessoas com vínculo ativo, conforme o público existente do DOC.3. Desmarcar cria um termo opcional, consultável pelo filtro sem bloquear consentimento.
3. **Viagem até COM.12:** a marca `exige_confirmacao` é persistida e exibida, mas não constitui uma confirmação. Até COM.12, o serviço não devolve termos com essa marca no link público. A tela também os ignora caso receba conteúdo antigo. Assim, aceitar todos os termos oferecidos permite concluir e reabrir sem pendências. A marca continua visível em Configurações > Termos e no filtro, que não oferece envio. O texto de viagem não contém o recado interno de revisão provisória; a pendência F-8 continua no código e nesta decisão. Serviço e gatilho de banco recusam a gravação, inclusive inserção direta do papel público ou do dono das tabelas. COM.12 precisará substituir essa recusa por verificação real do código na mesma transação. Nenhum campo enviado pelo navegador habilita a gravação hoje.
4. **Migration necessária:** a previsão de nenhuma migration no planejamento não comportava a marca persistida nem a execução da tarefa como `app_sistema`. A `0123_demais_termos` acrescenta a coluna com padrão falso, o bloqueio de confirmação e uma função de preenchimento. As migrations anteriores ficam intactas.
5. **Privilégio mínimo do sistema:** em vez de SELECT/INSERT diretos nas tabelas de documentos, somente `app_sistema` ganha EXECUTE em `privado.acrescentar_termo_pacote`. A função exige espaço ativo, limita os tipos a mensagens, imagem e viagem, fixa obrigatoriedade falsa e confirmação de viagem verdadeira, e só insere termo ausente com versão 1. Tem `SECURITY DEFINER`, nomes qualificados e `search_path` vazio. Não lê dados de família, não atualiza nada e não concede acesso ao papel público.
6. **Espaços existentes:** rotina horária do bloco documentos enfileira uma única tarefa por espaço, com chave fixa `documentos.completar_termos_doc4`. A tela de automações usa o nome "Acrescentar termos iniciais", sem expor o identificador técnico. O executor carrega o pacote do espaço, acrescenta somente tipos ausentes e preserva títulos, versões, textos e escolhas já feitas pelo dono. A primeira execução ocorre na próxima janela horária do agendador (7h a 22h locais), sem acrescentar tarefa à rodada diária. Os testes centrais do agendador e da rota de disparo manual passam a contar as duas tarefas únicas de documentos na primeira rodada horária dos dois espaços de demonstração. Espaço com o bloco desligado recebe a tarefa quando o bloco passar a estar ligado. Repetição e concorrência usam a unicidade já existente dos termos. O seed traz os quatro termos nos dois espaços, sem aceite pessoal prévio inventado.

## 3. Contrato para COM.6 e COM.12

`documentos.temAceite(executar, contexto, pessoaId, tipo, emNomeDe?)` segue o padrão de serviço do projeto. `pessoaId` é quem aceitou. A consulta usa o espaço ativo, o tipo e a versão vigente. Para mensagens, a referência da criança não restringe a autorização pessoal. Para os demais tipos, exige também `emNomeDe` (ou a própria pessoa quando omitido). Outro responsável, outro espaço e versão anterior não satisfazem a consulta. A função pode usar a transação do chamador por um executor que reutilize essa transação. Os privilégios para um eventual envio como sistema deverão ser definidos no COM.6; este card não abre leitura de aceites para `app_sistema`.

COM.12 recebe a marca `exigeConfirmacao` nas respostas de configuração dos termos. Os termos marcados ficam fora da resposta pública do link até existir confirmação real. Não existe código de confirmação, envio pago nem caminho de aceite confirmado neste card.

## 4. Provas por critério

| Critério | Prova |
| --- | --- |
| CA1, espaço novo com quatro termos | `documentos.test.ts`, criação real pelo gancho do pacote, quatro tipos, obrigatoriedade e confirmação |
| CA2, Carla aceita mensagens para si | `demais-termos.test.ts`, rota pública real, idempotência entre irmãos, consulta vigente, outro responsável da mesma criança e outro espaço |
| CA3, regulamento pendente para as famílias | `demais-termos.test.ts`, rota de criação, versão 1, quatro pessoas ativas em duas famílias, 403 para equipe; `demais-termos.test.tsx`, formulário e erro preservando dados |
| CA4, filtro e contagem | `demais-termos.test.ts`, filtro de imagem e de mensagens; `termos-pendentes.test.tsx`, 12 pendentes, singular, zero e troca do filtro; `e2e/termos.spec.ts`, criação e filtro com banco real |
| Confirmação, FK e isolamento | `documentos-demais-termos.test.ts` e suíte genérica com os quatro usuários e `app_publico`; `demais-termos.test.ts`, viagem recusada pelo banco |
| Tarefa e preservação | `demais-termos.test.ts`, executor como sistema, repetição, versão ajustada preservada e rodada real do agendador |

Os testes DOC.1/DOC.2 passam a considerar os quatro termos onde listam o catálogo; as provas específicas do consentimento continuam exigindo o mesmo aceite obrigatório. O e2e do DOC.2 aceita todos os termos oferecidos, confere a conclusão e reabre o mesmo link sem pendências. Viagem permanece fora do link.

## 5. Concorrência e revisão

A migration original 0121 foi regenerada como `0123_demais_termos` sobre a main com RET.2, usando `mise exec -- pnpm db:gerar --name demais_termos`. O SQL gerado contém somente a coluna `termos.exige_confirmacao`. Os trechos de confirmação e preenchimento foram reaplicados sem alteração. As migrations 0121 e 0122 do RET.2, seus snapshots e todas as entradas anteriores do journal permanecem intactos. A entrada 0123 foi acrescentada ao fim. Os arquivos compartilhados receberam somente linhas adicionais em relação à nova base.

Nenhuma dependência nova. Nenhuma alteração de agenda, equipe, retenção, AGENTS.md, fabrica.toml ou workflows. Nenhum push, PR, merge ou alteração do board. O parecer deverá ser emitido em outra sessão, sobre o SHA local exato.

## 6. Conferência das ferramentas da fábrica

A varredura com o diff completo não encontrou candidatos de segurança. Backend, frontend, testes e guardas não apontaram pendência obrigatória. Os alertas conferidos foram: validação no serviço em vez do arquivo de rotas, classificação de autorização já exercitada pela suíte genérica e pela rota nova, tokens sintéticos ou gerados dentro dos testes, e tamanho do diff dominado pelo snapshot gerado do Drizzle. O alerta inicial de rótulo do checkbox foi corrigido com ID explícito; o controle também fica dentro de um label.

O scanner de limites mistura campos homônimos de outros blocos e não reconhece todos os CHECKs existentes. Neste fluxo, as fontes efetivas continuam sendo título de 1 a 200 caracteres e texto de 1 a 20.000, no Zod, nos controles e nos CHECKs de `0058_documentos_termos_e_aceites.sql`. A fixture inclui título com 200 caracteres e texto longo com URL sem espaços. O navegador confere largura de 320, 375, 768 e 1280 px e fonte a 200%.

A validação local usa dois workers e prazo de 90 segundos por teste e hook de banco por causa da concorrência no Mac. A conferência com `pgrep -fl vitest` ocorre antes de cada suíte completa; outras ferramentas também podem iniciar testes depois. Os flags globais de prazo não substituíram os limites de cada projeto nesta versão do Vitest. Por isso, uma configuração temporária em `/tmp/doc4-vitest-local.config.mts` importa a configuração versionada e sobrescreve somente `maxWorkers`, `testTimeout` e `hookTimeout` nos projetos originais. Includes, excludes, ambientes, plugins, preparação, casos e asserções são preservados. `vitest.config.ts` e os limites do Worker não mudam. Os comandos exatos e seus resultados ficam registrados no repasse.

## 7. Verificação local anterior ao parecer de revisão

Todos os comandos de projeto abaixo foram executados com `mise exec --`.

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado |
| `pnpm checar:termos` | Aprovado |
| `pnpm test --config /tmp/doc4-vitest-local.config.mts` | 195 arquivos e 1.159 testes aprovados, sem falhas ou pulos |
| `pnpm checar:tabelas` | 44 tabelas verificadas |
| `pnpm test:isolamento --config /tmp/doc4-vitest-local.config.mts` | 24 arquivos e 110 testes aprovados |
| `pnpm build` | Aprovado, sem configuração adicional de ambiente |
| `pnpm tamanho` | 207,69 KB gzip, teto de 250 KB |
| `pnpm test:e2e --workers=2` | 101 testes aprovados após o build |

A comparação de coleta entre a configuração versionada e a temporária produziu listas idênticas: 1.084 entradas de coleta em 195 arquivos. A execução completa aprovou os 1.159 casos. A configuração temporária somente amplia os prazos de cada projeto e limita a dois workers. A execução com os prazos padrão apresentou estouros de 10/15 segundos quando outras ferramentas iniciaram suítes após a conferência inicial de concorrência. Esse é o limite da evidência local, sem mudança da configuração do CI. O wrapper de uma revisão deve importar a configuração da própria worktree; o arquivo temporário usado aqui aponta para a worktree de implementação.

Backend, frontend, testes e guardas: nenhuma pendência obrigatória. Segurança: nenhum candidato na varredura do diff. Os alertas de convenção remanescentes foram conferidos conforme a seção 6. A revisão independente e o CI continuam pendentes. Não houve push, PR, merge ou alteração do board.

## 8. Arquivos do repasse

Caminhos relativos à worktree `/Users/gustavomorsch/Projects/judo-wt/doc4`, branch `codex/doc4-demais-termos`:

```text
docs/decisoes/2026-12-24-demais-termos-e-mensagens.md
drizzle/0123_demais_termos.sql
drizzle/meta/0123_snapshot.json
drizzle/meta/_journal.json
e2e/aceite-link.spec.ts
e2e/termos-pendentes.spec.ts
e2e/termos.spec.ts
scripts/seed/documentos.ts
src/blocos/documentos/aceite-link.test.ts
src/blocos/documentos/aceite-link.ts
src/blocos/documentos/config.ts
src/blocos/documentos/demais-termos.test.ts
src/blocos/documentos/documentos.test.ts
src/blocos/documentos/esquema.ts
src/blocos/documentos/index.ts
src/blocos/documentos/rotas.ts
src/blocos/documentos/rotinas.ts
src/blocos/documentos/servico.ts
src/blocos/documentos/validacao.ts
src/lib/automacoes.ts
src/lib/documentos.ts
src/pacotes/artes-marciais/index.ts
src/pacotes/artes-marciais/termos.ts
src/rotinas/index.ts
src/servidor/agendador.test.ts
src/servidor/app.test.ts
src/servidor/autorizacao.ts
src/web/aceite-link.tsx
src/web/demais-termos.test.tsx
src/web/ficha-termos.tsx
src/web/termos-pendentes.test.tsx
src/web/termos-pendentes.tsx
src/web/termos.tsx
tests/banco/esquema.test.ts
tests/fixtures/documentos.pior-caso.ts
tests/isolamento/documentos-demais-termos.test.ts
```

## 9. Retrabalho do parecer sobre 55677d40

Os dois achados obrigatórios foram reproduzidos em três testes de serviço que falharam antes da correção. O histórico e a branch foram preservados para um novo commit local, que exige novo parecer independente.

### Decisões para o Gustavo

- O link só oferece termos que podem ser aceitos sem confirmação adicional. O serviço e o gatilho continuam recusando viagem. A exclusão não altera a obrigatoriedade do termo nem inventa aceite.
- O envio recebe o `termoId` selecionado, validado dentro do espaço ativo, e inclui somente os irmãos com pendência desse termo. Termo externo recebe 404; termo que exige confirmação recebe 409 antes da geração do link. Família sem pendência do filtro também recebe 409.
- Termo opcional usa texto neutro, com a escolha explícita da família. O modelo personalizado de consentimento fica restrito aos envios obrigatórios. Sem filtro, o serviço verifica se ainda existe obrigação entre as crianças citadas antes de escolher o texto. O conteúdo público continua oferecendo todos os termos disponíveis à família, como já fazia o DOC.2.
- As sugestões opcionais a a f do parecer ficam para outra rodada: ambiguidade de `outro`, contagem acima de 500, fuso da data pública, confirmação de publicação, ordem de apresentação e leitura direta do snapshot. Nenhuma delas foi tratada como aprovada por este retrabalho.
- Na primeira entrega, `origin/main` ainda estava em `f0d63084ac79f83453b0a656fd9d400028eb4e5a`. RET.2 entrou depois e ocupou 0121 e 0122; a atualização de base e a regeneração estão registradas na seção 10.

### Provas acrescentadas

`demais-termos.test.ts` prova que Carla aceita tudo e recebe consulta sem pendências; mensagem opcional cita Ana e Bento mesmo depois do consentimento e ignora o modelo personalizado; a mensagem obrigatória e o modelo de consentimento continuam funcionando; depois do aceite de imagem de Ana, somente Bento é citado; termo de outro espaço, ID inválido e viagem não geram link. O teste anterior mantém a recusa da gravação de viagem pelo serviço e pelo gatilho.

Os testes de componente verificam o envio do filtro, ausência de ação para viagem e conclusão mesmo com resposta antiga contendo termo marcado. Os e2e verificam conclusão e reabertura do DOC.2, marca preservada nas configurações, ausência de viagem no link e mensagem opcional para os dois irmãos pelo filtro, sem linguagem de matrícula.

### Verificação da primeira rodada, SHA 873e962

Todos os comandos de projeto desta rodada foram executados com `mise exec --`.

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado |
| `pnpm checar:termos` | Aprovado |
| `pnpm exec vitest run src/blocos/documentos/demais-termos.test.ts src/blocos/documentos/aceite-link.test.ts src/web/demais-termos.test.tsx src/web/termos-pendentes.test.tsx --maxWorkers=1` | 4 arquivos e 20 testes aprovados |
| `pnpm test --config /tmp/doc4-vitest-local.config.mts` | 195 arquivos e 1.163 testes aprovados, sem falhas ou pulos |
| `pnpm checar:tabelas` | 44 tabelas verificadas |
| `pnpm test:isolamento --config /tmp/doc4-vitest-local.config.mts` | 24 arquivos e 110 testes aprovados |
| `pnpm build` | Aprovado, sem configuração adicional de ambiente |
| `pnpm tamanho` | 207,65 KB gzip, teto de 250 KB |
| `pnpm test:e2e e2e/aceite-link.spec.ts e2e/termos.spec.ts e2e/termos-pendentes.spec.ts --workers=2 --config /tmp/doc4-playwright-local.config.mts` | 5 testes aprovados após o build |

A configuração temporária do Vitest mantém a ressalva da seção 6: dois workers e prazos de 90 segundos por teste e hook, preservando os projetos e casos originais. `pgrep -fl vitest` foi conferido antes das duas suítes completas, e o isolamento aguardou o fim da execução anterior. A primeira tentativa de Playwright não iniciou os testes porque outra ferramenta ocupava a porta 8787. O wrapper temporário do Playwright importa a configuração versionada, preserva projeto, navegador, viewport, asserções e ausência de retries, e usa a porta exclusiva 18784. `testDir` e `webServer.cwd` apontam para esta worktree para compensar a localização do wrapper em `/tmp`. A configuração do CI permanece intacta. Os wrappers de uma revisão precisam apontar para a worktree do revisor.

Backend, frontend e guardas não apontaram pendência obrigatória. A varredura de segurança não encontrou candidatos. O alerta de teste correspondente para `ficha-termos.tsx` foi conferido: a única mudança é o parâmetro tipado `termoId` do helper compartilhado, exercitado por `termos-pendentes.test.tsx` e pelo e2e do filtro.

Na primeira rodada não foi necessária alteração de migration. A atualização posterior está na seção 10. A remoção do recado interno afeta o texto inicial do pacote; versões já publicadas não são reescritas. Revisão independente e CI continuam pendentes. Nenhum push, PR, merge ou alteração do board.

### Arquivos alterados nesta rodada

Caminhos relativos à worktree indicada na seção 8:

```text
docs/decisoes/2026-12-24-demais-termos-e-mensagens.md
e2e/aceite-link.spec.ts
e2e/termos-pendentes.spec.ts
e2e/termos.spec.ts
src/blocos/documentos/aceite-link.ts
src/blocos/documentos/demais-termos.test.ts
src/blocos/documentos/servico.ts
src/blocos/documentos/validacao.ts
src/lib/documentos.ts
src/pacotes/artes-marciais/termos.ts
src/web/aceite-link.tsx
src/web/demais-termos.test.tsx
src/web/ficha-termos.tsx
src/web/termos-pendentes.test.tsx
src/web/termos-pendentes.tsx
```

## 10. Atualização sobre a main com RET.2

A nova conferência da base encontrou `origin/main` em `7929cf103998547f33332d75ff3e36e4aeb8a2ed`, com AGD.7 e RET.2. A branch local foi atualizada por rebase e a migration do DOC.4 foi regenerada como 0123, conforme a condição do pedido. O histórico anterior, incluindo os SHAs 55677d40 e 873e962, permanece acessível pela referência local `codex/doc4-antes-ret2-873e962`. Nada foi publicado.

### Decisões para o Gustavo

- As duas correções obrigatórias da seção 9 permanecem iguais. A atualização trata somente da base, da migration e da composição dos registros compartilhados de automações e rotinas.
- A função de preenchimento e o gatilho de confirmação mantêm exatamente o SQL revisado anteriormente. A nova migration e o snapshot incluem o schema integrado, sem duplicar ou modificar as migrations do RET.2.
- Agenda, equipe e retenção permanecem byte a byte iguais à nova main. Os registros compartilhados mantêm os itens do RET.2 e acrescentam os do DOC.4, sem reordenação.
- O teste de schema mantém a leitura do snapshot 0122 da main e acrescenta o snapshot 0123 antes de exigir diferença vazia. A leitura direta sugerida no item f continua fora desta rodada.
- O próximo parecer deve usar o novo SHA completo informado no repasse. Os resultados das seções 7 e 9 são históricos; os checks foram executados novamente sobre esta base.

### Verificação após integrar RET.2

Todos os comandos de projeto desta rodada usam `mise exec --`.

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm db:gerar --name demais_termos` | Gerou a 0123 com somente a coluna de confirmação; SQL complementar reaplicado sem alteração |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado |
| `pnpm checar:termos` | Aprovado |
| `pnpm checar:tabelas` | 46 tabelas verificadas |
| `pnpm exec vitest run tests/banco/esquema.test.ts src/blocos/documentos/demais-termos.test.ts src/servidor/agendador.test.ts src/servidor/app.test.ts --config /tmp/doc4-vitest-local.config.mts` | 4 arquivos e 38 testes aprovados |
| `pnpm build` | Aprovado, sem configuração adicional de ambiente |
| `pnpm tamanho` | 207,86 KB gzip, teto de 250 KB |

A conferência por conteúdo comprovou que 28 arquivos do DOC.4, incluindo todas as correções obrigatórias e seus testes, são idênticos aos da primeira entrega 873e962. Nos demais, as diferenças são a decisão, a regeneração da migration, a composição dos registros compartilhados e a atualização da referência de snapshot no teste de schema.

A conferência adicional provou que os trechos SQL de confirmação e preenchimento são idênticos aos da migration original; as entradas anteriores do journal foram preservadas; o `prevId` do snapshot 0123 corresponde ao `id` do 0122; migrations e snapshots do RET.2 permanecem iguais aos da nova main. As verificações da fábrica não apontaram obrigatórios ou candidatos de segurança. Os alertas conferidos continuam sendo validação delegada ao serviço, classificação de rota coberta pelos testes existentes, helper exercitado pela tela de pendências, tokens sintéticos de teste e tamanho do diff dominado pelo snapshot gerado.

A primeira execução completa terminou com 1.212 testes aprovados e uma falha no caso de `atualizado_em` de `src/blocos/pessoas/pessoas.test.ts:384`. Os dois horários convertidos em milissegundos eram iguais (`1798211412943`), que é a instabilidade já documentada no AGENTS.md. O arquivo foi executado isoladamente, com os mesmos limites, e os 17 testes passaram. O bloco pessoas e suas asserções não foram alterados. Após esse diagnóstico, a suíte completa foi repetida uma vez, sem habilitar retries nem excluir testes.

| Comando complementar | Resultado |
| --- | --- |
| `pnpm exec vitest run src/blocos/pessoas/pessoas.test.ts --config /tmp/doc4-vitest-local.config.mts` | 17 testes aprovados no arquivo isolado |
| `pnpm test --config /tmp/doc4-vitest-local.config.mts` | Segunda execução: 199 arquivos e 1.213 testes aprovados, sem falhas ou pulos |
| `pnpm test:isolamento --config /tmp/doc4-vitest-local.config.mts` | 25 arquivos e 115 testes aprovados, incluindo os quatro usuários e `app_publico` |
| `pnpm test:e2e e2e/aceite-link.spec.ts e2e/termos.spec.ts e2e/termos-pendentes.spec.ts --workers=2 --config /tmp/doc4-playwright-local.config.mts` | 5 testes aprovados após o build |

Os mesmos wrappers temporários descritos nas seções 6 e 9 foram reutilizados. As configurações versionadas, asserções e ausência de retries permanecem intactas. `pgrep -fl vitest` foi conferido antes de cada suíte completa, e as execuções aguardaram a liberação de outros processos. Nenhum teste foi removido ou pulado na execução completa aprovada. A ressalva local continua sendo o uso de dois workers e prazos ampliados do Vitest; Playwright usa a porta exclusiva 18784.

A referência remota foi conferida novamente ao concluir os e2e e continua em `7929cf103998547f33332d75ff3e36e4aeb8a2ed`. A lista completa de arquivos do card, relativa à nova base, está na seção 8. Neste fechamento, a nota registra a atualização da base e os resultados sobre a migration 0123; as correções obrigatórias permanecem na branch. As sugestões opcionais continuam adiadas conforme a seção 9. Nenhum push, PR, merge na main ou alteração do board. A revisão independente deve usar o novo SHA completo do repasse.
