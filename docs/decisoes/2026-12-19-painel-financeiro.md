# Decisão: Painel financeiro (GES.2)

- **Data:** 2026-12-19
- **Card:** GES.2 (`t_fe30d9d9`), blocos `gestao` e `dinheiro`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** Papel (dinheiro)
- **Relacionadas:** GES.1 (`2026-12-12-catalogo-de-indicadores.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.12 (`2026-12-12-categorias-e-lancamentos.md`), DIN.13 (`2026-12-14-contas-a-pagar.md`), DIN.14 (`2026-12-18-tela-contas-a-pagar.md`).

## 1. Objetivo

Responder em uma tela (`/painel/financeiro`, restrita ao dono) se o mês está no azul ou no vermelho, em visão caixa (PR-07), mostrando o que entrou, o que saiu, o resultado, o previsto até o fim do mês, o saldo em aberto e as despesas por categoria em barras feitas em CSS, com seletor de mês e comparação lado a lado com o mês anterior.

## 2. Decisões técnicas

### 2.1 Fronteira entre blocos e consultas SQL agregadas (sem migration)

- **Escolha:** manter as consultas SQL agregadas em `src/blocos/dinheiro/painel-financeiro.ts` (exportadas por `src/blocos/dinheiro/index.ts` via `obterPainelFinanceiroNoBanco`) e orquestrar período, fuso, papel e bloqueio de bloco desligado no serviço `obterPainelFinanceiro` em `src/blocos/gestao/servico.ts`, expondo `GET /api/painel/financeiro?periodo=AAAA-MM` em `src/blocos/gestao/rotas.ts`.
- **Por quê:**
  1. Preserva a regra de fronteira entre blocos (`src/blocos/gestao` nunca consulta tabelas de `dinheiro` diretamente, apenas chama a porta pública `src/blocos/dinheiro/index.ts`).
  2. Não cria migration nem altera `BLOCOS` em `src/pacotes/tipos.ts` (sem necessidade de tocar `espacos_blocos_ligados_validos` nem `privado.alterar_bloco`).
  3. Toda a agregação roda em consultas SQL com CTEs sob `comTransacaoLeitura` (`app_usuario`, RLS ativa com `privado.pode_ver_dinheiro()`, `transaction_read_only = on`), mantendo o processamento de CPU no Worker bem abaixo de 10 ms.

### 2.2 Regras de cálculo em visão caixa (PR-07)

Todas as janelas de data usam o fuso do espaço (`espacos.fuso`, padrão `America/Sao_Paulo`), com `agora` injetável para testes determinísticos:

- **Entradas do mês:** soma de `public.recebimentos` ativos (`desfeito_em IS NULL` e `recebido_em` em `[inicio, proximoMes)` no fuso do espaço) + `public.lancamentos` (`tipo = 'receita'` e `data` em `[inicio, proximoMes)`).
- **Saídas do mês:** soma de `public.pagamentos` (`pago_em` em `[inicio, proximoMes)` no fuso do espaço) + `public.lancamentos` (`tipo = 'despesa'` e `data` em `[inicio, proximoMes)`).
- **Resultado:** `entradas - saídas` (em centavos inteiros; positivo indica "No azul", negativo indica "No vermelho", zero indica "No zero").
- **Previsto até o fim do mês:**
  - **Cobranças a vencer:** saldo restante (`valor_total_centavos - recebido_ativo`) das cobranças `aberta`/`parcial` com `vencimento >= greatest(inicio, hojeLocal)` e `vencimento <= fim`. No mês atual considera de hoje até o fim do mês; em meses passados zera naturalmente; em meses futuros soma todo o mês.
  - **Contas a pagar abertas:** soma de `public.contas_pagar` com `situacao = 'aberta'` e `vencimento` em `[inicio, fim]`, preservando contas do mês ainda não quitadas.
  - **Fechamento previsto:** `resultado + aReceber - aPagar`.
- **Em aberto no mês:** saldo restante das cobranças `aberta`/`parcial` com `vencimento` em `[inicio, proximoMes)` e parcela já vencida (`vencimento < hojeLocal`).
- **Despesas por categoria:** `UNION ALL` de `pagamentos` (via `contas_pagar.categoria_id`) e `lancamentos` (`tipo = 'despesa'`) no mês selecionado, agrupado por categoria, ordenado do maior valor para o menor (desempate por nome e ID), com percentual inteiro sobre o total de saídas do mês e o valor correspondente no mês anterior.
- **Comparação com o mês anterior:** calculada na mesma transação somente leitura usando `adicionarMesesIso(periodo, -1)`, cobrindo virada de ano (`2026-01` compara com `2025-12`). No rótulo da tela, meses do mesmo ano aparecem como `"outubro"` e viradas de ano como `"dezembro de 2025"`.

### 2.3 Segurança, autorização e sanitização

- Rota `GET /api/painel/financeiro` registrada em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`) com `{ bloco: 'dinheiro', papelMinimo: 'dono' }`, reforçada por `exigirPapel('dono')` na rota Hono, validação de papel antes da transação em `obterPainelFinanceiro` e RLS `privado.pode_ver_dinheiro()` no banco.
- `Cache-Control: no-store` em todas as respostas da rota.
- Segmentos `'painel'` e `'financeiro'` adicionados à allowlist `SEGMENTOS_ROTA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts`.
- Nada do painel aparece no Hoje nem para o papel `equipe`.

