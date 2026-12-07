# Decisão: Fazer a chamada (PRE.2)

- **Data:** 2026-11-28
- **Card:** PRE.2 (`t_533a3c87`), bloco `presenca`
- **Status:** Aprovado e em implementação (Fase 2)
- **Superfície sensível:** gravação pela fila (`POST /api/fila/presenca`) e papel (`equipe`, `dono`, `rahz`)
- **Migration:** nenhuma migration nova é necessária (toda a estrutura de `public.presencas`, `public.presenca_atual`, gatilhos e RLS já existe nas migrations `0051` e `0052` do PRE.1).

## 1. Rota de leitura e consulta SQL única

### Rota HTTP
- **Caminho:** `GET /api/presencas/compromissos/:id` (criada em `src/blocos/presenca/rotas.ts` e montada em `src/servidor/app.ts` com `executarTransacaoLeitura` e `agora`).
  - O caminho fica no namespace do bloco `presenca` e evita a palavra de nicho `"chamada"` em `src/blocos/presenca/` (regra `checar:termos`).
- **Classificação em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`):**
  `'GET /api/presencas/compromissos/:id': { bloco: 'presenca', papelMinimo: 'equipe' }`.
- **Segurança e cabeçalhos:** transação somente leitura (`SET LOCAL transaction_read_only = on`) sob RLS de `app_usuario`, resposta com `Cache-Control: no-store`.
- **Erros:**
  - `:id` fora do formato UUID: `400 VALIDATION_FAILED`.
  - Compromisso inexistente ou de outro espaço (filtrado por RLS): `404 NOT_FOUND`.
  - Usuário sem sessão: `401 UNAUTHENTICATED`.
  - Usuário não membro do espaço ou sem bloco `presenca` ligado: `403 FORBIDDEN` (ou `404` de bloco desligado, pelo middleware `autorizarRota`).

### Contagem de consultas SQL
- **Exatamente 1 consulta SQL** por chamada a `GET /api/presencas/compromissos/:id` (além do `SET LOCAL` da transação RLS e da validação de sessão/espaço feita pelos middlewares de `/api/*`).
- Sem N+1: os dados da aula (`compromissos`, `grupos`, `locais`, `espacos`), a lista de pessoas elegíveis (`vinculos` + `pessoas`), o nível atual de cada uma (`progressoes` + `niveis`, apenas quando `'niveis' = any(espacos.blocos_ligados)`) e a situação atual em `public.presenca_atual` vêm todos agregados numa única consulta com CTEs (`aula` e `elegiveis`) e `jsonb_agg`.
- Sem ciclo entre blocos: `src/blocos/presenca/servico.ts` consulta as tabelas `public.*` via `sql` do Drizzle (mesmo padrão de `src/blocos/pessoas/vinculos.ts` e `src/blocos/niveis/servico.ts`), sem importar `src/blocos/agenda`, `src/blocos/pessoas` nem `src/blocos/niveis`.

### Estrutura da resposta (`ListaPresencaCompromissoDto` em `src/lib/presencas.ts`)
- `compromisso`: `{ id, grupoId, grupoNome, localId, localNome, dia, horaInicio, duracaoMin, situacao, tipo, motivoCancelamento }`
- `hojeLocal`: data `YYYY-MM-DD` no fuso do espaço
- `aulaFutura`: booleano (`dia > hojeLocal`)
- `prazoEquipeEncerrado`: booleano (`hojeLocal > dia + 1`, espelhando a janela da equipe do PRE.1 para informação visual; a fonte de verdade permanece no gatilho `privado.conferir_presenca`)
- `jaRegistrada`: booleano (existe ao menos uma linha em `public.presencas` para o compromisso)
- `padraoSituacao`: `'presente' | 'falta' | 'falta_justificada'` vindo da configuração do pacote (`configuracao.presenca.padrao`, padrão `'presente'`)
- `pessoas`: lista ordenada alfabeticamente em português (`localeCompare('pt-BR', { sensitivity: 'base' })`, desempate por `pessoaId`) contendo `{ pessoaId, nome, nivel: { id, nome, cor } | null, situacaoAtual: SituacaoPresenca | null, marcadoEm: string | null }`.

## 2. Regra de quem entra na lista

Espelha exatamente a regra do gatilho `privado.conferir_presenca` (migration `0052`):
- A pessoa entra na lista se, e somente se, possuir vínculo em `public.vinculos` no mesmo `espaco_id` com:
  1. `v.inicio_em <= a.dia` (quem entrou depois da data da aula não aparece, atendendo ao CA4);
  2. `v.fim_em IS NULL OR v.fim_em > a.dia` (`fim_em` é exclusivo, conforme PES.3: quem saiu até o dia da aula não aparece);
  3. `a.grupo_id IS NULL OR v.grupo_id = a.grupo_id` (aulas de turma e aulas extras do AGD.5 trazem `grupo_id` e listam exatamente os vínculos ativos daquela turma naquela data).
- `DISTINCT ON (p.id)` garante que cada pessoa apareça uma única vez mesmo em compromisso avulso sem `grupo_id`.
- A faixa/nível atual de cada pessoa usa a mesma ordenação do NIV.1 (`concedida_em DESC, criado_em DESC, id DESC LIMIT 1`), omitida (`null`) se o bloco `niveis` estiver desligado.

## 3. Configuração do pacote (`presenca.padrao`)

- Acrescentar `presenca: { padrao: 'presente' }` em `PACOTE_ARTES_MARCIAIS.configuracao` (`src/pacotes/artes-marciais/index.ts`).
- Criar o helper puro `obterPadraoPresencaPacote(pacote)` em `src/lib/presencas.ts` (devolvendo `'presente'` se o pacote não especificar outro valor válido dentre `presente`, `falta`, `falta_justificada`).
- Na tela:
  - Se `pessoa.situacaoAtual` vier preenchido de `public.presenca_atual` (chamada reaberta), a linha inicia com `situacaoAtual`.
  - Se `pessoa.situacaoAtual` for `null` (primeira chamada ou pessoa sem marcação anterior), a linha inicia com `padraoSituacao` (`'presente'`).

## 4. Tela `/compromissos/:id/chamada` e ciclo de toques

### Registro e pacote inicial (teto de 200 KB gzip)
- Rota fixa autenticada `/compromissos/$id/chamada` em `src/web/rotas.tsx`, carregada de forma preguiçosa via `lazy(() => import('./chamada'))`, protegida por `RotaAutenticada` -> `ConteudoComEspaco` (papel mínimo `equipe`) -> `GuardaBloco` (`bloco="presenca"`).
- Registrada em `NOMES_TELAS_FIXAS` como `{ termoLabel: 'presenca', termoPlural: false }` (para o link "Falar com a Rahz" e o teste de cobertura de rotas).
- `src/web/chamada.tsx` importa apenas módulos de `src/lib/*`, `@/components/ui/*` e `./fila` (nunca `src/blocos/*/index.ts`), mantendo o pacote inicial dentro do teto de `200 KB` gzip.
- Sanitizador do Sentry (`src/lib/sanitizar-sentry.ts`): acrescentar `'presencas'` e `'chamada'` em `SEGMENTOS_ROTA_PERMITIDOS` para normalizar `/compromissos/:id/chamada` e `/api/presencas/compromissos/:id` sem vazar IDs nem nomes.

### Vocabulário pelo dicionário
- Nenhum termo de nicho escrito direto no código de `src/blocos/` nem hardcoded na tela:
  - Título, botões e avisos usam `t('presenca')`, `t('cliente')`, `t('grupo')`, `t('compromisso')`, `t('nivel')` e `flexaoGenero`.
  - Em `artes-marciais`: título `"Chamada"`, botão `"Fechar chamada"`, vazio `"Nenhum aluno ativo nesta turma nesta data."`.

### Ciclo de toques, contador e acessibilidade
- **Ciclo por toque:** `presente` -> `falta` -> `falta_justificada` -> `presente`. (Caso venha `experimental` de uma marcação futura fora deste card, o primeiro toque passa para `presente`.)
- **Alvo do toque (CA5):** cada linha é um `<button type="button">` ocupando toda a largura (`w-full min-h-12`, ou seja, pelo menos `48 px` de altura), com rótulo acessível (`aria-label="${nome}: ${rotuloSituacao}. Toque para marcar como ${rotuloProxima}"`).
- **Conteúdo de cada linha:** nome da pessoa (`wrap-anywhere`), faixa/nível atual (bolinha de cor + nome, quando houver) e selo de situação com tokens do tema (`success` para `Presente`, `destructive` para `Falta`, `warning` para `Falta justificada`).
- **Contador no topo (`role="status"`):**
  - Atualiza imediatamente a cada toque, com singular e plural corretos:
    - Sem justificadas: `"23 presentes · 2 faltas"` (ou `"1 presente · 1 falta"`, `"25 presentes · 0 faltas"`).
    - Com justificadas: `"22 presentes · 2 faltas · 1 justificada"` (ou `"2 justificadas"`).
- **Quatro estados obrigatórios:**
  1. **Carregando:** skeleton acessível (`aria-busy="true"`).
  2. **Erro:** mensagem em `role="alert"` com botão `"Tentar de novo"` (`min-h-11`); erro nunca aparece como lista vazia.
  3. **Vazio:** quando não há pessoas com vínculo ativo na data da aula, exibe aviso claro e link para voltar à agenda.
  4. **Sucesso:** cabeçalho (turma, local, dia e horário), aviso de aula cancelada ou futura (sem botão de fechar nesses dois casos), contador, lista de linhas `>= 48 px` e botão `"Fechar chamada"`.
- **Responsividade:** zero rolagem horizontal em `375 px` e fonte em `200%` (`min-w-0`, `wrap-anywhere`, `flex-wrap`).

## 5. Fechamento pela fila e tratamento de recusas

- **Caminho único (mesmo com sinal):** ao tocar em `"Fechar chamada"`, a tela:
  1. Fixa um carimbo `marcadoEm = new Date().toISOString()` para o fechamento (garantindo monotonicidade caso a chamada seja reaberta e fechada no mesmo milissegundo de um teste).
  2. Enfileira os itens no IndexedDB com `adicionarNaFila` (`tipo: 'presenca'`, `espacoId`, `usuarioId`, `dados: { compromissoId, pessoaId, nomeVisitante: null, situacao, marcadoEm }`), **sem disparar um POST por item**.
  3. Atualiza o resumo da fila e dispara `enviarAgora()` (que executa `enviarFilaEspaco({ usuarioId, espacoId, forcarAgora: true })`), enviando até 50 itens por lote em **um único `POST /api/fila/presenca`** para turmas de até 50 alunos. Se `puladoPorTrava` ocorrer por disputa com o envio automático em segundo plano, aguarda brevemente e tenta uma segunda vez.
- **Resultado exibido na tela:**
  - **Tudo aceito (`recusados === 0` e sem erro de rede):** invalida `['presenca-compromisso', espaco.id, compromissoId]`, `['agenda-semana', espaco.id]`, `['hoje', espaco.id]` e `['implantacao', espaco.id]` (também conectado em `aoEnvioConcluidoFila` em `src/web/rotas.tsx`), exibe confirmação `"Chamada feita"` / `"Chamada salva."` e link de retorno para `/demo/agenda`.
  - **Itens recusados (`recusados > 0`):** consulta os itens recusados desse lote em `resumirFilaLocal` e mostra um alerta (`role="alert"`) com a mensagem exata devolvida pelo servidor (ex.: `"Prazo de correção encerrado"`, `"Sem vínculo ativo na data da aula"`, `"Cancelado na agenda"`, `"Ainda não aconteceu"`), indicando o nome da pessoa (ou agrupando quando a mesma recusa atingiu todo o lote, para manter a tela limpa em 375 px) e oferecendo ação para descartar os recusados da fila local.
  - **Sem rede ou erro transitório (`erroRede`):** informa que há itens aguardando envio na fila do aparelho, sem nunca exibir `"Chamada feita"` antes de o servidor aceitar.
  - **Sessão vencida (`401`) ou espaço divergente (`409`):** delega aos fluxos já existentes do `ProvedorFila`.

## 6. Reabertura: gravar só o que mudou ou todos de novo?

- **Decisão proposta: gravar só o que mudou na reabertura (e todos na primeira chamada).**
  - **Na primeira chamada** (ou para qualquer pessoa ainda com `situacaoAtual === null`): envia todos os alunos elegíveis da turma, garantindo que os presentes fiquem registrados em `public.presencas` e que fechar sem tocar em ninguém grave os 25 presentes.
  - **Na reabertura** (`jaRegistrada === true`): compara a situação selecionada na tela com `situacaoAtual` recebida de `public.presenca_atual` e envia **apenas quem mudou** (ou quem ainda não tinha marcação).
  - **Por quê:**
    1. `public.presencas` é histórico somente de acréscimo: gravar só quem mudou evita multiplicar 25 linhas redundantes toda vez que o professor corrige 1 atraso, mantendo a linha do tempo auditável e limpa.
    2. Evita duplicar eventos `presenca.ausencia_registrada`: cada inserção nova de `falta` ou `falta_justificada` dispara um evento em `public.eventos`. Reenviar faltas que não mudaram criaria eventos repetidos para a mesma aula.
    3. Reduz tráfego e CPU no Worker.
  - Se o professor reabrir e clicar em `"Fechar chamada"` sem mudar nada, a tela informa `"Nenhuma alteração para salvar."` sem gerar escrita redundante.
  - **Fora da janela de correção para a equipe (`papel === 'equipe' && prazoEquipeEncerrado`):** a tela mostra um aviso informativo de que o prazo de correção para a equipe se encerrou, mas mantém o fluxo de envio funcionando caso tente fechar (seja primeira chamada ou alteração na reabertura) para que o servidor recuse com `PRE01` (`"Prazo de correção encerrado"`) e a tela exiba a recusa devolvida pelo servidor, sem depender apenas de bloqueio visual no cliente. Para `dono` e `rahz`, o envio continua aceito normalmente em qualquer data passada.

## 7. Agenda da semana (`src/web/demo-agenda.tsx`)

Seguindo a nota de 28/11:
- **Aula realizada (`item.situacao === 'realizada'`):** exibe o selo `"Chamada feita"` (montado com `${t('presenca', { maiuscula: true })} ${flexaoGenero(t, 'presenca', 'feito', 'feita')}` quando o bloco `presenca` está ligado; fora dele, mantém `ROTULOS_SITUACAO_COMPROMISSO[item.situacao]`).
- **Botão `"Fazer chamada"`** (`Fazer ${t('presenca')}`):
  - Exibido para qualquer papel membro (`equipe`, `dono`, `rahz`) quando o bloco `presenca` está ligado, `item.situacao` é `'prevista'` ou `'realizada'` **e** `item.dia <= semana.hoje` (hoje ou antes no fuso do espaço).
  - Link para `/compromissos/${item.id}/chamada` estilizado como botão (`min-h-11`), com `aria-label` diferenciando horário/turma.
  - **Nunca** exibido em aula `cancelada` nem em aula de dia futuro (`item.dia > semana.hoje`).

## 8. Passo de implantação (`PASSOS_IMPLANTACAO_PRESENCA`)

- Novo arquivo `src/blocos/presenca/config.ts` (re-exportado em `src/blocos/presenca/index.ts` e registrado em `PASSOS_IMPLANTACAO_PRODUCAO` em `src/implantacao/index.ts`):
  - `id`: `'presenca.primeiro_registro'` (sem vocabulário de nicho em `src/blocos/`)
  - `bloco`: `'presenca'`
  - `ordem`: `50`
  - `texto`: `(t) => \`Fazer ${flexaoGenero(t, 'presenca', 'o primeiro', 'a primeira')} ${t('presenca')}\`` (em `artes-marciais`: `"Fazer a primeira chamada"`)
  - `motivo`: `(t) => \`Sem registrar ${t('presenca', { artigo: true })}, não dá para acompanhar quem está vindo e quem parou de aparecer\``
  - `link`: `'/demo/agenda'`, `linkDemo: true` (clicável em desenvolvimento/teste; omitido fora de demo enquanto o Hoje não lista aulas)
  - `condicaoSql`: `exists (select 1 from public.presencas p where p.espaco_id = ${espacoId}::uuid)`
