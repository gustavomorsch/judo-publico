# Decisão: Tela de contas a pagar (DIN.14)

- **Data:** 2026-12-18
- **Card:** DIN.14 (`t_b2eb4140`), bloco `dinheiro`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** Papel (dinheiro)
- **Relacionadas:** DIN.13 (`2026-12-14-contas-a-pagar.md`), DIN.12 (`2026-12-12-categorias-e-lancamentos.md`), DIN.15 (`2026-12-17-lembretes-de-pagamento.md`).

## 1. Objetivo

Permitir que o dono veja na tela `/contas` ("Contas a pagar") as contas vencidas em destaque no topo e as contas dos próximos 30 dias em ordem de vencimento, crie novas contas (favorecido por pessoa, organização ou texto livre), registre pagamentos integrais com tratamento explícito de conflito (`409`), receba o lembrete na véspera no Hoje (`"Conta a pagar amanhã: Aluguel da sede"`) e mantenha tudo inacessível e oculto no menu para o papel equipe.

## 2. Decisões técnicas

### 2.1 Filtro de 30 dias e enriquecimento na `GET /api/contas-pagar`

- **Escolha:** filtrar os próximos 30 dias no servidor por parâmetro opcional de consulta `escopo` (`proximos_30_dias | pagas | todas`, padrão `todas` para compatibilidade retroativa com a DIN.13), devolvendo também `hoje`, `ate` (`hoje + 30 dias`), `fuso`, `categoriaNome`, `favorecidoNome` e `pagamento`.
- **Por quê:**
  1. Como a lista é paginada em 100 itens por vencimento crescente, filtrar apenas no navegador faria contas pagas antigas ocuparem a página 0 e esconderem contas vencidas ou a vencer nos próximos 30 dias.
  2. Calcular `hoje` e `ate` no servidor com `lerConfiguracaoEspacoNoBanco` e `agora` injetável evita depender do relógio ou fuso do dispositivo do usuário e torna os testes determinísticos.
  3. Resolver `favorecidoNome` em lote usando as portas públicas `listarNomesPessoasNoBanco` e `listarOrganizacoesNoBanco` de `src/blocos/pessoas/index.ts` evita consultas N+1 no navegador e respeita a fronteira entre blocos.
- **Segurança:** `somenteDono` permanece em todas as rotas de `/api/contas-pagar` e `/api/demo/contas-pagar`, com testes provando `403` para `equipe` inclusive em `?escopo=proximos_30_dias` e `?escopo=pagas`. Nenhuma rota nova nem migration foi criada.

### 2.2 Tela `/contas`, menu e sanitização Sentry

