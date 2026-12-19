# Decisão: Avisos do provedor e baixa automática (INT.3)

- **Data:** 2026-12-19
- **Card:** INT.3 (`t_29b3b33b`), blocos `dinheiro` e `integracoes`
- **Status:** proposta (implementação local para revisão independente)
- **Superfície sensível:** Webhook, rota pública (`POST /webhooks/:origem`), dinheiro, migrations (`0119` e `0120`), RLS de `app_sistema` em `public.recebimentos` e restrição de leitura de eventos financeiros (`public.eventos`).
- **Relacionadas:** FUN.8 (tarefas e idempotência), FUN.9 (webhooks), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), INT.1 (`2026-12-19-porta-do-provedor-de-pagamento.md`), PR-08 e PR-11.

## 1. Contexto e decisão de escopo

Por decisão do Gustavo, como o provedor real de pagamento (F-9) ainda não foi escolhido e o card INT.2 ficou para depois, o card INT.3 foi implementado agora contra o provedor falso entregue no INT.1 (`pagamento-falso` e `POST /api/rahz/teste/pagar/:id`). Nenhum código de provedor real foi adicionado. O passo 3 de "Como testar" (pagar um Pix de teste no painel do provedor real) fica adiado para depois do INT.2.

Todo o processamento financeiro foi construído sobre o formato normalizado `AvisoPagamentoTraduzido` / `EntradaAvisoPagamentoProvedor`. Quando o INT.2 adicionar um adaptador real em `src/blocos/integracoes/pagamento/<provedor>.ts`, ele precisará apenas implementar `conferirAviso` e `traduzirAviso` e registrar a origem via `criarOrigemWebhookPagamento`, reutilizando automaticamente toda a baixa automática, máquina de estados, idempotência e pendência de estorno.

## 2. Decisões técnicas

### 2.1 Fronteira entre `integracoes` e `dinheiro`
- `src/blocos/dinheiro/aviso-provedor.ts` concentra toda a regra financeira (`processarAvisoPagamentoProvedorNoBanco` e `conferirPendenciaProvedor`), sem importar nada de `src/blocos/integracoes/`.
- `src/blocos/integracoes/pagamento/webhook.ts` liga por padrão `criarOrigemWebhookPagamento` ao processador `processarAvisoPagamentoPadrao`, que confere `traduzido.espacoId === webhook.espacoId` e chama `processarAvisoPagamentoProvedorNoBanco` importado exclusivamente pelo `index.ts` do bloco `dinheiro`.
- Quando um aviso chega para um `idExterno` sem cobrança correspondente em `public.cobrancas` no espaço ativo, o processador registra log estruturado apenas com IDs (`COBRANCA_NAO_ENCONTRADA`) e encerra sem erro, evitando retentativas infinitas para cobranças externas criadas fora do sistema (e preservando os testes do INT.1).

### 2.2 Idempotência em duas camadas (`drizzle/0119_dinheiro_baixa_automatica.sql`)
- **Camada 1 (evento de webhook, FUN.9):** `privado.avisos_recebidos` deduplica por `(origem, id_externo)` usando `idEventoExterno`. O mesmo aviso reenviado responde `200` sem enfileirar nova tarefa.
- **Camada 2 (pagamento em `public.recebimentos`, INT.3):** adicionamos a coluna anulável `recebimentos.id_externo` (compatível com a versão anterior e com recebimentos manuais) com índice único parcial `recebimentos_espaco_id_externo_uidx` em `(espaco_id, id_externo) WHERE id_externo IS NOT NULL` e `CHECK` exigindo `origem = 'provedor'` quando preenchido.
- `AvisoPagamentoTraduzido` ganhou o campo opcional `idPagamentoExterno`; quando o provedor não distingue identificador de pagamento e identificador de cobrança, usa-se `idExterno`. Se dois eventos distintos (`idEvento` diferentes) trouxerem o mesmo identificador externo de pagamento, apenas 1 recebimento e 1 evento `dinheiro.pagamento_recebido` são gravados.
- `privado.validar_desfazer_recebimento()` foi atualizada para também proteger `id_externo` contra alteração.

### 2.3 Transição monotônica de `estado_provedor` e formas de pagamento
- `avancarEstadoProvedor(atual, novo)` (`src/lib/dinheiro.ts`) impõe ordem estrita `null (0) < criada (1) < confirmada (2) < recebida (3)`: o estado nunca recua.
- Aviso `confirmada` atualiza apenas `estado_provedor` (se ainda estiver em `null` ou `criada`), sem alterar `situacao` e sem criar recebimento.
- Aviso `confirmada` (ou `criada`) que chega depois de `recebida` não altera nenhum campo.
- `mapearFormaPagamentoProvedor` mapeia `pix`, `boleto` e `cartao` diretamente e traduz `outro` (ou ausente) para `transferencia`, preservando o domínio fechado de `FORMAS_RECEBIMENTO`.