- **Impacto esperado nos testes existentes do NUC.7:**
  - O total de passos em espaços com bloco `presenca` ligado passa de `4` para `5`.
  - Espaço recém-criado: `"Implantação: 0 de 5"` (em `criar-espaco.test.ts`, `e2e/criar-espaco.spec.ts`, `e2e/implantacao.spec.ts`).
  - Espaço demo A (que já possui `presencaA` semeada pelo PRE.1 em `scripts/seed/presenca.ts`): `"Implantação: 4 de 5"` (em `implantacao.test.ts`, `hoje.test.ts`, `e2e/suporte.spec.ts`, `e2e/criar-espaco.spec.ts`, `e2e/autenticacao.spec.ts`, `e2e/hoje.spec.ts`, `e2e/segundo-fator.spec.ts`).
  - Em `src/implantacao/implantacao.test.ts` e `e2e/implantacao.spec.ts`, adicionaremos a verificação explícita do passo `"Fazer a primeira chamada"` concluindo automaticamente ao registrar a primeira presença.

## 9. Plano de testes e matriz critério -> evidência

### Lista de testes planejados
1. **Unidade (`src/lib/presencas.test.ts`, `src/lib/sanitizar-sentry.test.ts`):**
   - Ciclo de toques (`proximaSituacaoPresenca`: `presente` -> `falta` -> `falta_justificada` -> `presente`), formatação do contador no singular e plural (`0`, `1`, `2+`, com e sem justificadas), leitura de `obterPadraoPresencaPacote`, ordenação alfabética em português.
   - Normalização no Sentry de `/compromissos/:id/chamada` e `/api/presencas/compromissos/:id` sem vazar IDs nem nomes.
