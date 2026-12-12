# Decisão: Categorias e lançamentos avulsos (DIN.12)

- **Data:** 2026-12-12
- **Card:** DIN.12 (`t_429661dd`), bloco `dinheiro`
- **Status:** Implementado, aguardando revisão independente local
- **Superfície sensível:** tabelas financeiras, RLS, API de dono, inicialização por tarefa
- **Relacionadas:** DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.10 (`2026-12-07-cobrancas-avulsas.md`), DIN.11 (`2026-12-07-ferias-e-pausas.md`).

## 1. Objetivo

Registrar receita ou despesa com valor, categoria e data. Configurações > Categorias separa receitas e despesas, cria categorias e mostra os movimentos do mês.

## 2. Dados e permissões

`categorias` tem nome único por espaço, tipo obrigatório e estado ativa. `lancamentos` guarda tipo derivado da categoria, centavos positivos, dia local, descrição e forma opcionais e o membro criador. Ambas têm datas de criação/atualização, chave `(espaco_id, id)`, gatilho de espaço fixo e RLS com `privado.pode_ver_dinheiro()`. Equipe não lê nem grava dinheiro. Nenhum privilégio para app_auth/app_publico.

A FK composta de categoria impede referências entre espaços; uma segunda FK incluindo tipo impede receita ligada a categoria de despesa. Lançamentos são somente acréscimo para app_usuario, sem UPDATE/DELETE. Categoria tem DELETE, mas categorias iniciais têm proteção adicional na política para preservar sua identidade e não reaparecerem na inicialização. Categorias com lançamentos não são excluídas, pela FK e pelo serviço; a tela oferece Desativar. Categorias personalizadas sem histórico podem ser excluídas.

O serviço usa uma trava consultiva por espaço para serializar criação de lançamento, alteração de estado e exclusão de categoria. Entrada não aceita espaço nem autor do cliente. Texto livre, nome de categoria e descrição nunca entram nos eventos. Uma política restritiva de SELECT em eventos protege os tipos novos deste card também contra leitura pela equipe, pois o evento do lançamento contém o valor financeiro. Gravação e evento ficam na mesma transação.

## 3. Categorias do pacote e espaços existentes

As nove categorias iniciais vêm de `configuracao.dinheiro.categorias` no pacote de artes marciais. `aoCriarEspacoDinheiro` grava na transação de criação do espaço e registra eventos. `chave_pacote` preserva a identidade sem depender de rótulo de nicho no bloco.

A rotina diária `dinheiro.inicializar_categorias` cria tarefa FUN.8 com chave de idempotência `dinheiro.inicializar_categorias:v1` em cada espaço com o bloco ligado. O agendador de produção já registra as rotinas do dinheiro. O primeiro disparo diário após publicação cria as tarefas para espaços existentes; não há INSERT de dados na migration. O executor lê somente o pacote do espaço ativo e insere categorias ausentes com `ON CONFLICT DO NOTHING`. Reexecução não duplica, não reativa e não altera categorias existentes. app_sistema recebe somente SELECT/INSERT em categorias sob RLS, sem acesso a lançamentos.

## 4. Lista mensal e recebimentos

A lista usa UNION ALL de lançamentos e recebimentos efetivos, sem copiar recebimentos para lançamentos. Recebimentos desfeitos deixam de aparecer. Recebimentos com itens regulares ou parcelas usam a categoria com chave estável `mensalidades`, mesmo desativada. Recebimentos avulsos aparecem como Recebimentos avulsos, sem inferir categoria pelo texto livre ou nome da oferta. Não foi criada ligação automática entre oferta avulsa e categoria neste card.

O mês usa a data local dos lançamentos e o intervalo de instantes do recebimento convertido pelo fuso do espaço. O valor é o recebido bruto; taxas continuam na DIN.6, sem lançar uma despesa implícita. Lista paginada em 100 movimentos com desempate por data, ID e origem. Categorias têm limite de 500 por espaço. A API também fornece o dia atual no fuso do espaço para o formulário, sem depender do relógio/fuso do celular.

## 5. Tela e demonstração

Configurações > Categorias está no registro do bloco, com papel mínimo dono. O formulário + Lançamento exige somente valor, categoria e data, derivando receita/despesa da categoria. Nova categoria passa à seleção após salvar. O mês exibido acompanha a data de um lançamento salvo. Os quatro estados são explícitos; falha de consulta não vira lista vazia.

O seed insere categorias e uma despesa de Material de R$ 80,00 em cada espaço, com data calculada a partir de `agora`. Não muda as cobranças ou recebimentos preexistentes.

