# Decisão: Checklist de implantação (NUC.7)

- **Data:** 2026-11-27
- **Card:** NUC.7 (`t_fba6db1e`), requisito NUC-04
- **Status:** Aprovada

## Decisões confirmadas antes da implementação

1. **Passo de alunos (`pessoas.clientes_com_responsaveis`):** Opção 1A (criança com vínculo ativo hoje no fuso do espaço em `public.vinculos` e relação em `public.relacoes` com responsável que possua `telefone IS NOT NULL`).
2. **Seed (`scripts/seed-demo.ts`):** Opção 2A (sem alterações no seed; `espacoA` fica em `"Implantação: 3 de 4"` para o dono). Assertivas de `"Nada marcado para hoje"` do dono são atualizadas para o cartão, mantendo `"Nada marcado para hoje"` verificado para `equipe` e para um espaço com tudo concluído.
3. **Links:** `/locais` para locais; `/demo/grupos` somente quando `demoBlocos === true`; sem link para alunos com responsáveis até a PES.4; orientação inline na tela para instalar o app.
4. **Conclusão:** `POST /api/nucleo/implantacao/concluir` com reconferência no servidor e índice único parcial `ON CONFLICT DO NOTHING`, com teste de duas chamadas simultâneas.

## 1. Objetivo

Permitir que o dono do espaço saiba, desde o primeiro acesso, o que falta configurar e por que cada passo importa, até o espaço estar pronto para operar. O estado de cada passo é sempre calculado a partir dos dados reais do espaço (nunca marcado à mão), desaparece do Hoje quando completo e registra uma única vez o marco `nucleo.implantacao_concluida` no histórico de eventos.

## 2. Contrato do passo e registro por bloco (zero ciclo)

Seguindo o padrão de `src/encaixes/`, `src/ganchos/` e `src/rotinas/`, cada bloco declara seus passos no próprio `config.ts`, e o agregador fica fora de `src/blocos/`:

- **Tipos (`src/implantacao/tipos.ts`):**
  - `ContextoPassoSql`: `{ espacoId: string; hojeLocalSql: SQL }` (referência à coluna `base.hoje_local` da CTE de data local do espaço).
  - `PassoImplantacao`:
    ```ts
    export interface PassoImplantacao {
      id: string
      bloco: BlocoId
      ordem: number
      texto: (t: FuncaoTradutorTermos) => string
      motivo: (t: FuncaoTradutorTermos) => string
      link: string | null
      linkDemo?: boolean
      orientacao?: (t: FuncaoTradutorTermos) => string
      condicaoSql: (ctx: ContextoPassoSql) => SQL
      // Atalho reutilizável para testes isolados de um único passo (executa a mesma condicaoSql).
      concluido: (contexto: ContextoAvaliacaoPasso) => Promise<boolean>
    }
    ```
- **Declarações por bloco (sem import entre blocos):**
  - `src/blocos/agenda/config.ts`: `PASSOS_IMPLANTACAO_AGENDA` (`agenda.locais`, `agenda.grupos`).
  - `src/blocos/pessoas/config.ts`: `PASSOS_IMPLANTACAO_PESSOAS` (`pessoas.clientes_com_responsaveis`).
  - `src/blocos/nucleo/config.ts`: `PASSOS_IMPLANTACAO_NUCLEO` (`nucleo.app_instalado`).
  - Blocos futuros (`equipe`, `documentos`, `presenca`) adicionarão seus passos nos seus próprios `config.ts` nos cards `EQP.1`, `DOC.3` e `PRE.2`.
- **Agregador e avaliador (`src/implantacao/index.ts`):**
  - Reúne `PASSOS_IMPLANTACAO_PRODUCAO` em ordem estável (`ordem`, depois `id`).
  - Filtra apenas passos cujo `bloco` está em `espaco.blocosLigados` (`nucleo` sempre ligado). Assim, o total `N` é dinâmico (hoje 4 quando `nucleo`, `agenda` e `pessoas` estão ligados; cai automaticamente se algum bloco estiver desligado e sobe quando novos blocos declararem passos).
  - Expõe `avaliarImplantacao(tx, contexto, passos?)` e `criarEncaixeImplantacao(passos?)`.