2. **Banco e API (`src/blocos/presenca/chamada.test.ts`):**
   - Leitura de aula de turma e aula extra devolvendo alunos com vínculo ativo **na data da aula**, em ordem alfabética (incluindo acentos), com nível atual (NIV.1) e situação atual de `presenca_atual`.
   - CA4: aluno que entrou depois da data da aula (`inicio_em > dia`) ou saiu antes/no dia (`fim_em <= dia`) não aparece.
   - Contagem instrumentada de SQL comprovando **exatamente 1 consulta SQL** na leitura.
   - Bloco `niveis` desligado devolve `nivel: null`; bloco `presenca` desligado bloqueia a rota.
   - Reabertura traz `situacaoAtual` mais recente de `presenca_atual`.
   - Passo de implantação `presenca.primeiro_registro`: falso antes de qualquer presença, verdadeiro após gravar a primeira presença.
   - Autorização e isolamento: `401` sem sessão, `403` para não membro / espaço alheio, `404` ao pedir compromisso do espaço B autenticado no espaço A, e leitura bem-sucedida para `equipe` e `dono`.
3. **Isolamento (`pnpm test:isolamento`):**
   - Confirmação de que nenhuma tabela/política existente regrediu e que a rota/visão respeitam RLS nos quatro usuários.