## 6. Decisões para o Gustavo

1. Categorias iniciais só podem ser desativadas, mesmo sem lançamento, para preservar a relação estável com recebimentos e a idempotência da carga.
2. Recebimentos avulsos entram na lista, mas uma associação automática de ofertas avulsas a categorias exige regra de produto adicional. Nenhuma associação por comparação de nomes foi introduzida.
3. A inicialização de espaços existentes ocorre no próximo disparo diário do agendador após publicação; não depende de abrir uma tela de configuração.
4. Exclusão e edição de lançamentos não fazem parte deste card. Descrição e forma são opcionais na API; o formulário principal mantém os três campos do aceite.
5. Não houve dependência nova. GES.1 roda em paralelo, e `src/blocos/dinheiro/indicadores.ts` não foi alterado.

## 7. Validação

As evidências finais de comandos, migrations, base e SHA acompanham o repasse local. Testes do card cobrem pacote/gancho/tarefa idempotentes, despesa de R$ 80,00, nova categoria, desativação/exclusão, recebimento/desfazer/fuso, paginação, erros, 403 por rota, RLS com quatro usuários e fluxo real em 375 px.

### Matriz de aceite

| Critério | Prova |
| --- | --- |
| Categorias do pacote separadas por tipo em espaço novo | `inicializa categorias do pacote no gancho e na tarefa sem duplicar nem reativar`, mais fluxo Playwright |
| Despesa de Material de R$ 80,00 na lista do mês | `grava R$ 80,00 em Material na data informada e lista no mês correto`, mais fluxo Playwright |
| Categoria Uniformes disponível no próximo lançamento | `cria Uniformes para o próximo lançamento e só permite desativar após uso`, mais fluxo Playwright |
| Categoria utilizada mostra Desativar em vez de Excluir | Teste de serviço anterior, componente `usa calendário do espaço, separa receitas/despesas e não oferece excluir categoria com histórico` e fluxo Playwright |

As guardas sinalizam o tamanho do diff pelos dois snapshots completos gerados pelo Drizzle. Os alertas de segredo do harness E2E são descartados: são valores sintéticos de autenticação e do provedor simulado, copiados do padrão dos testes locais, sem credenciais reais. O alerta de teste correspondente para o tipo do pacote é coberto pelos testes de configuração do DIN.12. O helper de metadados do núcleo é exercitado em banco real pelo calendário e pelo executor de inicialização.

### Resultados locais finais

Todos os comandos abaixo foram executados no Mac com `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm install --frozen-lockfile` | Aprovado, lockfile preservado |
| `pnpm typecheck` | Aprovado |
| `pnpm lint` | Aprovado |
| `pnpm checar:termos` | Aprovado |
| `pnpm test --maxWorkers=4` | 170 arquivos, 997 testes aprovados |
| `pnpm checar:tabelas` | 39 tabelas aprovadas |
| `pnpm test:isolamento --maxWorkers=2` | 22 arquivos, 99 testes aprovados |
| `pnpm build` | Aprovado, sem variáveis de ambiente |
| `pnpm tamanho` | 205,56 KB gzip, teto de 250 KB |
| `pnpm test:e2e --workers=2` | 90 testes aprovados |
| `pnpm exec playwright test e2e/categorias-lancamentos.spec.ts --workers=1` | 1 teste aprovado após ajuste da montagem das rotas |

O check de cobertura detectou dois middlewares curinga sem classificação. A correção aplica a proteção em cada rota explícita; a suíte completa e o fluxo do card passaram após a correção. A rodada Playwright completa já estava verde antes desse ajuste de montagem. O problema conhecido de `atualizado_em` em pessoas não ocorreu na validação final.

Guardas do diff, checagem de backend, checagem de testes e varredura de segurança executadas sem pendência obrigatória. Os alertas mecânicos estão justificados acima; checklist de RLS, autorização, entradas, eventos e logs conferido no escopo do card.

Migrations geradas: `0106_chubby_wild_pack.sql` (schema) e `0107_rls_categorias_lancamentos.sql` (RLS, permissões e gatilhos). O fetch antes do commit manteve `origin/main` em `d60df3b49e473760a7bf420dca67cedaeeedaa4d`, sem migration após a 0105. Não foi necessário rebase nem regeneração por concorrência. O `when` de cada entrada nova no journal é maior que todos os anteriores. O arquivo `indicadores.ts` do GES.1 não faz parte do diff.

Publicação e CI remoto aguardam aprovação independente do SHA local. Nenhum push, PR ou merge nesta entrega.
