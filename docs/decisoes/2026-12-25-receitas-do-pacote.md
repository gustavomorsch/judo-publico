# Decisão: Receitas do pacote (AUT.3)

- **Data:** 2026-12-25
- **Card:** AUT.3 (`t_a756bc63`), bloco `automacoes`
- **Status:** Correções da revisão local implementadas, validação final do novo SHA registrada no repasse
- **Base:** `0a420284b4673659cde74543362cdde58e12375a` (origin/main com PR 19)
- **SHA revisado anteriormente:** `1e9e1aa27a89e2b734ad4c591f3d47d79a553ecd`
- **Base anterior:** `c4097161734174d39daed184f624a10e7a365da0`
- **Branch:** `codex/aut3-receitas-do-pacote`
- **Superfície sensível:** Papel e configuração por espaço; permissão do sistema para acrescentar receitas aos espaços existentes
- **Relacionadas:** AUT.2 (`2026-12-24-motor-de-receitas.md`), AUT.1 (`2026-12-18-registro-das-rotinas.md`), COM.2 (`2026-12-17-envio-assistido.md`), DIN.15 (`2026-12-17-lembretes-de-pagamento.md`)

## 1. Contexto

O AUT.3 declara oito receitas do pacote e permite ao dono ajustar parâmetros. Em 25/12, Gustavo substituiu a tarefa de carga e o gancho de criação por padrões derivados do catálogo: sem linha em `public.receitas`, a receita aparece desligada, em `aprovacao` e com os parâmetros do pacote. A leitura não grava; a linha nasce no primeiro ajuste do dono, usando a permissão existente de `app_usuario`.

A implementação segue a partir do registro documental `e94f81889ddd0b6d0caca221802b050cf271f622`, na mesma branch. Não há migration, tarefa de carga ou privilégio novo para `app_sistema`.

## 2. Capacidade das oito receitas na base

Esta tabela registra o levantamento anterior à implementação. O catálogo das oito receitas está no pacote. Nenhuma definição executável de produção foi acrescentada ao registro: `RECEITAS_PRODUCAO` segue vazio. A tela e a API mantêm todas indisponíveis para ativação.

| Receita | O que existe hoje | O que falta para a receita funcionar | Disponibilidade na tela |
| --- | --- | --- | --- |
| Aula cancelada | A porta de agenda expõe `cancelarCompromisso` (AGD.7) e o cadastro de calendário, feriados e períodos por local (AGD.8, PR 19); comunicação expõe preparação assistida de mensagem. | AGD.9 aplica o calendário aos compromissos; AGD.10 implementa seleção dos responsáveis, janela de 48 horas, motivo e deduplicação por família; COM.6 aplica regras de envio. | Disponível em breve, desligada |
| Recesso em 7 dias | Existem locais, compromissos e cadastro de feriados e períodos por local (AGD.8); o motor aceita gatilho por horário. | Aplicação do calendário (AGD.9), seleção por local e aviso com datas (AGD.10), regras de envio (COM.6). | Disponível em breve, desligada |
| Cuidado depois de faltas | A porta de presença expõe `ausenciasSeguidas`; o motor recebe parâmetros e avalia condição antes da aprovação. | RET.1 implementa a condição completa, intervalo de 14 dias e mensagem ao contato principal; COM.6 aplica regras de envio; ATD.4 recebe a resposta como pendente. | Disponível em breve, desligada |
| Aniversário | Existem dados cadastrais e gatilho por horário no motor. | COM.9 implementa seleção no dia, mensagem ao contato principal e encaixe no Hoje; COM.6 aplica regras de envio; AUT.4 implementa Aprovar. | Disponível em breve, desligada |
| 1 ano de matrícula | Existem vínculos e gatilho por horário no motor. | COM.9 implementa seleção pela matrícula aberta mais antiga e mensagem; COM.6 aplica regras de envio; AUT.4 implementa Aprovar. | Disponível em breve, desligada |
| Lembrete antes do vencimento | A DIN.15 já prepara mensagens assistidas três dias antes, com idempotência por cobrança e vencimento. | DIN.17 transfere a rotina para receitas e escolhe API ou assistido; COM.5 e COM.6 completam modelo e regras. Executar uma segunda rotina neste card arriscaria duplicar lembretes. | Disponível em breve, desligada |
| Lembrete depois do vencimento | A DIN.15 já prepara mensagens assistidas um dia depois, sem recebimento e com descarte ao pagar, cancelar ou renegociar. | DIN.17 transfere a rotina para receitas, preservando idempotência e rechecagem da cobrança; COM.5 e COM.6 completam modelo e regras. | Disponível em breve, desligada |
| Contato pendente | O motor tem fila, idempotência e gatilho por horário. | ATD.4 fornece os pendentes; ATD.5 conta duas horas de trabalho e avisa o dono pelo número da Rahz; AGD.7 descreve o contrato de horário de trabalho, ainda ausente da porta pública na base. | Disponível em breve, desligada |