4. **Componente (`src/web/chamada.test.tsx` e `src/web/agenda-acoes.test.tsx`):**
   - Os 4 estados da tela `/compromissos/:id/chamada` (carregando, erro com `"Tentar de novo"`, vazio, sucesso).
   - Ciclo de toques e contador no topo, troca de termos pelo dicionário, fechamento pela fila (`POST /api/fila/presenca`) com 1 lote (e turma com 60 pessoas gerando 2 lotes de 50 + 10), reabertura gravando só o que mudou (e aviso `"Nenhuma alteração para salvar"` quando nada mudou), estado sem sinal aguardando envio (sem mostrar `"Chamada feita"`), e exibição de recusa do servidor (`"Prazo de correção encerrado"`).
   - Agenda da semana: `"Chamada feita"` em aula realizada, botão `"Fazer chamada"` apenas em prevista/realizada de hoje ou antes (para `equipe` e `dono`), ausente em cancelada e em dia futuro.
5. **E2E a 375 px (`e2e/chamada.spec.ts`):**
   - Cenário completo com **25 alunos ativos** na turma (mais 1 aluno que entrou depois da data da aula para provar CA4):
     - Professor (`equipe`) abre `/demo/agenda`, verifica ausência do botão em aula cancelada e aula futura, clica `"Fazer chamada"` na aula de hoje.
     - Vê os 25 alunos em ordem alfabética como presentes com a faixa (e o 26o aluno, com início posterior, fora da lista).
     - Confere altura `>= 48 px` em cada linha e `scrollWidth <= 375` (inclusive com fonte em `200%`).
     - Marca 2 faltas (1 toque cada) e 1 falta justificada (2 toques), verifica o contador no topo, testa o 3o toque voltando para presente e reaplica a justificada.
     - Clica `"Fechar chamada"`, confirma envio via `POST /api/fila/presenca`, volta para `/demo/agenda` e vê `"Chamada feita"` na aula.
     - Reabre a chamada, corrige 1 aluno (gravando só o que mudou) e confirma persistência.
     - Tenta gravar numa aula fora da janela da equipe (`dia < hoje - 1`) e confirma a exibição da recusa `"Prazo de correção encerrado"` vinda do servidor.

