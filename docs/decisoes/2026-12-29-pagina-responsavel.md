# Página do responsável (COM.10)

Data: 29/12/2026. Card: `t_0941d621`. Base final: `efb192d45e3d90ff97117fc2b166a8d9c9a856ac` (ATD.4). Base inicial: `fadb33cdf9939f357c8bec83c1536f71147e7386`. Branch: `codex/com10-pagina-responsavel`. Implementação local, aguardando revisão independente antes de qualquer push ou PR.

## Regras

A finalidade `pagina_responsavel` exige `expira_em IS NULL`. As outras exigem data futura na criação, com os tetos anteriores: 30 dias para aceite, pesquisa de saída e avaliação, 90 dias para as demais. O CHECK declara os dois lados, pois uma comparação com NULL não reprova um CHECK. A resolução confere a revogação em cada pedido. Links revogados e inexistentes devolvem o mesmo 404.

A página consulta as relações atuais do titular e só inclui dependentes com matrícula válida no dia local, com início inclusivo e fim exclusivo. Pausa financeira não encerra matrícula e não oculta a criança. Em “Turmas”, a grade mostra horários habituais por dia da semana, sem datas, dos grupos e matrículas ativos no dia local. A API usa `diaSemana` (segunda = 1, domingo = 7) nesses horários. Datas e horários de ocorrências aparecem somente nos próximos 7 dias, vindos de compromissos, para respeitar cancelamento, remarcação, feriado e recesso. O período de referência da semana continua calculado de segunda a domingo no fuso do espaço. Os próximos 7 dias incluem hoje e terminam em hoje + 6, mesmo na virada do mês ou do ano.

A resposta contém apenas primeiro nome e identificador de cada dependente, grupos, grade semanal, locais, compromissos, nível atual, meses no nível e frequência mensal. Cancelamentos usam motivos enumerados, com frases próprias, sem texto livre, e devolvem horário vazio. Não inclui observação, saúde, contato pessoal, nascimento, informação financeira, sobrenome, colegas ou ocupação do grupo. O recorte do primeiro nome normaliza separadores Unicode e controles no banco. Um teste reproduziu o vazamento por tabulação antes da correção e agora lê a função diretamente como `app_publico`. O único contato é o WhatsApp da marca da escola, usado pelo botão “Falar com a escola”. Sem contato válido, o botão some.

Presença, níveis e agenda desligados retiram suas seções da resposta. Comunicação pertence ao `nucleo`, obrigatório na configuração atual, como as rotas do COM.7. Por isso “Mensagens” acompanha esse bloco. Não foi criado um novo identificador de bloco.

A frequência reproduz a conta do PRE.7: compromissos realizados no mês local, matrícula válida na data, marcações pela visão `presenca_atual`, sem contar experimentais e visitantes. Compromisso sem grupo exige marcação regular da própria criança. Faltas justificadas entram no denominador. Sem compromisso elegível, o percentual é NULL e a tela informa a ausência de aulas realizadas. A seleção do nível acompanha o NIV.2: última progressão por data, criação e ID, excluindo correções e registros corrigidos. O tempo usa `age` no fuso do espaço, em meses completos, limitado a zero.

## Banco e segurança

Após atualizar a base para o ATD.4, as migrations anteriores do COM.10 foram descartadas e geradas novamente pelo Drizzle, com novos timestamps e snapshots a partir da 0166 da main. As migrations provisórias são `0167_pagina_responsavel_com10.sql`, gerada pelo Drizzle a partir dos esquemas, e `0168_publico_pagina_responsavel_com10.sql`, gerada como migration customizada para funções e políticas. O snapshot conferido em `tests/banco/esquema.test.ts` passa a ser o `0168`. Não há tabelas nem blocos novos, portanto as listas fixas de tabelas permanecem iguais. Foram completadas as listas exatas de grupos de demonstração nos testes de papéis e frequência, e as contagens de grupos e ocupação, mantendo todas as asserções de acesso e isolamento.

Dois novos grants de EXECUTE, ambos exclusivos de `app_publico`, constam da lista explícita em `tests/isolamento/papeis-publico.test.ts`:

| Função | Motivo e limite |
| --- | --- |
| `privado.pagina_responsavel(timestamptz)` | Entrega os campos permitidos em uma única consulta em lote. Só recebe o relógio do servidor. Escola, titular e finalidade vêm de `app.espaco_id`, `app.link_pessoa_id` e `app.link_finalidade`. |
| `privado.preferencia_pagina_responsavel(text, boolean)` | Altera um dos cinco tipos para o titular do link. Não aceita ID de pessoa, espaço, canal nem data. |

