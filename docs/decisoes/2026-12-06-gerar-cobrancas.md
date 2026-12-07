# Decisão: Gerar as cobranças do mês (DIN.7)

- **Data:** 2026-12-06
- **Card:** DIN.7 (`t_bb4f20be`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migrations (`0093`, `0094`, `0095` e `0096`), coluna configurável em `espacos`, ligação explícita de continuidade em `assinaturas`, atualização da exclusão LGPD, índice único parcial em `cobranca_itens`, permissões mínimas e RLS de `app_sistema` (`ofertas`, `cobrancas`, `cobranca_itens` e função estreita `privado.cobranca_tem_recebimento`), rotina diária no agendador e rota de demonstração restrita a `dono` e `rahz`.
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`), DIN.4 (`2026-12-05-plano-de-cada-aluno.md`), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`), PR-11 e PR-12 confirmadas em 05/12/2026.

## 1. Contexto e objetivo

Implementa DIN-03 e AUT-05 (rotina diária de cobranças): todo mês as cobranças das assinaturas ativas com o espaço como recebedor são geradas automaticamente com antecedência configurável em `espacos` (padrão de 10 dias), agrupando irmãos do mesmo responsável financeiro e mesmo vencimento numa única cobrança, com idempotência por `(assinatura, competência)`, geração imediata para pacotes de créditos e evento `dinheiro.cobranca_gerada`.

## 2. Decisões tomadas

### 2.1 Antecedência configurável em `espacos` e idempotência no banco (`drizzle/0093_dinheiro_antecedencia_e_idempotencia_cobrancas.sql`)

- **`public.espacos.antecedencia_cobranca_dias`:** coluna `smallint NOT NULL DEFAULT 10` com restrição `CHECK (antecedencia_cobranca_dias IS NOT NULL AND antecedencia_cobranca_dias BETWEEN 0 AND 28)` (`espacos_antecedencia_cobranca_dias_valida`). Migration estritamente aditiva e compatível com a versão anterior do código.
- **`public.cobranca_itens`:** índice único parcial `cobranca_itens_espaco_assinatura_competencia_uidx` em `(espaco_id, assinatura_id, competencia) WHERE assinatura_id IS NOT NULL`, garantindo idempotência no banco mesmo sob concorrência ou reexecução da rotina. O índice não único da 0090 permanece intacto para compatibilidade retroativa.
- O motor genérico de isolamento (`tests/isolamento/motor.ts`) passou a deslocar `competencia` preservando o dia `01` do mês para atender simultaneamente o novo índice único parcial e o CHECK `extract(day from competencia) = 1`.

### 2.2 Permissões mínimas e RLS de `app_sistema` (`drizzle/0094_rls_sistema_cobrancas_e_ofertas.sql`)

- **`public.ofertas`:** `SELECT` apenas, com política `ofertas_select_sistema` restrita a `espaco_id = app.espaco_id` (lê `nome`, `tipo` e `periodicidade` das ofertas). Sem `INSERT`, `UPDATE`, `DELETE` nem `TRUNCATE`.
- **`public.cobrancas`:** `SELECT, INSERT, UPDATE`, com políticas `cobrancas_select_sistema`, `cobrancas_insert_sistema` e `cobrancas_update_sistema` restritas a `espaco_id = app.espaco_id`. Sem `DELETE` nem `TRUNCATE`.
- **`public.cobranca_itens`:** `SELECT, INSERT`, com políticas `cobranca_itens_select_sistema` e `cobranca_itens_insert_sistema` restritas a `espaco_id = app.espaco_id`. Sem `UPDATE`, `DELETE` nem `TRUNCATE`.
- **`public.recebimentos`:** zero privilégios para `app_sistema`.
- **Função estreita `privado.cobranca_tem_recebimento(p_cobranca_id uuid)`:** `STABLE SECURITY DEFINER` com `SET search_path = ''`, lendo `espaco_id` exclusivamente da sessão (`current_setting('app.espaco_id', true)`), retornando apenas booleano e com `EXECUTE` concedido **exclusivamente a `app_sistema`** (negado a `PUBLIC`, `app_usuario`, `app_auth` e `app_publico` para evitar qualquer oracle pela `equipe`). Isso garante defesa em profundidade ao conferir que a cobrança aberta elegível para agrupamento não possui recebimentos, sem conceder acesso à tabela `recebimentos`.
- Nenhuma permissão nova foi concedida a `app_usuario`, `app_auth` ou `app_publico`.

### 2.3 Continuidade em troca de grupo e troca de plano (`drizzle/0095_assinaturas_ligacao_anterior_e_ciclo.sql` e `drizzle/0096_dados_titular_assinatura_anterior.sql`)