Todas aparecem no modo `aprovacao`. Os nomes e as descrições usam o dicionário do espaço. O dono pode ajustar parâmetros enquanto a receita está indisponível. A API recusa ligar qualquer uma das oito com `409 RECEITA_INDISPONIVEL`, e também recusa escolher automático antes de AUT.4. Desligar preserva um modo automático já salvo, sem permitir escolhê-lo em outra receita. Nenhuma ação é simulada em produção.

## 3. Desenho

### Catálogo e ajustes

- `src/pacotes/artes-marciais/receitas.ts` declara as oito receitas, as descrições, os blocos necessários e os limites e padrões dos parâmetros. `Pacote.receitas` é opcional, para pacotes sem receitas.
- `GET /api/automacoes/receitas` une o catálogo às linhas do espaço ativo. Não cria linhas, nem altera os ajustes, mesmo quando o catálogo ganha uma receita nova.
- `PATCH /api/automacoes/receitas/:chave` valida corpo estrito, chave do catálogo e parâmetros. Insere ou atualiza só a linha do espaço ativo. `modo`, `ligada` e `parametros` do pedido não determinam espaço ou papel.
- Os metadados do espaço e o dicionário são obtidos pela porta pública `nucleo.listarMeusEspacosComContextoNoBanco`, selecionando o espaço ativo; o bloco não lê diretamente tabelas do núcleo.
- `Cache-Control: no-store` é aplicado nos dois handlers, sem middleware coringa no prefixo compartilhado com as rotinas da AUT.1.
- As duas rotas declaram papel mínimo `dono`, reforçam `exigirPapel` e passam pelo contexto validado e pela transação de usuário. A RLS existente continua barrando a equipe. O papel rahz mantém o acesso de suporte já previsto na base.
- `src/lib/receitas.ts` centraliza o contrato dos campos. A mesma validação é usada ao gravar, ao ler parâmetros salvos e no motor, nas definições que declaram `camposParametros`.
- A leitura projeta os parâmetros salvos sobre os campos atuais: completa campos ausentes com o padrão e ignora os retirados, sem gravar. Um valor incompatível com os limites atuais é preservado na resposta e sinalizado em `revisaoParametros`, apenas naquela receita. As outras continuam normais. O formulário mostra o valor e permite corrigi-lo. PATCH continua estrito: recusa ausências, campo desconhecido, nulo, string, fração ou valor fora do limite.

### Limites dos parâmetros

Todos são inteiros. O horário é a hora cheia no fuso do espaço. Os limites são escolhas conservadoras deste card e podem ser revistos em conjunto com a implementação da ação.