- **Encaixe do Hoje (`src/encaixes/index.ts`):**
  - Registra `criarEncaixeImplantacao()` em `ENCAIXES_PRODUCAO` fora de `src/blocos/`, evitando qualquer dependência circular `nucleo -> implantacao -> agenda/pessoas -> nucleo`.
  - Mantém `tests/ciclos-blocos.test.ts` limpo.

## 3. Passos implementados agora (4 passos)

Todos os textos e motivos são montados exclusivamente por `t()` (`src/lib/dicionario.ts`), mantendo `pnpm checar:termos` sem vocabulário fixo de nicho em `src/blocos/` e `src/encaixes/`. A concordância de gênero no plural usa o artigo retornado por `t(chave, { artigo: true })` (se começa com `"a "`, feminino; caso contrário, masculino).

| Ordem | ID | Bloco | Texto (em `artes-marciais`) | Motivo (em `artes-marciais`) | Regra SQL (`condicaoSql`) | Link |
|---|---|---|---|---|---|---|
| 10 | `agenda.locais` | `agenda` | `Cadastrar locais de aula` (`t('local', { plural: true })`) | `Sem locais de aula, não dá para organizar onde acontecem as aulas` | `EXISTS (SELECT 1 FROM public.locais l WHERE l.espaco_id = $espacoId AND l.ativo = true)` | `/locais` |
| 20 | `agenda.grupos` | `agenda` | `Cadastrar turmas` (`t('grupo', { plural: true })`) | `Sem turmas cadastradas, não dá para fazer a chamada` | `EXISTS (SELECT 1 FROM public.grupos g WHERE g.espaco_id = $espacoId AND (g.fim_em IS NULL OR g.fim_em > base.hoje_local))` | Ver ponto em aberto #3 (`/demo/grupos` em demo ou `null` fora de demo) |
| 30 | `pessoas.clientes_com_responsaveis` | `pessoas` | `Cadastrar alunos com responsáveis` | `Sem alunos com responsáveis e telefone, não dá para enviar avisos para a família` | Ver ponto em aberto #1 (proposta principal: criança com vínculo ativo hoje em `public.vinculos` E relação em `public.relacoes` com responsável que tem `telefone IS NOT NULL`) | `null` até existir tela de PES.4 |
| 40 | `nucleo.app_instalado` | `nucleo` | `Instalar o app no celular` | `Com o app na tela inicial, abrir a chamada leva um toque e funciona mesmo sem sinal` | `EXISTS (SELECT 1 FROM public.eventos e WHERE e.espaco_id = $espacoId AND e.tipo = 'nucleo.app_instalado' AND e.alvo_tipo = 'usuario')` | `null` (orientação inline na tela `/implantacao`) |

### Detalhe do passo `agenda.grupos`

Um grupo é considerado ativo para a implantação quando pertence ao espaço e ainda não encerrou (`fim_em IS NULL OR fim_em > hoje_local`), coerente com AGD.2 e PES.3 (um grupo criado com início agendado para os próximos dias já conta como turma cadastrada).

### Detalhe do passo `pessoas.clientes_com_responsaveis` (Ponto em aberto #1)

Duas opções possíveis no estado atual do banco (PES.2 e PES.3 já em `main`):

