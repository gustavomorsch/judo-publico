# Decisão: Indicadores explicados (GES.5)

- **Data:** 2026-12-29
- **Card:** GES.5 (`t_56a57a2e`), bloco `gestao`, consulta histórica em `dinheiro`, textos em `pacotes/artes-marciais` e seção nos painéis `/painel/financeiro` e `/painel/clientes`
- **Base:** `efb192d45e3d90ff97117fc2b166a8d9c9a856ac` (`main`, com ATD.4)
- **Branch:** `gemini/ges5-indicadores-explicados`
- **Superfície sensível:** migrations (`0167` e `0168`), RLS e gatilhos de `public.toques_acao`, rotas de API (`/api/painel/cartoes`, `/api/painel/cartoes/toques`, `/api/demo/painel/toques`), sanitização do Sentry e dados financeiros.
- **Relacionadas:** GES.1 (`2026-12-12-catalogo-de-indicadores.md`), GES.2 (`2026-12-19-painel-financeiro.md`), GES.3 (`2026-12-25-painel-de-clientes.md`), GES.4 (`2026-12-24-metas-com-ritmo.md`), ATD.4 (`2026-12-29-pendentes-atd4.md`). Fora deste card: cartões para outros indicadores, comparação com outras escolas, resumo da semana (GES.6) e plano para bater a meta (GES.7).

## 1. Objetivo

Trazer significado e próximo passo para os quatro números principais dos painéis do dono: `dinheiro.recebido`, `dinheiro.em_atraso`, `presenca.frequencia_media` e `atendimento.respostas_em_24h`. Ao tocar em um indicador, abre um cartão na própria página com quatro partes na ordem fixa: o que é, como está, o que mexe nele e próxima ação. Cada toque na próxima ação grava um registro simples em `public.toques_acao`.

## 2. Regras implementadas

### Quatro cartões no pacote de artes marciais

- `src/pacotes/tipos.ts` define o contrato `CartaoIndicadorPacote` (indicador, painel, título opcional, `oQueE`, `alavancas` e `proximaAcao`), com a lista fechada de rotas internas `DESTINOS_ACAO_INDICADOR` (`'/cobrancas'`, `'/cobrancas/atrasos'`, `'/grupos'`, `'/pendentes'`).
- `src/pacotes/artes-marciais/cartoes-indicador.ts` concentra os textos dos quatro cartões, sempre com os termos de nicho passados por `t()` e citando apenas recursos já existentes no app (cobranças do mês, atrasos e acordos, lembretes preparados em mensagens, chamada, risco de afastamento, frequência por grupo e lista de pendentes).
- `src/lib/indicadores-explicados.test.ts` garante que existem exatamente quatro cartões, que cada um aponta para um indicador presente em `INDICADORES_PRODUCAO`, que cada destino existe em `NOMES_TELAS_POR_ROTA` e que trocar "aluno" por "estudante" atualiza os cartões sem sobrar "aluno".
- Indicadores sem cartão continuam sem alterações e sem botões quebrados.

### Onde aparecem e como funciona "Como está"

- Painel financeiro (`/painel/financeiro`): mostra a seção `"Entenda seus números"` com `"Recebido"` e `"Em atraso (total)"` apenas quando o mês selecionado é o mês atual (`periodo === hoje.slice(0, 7)`). Em meses passados ou futuros, a seção não aparece.
- O rótulo `"Em atraso (total)"` e o texto de `"O que é"` deixam explícita a diferença para `"Em atraso no mês"`, que já existe no painel financeiro e soma só cobranças com vencimento dentro do mês selecionado.
- Painel de clientes (`/painel/clientes`): mostra `"Entenda seus números"` com `"Frequência média"` e `"Contatos com resposta humana em até 24 horas"`.
- `"Como está"` segue o formato `"R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00"`, incluindo o ano no mês anterior na virada de ano (`"dezembro de 2025"`). Sem meta ativa mostra `"sem meta"` com link para `/metas`; sem valor mostra `"sem dados"`, nunca zero; sem histórico confiável mostra `"sem histórico"`.
- A avaliação em palavras sempre diz `"até hoje"` e respeita o sentido bom do indicador (`subir` ou `descer`), sem depender só de cor. Em `dinheiro.recebido` (fluxo acumulado no mês), um valor menor que o mês anterior completo nunca é classificado como piora: aparece como `"Mês em andamento até hoje"`, informando quanto falta para alcançar o total do mês anterior.