| Receita | Parâmetros: padrão e limites incluídos |
| --- | --- |
| Cancelamento | `antecedenciaHoras`: 48, de 1 a 48 |
| Recesso | `antecedenciaDias`: 7, de 1 a 30; `hora`: 9, de 0 a 23 |
| Cuidado | `faltasSeguidas`: 2, de 2 a 10 |
| Aniversário | `hora`: 9, de 0 a 23 |
| 1 ano de vínculo | `hora`: 9, de 0 a 23 |
| Lembrete antes | `antecedenciaDias`: 3, de 1 a 30; `hora`: 9, de 0 a 23 |
| Lembrete depois | `diasAposVencimento`: 1, de 1 a 30; `hora`: 9, de 0 a 23 |
| Contato pendente | `horasPendencia`: 2, de 1 a 24; `horaResumo`: 20, de 0 a 23 |

### Guardas do motor autorizadas pelo Gustavo

`DefinicaoReceita` passa a aceitar `blocosNecessarios` e `camposParametros`. As futuras definições executáveis devem receber esses campos do catálogo. O registro atual de produção continua vazio; a definição da AUT.2 segue exclusiva de teste e desenvolvimento.

- No despacho, bloco necessário desligado impede a busca de eventos ou alvos e não avança o cursor.
- Na execução, desligar um bloco depois do despacho resulta em `ignorada`, com motivo `BLOCO_DESLIGADO`, antes de avaliar condição, pedir aprovação ou agir.
- O despacho e a execução usam a mesma projeção dos campos atuais. Campos novos recebem o padrão e campos retirados são ignorados sem alterar os parâmetros salvos. Valores incompatíveis com os campos e limites atuais geram `PARAMETROS_RECEITA_INVALIDOS`; a execução não chega à condição nem à ação. No despacho, a falha segue a tentativa já existente do AUT.2, sem avançar cursor ou criar execução.
- Não foram alterados os demais comportamentos do motor: cursor, idempotência, espera, aprovação, cancelamento e tratamento de falha seguem a AUT.2.

### Tela e demonstração

Configurações > Automações mantém a seção das rotinas e acrescenta as receitas, cada uma com descrição, estado, modo, aviso de disponibilidade e formulário. Os limites aparecem junto aos campos; salvar apresenta espera, erro por campo, foco no primeiro erro e confirmação. Um erro preserva o valor digitado. Falhas de atualização das receitas ou das rotinas com dados já carregados mantêm os formulários e os rascunhos, com aviso e retentativa. Perda de autorização oculta os dados anteriores. Uma receita ligada que ficou indisponível pode ser desligada, mas não religada.

A consulta das receitas tem carregamento, erro com retentativa, vazio e sucesso próprios. Sua chave inclui o espaço e os formulários são recriados ao trocar de espaço, evitando mostrar ajustes do anterior. O seed acrescenta no espaço A um exemplo de ajuste do dono: cuidado com três faltas, desligada e em aprovação. Não acrescenta as outras sete linhas.

## 4. Decisões para o Gustavo

1. **Sem tarefa de carga e sem migration, por decisão explícita de 25/12.** O critério 4 passa a ser satisfeito pela união do catálogo com os ajustes. Um espaço existente recebe imediatamente os padrões das receitas novas na leitura, sem nenhuma gravação nem alteração das linhas ajustadas pelo dono. Isso substitui a tarefa prevista no texto original do card.
2. **Sem gancho `aoCriarEspaco` por enquanto.** Nenhuma receita nasce ligada. Espaços novos e existentes usam o mesmo catálogo e os mesmos padrões implícitos. O gancho deverá entrar quando o pacote tiver uma receita ligada por padrão.
3. **Privilégios preservados.** `app_sistema` continua sem inserção em `public.receitas`. A recusa `42501` exigida no teste da AUT.2 permanece. Não se atribui identidade de dono a uma tarefa do sistema.
4. **Critério 2, cuidado.** O teste usa o motor real e uma definição de teste com os campos do catálogo. O ajuste validado de duas para três faltas ocorre depois do despacho; a execução lê o valor salvo atualizado, ignora duas faltas e aguarda aprovação com três. A mensagem real, intervalo de 14 dias, contato principal e resposta pendente continuam em RET.1, COM.6 e ATD.4. O teste não substitui essa entrega.
5. **Critério 3, aniversário.** Uma definição de teste com a validação do catálogo recebe o horário salvo no despacho. Desligar cancela a execução agendada, e o dia seguinte não cria outra. A seleção e a mensagem reais de aniversário ficam em COM.9 e COM.6; a tela Aprovar fica em AUT.4. Nenhuma receita de produção com ação vazia foi registrada.
6. **Lembretes de pagamento.** Os dois ficam indisponíveis até DIN.17 assumir a substituição da DIN.15. A rotina existente permanece como única fonte desses lembretes. Não foi criada uma segunda mensagem para a mesma cobrança.
7. **Modo automático.** A tela informa Pedir aprovação e a API recusa escolher automático até AUT.4 implementar o fluxo e suas confirmações. O desligamento preserva um modo automático já salvo e pode ser repetido sem mudar esse modo. Todas as oito continuam indisponíveis para ligar, independentemente do modo solicitado.
8. **Dependências novas:** nenhuma.