- **Opção 1A (proposta principal):** existe pessoa `p` no espaço com vínculo ativo hoje (`public.vinculos v` com `v.pessoa_id = p.id AND v.inicio_em <= base.hoje_local AND (v.fim_em IS NULL OR v.fim_em > base.hoje_local)`) **e** relação em `public.relacoes r` (`r.pessoa_id = p.id`) apontando para responsável `resp` em `public.pessoas` com `resp.telefone IS NOT NULL`. Alinha com a definição de "aluno ativo" da PES.3 e com o cenário de teste do card.
- **Opção 1B (mais branda):** exige apenas `public.relacoes r` + `public.pessoas resp` com `resp.telefone IS NOT NULL` (sem exigir vínculo em `public.vinculos`), caso o dono cadastre o aluno antes de vinculá-lo a uma turma.

## 4. Consulta SQL única (sem N+1)

Em vez de executar uma consulta por passo, `avaliarImplantacao` combina todos os passos elegíveis do espaço em **uma única instrução SQL `SELECT`** executada dentro da transação da requisição (sob RLS do papel `app_usuario`):

```sql
WITH base AS (
  SELECT ($agoraIso::timestamptz AT TIME ZONE e.fuso)::date AS hoje_local
  FROM public.espacos e
  WHERE e.id = $espacoId::uuid
)
SELECT
  (<condicaoSql_passo_0>) AS p_0,
  (<condicaoSql_passo_1>) AS p_1,
  (<condicaoSql_passo_2>) AS p_2,
  (<condicaoSql_passo_3>) AS p_3,
  EXISTS (
    SELECT 1 FROM public.eventos e
    WHERE e.espaco_id = $espacoId::uuid
      AND e.tipo = 'nucleo.implantacao_concluida'
  ) AS concluida_registrada
FROM base
```

### Contagem planejada de consultas SQL por requisição

- **Cartão no Hoje (`GET /api/hoje`):**
  - Para `dono` / `rahz`: **1 consulta SQL** para os dados do espaço em `executarEncaixesHoje` + **1 consulta SQL** do encaixe `nucleo.implantacao` (sem contar o `SET LOCAL` da transação RLS) = **2 consultas no total, 1 única consulta para todo o checklist**.
  - Para `equipe`: `papelMinimo: 'dono'` filtra o encaixe antes de executá-lo = **0 consultas do checklist**.
- **Tela `/implantacao` (`GET /api/nucleo/implantacao`):**
  - Como o `WITH base` também traz `e.fuso`, `e.pacote_id` e `e.dicionario` na mesma CTE, a rota inteira faz **1 única consulta SQL** no banco de negócio (além do `SET LOCAL` da transação e da conferência de sessão/espaço do middleware).
- Mediremos e reportaremos a contagem real observada nos testes instrumentados no PR.

## 5. Banco de dados: índices únicos parciais em `public.eventos`

Nova migration `drizzle/0043_eventos_implantacao_unicos.sql` (espelhada em `src/blocos/nucleo/esquema.ts` para manter zero drift em `tests/banco/esquema.test.ts`):

1. **App instalado (1 por usuário por espaço):**
   ```sql
   CREATE UNIQUE INDEX eventos_app_instalado_unico_uidx
     ON public.eventos (espaco_id, alvo_id)
     WHERE tipo = 'nucleo.app_instalado' AND alvo_tipo = 'usuario';
   ```
2. **Implantação concluída (1 por espaço):**
   ```sql
   CREATE UNIQUE INDEX eventos_implantacao_concluida_unica_uidx
     ON public.eventos (espaco_id)
     WHERE tipo = 'nucleo.implantacao_concluida';
   ```

Observações de segurança e permissões:
- A tabela `public.eventos` já tem `CHECK (pessoa_id IS NOT NULL OR alvo_id IS NOT NULL)` (migration `0029`), trigger `eventos_autoria_confiavel` (que fixa `ator_id = app.usuario_id` e `ocorrido_em = clock_timestamp()`), e `GRANT SELECT, INSERT` para `app_usuario` sob RLS por `espaco_id`.
- Nenhuma função `SECURITY DEFINER`, nenhuma nova tabela e nenhum novo privilégio de banco são necessários.
- Para os dois eventos, a inserção usa `ON CONFLICT DO NOTHING` (`registrarEventoIdempotente` em `src/blocos/nucleo/eventos.ts`), validando a entrada com o mesmo `esquemaEvento` (incluindo `dadosPermitidos` contra chaves pessoais como `nome`, `telefone`, `email`, `texto`).