- **Ligação explícita em `public.assinaturas` (`0095`):** três colunas aditivas compatíveis com a versão anterior:
  - `assinatura_anterior_id uuid` (FK composta `(espaco_id, assinatura_anterior_id) -> public.assinaturas(espaco_id, id) ON DELETE RESTRICT`, índice parcial `assinaturas_espaco_anterior_idx` e CHECK impedindo auto-referência);
  - `origem_criacao text NOT NULL DEFAULT 'nova'` (`CHECK (origem_criacao IN ('nova', 'troca_grupo', 'troca_oferta'))`, e `origem_criacao <> 'nova' OR assinatura_anterior_id IS NULL`);
  - `ciclo_inicio_em date` (`CHECK (ciclo_inicio_em IS NULL OR ciclo_inicio_em <= inicio_em)`).
- **Exclusão LGPD (`0096`):** atualiza `privado.apagar_dados_titular_bloco` para limpar `assinatura_anterior_id = NULL` em assinaturas que referenciam assinaturas do titular antes do `DELETE FROM public.assinaturas`, preservando a exclusão sob `ON DELETE RESTRICT`.
- **Troca de grupo (`pessoas.grupo_trocado`):** a sincronização (`sincronizarAssinaturasPorEventosVinculoNoBanco`) grava `assinatura_anterior_id = anterior.id`, `origem_criacao = 'troca_grupo'` e `ciclo_inicio_em = anterior.ciclo_inicio_em ?? anterior.inicio_em`.
  - Para recorrências (`mensal`, `trimestral`, `semestral`, `anual`), o ciclo continua ancorado em `ciclo_inicio_em` (por exemplo, um plano anual iniciado em 03/2026 com troca de grupo em 15/11/2026 só volta a cobrar em 03/2027), e competências já cobradas por qualquer assinatura ancestral na cadeia de continuidade nunca são cobradas de novo.
  - Para pacotes de créditos copiados na troca de grupo (`origem_criacao = 'troca_grupo'`), o saldo é transferido sem gerar nenhuma cobrança nova do pacote.
- **Troca de plano no meio do mês (`trocarPlanoAssinatura`):** grava `assinatura_anterior_id = encerrada.id` e `origem_criacao = 'troca_oferta'`.
  - **Mesma periodicidade recorrente** (ex.: mensal para mensal): preserva `ciclo_inicio_em` da assinatura anterior e entra na cadeia de continuidade; se a competência do mês já foi cobrada pela assinatura anterior, não gera novo item nesse mês e o ciclo seguinte sai no novo valor combinado.
  - **Periodicidade diferente** (ex.: mensal para anual): grava `ciclo_inicio_em = dataTroca` e quebra a cadeia de continuidade para não herdar a cobertura mensal; o novo ciclo começa na troca e cobra normalmente (o dono ajusta manualmente se necessário).
  - **Troca para pacote de créditos:** continua gerando a cobrança do pacote na hora da troca (compra nova).
- **Duas matrículas ativas legítimas:** assinaturas criadas com `origem_criacao = 'nova'` e `assinatura_anterior_id = NULL` em vínculos distintos e ativos da mesma pessoa são independentes e continuam gerando um item para cada vínculo.
- **Isolamento entre blocos:** a consulta recursiva da cadeia de continuidade (`listarAncestraisContinuidadeNoBanco`, `WITH RECURSIVE` limitado a 20 saltos) lê apenas `public.assinaturas` e `public.ofertas` dentro do bloco `dinheiro`, sem acessar tabelas de outros blocos.

### 2.4 Regras de cálculo, periodicidade e agrupamento (`src/lib/dinheiro.ts`, `src/blocos/dinheiro/cobrancas.ts`, `src/blocos/dinheiro/geracao-cobrancas.ts`)

- **Base de assinaturas:** reutiliza `listarAssinaturasACobrarNoBanco(tx, espacoId, dataReferencia, { limite, depois, pularJaCobradas })` da DIN.4 (estendida de forma retrocompatível com paginação por cursor `(dia_vencimento, inicio_em, id)`), preservando o filtro único de `recebedor = 'espaco'` e vigência na data (`fim_em` exclusivo).
- **Fuso horário:** "hoje" é sempre calculado no `espacos.fuso` junto de `espacos.antecedencia_cobranca_dias`.
- **Periodicidade (`ofertas.tipo` e `ofertas.periodicidade`):**
  - `recorrente`: passo em meses (`mensal = 1`, `trimestral = 3`, `semestral = 6`, `anual = 12`) a partir da competência inicial do ciclo (`primeiroDiaDoMes(ciclo_inicio_em ?? inicio_em)`). O valor do item é sempre `assinaturas.valor_combinado_centavos`, nunca recalculado após reajuste da oferta.
  - `creditos`: cobrança única no dia em que a assinatura é criada (`criarAssinatura` e `trocarPlanoAssinatura` para oferta de créditos, na mesma transação), com `competencia = primeiroDiaDoMes(inicio_em)` e `vencimento = inicio_em`, somente quando `recebedor = 'espaco'` e `valor_combinado_centavos > 0`. Na rotina diária, a mesma regra atua apenas como rede de segurança para assinaturas novas (`origem_criacao <> 'troca_grupo'`) que ainda não tenham item para a competência de `inicio_em`, nunca gerando meses recorrentes nem recobrando pacotes copiados em troca de grupo.
  - `avulsa`: ignorada pela rotina diária e pela criação de assinatura (cobrança avulsa fica para a DIN.10).