## 5. Matriz de aceite e verificações

| Critério ou risco | Prova |
| --- | --- |
| CA1, oito receitas com descrição, estado, modo e parâmetros | `receitas-pacote.test.ts` do bloco, `receitas-pacote.test.tsx` da tela e acréscimos em `e2e/automacoes.spec.ts` |
| CA2, próxima execução usa três faltas salvas | Teste CA2 no bloco, com motor real, catálogo de teste, validação compartilhada e leitura atual do banco |
| CA3, desligada não gera no dia seguinte | Teste CA3 no bloco, com despacho por horário e cancelamento da execução agendada; dependências de produto na seção 4 |
| CA4 substituído, catálogo ampliado preserva ajuste | Teste CA4 no bloco, duas leituras de catálogo ampliado e comparação da linha completa antes e depois |
| Indisponibilidade imposta na rota, corpo estrito e parâmetros limitados | Testes HTTP e de limites no bloco, incluindo as oito receitas e recusa de automático |
| Quatro usuários e banco sem a rota | `tests/isolamento/receitas-pacote.test.ts`, dono A, equipe A, dono B e membro de ambos com cada espaço ativo |
| Bloco desligado e parâmetros inválidos no despacho e execução | Testes no bloco; os três casos iniciais falharam antes da guarda e passaram após a correção |
| Quatro estados, retentativa, erro de campo, espera, persistência do valor e troca de espaço | Testes de componente da seção de receitas |
| Seed ajustado, persistência na API real, ativação recusada e 375 px | `e2e/automacoes.spec.ts` |

As varreduras das skills `fabrica-backend`, `fabrica-frontend` e `fabrica-seguranca`, com `--base c4097161734174d39daed184f624a10e7a365da0 --incluir-nao-commitado`, não apontaram obrigatórios ou candidatos de segurança. O checklist confirmou transação de usuário, espaço vindo do servidor, corpo estrito, papel na rota e no banco, consultas limitadas ao catálogo, ausência de saídas externas e erros sem dados pessoais.

O alerta de `checar_testes.py` sobre `src/pacotes/tipos.ts` foi conferido: a mudança é apenas um tipo opcional, exercitado pelos testes do catálogo e pelo typecheck. A adição na lista do Sentry ganhou teste próprio. O alerta de espera fixa em `test.setTimeout(90_000)` é falso positivo: trata-se do teto de duração do fluxo ampliado, sem nenhuma espera artificial. Os alertas genéricos de `mapear_limites.py` para `nome` e `descricao` se referem a tabelas de outros blocos; nesta tela esses textos vêm do catálogo fechado e dos termos do dicionário, com 40 caracteres, não dessas colunas. Os limites numéricos estão declarados no catálogo e validados pelo mesmo schema dinâmico nos dois lados.