### 2.4 Tela `/painel/financeiro` e menu

- Registrada em `REGISTRO_BLOCOS.dinheiro` (`src/web/blocos.tsx`) com `{ caminho: '/painel/financeiro', label: 'Painel', papelMinimo: 'dono', tela: 'painel-financeiro' }`, carregada sob demanda via `React.lazy` em `src/web/rotas.tsx` sob `<ConteudoComEspaco papelMinimo="dono">` e `<GuardaBloco espaco={espaco} bloco="dinheiro">`.
- Importa apenas de `src/lib/`, `@/components/ui/`, `./espacos-api` e `./use-termos`, nunca de `src/blocos/`.
- Termos de nicho sempre via `t('cobranca', ...)` (mostra "Mensalidades" no pacote de artes marciais).
- Quatro estados explícitos: carregando (esqueleto), erro (`role="alert"` com `"Tentar de novo"`), vazio (mensagem clara + links para cobranças, contas a pagar e lançamentos) e sucesso.
- Barras de despesas por categoria feitas integralmente em CSS com tokens do tema (`bg-muted`, `bg-primary`), sem biblioteca de gráfico (chunk lazy de 3,89 KB gzip; pacote inicial em 207,15 KB gzip).
- Layout móvel em 375 px sem rolagem horizontal e alvos de toque de pelo menos 44 px (`min-h-11`).

### 2.5 Seed de demonstração e soma à mão conferida

Em `scripts/seed/dinheiro.ts` (com IDs determinísticos em `scripts/seed/tipos.ts`, aplicados nos dois espaços A e B), foram acrescentados cinco lançamentos avulsos idempotentes com datas derivadas de `agora` no fuso `America/Sao_Paulo`, sem alterar cobranças nem contas a pagar existentes:
- Mês atual: receita `Judogi` de R$ 2.500,00 (`${mes}-02`) e despesa `Professores` de R$ 600,00 (`${mes}-03`).
- Mês anterior: receita `Judogi` de R$ 2.200,00 (`${mesAnterior}-10`), despesa `Aluguel` de R$ 1.500,00 (`${mesAnterior}-05`) e despesa `Material` de R$ 200,00 (`${mesAnterior}-12`).

**Soma à mão conferida no Espaço A com `agora = 2026-06-15T15:00:00.000Z` (`hoje = 2026-06-15`, `mes = 2026-06`, `mesAnterior = 2026-05`):**
- **Junho de 2026 (`2026-06`):**
  - Entradas: recebimentos `recebimentoParcialA` (R$ 100,00 em 14/06) + `recebimentoLembretePagaCarlaA` (R$ 130,00 em 14/06) + lançamento receita `Judogi` (R$ 2.500,00 em 02/06) = **R$ 2.730,00**. (`recebimentoPagaA` de R$ 180,00 ocorreu 20 dias antes, em 26/05, entrando em maio.)
  - Saídas: pagamento `Conta paga de demonstração` (`Aluguel`, R$ 1.500,00 em 15/06) + lançamento `Professores` (R$ 600,00 em 03/06) + lançamento `Material` (R$ 80,00 em 15/06) = **R$ 2.180,00**.
  - Resultado: R$ 2.730,00 - R$ 2.180,00 = **R$ 550,00** ("No azul").
  - Previsto até o fim do mês: cobranças a vencer `cobrancaParcialA` (saldo R$ 62,00, vence 20/06) + `cobrancaLembreteAntesA` (R$ 180,00, vence 18/06) = **R$ 242,00** (2 cobranças); contas a pagar abertas `Aluguel da sede` (vence 05/06) = **R$ 1.500,00** (1 conta); fechamento previsto = R$ 550,00 + R$ 242,00 - R$ 1.500,00 = **-R$ 708,00**.
  - Em aberto no mês: R$ 62,00 + R$ 120,00 + R$ 180,00 + R$ 150,00 = **R$ 512,00** (4 cobranças), sendo **R$ 270,00** em atraso (2 cobranças).
  - Despesas por categoria: `Aluguel` R$ 1.500,00 (**69%**), `Professores` R$ 600,00 (**28%**), `Material` R$ 80,00 (**4%**).