### Matriz critério -> evidência

| Critério / Requisito | Evidência planejada |
| --- | --- |
| CA1: ao abrir, mostra todos os alunos ativos da turma como presentes, em ordem alfabética, com a faixa | `src/blocos/presenca/chamada.test.ts`, `src/web/chamada.test.tsx`, `e2e/chamada.spec.ts` |
| CA2: 1o toque Falta, 2o Falta justificada, 3o Presente, contador no topo acompanha | `src/lib/presencas.test.ts`, `src/web/chamada.test.tsx`, `e2e/chamada.spec.ts` |
| CA3: "Fechar chamada" grava as marcações pela fila e a aula mostra "Chamada feita" na agenda | `src/web/chamada.test.tsx`, `e2e/chamada.spec.ts` |
| CA4: aluno que entrou depois da data da aula não aparece | `src/blocos/presenca/chamada.test.ts`, `e2e/chamada.spec.ts` (e contra-prova quebrando `v.inicio_em <= a.dia` temporariamente) |
| CA5: em 375 px cada linha tem `>= 48 px` e sem rolagem horizontal (inclusive fonte 200%) | `e2e/chamada.spec.ts` (`boundingBox().height >= 48` + `scrollWidth <= 375`) |
| Reabertura dentro/fora da janela e tratamento de recusas | `src/web/chamada.test.tsx`, `e2e/chamada.spec.ts` |
| Passo de implantação "Fazer a primeira chamada" | `src/implantacao/implantacao.test.ts`, `e2e/implantacao.spec.ts` |
| 1 consulta SQL, 403 para não membro e isolamento RLS | `src/blocos/presenca/chamada.test.ts`, `pnpm test:isolamento` |
| Pacote inicial `<= 200 KB` gzip e `checar:termos` limpo | `pnpm build`, `pnpm tamanho`, `pnpm checar:termos` |

