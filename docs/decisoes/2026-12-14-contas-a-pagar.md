# Decisão: Contas a pagar (DIN.13)

- **Data:** 2026-12-14
- **Card:** DIN.13 (`t_02b2fa98`), bloco `dinheiro`
- **Status:** Implementado, aguardando revisão independente local
- **Superfície sensível:** migrations, RLS, favorecido pessoal, pagamentos e tarefa diária
- **Relacionadas:** DIN.12 (categorias e lançamentos), DIN.7 (gerar cobranças), DIN.11 (férias e pausas).

## 1. Objetivo

Registrar contas com favorecido, categoria de despesa, vencimento e valor, registrar sua quitação e gerar ocorrências mensais. Sem tela, sem pagamento por provedor e sem saída externa.

## 2. Dados e permissões

`contas_pagar` guarda exatamente um favorecido, pessoa, organização ou texto livre. FKs compostas impedem favorecido e categoria de outro espaço. `categoria_tipo` é obrigatoriamente despesa e integra a FK com categorias. Descrição tem até 300 caracteres; favorecido livre, até 160. Valores são inteiros de 1 a 100.000.000 centavos, mesmo limite de lançamentos. Situação obrigatória: aberta, paga ou cancelada. Competência é o primeiro dia do mês do vencimento.

`pagamentos` é histórico somente de acréscimo, com momento UTC, forma fechada, valor positivo e FK composta da conta. UNIQUE por conta impede segunda baixa, inclusive se outro caminho tentar inserir diretamente. Ambas têm timestamps, chave por espaço e ID, RLS e gatilhos de espaço fixo e atualização.

Dono/rahz leem e inserem ambas; somente contas permitem UPDATE. DELETE é revogado. Equipe consulta zero linhas e não grava. app_sistema só lê e insere contas do espaço ativo, sem pagamentos ou UPDATE de contas. app_auth/app_publico não recebem privilégios. Eventos novos também têm leitura financeira restrita. Texto livre e descrição nunca entram em eventos, logs ou erros.

## 3. Recorrência e limites

A conta original é a âncora da série. Mantém `recorrente = true`; ocorrências têm `recorrente = false` e referenciam diretamente a origem. UNIQUE `(espaco_id, recorrencia_origem_id, competencia)` e `ON CONFLICT DO NOTHING` protegem reexecução e concorrência. FK composta com RESTRICT impede apagar uma origem com ocorrências; a API não oferece exclusão de contas. Gatilho impede alterar vencimento, competência ou origem após inserção.

A geração também confere se o bloco dinheiro continua ligado, inclusive para tarefas antigas já enfileiradas. O helper de metadados do núcleo passa a fornecer os blocos ligados, sob a mesma RLS.

A rotina diária FUN.8 `dinheiro.gerar_contas_pagar` usa chave por dia local. O executor calcula hoje no fuso do espaço usando o relógio recebido, inclusive em tentativas posteriores. Avalia o mês atual e o seguinte, posteriores ao mês da origem, e gera a partir de 15 dias antes do vencimento. Não recupera uma fila de meses anteriores ao atual. Conta paga antecipadamente continua sendo âncora válida; cancelada ou desativada não gera. Desativar preserva ocorrências existentes.

O dia vem sempre do vencimento original: 31 vira 30 ou 28/29 no mês curto e volta a 31 depois. Cada transação gera no máximo 100 ocorrências, filtrando as já existentes antes do limite para a próxima rodada avançar. Não há garantia de concluir mais de 100 pendências no mesmo dia; rotina seguinte ou disparo manual continua o trabalho.

Uma trava consultiva por espaço serializa geração, desativação e anonimização. A UNIQUE continua sendo a proteção final no banco. Criação de conta usa a trava de categorias da DIN.12 para não aceitar categoria desativada durante uma corrida; categorias com contas passam a aparecer como não excluíveis. Desativar categoria não interrompe uma série já contratada.

## 4. Pagamento e dados do titular

Pagamento integral e mudança para paga ocorrem na mesma transação que o evento. A conta é travada para UPDATE, permitido ao dono. Pagamento parcial, excedente ou repetido retorna 409 sem gravar outra baixa. O sistema registra o que o dono pagou no banco dele. Pagamento em data anterior ao vencimento é aceito.

Exportação do titular inclui contas em que ele é favorecido e seus pagamentos. Prévia e resumo LGPD incluem as duas coleções. Na exclusão confirmada, contas ligadas à pessoa preservam valor, data, situação e pagamentos, mas perdem a referência pessoal e a descrição, recebem texto genérico e deixam de recorrer. O mesmo ocorre com as ocorrências já geradas, antes de apagar o cadastro. Textos livres sem vínculo estruturado com a pessoa não são inferidos nem pesquisados por nome, seguindo o alcance existente da exportação.

## 5. API e demonstração

API de dono: GET/POST `/api/contas-pagar`, PATCH `/:id/recorrencia` e POST `/:id/pagamentos`. Lista paginada em 100 com desempate por vencimento e ID. Sem tela, a DIN.14 consumirá a API.

