# Decisão: Lembrete de pagamento pelo WhatsApp do dono (DIN.15)

- **Data:** 2026-12-17
- **Card:** DIN.15 (`t_c9f022a0`), bloco `dinheiro` (integrado a `comunicacao` via `index.ts`)
- **Status:** Implementado localmente, revisado e corrigido após 1ª revisão local, aguardando 2ª revisão independente
- **Superfície sensível:** Dinheiro, mensagens com dados pessoais (telefone e texto), migrations de esquema e privilégios mínimos (`0114` e `0115`), RLS por espaço e funções `SECURITY DEFINER` estreitas.
- **Relacionadas:** COM.1 (`2026-12-14-modelos-de-mensagem.md`), COM.2 (`2026-12-17-envio-assistido.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.8 (`2026-12-06-mensalidades-do-mes.md`), DIN.9 (`2026-12-07-atrasos-e-acordos.md`), DIN.11 (`2026-12-08-ferias-e-pausas.md`).

## 1. Contexto

O card DIN.15 implementa DIN-05 (V1, envio assistido): todo dia o dono vê os lembretes do dia e manda cada um do próprio WhatsApp com 1 toque, no tom dele. A rotina diária do bloco `dinheiro` seleciona cobranças abertas que vencem daqui a 3 dias (`lembrete_antes`) e cobranças vencidas há 1 dia sem recebimento (`lembrete_depois`), prepara as mensagens pelo contrato público do COM.2 (`comunicacao.prepararMensagemNoBanco`) com chave idempotente por cobrança, tipo e vencimento, e exibe tudo em "Lembretes de hoje", reutilizando a tela `/mensagens` filtrada por origem `dinheiro`.

## 2. Decisões tomadas

### 2.1 Migrations `0114` e `0115` (situação `descartada` e privilégios mínimos de `app_sistema`)

- **`drizzle/0114_mensagens_situacao_descartada.sql`:** amplia o `CHECK` de `public.mensagens.situacao` para `('preparada', 'enviada', 'descartada')` e ajusta `mensagens_enviada_em_consistente` para exigir `enviada_em IS NULL` em `preparada` e `descartada`. Mudança aditiva e compatível com a versão anterior.
- **`drizzle/0115_rls_sistema_lembretes_pagamento.sql`:**
  - **`public.mensagens`:** `GRANT SELECT, INSERT` apenas, com políticas `mensagens_select_sistema` e `mensagens_insert_sistema` restritas a `espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid`. Sem `UPDATE`, `DELETE` nem `TRUNCATE`.
  - **`public.modelos_mensagem`:** `GRANT SELECT` apenas (conforme previsto na decisão do COM.1), com política `modelos_mensagem_select_sistema` restrita ao `espaco_id` da sessão. Sem `INSERT`, `UPDATE`, `DELETE` nem `TRUNCATE`.
  - **`public.eventos`:** política `RESTRICTIVE` `eventos_din15_leitura_restrita` restringindo leitura do evento `comunicacao.mensagem_descartada` a `dono` e `rahz` (equipe não vê).
  - **`public.pessoas` e `public.vinculos` continuam com zero privilégios de tabela para `app_sistema`:** seguindo o precedente da DIN.11 (`privado.locais_dos_vinculos`), criamos duas funções estreitas `STABLE SECURITY DEFINER` com `SET search_path = ''`, lendo `app.espaco_id` exclusivamente da sessão e com `EXECUTE` concedido apenas a `app_sistema`:
    - `privado.contatos_pessoas_sistema(uuid[])` devolvendo somente `(id, nome, telefone)`;
    - `privado.pessoas_dos_vinculos_sistema(uuid[])` devolvendo somente `(vinculo_id, pessoa_id, pessoa_nome)`.
  - `public.recebimentos` continua com zero privilégios para `app_sistema`, reaproveitando `privado.cobranca_tem_recebimento(uuid)` da DIN.7/DIN.8.

### 2.2 Regras de elegibilidade e descarte de lembretes preparados

- Critério único da rotina: `cobrancas.situacao = 'aberta'`, `cobrancas.pagador_id IS NOT NULL`, `cobrancas.vencimento IN (hoje + 3, hoje - 1)` no fuso do espaço (a partir de `tarefa.dados.dataLocal` quando executado pelo agendador, ou de `agora` injetado), e `NOT privado.cobranca_tem_recebimento(cobrancas.id)`.
- **Descarte automático na mesma transação (achado O1 da revisão local):** quando uma cobrança recebe baixa (`registrarRecebimento`), é cancelada (`cancelarCobranca`) ou sofre acordo (`nova_data`, `desconto` ou `parcelamento` em `registrarAcordo`), o bloco `dinheiro` chama `comunicacao.descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, { bloco: 'dinheiro', id: cobrancaId })`.
  - Mensagens ainda em `situacao = 'preparada'` passam para `situacao = 'descartada'` e deixam imediatamente de aparecer em "Lembretes de hoje" e em `/mensagens` (inclusive em `situacao=todas` e nos contadores). Tentar enviar ou desfazer uma mensagem descartada devolve `409 CONFLICT`.
  - Mensagens já em `situacao = 'enviada'` permanecem intactas no histórico.
- **Cobrança paga (`paga`) ou cancelada (`cancelada`):** nunca entram na rotina e têm eventuais lembretes preparados descartados na própria operação.
- **Cobrança parcial (`parcial`):** possui recebimento ativo (`cobranca_tem_recebimento = true`) e situação diferente de `aberta`, portanto fica de fora da regra "sem recebimento" (e qualquer lembrete preparado antes do pagamento parcial é descartado).
- **Recebimento desfeito (DIN.8):** ao desfazer o único recebimento no mesmo dia, `desfazerRecebimentoNoBanco` volta a cobrança para `situacao = 'aberta'` e `privado.cobranca_tem_recebimento` ignora linhas com `desfeito_em IS NOT NULL`, então a cobrança volta a ser elegível na rotina.
- **Cobrança em acordo (DIN.9):**
  - `nova_data`: descarta eventual lembrete preparado com o vencimento antigo e atualiza `cobrancas.vencimento`; como a chave de idempotência inclui o vencimento (`dinheiro.lembrete_antes:<cobranca_id>:<vencimento>`), a rotina prepara novo lembrete na nova data combinada;
  - `desconto`: descarta eventual lembrete preparado com o valor antigo e atualiza `cobrancas.valor_total_centavos` (ou quita para `paga`); lembretes futuros saem já com o valor descontado (ou deixam de disparar se quitada);
  - `parcelamento`: descarta eventual lembrete preparado da cobrança original cancelada e cria novas cobranças de parcela (`situacao = 'aberta'`), cada uma com seus próprios lembretes nas datas das parcelas.
- **Pausas e férias (DIN.11):** atuam na geração (`dinheiro.gerar_cobrancas`); competência pausada não gera cobrança (logo não há lembrete) e competência com desconto de período já nasce com `valor_total_centavos` reduzido.
- **Cobrança sem assinatura vinculada (avulsa DIN.10 ou parcela DIN.9):** quando os itens não possuem `assinatura_id`, `{{aluno}}` usa como substituto o primeiro nome do pagador para evitar texto quebrado. Quando há assinaturas, lista os primeiros nomes dos clientes ordenados em `pt-BR` (`"Ana"`, `"Davi e Gabriel"`).

### 2.3 Como `{{link}}` aparece no texto sem alterar modelos salvos (CA5 e achado O2)

- **Escolha (`renderizarTextoModeloComLinkOpcional` em `src/lib/comunicacao.ts`):** aplicada automaticamente em `prepararMensagemNoBanco` para modelos onde `link` é variável permitida e opcional (`lembrete_antes` e `lembrete_depois`), sem modificar nenhum modelo já salvo no banco nem os textos padrão do pacote:
  1. **Cobrança com `link_pagamento` e modelo com `{{link}}`:** substitui `{{link}}` exatamente na posição escolhida pelo dono, sem duplicar.
  2. **Cobrança com `link_pagamento` e modelo sem `{{link}}` (caso dos textos padrão e de modelos personalizados sem o marcador):** anexa `\nLink para pagamento: <url>` ao final do texto renderizado.
  3. **Cobrança sem `link_pagamento` e modelo com `{{link}}`:**
     - remove linha exclusiva de link somente quando o trecho antes de `:` é um rótulo curto sem variáveis (`{`, `}`) nem pontuação de frase (ex.: `Link para pagamento: {{link}}` ou `{{link}}`);
     - remove cláusula curta de link após `.`, `!` ou `?` sem variáveis (ex.: `Olá! Segue o link: {{link}}` vira `Olá!`);
     - quando há texto ou variáveis antes de `: {{link}}` no fim da linha (ex.: `Oi, {{responsavel}}, pague aqui: {{link}}` ou `Valor {{valor}}: {{link}}`), preserva o texto do dono e remove apenas `: {{link}}`;
     - caso a remoção de bloco de link esvazie o texto inteiro (ex.: modelo composto só por `Link: {{link}}`), cai no fallback que remove apenas `: {{link}}` / `{{link}}`, impedindo texto vazio e recusa por `VALIDATION_FAILED`.
  4. **Cobrança sem `link_pagamento` e modelo sem `{{link}}`:** renderização normal, idêntica ao COM.1/COM.2.

### 2.4 Tratamento das recomendações do revisor do COM.2

1. **Filtro por `situacao` no `WHERE` dos `UPDATE`s** de `marcarMensagemEnviada` (`situacao = 'preparada'`), `desfazerEnvioMensagem` (`situacao = 'enviada'`) e `atualizarTextoMensagem` (`situacao = 'preparada'`) em `src/blocos/comunicacao/mensagens.ts`: impede marcações e eventos duplicados sob cliques simultâneos e recusa mensagens descartadas com `409`.
2. **Normalização de telefone com `normalizarTelefoneE164`** dentro de `prepararMensagemNoBanco`: garante persistência em E.164 e recusa números inválidos com `SEM_TELEFONE`.
3. **Contrato documentado de idempotência:** documentado em `prepararMensagem` e `prepararMensagemNoBanco` que a segunda chamada com a mesma `(espaco_id, chave)` devolve a mensagem original intacta com `criada: false`, sem alterar `textoFinal` nem gravar novo evento.
4. **Grant estreito de `app_sistema`** na migration `0115`, com prova de privilégios e isolamento em `tests/isolamento/papeis-sistema.test.ts`.

### 2.5 Pagador sem telefone, idempotência, `dataLocal` e teto de CPU

- **Pagador sem telefone:** `prepararMensagemNoBanco` devolve `SEM_TELEFONE`, e a rotina contabiliza `ignoradasSemTelefone` + `ignoradasSemTelefoneCobrancasIds` (somente IDs), emite `console.warn` estruturado apenas com `espacoId`, `cobrancaId` e `pagadorId` (sem nome nem telefone) e segue processando os demais lembretes.
- **Chave de idempotência:** `dinheiro.lembrete_antes:<cobranca_id>:<vencimento>` e `dinheiro.lembrete_depois:<cobranca_id>:<vencimento>`, garantindo CA4 mesmo rodando a rotina várias vezes no mesmo dia ou em dias seguidos, e permitindo novo lembrete se um acordo de `nova_data` alterar o vencimento depois de descartar o lembrete antigo.
- **Resiliência a retry (`dataLocal`):** `executarPrepararLembretesPagamento` usa `tarefa.dados.dataLocal` quando presente e válido, evitando perder os lembretes do dia se uma tarefa falhar e for retentada no dia seguinte.
- **Teto por execução:** `LIMITE_COBRANCAS_LEMBRETE_POR_EXECUCAO = 200` com consultas em lote (sem N+1) para respeitar o teto de 10 ms de CPU do Worker.

### 2.6 Tela "Lembretes de hoje", rota demo e seed

- **Tela:** rota `/cobrancas/lembretes` registrada em `REGISTRO_BLOCOS.dinheiro` (`papelMinimo: 'dono'`, label `"Lembretes de hoje"`) e em `src/web/rotas.tsx` com `ConteudoComEspaco papelMinimo="dono"`, `GuardaBloco bloco="dinheiro"` e o mesmo `TelaMensagensEnviarPreguicosa` (`React.lazy`) do COM.2 com `origemFiltro="dinheiro"`, sem duplicação de código. Em `/cobrancas`, adicionamos um atalho direto para `"Lembretes de hoje"`, e nas telas `/cobrancas` e `/cobrancas/atrasos` invalidamos o cache `['comunicacao', 'mensagens', espaco.id]` ao dar baixa ou registrar acordo.
- **Rota de demonstração:** `POST /api/demo/cobrancas/lembretes` (classificada em `CLASSIFICACAO_ROTAS` como `{ bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] }`, `404` em produção, `403` para equipe), aceitando `{}` ou `{ data?: 'AAAA-MM-DD' }` e executando a rotina sob `app_sistema`.
- **Seed (`scripts/seed/dinheiro.ts`):** adicionadas 3 cobranças determinísticas da Carla (`DEMO_IDS.carlaA`) ligadas à assinatura da Ana (`DEMO_IDS.assinaturaA3`) com datas calculadas a partir do dia: `cobrancaLembreteAntesA` (`hoje + 3`, R$ 180,00, aberta, com link), `cobrancaLembreteDepoisA` (`hoje - 1`, R$ 150,00, aberta) e `cobrancaLembretePagaCarlaA` (`hoje - 1`, R$ 130,00, paga).

## 3. Decisões para o Gustavo

1. **Divergência em relação à estimativa original do card sobre migrations (`0114` e `0115`):** o texto inicial do card não previa migration, porém foram necessárias duas migrations aditivas: `0114` (situação `descartada` em `public.mensagens` para remover lembretes pendentes quando a cobrança é paga, cancelada ou renegociada, mantendo enviadas intactas) e `0115` (privilégios mínimos de `app_sistema` em `mensagens`/`modelos_mensagem`, funções estreitas `SECURITY DEFINER` e restrição de leitura do evento `comunicacao.mensagem_descartada`).
2. **Cobrança com pagamento parcial (`situacao = 'parcial'`):** ficou fora dos lembretes automáticos, seguindo o texto do card ("sem recebimento"). Caso queira no futuro enviar lembrete cobrando o saldo restante de cobranças parciais, vale abrir um card curto ajustando a query e o texto do modelo.
3. **Funções estreitas `SECURITY DEFINER` (`privado.contatos_pessoas_sistema` e `privado.pessoas_dos_vinculos_sistema`) em vez de `GRANT SELECT` em `public.pessoas` e `public.vinculos`:** mantém `app_sistema` sem acesso a colunas sensíveis (`email`, `data_nascimento`, `campos_extras`), seguindo o padrão da DIN.11.
4. **Regra do `{{link}}` opcional sem alterar modelos do banco:** anexa `\nLink para pagamento: <url>` quando a cobrança tem link e o modelo não traz `{{link}}`; substitui in-place quando o modelo personalizado traz `{{link}}`; remove linha/cláusula exclusiva de link sem apagar variáveis nem texto do dono quando a cobrança não tem link.
5. **Formato de `{{vencimento}}` em `DD/MM/AAAA` (`formatarDataIsoBr`):** evita ambiguidade na virada de ano (ex.: 29/12 lembrando 01/01/2027) e mantém consistência com o restante do bloco `dinheiro`.
6. **Atualização de testes acoplados aos totais do seed e à contagem de rotinas diárias (`cobrancas.test.ts`, `cobrancas-mes.test.ts`, `cobrancas-avulsas.test.ts`, `geracao-cobrancas.test.ts`, `compromissos.test.ts`, `dados-titular.test.ts`, `tests/isolamento/dinheiro.test.ts` e `e2e/cobrancas.spec.ts`):** refletem os 3 novos registros da Carla no seed e a 5ª rotina diária (`dinheiro.preparar_lembretes_pagamento`). Em `e2e/cobrancas.spec.ts`, o resumo e as contagens de filtros do mês atual passaram a ser derivados dinamicamente de `hoje` para nunca quebrar em virada de mês.
7. **Dependências novas:** nenhuma.

## 4. Pior caso

- **Campos mapeados:** `destinatarioNome` (até 120 caracteres), `telefone` (até 20, E.164), `textoFinal` (até 4.000 caracteres, podendo conter URL longa sem espaços e caracteres especiais), contagens `preparadas` e `enviadas` (inteiros formatados em `pt-BR`), `enviadaEm` (`timestamptz` formatado no fuso do espaço) e data simulada de demonstração.
- **Fixture e testes:** `tests/fixtures/lembretes-pagamento.pior-caso.ts` (`vazio`, `um`, `pior`, `muitos` com contagens `1.284` e `2.500`), provados em `src/web/lembretes-pagamento.test.tsx` e conferidos em Playwright (`e2e/lembretes-pagamento.spec.ts`) em 320, 375, 768 e 1280 px sem rolagem horizontal.
- **Decisões padrão aplicadas:** quebra com `wrap-anywhere` e `min-w-0` para nomes brasileiros longos e URLs sem espaços; contagens formatadas com `toLocaleString('pt-BR')` e concordância singular/plural (`1 lembrete` vs `N lembretes`); nenhum `undefined`, `null`, `NaN` ou `Invalid Date`.
- **O que já resistia:** a base de `src/web/mensagens-enviar.tsx` já tratava quebra de linha e alvos de toque de 44 px (`min-h-11`).

## 5. Fora do escopo

- Envio automático pela API oficial do WhatsApp (DIN.17, V2).
- Lembrete configurado diretamente no painel do provedor de pagamento.