- **Registro e menu:** rota `/contas` registrada em `REGISTRO_BLOCOS.dinheiro` (`src/web/blocos.tsx`) com `label: 'Contas a pagar'` e `papelMinimo: 'dono'`, carregada sob demanda via `React.lazy` em `src/web/rotas.tsx` sob `<ConteudoComEspaco papelMinimo="dono">` e `<GuardaBloco bloco="dinheiro">`. Com isso, o papel `equipe` não vê o link no menu `"Funções do espaço"` e recebe bloqueio sem disparar `/api/contas-pagar` ao acessar a URL diretamente.
- **Sanitização Sentry:** segmento `'contas'` adicionado a `SEGMENTOS_ROTA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts`.
- **Isolamento do bundle:** `src/web/contas-pagar.tsx` importa apenas de `@/components/ui/`, `@/lib/`, `./espacos-api`, `lucide-react`, `@tanstack/react-query` e `react`, nunca do `index.ts` de um bloco.
- **Fluxos e estados da tela:**
  - Quatro estados explícitos: esqueleto em `isPending`, erro em `role="alert"` com botão `"Tentar de novo"` (nunca mascarado como lista vazia), estado vazio por filtro com ação seguinte e lista em sucesso.
  - Em `"Próximos 30 dias"`, contas vencidas (`situacao === 'aberta'` e `vencimento < hoje`) aparecem no topo em seção dedicada `"Contas vencidas"` com borda/fundo `destructive`, ícone `AlertTriangle` e texto explícito (`Vencida há 1 dia` / `N dias`), seguidas pela seção `"A vencer nos próximos 30 dias"` em ordem crescente de vencimento.
  - Criação de conta exige exatamente um favorecido entre `"Organização"` (busca por nome sobre `/api/organizacoes`), `"Pessoa"` (busca via `/api/pessoas/lista?situacao=todos&limite=50&busca=...`, mantendo o seletor estável durante a digitação com `placeholderData`) ou `"Texto livre"`, categoria de despesa ativa, valor positivo, vencimento e opção de recorrência mensal.
  - Baixa inline pré-preenche o valor integral, forma (`Pix` padrão) e data de hoje do espaço (`montarPagoEmIso` com offset `-03:00`). Conflito `409` (valor parcial, excedente ou conta já paga) aparece em `role="alert"` preservando os dados digitados e sem marcar sucesso.
  - Contas originais recorrentes ativas oferecem `"Desativar recorrência"` (`PATCH /api/contas-pagar/:id/recorrencia`).
  - Layout móvel em 375 px sem rolagem horizontal, alvos de toque de pelo menos 44 px (`min-h-11`), uso exclusivo de tokens semânticos do tema e quebra segura (`min-w-0`, `wrap-anywhere`) para nomes longos sem espaço.

### 2.3 Encaixe do Hoje (`dinheiro.contas_amanha`)

- Criado `src/blocos/dinheiro/encaixes.ts` (`ENCAIXES_DINHEIRO`), exportado por `src/blocos/dinheiro/index.ts` e registrado em `ENCAIXES_PRODUCAO` (`src/encaixes/index.ts`).
- `papelMinimo: 'dono'` (dono e `rahz` recebem; o motor do Hoje ignora o encaixe para `equipe` antes de consultar o banco, reforçado pela RLS de `contas_pagar`).
- Calcula amanhã com `somarDiasIso(ctx.dataHoje, 1)`, tratando viradas de mês, ano bissexto e virada de ano, e filtra apenas `situacao = 'aberta'`.
- Para 1 conta aberta vencendo amanhã, devolve um cartão com título `"Conta a pagar amanhã: <nome>"` (ex.: `"Conta a pagar amanhã: Aluguel da sede"`), valor formatado e link `"Ver contas a pagar"` para `/contas`. Quando houver 2 ou mais contas no mesmo vencimento, agrupa num único cartão de lista onde cada item preserva `"Conta a pagar amanhã: <nome>"`.

### 2.4 Seed de demonstração

- Acrescentada a organização `"Federação de Judô do RJ"` (`tipo: 'outra'`) nos dois espaços em `scripts/seed/pessoas.ts`, com IDs determinísticos `DEMO_IDS.organizacaoFederacaoA` e `DEMO_IDS.organizacaoFederacaoB` em `scripts/seed/tipos.ts`.

## 3. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: A tela mostra as contas dos próximos 30 dias em ordem de vencimento, com as vencidas no topo, em destaque | `src/blocos/dinheiro/contas-pagar.test.ts` (`GET /api/contas-pagar filtra próximos 30 dias com vencidas no topo...`), `src/web/contas-pagar.test.tsx` (`CA1: ordena contas dos próximos 30 dias com as vencidas no topo em destaque`) e `e2e/contas-pagar.spec.ts` |
| CA2: Criar a conta "Federação" escolhendo a organização "Federação de Judô do RJ" grava a conta com esse favorecido | `src/web/contas-pagar.test.tsx` (`CA2: cria conta "Federação" escolhendo organização "Federação de Judô do RJ"...`) e `e2e/contas-pagar.spec.ts` (criação pela tela com confirmação no banco via `expect.poll`) |
| CA3: Na véspera do vencimento, o Hoje do dono mostra "Conta a pagar amanhã: Aluguel da sede" | `src/encaixes/hoje.test.ts` (`DIN.14 CA3: na véspera do vencimento...` e teste de virada de mês/múltiplas contas/isolamento) e `e2e/contas-pagar.spec.ts` com relógio simulado em `2026-06-04` |
| CA4: A equipe não vê o menu "Contas a pagar" | `src/web/contas-pagar.test.tsx` (`CA4: dono vê o menu "Contas a pagar" e equipe não vê o menu...`), `src/blocos/dinheiro/contas-pagar.test.ts` (`403` da equipe na API) e `e2e/contas-pagar.spec.ts` (equipe sem cartão no Hoje, sem link no menu e com `403` na API) |