- **Primeira cobrança no mês de início:** valor cheio (sem proporcional). Quando `inicio_em` é posterior ao `dia_vencimento` do primeiro mês do ciclo, o vencimento dessa primeira competência é o próprio `inicio_em` para não nascer em atraso; nos meses seguintes, vence no `dia_vencimento` combinado (1 a 28).
- **Assinatura encerrada (`fim_em` exclusivo):** competência cujo vencimento cai no dia de `fim_em` ou depois não é gerada.
- **Rotina parada por alguns dias:** avalia apenas `[mesAtual, mesProximo]` (que matematicamente cobre toda combinação de `dia_vencimento` em `1..28` e `antecedencia_cobranca_dias` em `0..28`, inclusive viradas de mês, ano e fevereiro), recuperando o que ficou para trás no mês atual e no próximo dentro da janela, sem nunca retroceder para meses anteriores ao início nem criar fila de meses antigos.
- **Assinatura com valor zero (bolsa 100%):** ignorada sem erro (`cobrancas` e `cobranca_itens` exigem valor >= 1 centavo) e contabilizada em `assinaturasValorZeroIgnoradas`.
- **Agrupamento por `(pagador_id, vencimento)`:** itens do mesmo pagador e mesmo vencimento entram na mesma cobrança. Se já existir cobrança do mesmo pagador e vencimento, só acrescenta se ela estiver `situacao = 'aberta'`, `estado_provedor IS NULL`, sem recebimentos e dentro dos limites de itens/valor da cobrança, atualizando `valor_total_centavos` na mesma transação (validada pelo gatilho adiado da 0091). Em qualquer outra situação (`parcial`, `paga`, `cancelada`, `estado_provedor` preenchido ou com recebimento), cria uma nova cobrança.
- **Concorrência e idempotência:** a transação adquire `pg_advisory_xact_lock` com chave derivada de `('dinheiro.gerar_cobrancas', espacoId)` (tanto na rotina diária quanto na geração imediata de créditos), além do índice único parcial e inserção com `ON CONFLICT DO NOTHING` protegida por `SAVEPOINT` para nunca deixar cobrança sem item.
- **Paginação, filtro de trabalho já feito e teto de CPU:** leitura paginada por cursor (`LIMITE_PAGINA_ASSINATURAS_GERACAO = 100`), teto por execução (`LIMITE_ITENS_GERACAO_POR_EXECUCAO = 100`, `MAX_PAGINAS_GERACAO_COBRANCAS = 10`). Para o limite contar apenas trabalho novo nas reexecuções do mês, a query de paginação (`pularJaCobradas`) pula em SQL as assinaturas que já possuem item próprio para `mesAtual` e (quando `dia_vencimento` entra na janela do mês seguinte) também para `mesProximo`. Quando há corte por páginas ou itens, marca `truncado: true` e emite `console.warn` estruturado sem dado pessoal (`GERACAO_COBRANCAS_LIMITE_EXECUCAO`, apenas `espacoId` e contagens). **Limite conhecido:** cada execução avalia no máximo 10 páginas de 100 assinaturas elegíveis na query (`1.000` por execução); em um espaço acima dessa escala com mais de 1.000 assinaturas ativas sem cobrança na janela na frente da ordenação (por exemplo, planos anuais fora do mês do ciclo, avulsas ou valor zero), as assinaturas posteriores à milésima na ordenação só serão alcançadas quando esse volume diminuir ou com persistência de cursor entre execuções em card futuro.
- **Descrição e eventos (LGPD):** a `descricao` do item usa apenas `${oferta.nome} MM/AAAA` (por exemplo, `"Mensal Sede 11/2026"`), nunca nome de criança ou responsável. O evento `dinheiro.cobranca_gerada` é gravado na mesma transação levando somente IDs, competência, vencimento, valores e origem fechada.

### 2.5 Rotina diária, Sentry e rota de demonstração