Em desenvolvimento/teste, `/api/demo/contas-pagar` oferece as mesmas operações e POST `/gerar` aceita `{ data?: 'AAAA-MM-DD' }`. Fora desses ambientes responde 404. A criação de demonstração recebe os dados da conta, sem criar dados implícitos. Seed contém o Aluguel da sede recorrente de R$ 1.500,00 e uma conta paga, nos dois espaços, com datas derivadas do relógio do seed.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: aluguel do dia 5 gerado 15 dias antes | Teste de rotina em 19 e 20 de junho, vencimento 5 de julho |
| CA2: reexecução não duplica | Reexecuções sequenciais e simultâneas no PGlite e tentativa direta contra UNIQUE |
| CA3: baixa integral grava pagamento e muda situação | Teste de pagamento com valor, timestamp, evento, parcial/repetido e rollback por falha no evento |
| CA4: favorecido de outro espaço recusado pelo banco | INSERT com pessoa e organização de B em conta de A, erro 23503 |
| CA5: equipe consulta zero nas duas tabelas | Teste RLS em dinheiro.test.ts e motor genérico com quatro usuários |

Também cobertos: fevereiro bissexto, retorno ao dia 31, mês de 30 dias, fuso na virada UTC, origem paga, desativação, exclusão restrita, recuperação após interrupção, limite e avanço de lote, dados do titular, demo em produção, 403 de equipe e eventos financeiros.

## 7. Decisões para o Gustavo

1. Nesta versão só há quitação integral e única; parcial/excedente/repetido retorna conflito.
2. A série pertence à conta original, não à última ocorrência. Pagar não desativa; PATCH na origem interrompe futuras gerações sem cancelar contas existentes.
3. Histórico financeiro permanece anonimizado após exclusão do favorecido. Descrição ligada à pessoa é removida e a série para.
4. Vencimento e identidade da série são imutáveis. Exclusão de conta não está disponível; a origem não pode desaparecer e recriar competências.
5. Recuperação cobre mês atual e seguinte, com teto de 100 por execução. Não cria meses antigos.
6. Não houve dependência nova. Pior caso visual não se aplica a este card de backend sem tela.

## 8. Verificação

Resultados finais de comandos, base, migrations e SHA constam no repasse para revisão local. Nenhum push, PR ou merge faz parte desta entrega.

Backend: checagem sem obrigatórios ou alertas. Segurança: varredura sem candidatos; checklist de RLS, grants mínimos, FKs compostas, autorização, anonimização e erros genéricos aplicado. Guardas: apenas alerta de diff grande, causado principalmente pelos dois snapshots completos gerados pelo Drizzle.

O scanner de testes sinaliza um teste anterior de imutabilidade em dinheiro.test.ts como sem asserção. É falso positivo: o helper esperarErroPg exige erro e compara o SQLSTATE em cada tentativa. Não foi alterado para satisfazer o scanner. Testes novos de integridade também conferem o estado preservado após a recusa. Concorrência foi exercitada por chamadas sobrepostas no PGlite (que serializa transações) e por violação direta da UNIQUE; não foi usado banco Neon nem dado de produção.

A suíte de agenda também atualiza o número esperado de tarefas diárias: quatro por espaço com os blocos ligados, incluindo a nova rotina de contas. As asserções de geração de compromissos e idempotência permanecem. O teste DIN.12 que reinicializa categorias limpa antes as contas e pagamentos do seed, respeitando as novas FKs.

### Evidências finais locais

Base original: `e3c16521ccc5c315e7473d989b47fd4c4e71a6af`. Depois do merge do COM.1 (PR 6, que ocupou 0108 e 0109), a branch foi rebaseada sobre `83bdb8f` e as migrations foram geradas de novo pelo Drizzle como `0110_contas_a_pagar` e `0111_rls_contas_a_pagar`. O SQL é idêntico ao revisado; mudam só numeração, snapshots e journal. Branch: `codex/din13-contas-a-pagar`.

Todos os comandos abaixo rodaram no Mac via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| pnpm install --frozen-lockfile | Aprovado, lockfile preservado |
| pnpm typecheck | Aprovado |
| pnpm lint | Aprovado |
| pnpm checar:termos | Aprovado |
| pnpm test --maxWorkers=2 | 174 arquivos, 1.033 testes aprovados |
| pnpm checar:tabelas | 41 tabelas aprovadas |
| pnpm test:isolamento --maxWorkers=2 | 23 arquivos, 105 testes aprovados |
| pnpm build | Aprovado, sem variáveis de ambiente |
| pnpm tamanho | 205,58 KB gzip, teto de 250 KB |
| git diff --check HEAD | Aprovado |

O alerta de teste correspondente para configuracao-espaco.ts é coberto pelos testes reais do consumidor: a geração lê fuso e blocos e não cria conta com dinheiro desligado. O build mantém o aviso de chunk grande, sem reprovar tamanho. Playwright e pior caso visual não se aplicam, pois não houve tela. O Gitleaks é executado sobre o commit local e seu resultado acompanha o repasse vinculado ao SHA.