## 6. Evento `nucleo.app_instalado` (PWA em modo instalado)

- **Rota:** `POST /api/nucleo/app-instalado`
  - Classificação em `CLASSIFICACAO_ROTAS`: `{ bloco: 'nucleo', papelMinimo: 'equipe' }` (qualquer membro do espaço que abrir o app instalado no celular conta para o passo).
  - Corpo vazio (nenhum dado pessoal enviado).
  - Grava `public.eventos`:
    - `tipo`: `'nucleo.app_instalado'`
    - `pessoaId`: `null`
    - `alvoTipo`: `'usuario'`
    - `alvoId`: `contexto.usuarioId`
    - `dados`: `{ modo: 'standalone' }` (zero PII).
  - Com `ON CONFLICT DO NOTHING` sobre `eventos_app_instalado_unico_uidx`: primeira chamada insere (`{ registrado: true }`), chamadas seguintes no mesmo espaço+usuário não duplicam (`{ registrado: false }`).
- **Detecção no cliente (`src/web/rotas.tsx`):**
  - Ao carregar um espaço autenticado e online, verifica `window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true`.
  - Se verdadeiro, dispara `POST /api/nucleo/app-instalado` no máximo uma vez por aba/sessão por `${usuarioId}:${espacoId}` (memoizado em `sessionStorage`), falhando em silêncio se a rede oscilar (será tentado novamente na próxima abertura).
  - Após sucesso com `registrado: true`, invalida as queries `['hoje', espaco.id]` e `['implantacao', espaco.id]` no React Query.

## 7. Evento `nucleo.implantacao_concluida` (Ponto em aberto #4)

Como `GET /api/hoje` roda em transação somente leitura (`comTransacaoSomenteLeitura`), ele não pode gravar o evento diretamente.

- **Proposta principal (confirmar):** rota de escrita `POST /api/nucleo/implantacao/concluir`
  - Classificação em `CLASSIFICACAO_ROTAS`: `{ bloco: 'nucleo', papelMinimo: 'dono' }`.
  - Em uma transação de escrita (`comTransacao`), chama `avaliarImplantacao` novamente no servidor (nunca confia no cliente).
  - Se `total > 0 && concluidos === total`, tenta `INSERT INTO public.eventos ... ON CONFLICT DO NOTHING` com:
    - `tipo`: `'nucleo.implantacao_concluida'`
    - `pessoaId`: `null`
    - `alvoTipo`: `'espaco'`
    - `alvoId`: `contexto.espacoId`
    - `dados`: `{ totalPassos: total, passos: passos.map((p) => p.id) }` (zero PII).
  - Retorna `{ concluida: true, registradaAgora: boolean }` (ou `409 Conflict` / `{ concluida: false, registradaAgora: false }` com `200`? Proposta: `200 { concluida: false, registradaAgora: false }` para evitar ruído de erro de rede se o estado mudou entre leitura e envio, mantendo validação estrita no servidor).
  - **Acionamento pelo navegador:**
    - Quando `GET /api/hoje` (para `dono`/`rahz`) detecta `total > 0 && concluidos === total && !concluidaRegistrada`, o cartão já não é exibido e a resposta inclui o sinal opcional `implantacaoConcluidaPendente: true` (sem consulta SQL extra).
    - `src/web/hoje.tsx` e `src/web/implantacao.tsx`, ao receberem esse sinal (com `concluida && !concluidaRegistrada`), disparam `POST /api/nucleo/implantacao/concluir` uma vez por `espaco.id` (guardado por `useRef`).
  - **Por que não a rotina diária (`app_sistema`):** atrasaria o registro em até 24h (quebrando a verificação imediata do CA4 após concluir o último passo) e exigiria conceder `SELECT` ao papel `app_sistema` em tabelas de pessoas/relações/vínculos/locais, ampliando desnecessariamente a superfície do agendador.
  - **Concorrência:** duas chamadas simultâneas (ou duas abas abertas ao mesmo tempo) disputam o índice único parcial `eventos_implantacao_concluida_unica_uidx`; apenas 1 linha é gravada em `public.eventos`.