- Rotina `dinheiro.gerar_cobrancas` (`bloco: 'dinheiro'`, `quando: 'diaria'`, chave `dinheiro.gerar_cobrancas:AAAA-MM-DD`) registrada em `ROTINAS_DINHEIRO` e `EXECUTORES_DINHEIRO`, e incluída em `TIPOS_TAREFA_PERMITIDOS` (`src/lib/sanitizar-sentry.ts`).
- Rota de demonstração `POST /api/demo/cobrancas/gerar` (papel mínimo `dono`, somente `desenvolvimento` e `teste`, `404` em produção), aceitando corpo vazio ou `{ data?: 'AAAA-MM-DD' }`, registrada em `CLASSIFICACAO_ROTAS` com segmento `'gerar'` na allowlist do Sentry.
- O seed de demonstração (`scripts/seed/dinheiro.ts`) já possui dois irmãos (Gabriel e Davi) com a mesma responsável financeira (`maeA`, Clara Exemplo), mesmo dia de vencimento (dia 10) e `competenciaAtual` livre, além de uma assinatura com o `Colégio X` como recebedor (`assinaturaA3`), permitindo validar o agrupamento e a exclusão do colégio em qualquer dia do ano.

## 3. Fora do escopo

- Férias, pausas e exceções de cobrança (DIN.11).
- Valor proporcional na primeira cobrança.
- Tela `/cobrancas` e configuração visual de `antecedencia_cobranca_dias` (DIN.8 e configurações futuras).

## 4. Decisões para o Gustavo

1. **Periodicidade (`mensal`, `trimestral`, `semestral`, `anual`):** cada plano recorrente gera um item no seu ciclo (a cada 1, 3, 6 ou 12 meses a partir do mês de `inicio_em`), sempre pelo `valor_combinado_centavos` da assinatura sem recalcular após reajuste da oferta.
2. **Pacote de créditos:** gera um único item na criação da assinatura (`criarAssinatura` e `trocarPlanoAssinatura` para créditos) com `competencia = primeiro dia do mês de inicio_em` e `vencimento = inicio_em` (o próprio dia de início, quando `recebedor = 'espaco'`). A rotina diária nunca gera meses recorrentes para créditos.
3. **Oferta avulsa:** a rotina diária não gera nada (cobrança avulsa entra na DIN.10).
4. **Primeira cobrança quando a entrada ocorre após o dia de vencimento:** valor cheio no mês inicial, com `vencimento = inicio_em` para não nascer em atraso; a partir do ciclo seguinte, vence no `dia_vencimento` combinado.
5. **Rotina parada por alguns dias:** avalia apenas a competência atual e a próxima dentro da janela de antecedência; recupera o que ficou para trás sem voltar antes de `inicio_em` nem gerar fila de meses antigos.
6. **Cobrança cancelada ocupando a competência:** o item de uma cobrança cancelada continua ocupando `(espaco_id, assinatura_id, competencia)` no índice único parcial, evitando que cancelar uma cobrança faça a rotina recriá-la no dia seguinte.
7. **Quando juntar item em cobrança existente:** só acrescenta em cobrança do mesmo pagador e vencimento quando `situacao = 'aberta'`, `estado_provedor IS NULL`, sem recebimentos (conferido via `privado.cobranca_tem_recebimento`) e dentro dos limites da cobrança. Em qualquer outro estado (`parcial`, `paga`, `cancelada`, com provedor ou recebimento), cria outra cobrança.
8. **Assinatura com valor zero (bolsa 100%):** ignorada sem erro na geração (já que cobranças e itens exigem valor >= 1 centavo).
9. **Troca de grupo (`pessoas.grupo_trocado`):** usa ligação explícita (`assinatura_anterior_id`, `origem_criacao = 'troca_grupo'`, `ciclo_inicio_em`) na tabela `assinaturas` (`0095`). Nunca cobra de novo competência já gerada na assinatura anterior, preserva o ciclo original (no anual, a cobrança seguinte sai 12 meses após o início do ciclo original) e nunca gera cobrança nova para pacote de créditos apenas copiado na troca de grupo.
10. **Troca de plano no meio do mês (`trocarPlanoAssinatura`):**
    - mesma periodicidade recorrente (ex.: mensal para mensal): não cobra o mês de novo se a assinatura anterior já o cobrou, preservando `ciclo_inicio_em`; o próximo ciclo já sai no novo valor;
    - periodicidade diferente (ex.: mensal para anual): inicia novo ciclo na data da troca (`ciclo_inicio_em = dataTroca`) e cobra normalmente, ficando eventual ajuste manual com o dono;
    - troca para pacote de créditos: cobra o pacote na data da troca (compra nova).
11. **Limite de paginação por execução (10 páginas x 100 assinaturas):** a query pula em SQL assinaturas já cobradas na janela `[mesAtual, mesProximo]`, para o teto contar só trabalho novo em reexecuções. Ainda assim, num espaço acima de 1.000 assinaturas ativas sem cobrança na janela na frente da ordenação (planos anuais fora do mês, avulsas ou valor zero), a execução corta na milésima e registra aviso estruturado no log; avançar além disso exigiria cursor persistido entre execuções.