## 10. Riscos e mitigações

1. **Estouro do teto de `200 KB` gzip no pacote inicial (`pnpm tamanho`):** hoje o baseline está em ~`197.5 KB`. Mitigação: `src/web/chamada.tsx` 100% em chunk lazy (`React.lazy`), zero imports de `src/blocos/*/index.ts` em `src/web/`, e helpers leves em `src/lib/presencas.ts`.
2. **Lint de vocabulário (`checar:termos`):** proíbe `"aluno"`, `"turma"`, `"faixa"`, `"matrícula"`, `"professor"` e `"chamada"` em `src/blocos/` e `src/encaixes/`. Mitigação: usar nomes genéricos (`presenca`, `compromisso`, `pessoa`, `grupo`, `nivel`, `primeiro_registro`) em `src/blocos/presenca/` e montar textos de tela via `t()`.
3. **Conflito de rebase com PR #42 (PES.5):** se o PES.5 for mergeado na `main` antes deste PR, haverá contato em `src/servidor/autorizacao.ts`, `src/servidor/app.ts`, `src/lib/sanitizar-sentry.ts`, `src/web/rotas.tsx` e possivelmente `src/web/blocos.tsx`. Mitigação: executar `git fetch origin && git rebase origin/main` antes de abrir o PR, preservando integralmente as duas entregas e rodando todas as 9 verificações após o rebase.
4. **Concorrência no envio da fila local:** usar `adicionarNaFila` para todo o lote antes de chamar `enviarAgora()` (evitando N disparos concorrentes que `useFila().adicionar()` faria item a item) e tratar `puladoPorTrava` com nova tentativa curta.
5. **Testes existentes de implantação (`3 de 4` / `0 de 4`):** o novo passo de implantação altera o denominador para `5` nos espaços com `presenca` ligada (e `4 de 5` no espaço demo A, que já tem presença semeada). Atualizaremos todas as assertivas afetadas preservando integralmente as verificações.