As três comparações do teste de isolamento da AUT.2 foram atualizadas apenas para incluir o ID novo do seed. As asserções de recusa `42501`, inclusive a proibição de inserção direta pelo sistema, permanecem intactas.

**Histórico da implementação inicial, SHA `1e9e1aa`:** os resultados abaixo antecedem a revisão e a integração do PR 19. Os checks do novo SHA são executados após o commit de correção e informados no repasse final, sem reaproveitar a aprovação anterior.

Todos os comandos do projeto foram executados com `mise exec --`. As suítes completas aguardaram a ausência de outro Vitest, conferida com `pgrep -fl vitest` e filtro dos processos reais. Foi usado o limite de dois workers para reduzir a carga no Mac.

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passou, lockfile inalterado |
| `pnpm typecheck` | Passou |
| `pnpm lint` | Passou |
| `pnpm checar:termos` | Passou |
| `pnpm test --maxWorkers=2 --reporter=verbose` | Concluiu com 204 arquivos e 1.277 testes aprovados; um arquivo e um teste falharam no caso intermitente de Pessoas descrito abaixo |
| `pnpm checar:tabelas` | Passou, 48 tabelas |
| `pnpm test:isolamento --maxWorkers=2` | Passou, 27 arquivos e 122 testes |
| `pnpm build` | Passou |
| `pnpm tamanho` | Passou, 209,79 KB gzip para teto de 250 KB |
| `pnpm test:e2e --workers=2` | Passou, 102 testes em 2,6 minutos, depois do build |

**Ressalva de validação:** `src/blocos/pessoas/pessoas.test.ts:384` exige que dois carimbos gravados em sequência sejam diferentes. Na rodada completa, ambos foram `1798243869422`. É a falha de mesmo milissegundo já registrada no AGENTS.md. O arquivo de Pessoas não foi alterado. O caso passou isoladamente com `pnpm exec vitest run src/blocos/pessoas/pessoas.test.ts -t 'atualiza atualizado_em por gatilho' --maxWorkers=1`. Uma repetição integral reproduziu a mesma falha e foi interrompida (saída 130), preservando o resultado completo da rodada anterior. O check `pnpm test` fica registrado com essa falha, sem omissão ou mudança de asserção.

Os critérios e as guardas do AUT.3 passaram na rodada integral, assim como os testes da AUT.1 e da AUT.2, inclusive o `42501` de inserção direta pelo sistema. A regressão inicial de matching da rota de rotinas foi corrigida aplicando o middleware de cache somente nos dois handlers novos; o teste CA4 da AUT.1 passou dirigido e na rodada completa.

O fluxo dirigido de navegador passou após o build. Nessa conferência, a porta 8787 estava ocupada e foi usada uma configuração temporária na porta 18783, com os mesmos testes, sem alterar a configuração versionada. A suíte completa usa a configuração normal na porta 8787. Não houve push, PR, merge na main ou acesso ao Hermes. O repasse final identifica o SHA completo do commit de implementação.

## 6. Pior caso

- Fonte dos nomes e descrições: catálogo fechado de oito entradas e dicionário do espaço, com limite de 40 caracteres por termo. Campos são inteiros nos limites da seção 3; não há texto livre de receita nem lista ilimitada.
- Fixture `tests/fixtures/receitas.pior-caso.ts`: pacote completo, um item e dicionário com termos longos, usando parâmetros no máximo. O vazio é exercitado explicitamente nos testes.
- Testes de componente verificam textos, ações acessíveis e ausência de marcadores inválidos; Playwright verifica vazio, um, pior caso e pacote em 320, 375, 768 e 1280 px, além de fonte a 200% no pior caso em 375 px.
- Aplicadas quebra de palavras, largura mínima zero e controles com alvos de pelo menos 44 px, usando os componentes e tokens existentes. As capturas normal e de pior caso em 375 px foram inspecionadas, sem quebra de layout. O título Aviso de recesso acompanha qualquer antecedência configurada, e os textos respeitam o gênero do dicionário.