## 8. Rotas, UI, Hoje e Sentry

### Rotas de API novas

Para evitar ciclos entre `src/blocos/nucleo` e `src/implantacao` (que importa `agenda` e `pessoas`):
- `POST /api/nucleo/app-instalado` vive em `src/blocos/nucleo/rotas.ts` (usa apenas `nucleo`).
- `GET /api/nucleo/implantacao` e `POST /api/nucleo/implantacao/concluir` são registradas em `src/implantacao/rotas.ts` e montadas em `src/servidor/app.ts` (mesmo nível de composição de `GET /api/hoje`).
- Classificação obrigatória em `src/servidor/autorizacao.ts`:
  - `'GET /api/nucleo/implantacao': { bloco: 'nucleo', papelMinimo: 'dono' }`
  - `'POST /api/nucleo/implantacao/concluir': { bloco: 'nucleo', papelMinimo: 'dono' }`
  - `'POST /api/nucleo/app-instalado': { bloco: 'nucleo', papelMinimo: 'equipe' }`

### Cartão no Hoje (`nucleo.implantacao`)

- `papelMinimo: 'dono'`, `prioridade: 10`, `bloco: 'nucleo'`.
- Quando `concluidos < total`:
  - `titulo`: `Implantação: ${concluidos} de ${total}`
  - `conteudo`: `{ tipo: 'texto', mensagem: ... }` indicando quantos passos faltam para deixar o espaço pronto para usar (com `t('espaco', { artigo: true })`).
  - `acao`: `{ rotulo: 'Ver passos da implantação', destino: '/implantacao' }`.
- Quando `concluidos === total` (ou `total === 0`): retorna `[]` (o cartão some do Hoje).
- Quando `papel === 'equipe'`: não executa.

### Tela `/implantacao` (`src/web/implantacao.tsx`)

- Carregamento preguiçoso (`React.lazy`) no roteador (`src/web/rotas.tsx`), registrada em `REGISTRO_BLOCOS.nucleo.rotas` com `papelMinimo: 'dono'`.
- Acesso restrito a `dono`/`rahz`: `equipe` vê a tela padrão de acesso restrito sem disparar `GET /api/nucleo/implantacao`.
- Os 4 estados obrigatórios:
  1. **Carregando:** skeleton acessível (`aria-busy="true"`).
  2. **Sem conexão / erro:** mensagem clara com botão `Tentar de novo` (`min-h-11`).
  3. **Implantação concluída (vazio de pendências):** confirmação `"Implantação concluída"` com resumo dos passos concluídos e link de volta para `/hoje`.
  4. **Lista de passos:** cabeçalho `"Implantação: X de N"`, barra de progresso acessível, e cada passo com status (Concluído / Pendente), texto, motivo (ex.: `"Sem turmas cadastradas, não dá para fazer a chamada"`), e botão/link ou orientação inline (no caso de instalar o app).
- Responsividade: testada em `375px` de largura e texto em `200%`, zero overflow horizontal, todos os alvos clicáveis `>= 44px` (`min-h-11`).

### Histórico de eventos e rótulo `"Implantação concluída"`

- Criar ou expor mapa de rótulos amigáveis de eventos do núcleo (`ROTULOS_EVENTO_NUCLEO` em `src/lib/implantacao.ts`), mapeando `'nucleo.implantacao_concluida'` -> `'Implantação concluída'` e `'nucleo.app_instalado'` -> `'App instalado'`.
- A tela `/implantacao` também exibe o marco `"Implantação concluída"` (com data/hora local quando já registrado) e o teste verifica diretamente em `public.eventos` a existência de exatamente 1 registro `'nucleo.implantacao_concluida'`.