### Histórico de "Em atraso" no fim do mês anterior (regra e limites)

O indicador `dinheiro.em_atraso` do catálogo (GES.1) e as metas que dependem dele (GES.4) não foram alterados. Para comparar o mês atual com o fim do mês anterior, o bloco `dinheiro` ganhou `obterEmAtrasoNoFimDoDiaNoBanco` (`src/blocos/dinheiro/cobrancas.ts`), que reconstitui o saldo vencido no fim do dia de corte `D` (`fim` do mês anterior) no fuso do espaço (`limiteTs = (D + 1 dia) at time zone fuso`):

- **O que entra na conta:** cobranças não canceladas com `vencimento < D` (mesma regra de atraso de `obterTotalEmAbertoNoBanco`), subtraídas dos recebimentos com `recebido_em < limiteTs` que não foram desfeitos ou que só foram desfeitos em `desfeito_em >= limiteTs`. Assim, cobrança vencida no mês anterior e paga neste mês entra na conta do mês passado, pagamento parcial desconta só o que entrou até `D`, e recebimento desfeito depois da virada ainda conta como recebido em `D`.
- **O que não dá para reconstruir com segurança (retorna `confiavel: false` e a tela mostra `"sem histórico"`):**
  1. **Cancelamento sem data (`cancelamento_sem_data`):** `public.cobrancas` não guarda `cancelada_em`. Se existe cobrança cancelada com `vencimento < D`, não dá para saber se já estava cancelada em `D` ou se foi cancelada depois. A única exceção comprovável é cancelamento com `motivo_cancelamento = 'acordo'` que tenha um registro de parcelamento em `public.acordos` com `criado_em < limiteTs`.
  2. **Acordo posterior ao corte (`acordo_posterior`):** qualquer acordo em `public.acordos` com `criado_em >= limiteTs` ligado a cobrança com `vencimento < D`, ou acordo `nova_data` com `detalhes->>'vencimentoOriginal' < D` (que pode ter adiado uma cobrança atrasada para o mês atual).
  3. **Valor alterado posteriormente (`valor_alterado_posterior`):** cobrança com `vencimento < D` que tenha `saldo_dispensado_centavos IS NOT NULL` (EVT.2), item de ajuste/agrupamento inserido após `limiteTs` (depois da criação da cobrança), ou soma de itens divergente de `valor_total_centavos`.
  4. **Pendência do provedor ou devolução (`pendencia_ou_devolucao`):** cobrança com `vencimento < D` marcada com `desfecho_devolucao = 'devolvida'` ou `pendencia_provedor IS NOT NULL`.

Quando qualquer uma dessas condições aparece no recorte do espaço, a função devolve `confiavel: false` e `totalEmAtrasoCentavos: null`, para nunca mostrar um número errado como se fosse certo.

### Tabela `public.toques_acao`, rotas, papéis e tela