## 7. Arquivos do repasse

- `docs/decisoes/2026-12-25-receitas-do-pacote.md`
- `src/pacotes/tipos.ts`, `src/pacotes/artes-marciais/index.ts`, `src/pacotes/artes-marciais/receitas.ts`
- `src/lib/receitas.ts`, `src/lib/sanitizar-sentry.ts`, `src/lib/sanitizar-sentry.test.ts`
- `src/blocos/automacoes/index.ts`, `src/blocos/automacoes/receitas.ts`, `src/blocos/automacoes/receitas-pacote.ts`, `src/blocos/automacoes/rotas-receitas.ts`, `src/blocos/automacoes/receitas-pacote.test.ts`
- `src/servidor/app.ts`, `src/servidor/autorizacao.ts`
- `src/web/configuracoes-automacoes.tsx`, `src/web/receitas-pacote.test.tsx`
- `scripts/seed/automacoes.ts`, `scripts/seed/tipos.ts`
- `tests/fixtures/receitas.pior-caso.ts`, `tests/isolamento/receitas-pacote.test.ts`, `tests/isolamento/receitas.test.ts`
- `e2e/automacoes.spec.ts`

## 8. Correção da revisão local

- Integração da origin/main `0a420284b4673659cde74543362cdde58e12375a`, com PES.10, GES.3 e AGD.8 (PR 19), sem reescrever o histórico. O único conflito, em `src/lib/sanitizar-sentry.test.ts`, foi resolvido mantendo os testes AUT.3 e AGD.8. AGD.8 agora fornece cadastro e consulta de calendário, feriados e períodos por local; a aplicação nas aulas segue em AGD.9, e os avisos continuam em AGD.10. As oito receitas permanecem indisponíveis.
- Leitura e PATCH têm contratos diferentes. A leitura de dados salvos e o motor completam campos ausentes e ignoram campos retirados. Não apagam nem regravam a linha. Um valor fora do limite novo aparece pedindo revisão somente naquela receita, com o valor anterior visível e formulário utilizável. No motor, o mesmo valor continua gerando `PARAMETROS_RECEITA_INVALIDOS`. O PATCH exige todos os campos atuais e rejeita extras, sem usar a projeção de leitura.
- `evolucao-parametros.test.ts` exercita campo novo, limite menor e campo retirado depois do ajuste do dono, na lista, no despacho e na execução reais. Compara a linha completa antes e depois das leituras e os parâmetros brutos após rodar o motor. Nos casos compatíveis, a ação real de preparar mensagem é executada; no caso incompatível, condição e ação não são chamadas. Também prova o PATCH estrito e a correção explícita pelo dono. Os sete testes de regressão que falharam antes da correção passaram depois.
- O antigo teste do motor que exigia falha com campo extra passa a exigir falha por valor fora do limite. Campo retirado tem prova positiva de que é ignorado, sem apagar o valor salvo.
- Testes de componente reproduziram antes da correção a perda de formulário na atualização, a falta de revisão por receita e a impossibilidade de desligar. Agora cobrem esses casos, a chegada de campo novo com padrão e a ocultação de dados ao perder autorização.
- Os lembretes antes e depois do vencimento avisam que a rotina atual continua preparando mensagens e que o ajuste só valerá quando a receita estiver disponível. A rotina da DIN.15 permanece intacta.
- O E2E mantém as asserções de layout e fonte ampliada, sem capturas em `/tmp` ou alteração da configuração versionada. Nenhuma migration, tarefa de carga, permissão de sistema ou receita de produção foi adicionada nesta correção. As migrations da AGD.8 são herdadas exclusivamente da main aprovada.
- Arquivo novo desta rodada: `src/blocos/automacoes/evolucao-parametros.test.ts`. Os demais ajustes estão nos arquivos AUT.3 listados na seção 7. Os checks finais são relatados para o SHA de correção, antes de qualquer push, em nova revisão independente local.