As duas são SECURITY DEFINER com `search_path` vazio e exigem `pagina_responsavel`. Não há grant em pessoas, relações, matrículas, agenda, presença, níveis, preferências ou eventos. A gravação direta pelo serviço COM.7 exigiria permissões amplas em preferências e eventos, por isso foi usada a função estreita.

A preferência usa a mesma trava transacional do COM.6 e COM.7, `hashtextextended('mensagens:' || espaco || ':' || pessoa, 0)`. Data e canal `link` vêm do banco. Valor igual ao atual não muda data, canal ou evento. Ausência de linha equivale a receber. Mudança efetiva gera `comunicacao.preferencia_envio_alterada`, sem texto ou contato, com ID do titular e da preferência e os valores tipo, recebe e canal. O titular pode religar após SAIR. O COM.6 continua aplicando consentimento, silêncio, janela e limite semanal.

As funções antigas do aceite e políticas restritivas de termos, versões e aceites passaram a exigir `aceite` também no banco. Assim o link novo não aproveita os grants antigos. Fixtures SQL de aceite e o motor de isolamento agora informam essa finalidade explicitamente, mantendo suas asserções.

O novo POST `/api/publico/responsavel/preferencias` aceita somente token, tipo e recebe. Usa limite por IP antes do banco, corpo limitado, `no-store`, `no-referrer` e erro genérico. A leitura continua no POST `/api/publico/link`, com corpo também limitado, e a resposta nunca inclui token ou hash. A rota nova consta da classificação, da lista pública e da sanitização do Sentry.

A interface fica em módulo carregado sob demanda. O token é mantido apenas em memória e sai da barra antes da consulta. Não há IndexedDB, localStorage ou sessionStorage para essa página. O service worker já exclui `/l` da navegação em cache e não guarda APIs. O e2e verifica ausência de respostas pessoais em Cache Storage.

A exportação e exclusão usam as funções LGPD da `0164`, sem reescrita: a exportação já aceita data vazia e remove hashes, e a exclusão já apaga links do titular, qualquer que seja a finalidade. O teste percorre prévia, exportação JSON e CSV, exclusão e nova tentativa de usar o link.

## Demonstração e pior caso

Reaproveitados Carla Souza e seus dois dependentes, Ana e Bento. O seed preserva nomes e relações existentes e acrescenta grupos regulares distintos: Iniciação da manhã no Colégio X e Iniciação da tarde na sede. Bento tem compromisso cancelado por chuva em hoje + 6. As matrículas mantêm os IDs anteriores, agora nos grupos distintos, sem matrícula adicional. Os compromissos históricos do seed de retenção foram separados por grupo, preservando as marcações e os resultados individuais. Os dias da grade são calculados a partir de dois e três dias depois da carga, para não acrescentar compromissos no Hoje ou no dia seguinte dos cenários existentes. A geração é feita já na primeira carga, limitada aos grupos novos, para manter o seed idempotente. Os níveis continuam vindo do NIV.3. A fixture própria do RET.2 declara novamente seu grupo compartilhado de Ana e Bento, usado pelas aulas e pela alocação daquele cenário, preservando todas as asserções anteriores. O helper que aloca o titular procura o grupo atual da matrícula da Ana, e os testes e2e de calendário e grupos conferem as novas contagens exatas do seed. Nenhuma implementação de atendimento, Hoje ou indicadores foi alterada. A tela de demonstração permite escolher a nova finalidade e usa o responsável disponível por nome no espaço ativo. As rotas continuam bloqueadas em produção. Envio e revogação pela ficha ficam para o COM.13.

A fixture `tests/fixtures/pagina-responsavel.pior-caso.ts` inclui vazio, uma criança, três crianças com nome e local longos, nome curto e ausência de faixa e aulas, e uma família extensa com 12 dependentes. O grupo tem 120 caracteres e o local tem 200, nos limites dos seus CHECKs. Primeiro nome usa palavra composta sem espaços. O nome da escola já é texto sem limite de tamanho no banco; o scanner de limites apontou essa condição anterior ao card, sem migration adicional para ela. Os testes de componente conferem conteúdo e ações, e o e2e percorre 320, 375, 768 e 1280 px com fonte a 200%.

## Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: os dois dependentes da Carla com grupo, semana e local | `pagina-responsavel.test.ts`, teste CA1; e2e da demonstração |
| CA2: faixa, tempo e frequência iguais à visão do dono, sem observação | Teste CA2, comparação com `nivelAtual` e `frequencia`, varredura recursiva por lista de campos permitidos |
| CA3: chuva substitui horário | Teste CA3; cancelamento e remarcação pelo serviço da agenda na API e no e2e, feriado sem compromisso, componente sem data na grade habitual |
| CA4: aniversário desligado e gravado | Teste CA4, data e canal, repetição sem evento, reativação; componente e e2e com teclado e banco real |
| CA5: papel público não lê outra criança | `tests/isolamento/pagina-responsavel.test.ts`, colega do mesmo grupo, outra escola, leitura direta recusada |
| Finalidade trocada nos dois sentidos | Isolamento em SQL e rotas de aceite, pesquisa e avaliação |
| Relação desfeita, matrícula encerrada, vazio | Teste de nova leitura após as mudanças |
| Preferência de outra pessoa, canal, escola ou data forjados | Corpo estrito, teste de recusas e isolamento da mutação |
| Prazos antigos e NULL exclusivo | Teste de todas as finalidades na aplicação e CHECK do banco |
| Blocos desligados, pausa, sem faixa e sem aulas | Testes de comportamento e componente |
| Semana, mês e 7 dias no fuso | Relógio fixo, São Paulo e Auckland, limites exatos e mudança do cálculo mensal |
| Revogado, limite por IP, logs e cabeçalhos | Testes da rota e de sanitização do erro |
| LGPD com data vazia | Prévia, exportação sem token/hash, exclusão e 404 posterior |
| Nomes longos, 3 ou mais dependentes, 375 px e teclado | Fixture, componente e e2e; falha visível na preferência |

## Decisões para o Gustavo

1. Recarregar a URL já limpa `/l` mostra “Link inválido ou expirado”. É o comportamento anterior, preservado e confirmado no componente e no e2e. A pessoa precisa reabrir o link original recebido. Sugestão: acrescentar uma orientação curta sobre reabrir a mensagem de origem. Persistir o token exigiria nova decisão de privacidade; esta implementação não o guarda no aparelho.
2. A família reaproveitada tem Ana e Bento. Foi preservado o cadastro existente, embora o enunciado fale em duas filhas.
3. A base já inclui o ATD.4 e suas migrations 0165 e 0166. O GES.5 também parte da 0167. Se a main avançar antes da integração, quem entrar depois precisa gerar novamente suas migrations a partir da base atualizada e atualizar o snapshot. Nunca só renomear os arquivos ou conservar uma data antiga no journal.

## Limitações

Sem envio real à Meta, envio pela ficha, termos, pagamentos, código de confirmação ou boletim na página. Sem dependência ou variável de ambiente nova. PGlite comprova a trava e sua chave, mas não encena disputa entre conexões PostgreSQL independentes. Medida local de CPU exclui execução do banco e não substitui medição no Worker publicado.

## Verificação local

As verificações das skills de backend e segurança, com o diff não commitado incluído, analisaram 48 arquivos sem obrigatório ou candidato de segurança. Frontend analisou três arquivos de interface sem alerta ou obrigatório. O alerta inicial de rótulo do seletor foi corrigido com `id` e `htmlFor`. O verificador da skill de testes saiu com código 1 por um falso positivo no CA3 já existente de `src/blocos/agenda/grupos.test.ts`: as três chamadas de `esperarErroPg` usam as asserções das linhas 44 e 45 do helper, validando erro presente e os códigos 23503 e 42501. O CA3 não foi alterado. Os dois alertas por nome de arquivo para a demonstração correspondem a comportamentos cobertos pelo e2e com banco real. O scanner de limites agrega campos chamados nome de várias entidades; os limites concretos da página foram conferidos nos respectivos CHECKs.

Na primeira entrega (SHA `ac89e5e78e8d2f3c701f9e3b00fc8048061f9e95`), os checks obrigatórios foram repetidos na base `efb192d45e3d90ff97117fc2b166a8d9c9a856ac`, todos com `mise exec --`. A trava compartilhada foi adquirida para cada etapa, com carga inicial abaixo de 10 e porta 8787 livre, e liberada entre as etapas e no fim.

| Comando | Saída | Resultado |
| --- | --- | --- |
| `pnpm typecheck` | 0 | Sem erro de tipos |
| `pnpm lint` | 0 | Sem erro ou aviso |
| `pnpm test --maxWorkers=4` | 0 | 266 arquivos, 2.021 testes |
| `pnpm checar:tabelas` | 0 | 64 tabelas |
| `pnpm checar:termos` | 0 | Sem termo proibido |
| `pnpm test:isolamento --maxWorkers=4` | 0 | 34 arquivos, 154 testes |
| `pnpm build` | 0 | Web, Worker e service worker gerados |
| `pnpm tamanho` | 0 | 213,95 KB gzip, teto de 250 KB |
| `pnpm test:e2e --workers=2` | 0 | 128 cenários, após o build final |