### Sanitizador do Sentry (`src/lib/sanitizar-sentry.ts`)

Adicionar à lista `SEGMENTOS_ROTA_PERMITIDOS`:
- `'implantacao'`
- `'concluir'`
- `'app-instalado'`

## 9. Impacto no seed de demonstração e testes existentes (Ponto em aberto #2)

Como NUC.7 registra o **primeiro encaixe real em `ENCAIXES_PRODUCAO`**, há um impacto direto em testes existentes que hoje assumem `ENCAIXES_PRODUCAO === []` e `"Nada marcado para hoje"` para `donoA` no espaço demo (`espacoA`):

- `src/encaixes/hoje.test.ts` (assertiva `expect(ENCAIXES_PRODUCAO).toEqual([])` e `cartoes: []` para `donoA`)
- `src/blocos/nucleo/criar-espaco.test.ts` (`GET /api/hoje` do dono da escola recém-criada espera `cartoes: []`, passará a retornar o cartão `"Implantação: 0 de 4"`)
- `e2e/criar-espaco.spec.ts` (dono da escola nova `"Judô Teste"` passará a ver `"Implantação: 0 de 4"` em vez de `"Nada marcado para hoje"`)
- `e2e/hoje.spec.ts` e `e2e/autenticacao.spec.ts` (usam `donoA` em `espacoA` e hoje esperam `"Nada marcado para hoje"`)

Duas opções para `scripts/seed-demo.ts`:

- **Opção 2A (recomendada):** manter `seed-demo.ts` **sem** `nucleo.app_instalado` em `espacoA`. Assim `espacoA` fica naturalmente em `"Implantação: 3 de 4"` (locais, turmas e alunos com responsáveis já existem; falta instalar o app), tornando o cartão imediatamente visível para `donoA` na demonstração e mantendo `eventos.test.ts` intacto. Atualizamos as assertivas de `donoA` em `hoje.test.ts`, `e2e/hoje.spec.ts` e `e2e/autenticacao.spec.ts` (mantendo o teste de `"Nada marcado para hoje"` com `equipeA` e com espaço de implantação concluída).
- **Opção 2B:** semear `nucleo.app_instalado` e `nucleo.implantacao_concluida` em `espacoA` e `espacoB` no `seed-demo.ts`. Assim `espacoA` nasce 100% implantado (`4 de 4`), o cartão não aparece para `donoA` na demo (preservando `"Nada marcado para hoje"` em `e2e/hoje.spec.ts` e `e2e/autenticacao.spec.ts`), enquanto espaços novos criados via NUC.5 nascem em `"0 de 4"`. Exige ajustar a contagem fixa de 3 eventos em `src/blocos/nucleo/eventos.test.ts` e `ENCAIXES_PRODUCAO` em `hoje.test.ts` / `criar-espaco.*`.

## 10. Links dos passos sem tela definitiva (Ponto em aberto #3)

Hoje em `main`:
- `agenda.locais`: tem tela real (`/locais`).
- `agenda.grupos`: tem tela apenas em modo demo (`/demo/grupos`, bloqueada fora de `demoBlocos`).
- `pessoas.clientes_com_responsaveis`: ainda não tem tela (será PES.4).
- `nucleo.app_instalado`: não é uma tela de cadastro; é uma ação do navegador do celular.

Proposta:
- `agenda.locais`: link `/locais`.
- `agenda.grupos`: `link: '/demo/grupos'` com `linkDemo: true` (a tela `/implantacao` só renderiza o link clicável quando `demoBlocos === true`; fora do modo demo exibe apenas o passo e o motivo sem link quebrado).
- `pessoas.clientes_com_responsaveis`: `link: null` até a entrega da tela da PES.4.
- `nucleo.app_instalado`: `link: null` com orientação inline (`"No navegador do celular, toque em Compartilhar ou no menu e escolha Adicionar à tela inicial."`).