- **Migrations provisórias `0167` e `0168`:** criam `public.toques_acao` (`id`, `espaco_id`, `indicador_id`, `membro_id`, `tocado_em`), chave única `(espaco_id, id)`, FK para `espacos`, FK composta `(espaco_id, membro_id)` para `membros(espaco_id, usuario_id)` com `ON DELETE RESTRICT`, índice `(espaco_id, tocado_em DESC, id DESC)` e CHECK de `indicador_id` idêntico ao de `metas`. Por especificação explícita do card GES.5, a tabela é append-only (sem `atualizado_em`, marcada com `-- fabrica: sem-atualizado`) e usa `tocado_em` em vez de `criado_em`.
- **RLS e privilégios (`0168`):** `app_usuario` tem apenas `SELECT` (dono e Rahz) e `INSERT` (somente dono, e apenas com `membro_id = app.usuario_id`). Sem `UPDATE`, `DELETE` ou `TRUNCATE`. Nenhum privilégio para `app_publico`, `app_auth` ou `app_sistema`. O gatilho `privado.validar_toque_acao_insert()` fixa `membro_id` pela sessão e `tocado_em` por `pg_catalog.now()`, recusando tentativa de gravar em nome de outro com `42501`. `privado.impedir_troca_de_espaco()` bloqueia troca de `espaco_id`.
- **LGPD e remoção de membro:** `toques_acao` referencia `membros` e não guarda dados pessoais de clientes; a exclusão de titular (`POST /api/dados-titular/:id/apagar`) e o encerramento de acesso de membro (`encerrado_em` em `public.membros`, que preserva a linha) seguem funcionando sem erro (comprovado em teste).
- **Sem gravação em `public.eventos`:** `toques_acao` já é o registro.
- **Rotas (bloco `gestao`, papel mínimo `dono`, `Cache-Control: no-store`):**
  - `GET /api/painel/cartoes?painel=financeiro|clientes`: calcula só os indicadores daquele painel que passam em `indicadorElegivel`, isolando cada indicador em savepoint (`tx.transaction`) para que uma falha em um indicador não derrube o outro.
  - `POST /api/painel/cartoes/toques`: aceita corpo estrito `{ indicadorId }`, valida que o indicador tem cartão no pacote e está elegível; para `dono` grava 1 linha (`201`), para `rahz` devolve `200 { registrado: false }` sem gravar.
  - `GET /api/demo/painel/toques`: restrita a `desenvolvimento` e `teste` (`404` em produção), para conferência de toques em testes e demonstração.
  - Todas registradas em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`) e com segmentos `'cartoes'` e `'toques'` em `src/lib/sanitizar-sentry.ts`.
- **Tela (`src/web/cartoes-indicador.tsx`):** importa apenas de `src/lib/`, `@/components/ui/` e `./espacos-api`. Usa consulta separada para não derrubar o painel em caso de erro, trata os quatro estados (carregando, erro, vazio e sucesso com erro parcial), abre o cartão inline na própria página com foco no título, fecha por botão ou `Escape` devolvendo o foco ao botão de origem, protege contra clique duplo e navega mesmo quando o POST falha ou falta conexão.

## 3. Decisões para o Gustavo

1. **Limites de reconstrução histórica de "Em atraso":** optamos por regra conservadora em `obterEmAtrasoNoFimDoDiaNoBanco`: reconstruímos recebimentos, pagamentos parciais e recebimentos desfeitos após a virada do mês (além de parcelamentos com `acordos.criado_em` comprovadamente anterior ao corte), mas exibimos `"sem histórico"` diante de cancelamentos sem data, acordos posteriores ao corte, saldo dispensado/valor alterado ou devolução/pendência do provedor. Se quiser reconstrução completa no futuro mesmo após cancelamentos ou acordos, será preciso guardar `cancelada_em` ou um retrato mensal de fechamento em card próprio.
2. **Efeito no seed de demonstração do Espaço A:** o seed existente (`scripts/seed/dinheiro.ts`, não alterado para preservar outros testes) cria acordos com data relativa a `agora` sobre cobranças vencidas no mês anterior (`acordoParcelamentoA` ontem e `acordoNovaDataA` há 20 dias). Por honestidade histórica, no Espaço A da demonstração o cartão `"Em atraso (total)"` pode exibir `"sem histórico"` no mês anterior conforme o dia do mês. Para a demonstração ter metas e toques prontos sem mexer nos números existentes, `scripts/seed/gestao.ts` acrescentou apenas uma meta ativa de `atendimento.respostas_em_24h` e toques de demonstração em `toques_acao`.
3. **Nomes e rotas da API:** usamos `GET /api/painel/cartoes?painel=financeiro|clientes`, `POST /api/painel/cartoes/toques` e `GET /api/demo/painel/toques`, todos sob o bloco `nucleo` com papel mínimo `dono`, filtrando os cartões pelos blocos ligados de cada indicador via `indicadorElegivel`.
4. **Sem dependência nova e sem variável de ambiente nova.**

## 4. Pior caso e limitações

- **Pior caso verificado:** valores de `R$ 12.500.000,00`, meta de `R$ 5.000.000,00`, termo customizado longo (79 caracteres), `"sem dados"` e `"sem histórico"`, em teste de componente (`src/web/cartoes-indicador.test.tsx`) e largura 375 px no Playwright (`e2e/indicadores-explicados.spec.ts`), sem rolagem horizontal nem `undefined`/`NaN`/`null`.
- **Migrations provisórias (`0167` e `0168`):** geradas sobre a `0166` (ATD.4). Como COM.10 corre em paralelo, se a `main` avançar com outras migrations antes da integração, será necessário gerar novamente com `pnpm db:gerar` e `drizzle-kit generate --custom`, nunca apenas renomear.
- **CPU no Worker:** a consulta histórica roda em uma única query SQL com CTEs e a rota calcula apenas os 2 indicadores do painel pedido, mas o tempo de CPU no Worker real em produção não foi medido localmente.

## 5. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: Tocar em "Em atraso" abre o cartão com as quatro partes em ordem | Atendido | `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
| CA2: "Como está" mostra valor contra meta e contra mês passado (ex.: "R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00") | Atendido | `src/lib/indicadores-explicados.test.ts`, `src/blocos/gestao/cartoes-indicador.test.ts`, `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
| CA3: Botão de "Em atraso" abre a lista de atrasos filtrada (`/cobrancas/atrasos`) | Atendido | `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
| CA4: Cada toque na próxima ação fica registrado com indicador e data (sem duplicar clique duplo, sem gravar em `eventos`) | Atendido | `src/blocos/gestao/cartoes-indicador.test.ts`, `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
| CA5: Com "aluno" trocado por "estudante", o cartão mostra "estudante" | Atendido | `src/lib/indicadores-explicados.test.ts`, `e2e/indicadores-explicados.spec.ts` |
| Destinos fechados existem no app e cada cartão aponta para indicador do catálogo | Atendido | `src/lib/indicadores-explicados.test.ts` |
| Histórico de "Em atraso": cobrança paga neste mês, pagamento parcial, recebimento desfeito depois/antes da virada, cancelamento/acordo/valor alterado -> "sem histórico", virada de ano no fuso | Atendido | `src/blocos/gestao/cartoes-indicador.test.ts` |
| Sem meta (`/metas`), sem dados (nunca zero), Recebido sem concluir piora, outro mês oculta seção no painel financeiro | Atendido | `src/lib/indicadores-explicados.test.ts`, `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
| Bloco desligado, savepoint por indicador sem derrubar outros, falha de POST sem impedir navegação | Atendido | `src/blocos/gestao/cartoes-indicador.test.ts`, `src/web/cartoes-indicador.test.tsx` |
| Papéis e isolamento: equipe 403, Rahz lê sem gravar, indicador inválido 400, tentativa de gravar em nome de outro 42501/400, 4 usuários, sem acesso para `app_publico`/`app_auth`/`app_sistema`, demo 404 em produção | Atendido | `src/blocos/gestao/cartoes-indicador.test.ts`, `tests/isolamento/toques-acao.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-sistema.test.ts`, `src/servidor/autorizacao.test.ts` |
| Exclusão LGPD e encerramento de membro continuam funcionando com a FK nova | Atendido | `src/blocos/gestao/cartoes-indicador.test.ts` |
| Pior caso (valores grandes, termos longos) e E2E em 375 px sem rolagem horizontal | Atendido | `src/web/cartoes-indicador.test.tsx`, `e2e/indicadores-explicados.spec.ts` |