### 2.4 Estorno e pagamento divergente como pendência para o dono conferir
- Adicionamos em `public.cobrancas` as colunas anuláveis `pendencia_provedor` (`'estorno'` ou `'pagamento_divergente'`) e `pendencia_provedor_em` (`timestamptz`), com `CHECK` garantindo preenchimento em par e índice parcial `cobrancas_espaco_pendencia_provedor_idx`.
- **Aviso `estornada`:** nunca desfaz ou apaga `recebimentos`, nunca altera `cobrancas.situacao` e nunca recua `estado_provedor`. Marca `pendencia_provedor = 'estorno'` (idempotente) e grava `dinheiro.estorno_pendente` na mesma transação.
- **Pagamento divergente:** se um aviso `recebida` chegar para cobrança já `paga` manualmente, `cancelada` ou com valor acima do saldo aberto, o sistema avança `estado_provedor = 'recebida'` e marca `pendencia_provedor = 'pagamento_divergente'` (gravando `dinheiro.pagamento_divergente`), evitando erro `23514` nos gatilhos adiados e permitindo conferência manual pelo dono.
- **Visibilidade e conferência pelo dono:** o encaixe `dinheiro.pendencias_provedor` (`src/blocos/dinheiro/encaixes.ts`, `papelMinimo: 'dono'`, sem dados pessoais nem atraso) exibe cartão no Hoje somente quando houver pendências abertas. A rota `POST /api/cobrancas/:id/conferir-pendencia` (`bloco: 'dinheiro'`, `papelMinimo: 'dono'`) limpa a pendência e registra `dinheiro.pendencia_provedor_conferida`.

### 2.5 Privilégios mínimos de `app_sistema` e RLS de eventos (`drizzle/0120_rls_sistema_recebimentos_e_eventos_int3.sql`)
- `app_sistema` recebe apenas `SELECT` e `INSERT` em `public.recebimentos` sob políticas de RLS restritas a `espaco_id = app.espaco_id` (sem `UPDATE`, `DELETE` nem `TRUNCATE`).
- `SELECT ... FOR UPDATE` em `public.cobrancas` funciona sob `app_sistema` porque a migration `0094` já concedeu `SELECT` e `UPDATE` com RLS por espaço.
- A política `RESTRICTIVE` `eventos_int3_leitura_restrita` em `public.eventos` restringe a leitura de `dinheiro.pagamento_recebido`, `dinheiro.estorno_pendente`, `dinheiro.pagamento_divergente` e `dinheiro.pendencia_provedor_conferida` a `privado.pode_ver_dinheiro()`, garantindo zero linhas para o papel `equipe`.

### 2.6 Seed de demonstração
- A cobrança aberta `cobrancaLembreteAntesA` (R$ 180,00, já com `linkPagamento`) recebeu `estadoProvedor: 'criada'` e `idExterno: 'falso_cob_demo_carla_antes'` em `scripts/seed/dinheiro.ts`, permitindo executar o passo 1 de "Como testar" diretamente na versão de teste sem alterar totais mensais existentes.

## 3. Decisões para o Gustavo

1. **Execução antes do INT.2 (provedor falso):** o card foi implementado e validado contra `pagamento-falso` conforme decisão registrada. O passo 3 de "Como testar" (Pix de teste no provedor real) fica pendente para depois do INT.2.
2. **Descarte de lembretes preparados na baixa automática (fora do escopo):** na baixa manual (DIN.15), lembretes de WhatsApp ainda em `preparada` são descartados automaticamente. Para manter privilégios mínimos sem conceder `UPDATE` em `public.mensagens` ao `app_sistema` neste card, o descarte automático via webhook não foi ativado aqui e pode entrar no DIN.16 (ou via função estreita `SECURITY DEFINER`), se Gustavo desejar.
3. **Forma `outro` mapeada para `transferencia`:** mantido o conjunto fechado de `FORMAS_RECEBIMENTO` (`pix`, `dinheiro`, `cartao`, `transferencia`, `boleto`) sem alterar formulários existentes.
4. **Pendência de estorno em colunas de `public.cobrancas`:** evita criar nova tabela fora do vocabulário da seção 5 do `planejamento.md`, reaproveita RLS por `privado.pode_ver_dinheiro()` e exportação LGPD existentes, e entrega visibilidade imediata no Hoje do dono com rota `POST /api/cobrancas/:id/conferir-pendencia`.