## 11. Plano de testes e matriz critério -> evidência

| Critério de aceite | Evidência planejada |
|---|---|
| 1. Em espaço novo, o Hoje do dono mostra `"Implantação: 0 de N"` (`N` = passos registrados) com link para `/implantacao` | Teste de integração (`src/implantacao/implantacao.test.ts`) + `criar-espaco.test.ts` + E2E (`e2e/implantacao.spec.ts` criando espaço novo e verificando cartão e link no `/hoje`) |
| 2. Cada passo da lista mostra o motivo, ex.: `"Sem turmas cadastradas, não dá para fazer a chamada"` | Teste de integração de `GET /api/nucleo/implantacao` (incluindo troca de termo no dicionário) + E2E em `/implantacao` verificando o texto literal |
| 3. Criar a primeira turma faz `"Cadastrar turmas"` mudar para concluído automaticamente, sem marcar à mão | Teste de integração + E2E: cria grupo via API/tela em espaço novo e verifica progresso subir e o passo virar concluído automaticamente |
| 4. Quando todos os passos estão concluídos, o cartão some do Hoje e o histórico registra `"Implantação concluída"` uma única vez | Teste de integração (incluindo 2 chamadas concorrentes a `POST /api/nucleo/implantacao/concluir` gerando exatamente 1 evento) + E2E completando todos os 4 passos (incluindo `standalone` simulado) |

Testes adicionais obrigatórios:
- **Contagem de SQL:** teste instrumentado comprovando 1 consulta SQL para o checklist no Hoje e 1 consulta SQL em `GET /api/nucleo/implantacao`, e 0 consultas do checklist para `equipe`.
- **Autorização e isolamento:** `equipe` recebe `403` em `GET /api/nucleo/implantacao` e `POST /api/nucleo/implantacao/concluir`, não vê o cartão no `/hoje`, e vê acesso restrito em `/implantacao` sem disparar requisição; `equipe` consegue chamar `POST /api/nucleo/app-instalado`; dados do espaço B nunca satisfazem passos do espaço A (RLS).
- **Idempotência de `app_instalado`:** 2 chamadas simultâneas do mesmo usuário gravam 1 evento; zero PII em `dados`.
- **Responsividade e acessibilidade (E2E):** `/implantacao` em `375px` e fonte `200%` com `0` overflow horizontal.
- **Sentry:** teste unitário de `normalizarCaminhoRota` para `/implantacao`, `/api/nucleo/implantacao`, `/api/nucleo/implantacao/concluir` e `/api/nucleo/app-instalado`.
- **Bundle:** medir e comparar com a base de `origin/main` (`193.11 KB gzip`, teto `200 KB`), garantindo tela `/implantacao` em chunk lazy separado.

## 12. Riscos e mitigações

- **Ciclo entre blocos:** evitado mantendo `src/implantacao/` e `src/encaixes/` fora de `src/blocos/`. Cada bloco exporta apenas seus próprios passos em `config.ts`.
- **Estouro do teto do bundle inicial (200 KB gzip, hoje em 193.11 KB):** a tela `/implantacao` será carregada via `React.lazy`, e a detecção de `standalone` + gatilho de conclusão no Hoje usarão apenas poucos bytes de código puro sem dependências novas.
- **Vazamento de segredos em testes (Gitleaks):** qualquer env de teste usará apenas valores sintéticos de baixa entropia (`'x'.repeat(40)` e `'re_' + 'x'.repeat(20)`).
- **Descasamento de schema Drizzle vs SQL:** ambos os índices únicos parciais serão declarados em `src/blocos/nucleo/esquema.ts` e na migration `0043`, validados por `tests/banco/esquema.test.ts` e `pnpm test:isolamento`.