Os testes de implantação passaram na suíte completa. O teste local de CPU, incluído nessa suíte, verifica processamento HTTP, hash, sanitização e JSON de 12 dependentes abaixo de 10 ms por pedido em média, sem o banco. O e2e real confirma gravação da preferência, erro visível e tentativa posterior, uso por teclado, 375 px, ausência de armazenamento pessoal em Cache Storage e armazenamento local, e link inválido ao recarregar `/l`. A captura visual inicial foi conferida em `/private/tmp/com10-pagina-375.png`. Na correção da revisão, o e2e passou a gravar `com10-pagina-375.png` por `testInfo.outputPath`, dentro da pasta de artefatos do próprio teste, compatível com macOS e Ubuntu.

Na etapa dirigida, buscas ambíguas do e2e foram corrigidas para selecionar a turma e o texto exatos após a ampliação do seed. Não houve aumento de timeout, afrouxamento de asserção ou teste desativado. A varredura Gitleaks de `origin/main..HEAD`, feita após o commit local, tem seu código de saída registrado na entrega.


## Correção da revisão local

O parecer do SHA `ac89e5e78e8d2f3c701f9e3b00fc8048061f9e95` apontou dois obrigatórios. O primeiro foi reproduzido antes da correção: seis testes falharam, três na API e três no componente. Cancelar ou remarcar a aula regular de 31/12/2026 às 10:00 pelo serviço da agenda preservava a data com o horário original na grade. A grade também criava uma ocorrência em 01/01/2027 às 16:00, apesar do feriado sem compromisso.

A grade agora representa apenas o horário habitual. Ela não transforma dias da semana em datas. A fixture de pior caso foi corrigida para esse contrato, e os testes mantêm a aula cancelada com horário vazio na programação. Dois cenários e2e usam cancelamento e remarcação reais pelo serviço e confirmam a ausência do horário da data original, o novo horário da remarcação, o feriado sem aula e 375 px sem rolagem horizontal. O segundo obrigatório foi corrigido usando `testInfo.outputPath('com10-pagina-375.png')` para a captura do e2e.

A main foi conferida e continua em `efb192d45e3d90ff97117fc2b166a8d9c9a856ac`. Foi refeito apenas o trecho de leitura da 0168 ainda não publicada, conforme autorizado na revisão. `pnpm db:gerar` saiu com 0 e informou ausência de mudança no esquema. Journal, snapshots e referência à 0168 permanecem coerentes, pois o ajuste altera o corpo da função, sem mudar tabelas, constraints, políticas ou grants.

Recarregar `/l`, irmãos com o mesmo primeiro nome e relação do tipo `outro` não foram alterados. Os opcionais do parecer não fazem parte desta correção dos dois obrigatórios.

Na correção, os scripts das skills de backend, segurança, frontend e testes saíram com 0 sobre o diff em relação ao SHA revisado: oito arquivos analisados, uma interface e quatro arquivos de teste, sem alerta ou obrigatório. A rodada dirigida passou com 42 testes e quatro cenários e2e. A captura portátil foi conferida visualmente. Os checks obrigatórios da correção passaram, sempre com `mise exec --`, usando a trava compartilhada e liberando-a entre as etapas. A main foi novamente conferida antes do commit e permaneceu na base indicada.

| Comando | Saída | Resultado da correção |
| --- | --- | --- |
| `pnpm typecheck` | 0 | Sem erro de tipos |
| `pnpm lint` | 0 | Sem erro ou aviso |
| `pnpm test --maxWorkers=4` | 0 | 266 arquivos, 2.027 testes |
| `pnpm checar:tabelas` | 0 | 64 tabelas |
| `pnpm checar:termos` | 0 | Sem termo proibido |
| `pnpm test:isolamento --maxWorkers=4` | 0 | 34 arquivos, 154 testes |
| `pnpm build` | 0 | Web, Worker e service worker gerados |
| `pnpm tamanho` | 0 | 213,95 KB gzip, teto de 250 KB |
| `pnpm test:e2e --workers=2` | 0 | 130 cenários, após o build final |

Os testes de implantação também passaram na suíte completa da correção. A execução foi local no macOS; o CI Ubuntu não foi acionado, pois esta entrega fica em commit local para nova revisão. O caminho da captura usa a API portátil do Playwright. O Gitleaks de `origin/main..HEAD` é executado após o novo commit, sem pipe, e seu código de saída acompanha o repasse.