## 4. Decisões para o Gustavo

1. **Filtro de 30 dias na API com retrocompatibilidade:** adicionamos `escopo=proximos_30_dias | pagas | todas` (padrão `todas`) e enriquecimento em lote (`categoriaNome`, `favorecidoNome`, `pagamento`, `hoje`, `ate`, `fuso`) na `GET /api/contas-pagar`, evitando problemas de paginação com histórico antigo de contas pagas e eliminando dependência do relógio do navegador.
2. **Sem migration:** o card não exigiu alteração de schema nem migration `0116`.
3. **Múltiplas contas vencendo amanhã no Hoje:** 1 conta exibe cartão direto `"Conta a pagar amanhã: <nome>"`; 2 ou mais contas no mesmo dia agrupam num cartão de lista `"Contas a pagar amanhã (N)"` mantendo `"Conta a pagar amanhã: <nome>"` em cada item, para não poluir o Hoje.
4. **Organização de demonstração:** incluímos `"Federação de Judô do RJ"` (`tipo: 'outra'`) nos dois espaços do seed (`scripts/seed/pessoas.ts`), preservando isolamento e idempotência.
5. **Dependências novas:** nenhuma.

## 5. Fora do escopo

- Anexar boleto ou comprovante.
- Pagamento parcial ou edição de vencimento (mantidas as regras da DIN.13).

## 6. Verificação local

Base: `origin/main` (`23bb3b64dc177541fde69bd44238b9b86d05a4e3`). Todos os comandos abaixo rodaram no Mac em `/Users/gustavomorsch/Projects/judo-wt/din14` via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado (0 erros, 0 avisos) |
| `pnpm checar:termos` | Aprovado |
| `pnpm checar:tabelas` | Aprovado (43 tabelas verificadas no schema `public`) |
| `pnpm test` | 183 arquivos (1.097 testes) verificados: 162 arquivos na rodada completa `--maxWorkers=2`, mais os 21 arquivos que atingiram timeout de 10/15 s no PGlite reexecutados isoladamente (`4/4` em componente/seed e `16/16` com `--maxWorkers=1 --testTimeout=30000 --hookTimeout=30000`, além de `isolamento.test.ts` `6/6`) |
| `pnpm test:isolamento` | 23 arquivos (106 testes) verificados: 20 arquivos em `--maxWorkers=1`, mais `papeis-auth.test.ts` (`3/3`), `papeis-sistema.test.ts` (`8/8`) e `isolamento.test.ts` (`6/6` com `--testTimeout=30000`) |
| `pnpm build` | Aprovado, sem variáveis de ambiente |
| `pnpm tamanho` | Aprovado (206,58 KB gzip, teto de 250 KB) |
| `pnpm test:e2e` | 98 testes verificados: `e2e/contas-pagar.spec.ts` (`2/2`), 83/98 na rodada completa `--workers=2`, mais 16/17 dos arquivos que deram timeout de 30 s reexecutados com `--workers=1` e `e2e/instalar-app.spec.ts` (`1/1` em 10,2 s com `--timeout=60000`) |

Nenhum push, abertura de PR ou merge foi realizado. Aguardando revisão independente local do SHA commitado.