- **Maio de 2026 (`2026-05`):**
  - Entradas: `recebimentoPagaA` (R$ 180,00 em 26/05) + lançamento receita `Judogi` (R$ 2.200,00 em 10/05) = **R$ 2.380,00**.
  - Saídas: lançamento `Aluguel` (R$ 1.500,00 em 05/05) + lançamento `Material` (R$ 200,00 em 12/05) = **R$ 1.700,00**.
  - Resultado: **R$ 680,00**.
  - Em aberto: `cobrancaAtrasoAntigoA` = **R$ 324,00** (1 cobrança, em atraso).
  - Despesas por categoria: `Aluguel` R$ 1.500,00 (**88%**), `Material` R$ 200,00 (**12%**).

## 3. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: O painel mostra "Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00" para o mês com esses lançamentos | `src/lib/painel-financeiro.test.ts`, `src/blocos/gestao/painel-financeiro.test.ts` (teste em PGlite real) e `src/web/painel-financeiro.test.tsx` |
| CA2: "Previsto até o fim do mês" soma as mensalidades a vencer e as contas a pagar ainda abertas | `src/blocos/gestao/painel-financeiro.test.ts`, `src/web/painel-financeiro.test.tsx` e `e2e/painel-financeiro.spec.ts` |
| CA3: O painel mostra as despesas por categoria, da maior para a menor, com o percentual de cada uma | `src/blocos/gestao/painel-financeiro.test.ts`, `src/web/painel-financeiro.test.tsx` e `e2e/painel-financeiro.spec.ts` |
| CA4: Cada número mostra o mês anterior ao lado, por exemplo "Resultado: R$ 2.920,00 (outubro: R$ 2.400,00)" | `src/lib/painel-financeiro.test.ts`, `src/blocos/gestao/painel-financeiro.test.ts` (incluindo virada de ano janeiro/dezembro), `src/web/painel-financeiro.test.tsx` e `e2e/painel-financeiro.spec.ts` |
| CA5: A equipe não vê o menu "Painel" e recebe 403 na rota | `src/servidor/autorizacao.test.ts`, `src/blocos/gestao/painel-financeiro.test.ts` (serviço + HTTP + 4 usuários), `src/web/painel-financeiro.test.tsx` e `e2e/painel-financeiro.spec.ts` |

## 4. Decisões para o Gustavo

1. **Sem migration e sem incluir `gestao` em `BLOCOS`:** a rota `GET /api/painel/financeiro` e o menu `"Painel"` ficam condicionados ao bloco `dinheiro` com `papelMinimo: 'dono'`, evitando migration desnecessária neste card.
2. **Semântica de "Previsto até o fim do mês":** cobranças a vencer consideram `vencimento >= greatest(inicio, hoje)` até o fim do mês (evitando misturar inadimplência passada com o que ainda vai vencer), enquanto contas a pagar abertas consideram todas as contas `aberta` do mês (`[inicio, fim]`), porque contas do mês ainda abertas continuam previstas para pagamento. O fechamento previsto soma `resultado + aReceber - aPagar`.
3. **Arredondamento dos percentuais das barras:** usa arredondamento inteiro (`Math.round`), seguindo o padrão de GES.1, PRE.6 e PRE.7; a soma visual pode variar em 1 ponto percentual por arredondamento (ex.: 69% + 28% + 4% = 101%).
4. **Rótulo na virada de ano:** no mesmo ano exibe o mês em minúscula (`"outubro"`); quando janeiro compara com dezembro do ano anterior, exibe `"dezembro de 2025"` para deixar explícito o ano.
5. **Dependências novas:** nenhuma.

## 5. Fora do escopo

- Painel de clientes (GES.3) e metas (GES.4), na V2.
- Visão por competência (PR-07).

## 6. Verificação local

Base: `origin/main` (`bd322943794e1c734903e88fcc6b1bc16b769d85`). Todos os comandos abaixo rodaram no Mac em `/Users/gustavomorsch/Projects/judo-publico` via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado (0 erros, 0 avisos) |
| `pnpm checar:termos` | Aprovado |
| `pnpm checar:tabelas` | Aprovado (43 tabelas verificadas no schema `public`) |
| `pnpm test --maxWorkers=2` | Aprovado (188 arquivos, 1.125 testes) |
| `pnpm test:isolamento --maxWorkers=2` | Aprovado (23 arquivos, 107 testes) |
| `pnpm build` | Aprovado, sem variáveis de ambiente (chunk `painel-financeiro` em 3,89 KB gzip) |
| `pnpm tamanho` | Aprovado (207,15 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (100 testes Playwright, incluindo `e2e/painel-financeiro.spec.ts` em 375 px) |

Nenhum push, abertura de PR ou merge foi realizado. Aguardando revisão independente local do SHA commitado.
