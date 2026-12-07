# Decisão: Férias, pausas e exceções (DIN.11)

- **Data:** 2026-12-07
- **Card:** DIN.11 (`t_2cde271e`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migrations (`0103`, `0104` e `0105`), tabelas `public.regras_periodo` e `public.pausas` com RLS por papel (`privado.pode_ver_dinheiro()`) e leitura restrita de `app_sistema`, função estreita `privado.locais_dos_vinculos(uuid[])` (`SECURITY DEFINER`, `search_path = ''`), rotina diária `dinheiro.gerar_cobrancas`, exclusão LGPD (motivo de saúde `'lesao'`) e rotas restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.4 (`2026-12-05-plano-de-cada-aluno.md`), DIN.5 (`2026-12-07-plano-na-ficha.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.9 (`2026-12-07-atrasos-e-acordos.md`), DIN.10 (`2026-12-07-cobrancas-avulsas.md`), PR-13.

## 1. Contexto e objetivo

Implementa a feature DIN-08 (premissa PR-13): regras de período (gerais ou por local) e pausas individuais de assinaturas recorrentes passam a ser aplicadas automaticamente pela rotina diária `dinheiro.gerar_cobrancas` (DIN.7), evitando mensalidades geradas com valor errado em férias, recessos ou afastamentos individuais. O dono gerencia tudo em `Configurações > Férias e pausas` e pausa assinaturas diretamente na ficha.

## 2. Decisões tomadas

### 2.1 Regra do vencimento dentro do período (datas inclusivas)

- A competência atingida por uma regra de período ou por uma pausa individual é sempre a da **data de vencimento calculada para aquela competência** (`calcularVencimentoCompetencia`, em `src/lib/dinheiro.ts`), no fuso horário do espaço (`date`, formato `AAAA-MM-DD`).
- O intervalo `[inicio, fim]` é **inclusivo nas duas pontas** (`inicio <= vencimento && vencimento <= fim`): vencimento exatamente em `inicio` ou em `fim` entra na regra/pausa; um dia antes de `inicio` ou um dia depois de `fim` fica fora.
- Regras e pausas aplicam-se **exclusivamente a assinaturas de oferta recorrente** (`ofertas.tipo = 'recorrente'`). Pacotes de créditos (`creditos`) e cobranças avulsas (`avulsa`) não são alterados.

### 2.2 Prioridade: pausa individual > regra do local > regra geral

- Para cada competência recorrente elegível, a resolução (`resolverExcecaoCompetencia`, `src/lib/dinheiro.ts`) segue estritamente a ordem:
  1. **Pausa individual ativa** (`pausas.ativa = true`) da própria assinatura cobrindo o vencimento: não gera item naquela competência.
  2. **Regra ativa do local do vínculo** (`regras_periodo.ativa = true` e `local_id = vinculos.local_id`) cobrindo o vencimento: prevalece sobre qualquer regra geral, **inclusive quando a regra do local é `'normal'`** (permitindo manter cobrança normal em um local durante férias gerais do espaço).
  3. **Regra geral ativa** (`regras_periodo.ativa = true` e `local_id IS NULL`) cobrindo o vencimento.
  4. **Padrão:** cobrança normal no valor combinado.

### 2.3 Recusa de sobreposição e encerramento lógico (`ativa = false`)

- Como `app_usuario` não recebe `DELETE` nem `TRUNCATE` em tabelas financeiras, tanto `public.regras_periodo` quanto `public.pausas` possuem a coluna `ativa boolean NOT NULL DEFAULT true`.
- **Por que `ativa = false` em vez de encurtar `fim` ao remover/encerrar:** preserva intactas as datas originais para histórico e permite cancelar regras ou pausas futuras (ou iniciadas no próprio dia) sem violar o CHECK `fim >= inicio`. Em `PATCH /api/pausas/:id`, também é aceito ajustar `fim` (`fim >= inicio`) quando o dono desejar antecipar o término mantendo o período registrado.
- **Sobreposição sob trava transacional:** antes de criar ou reativar/alterar datas, o serviço adquire `pg_advisory_xact_lock` por espaço (`'dinheiro.regras_periodo'` ou `'dinheiro.pausas'`) e recusa com `409 CONFLICT` duas regras ativas com intervalos sobrepostos (`inicioA <= fimB AND fimA >= inicioB`) no mesmo alcance (ambas gerais ou ambas no mesmo `local_id`) e duas pausas ativas sobrepostas na mesma assinatura. Uma regra geral e uma regra de local no mesmo período são permitidas por terem alcances distintos.

### 2.4 Cálculo e arredondamento do desconto de período

- A coluna `regras_periodo.percentual` (`smallint`) exige inteiro entre `1` e `99` somente quando `regra = 'desconto'`, e `NULL` em `'normal'` e `'pausar'`, com `regra IS NOT NULL` explícito no CHECK do banco (`0103`).
- Cálculo em aritmética inteira (`calcularValorComDescontoPeriodo`, `src/lib/dinheiro.ts`):
  - `abatimento = Number((BigInt(valorCombinadoCentavos) * BigInt(percentual) + 50n) / 100n)` (arredondamento half-up equivalente a `Math.round(valorCombinadoCentavos * percentual / 100)` sem imprecisão de ponto flutuante);
  - `valor = Math.max(1, valorCombinadoCentavos - abatimento)` (nunca abaixo de `1` centavo, respeitando `cobranca_itens_valor_valido`).
  - Exemplos verificados em teste: 50% de R$ 150,00 = R$ 75,00 (`7500`); 33% de R$ 99,99 = R$ 66,99 (`6699`).
- A descrição do item gerado com desconto segue o formato `<descrição normal> (<nome da regra>)` (por exemplo, `"Mensal Sede 07/2026 (Férias de julho)"`).

### 2.5 Função `privado.locais_dos_vinculos(uuid[])` e por que `app_sistema` não lê `public.vinculos`

- O local de uma matrícula fica em `public.vinculos.local_id` (bloco `pessoas`), e `assinaturas` aponta para `vinculo_id`.
- A rotina `dinheiro.gerar_cobrancas` roda sob `app_sistema`, que **não possui privilégios em `public.vinculos`** (tabela com dados pessoais e histórico de vínculos) e não deve ganhá-los.
- Seguindo o modelo de `privado.cobranca_tem_acordo` (`0100`), a migration `0104` cria `privado.locais_dos_vinculos(p_vinculos_ids uuid[])` com `STABLE SECURITY DEFINER`, `SET search_path = ''`, lendo `espaco_id` exclusivamente da sessão (`current_setting('app.espaco_id', true)`), devolvendo apenas `(vinculo_id, local_id)` do espaço ativo.
- **`EXECUTE` restrito exclusivamente a `app_sistema`:** negado a `PUBLIC`, `app_usuario`, `app_auth` e `app_publico` (evita qualquer oracle para `equipe`, já que telas de `dono` já consultam `vinculos` normalmente sob RLS).
- Respeitando a fronteira entre blocos, `dinheiro` chama `listarLocaisDosVinculosSistemaNoBanco` exportada por `src/blocos/pessoas/index.ts`, sem nunca importar tabelas de `pessoas`.

### 2.6 Motivo da pausa como lista fechada e tratamento LGPD (`0105` e `dados-titular.ts`)

- `pausas.motivo` aceita apenas lista fechada (`'lesao'`, `'viagem'`, `'financeiro'`, `'outro'`) ou `NULL`, nunca texto livre.
- Como `'lesao'` caracteriza dado de saúde, a migration `0105_dados_titular_pausas.sql` (sem editar `0092`, `0096` ou `0101`) atualiza:
  - `privado.fixar_pedido_titular()`: inclui `'pausas'` nas chaves aceitas do resumo;
  - `privado.previa_titular()`: contabiliza `pausas` ligadas às assinaturas do titular (como titular do vínculo ou pagador);
  - `privado.apagar_dados_titular_bloco()` (`WHEN 'dinheiro'`): **preserva a linha histórica em `public.pausas`** (que explica por que cobranças daquele período não foram geradas), mas executa `UPDATE public.pausas SET motivo = NULL, ativa = false, assinatura_id = NULL` antes do `DELETE FROM public.assinaturas`, removendo o dado de saúde e a ligação pessoal sem violar `ON DELETE RESTRICT` da FK composta. Para permitir essa anonimização preservando a integridade em operação normal, `pausas.assinatura_id` tem o CHECK `not ativa or assinatura_id is not null`.
- `src/blocos/dinheiro/dados-titular.ts` exporta a coleção `pausas` do titular, e `ROTULOS_CONTAGENS_TITULAR` inclui `pausas: 'Pausas de assinatura'`.
- Eventos (`dinheiro.regra_periodo_*` e `dinheiro.pausa_*`) gravam somente IDs, datas, regra, percentual e estado `ativa`, nunca o nome livre da regra nem o motivo da pausa.

### 2.7 Efeito não retroativo

- Criar uma regra de período ou uma pausa depois que a cobrança da competência já foi gerada **não modifica nem cancela** a cobrança existente (ajustes em cobranças já geradas continuam pelos acordos da DIN.9).
- Encerrar uma regra ou pausa não gera cobranças retroativas fora da janela normal `[mesAtual, mesProximo]` da rotina diária.
- Tanto `Configurações > Férias e pausas` quanto o formulário `"Pausar plano"` na ficha informam isso em uma linha clara ao dono.

### 2.8 Comportamento da rotina com competências pausadas e o limite de 1.000 assinaturas

- Na rotina `gerarCobrancasDoEspacoNoBanco`, todas as regras ativas da janela `[mesAtual, fimMesProximo]` são carregadas em 1 consulta antes do laço de paginação; em cada página (10 x 100), as pausas ativas e os locais (apenas quando existem regras por local na janela) são carregados em lote, sem N+1.
- **Proteção contra travamento do limite de 1.000 assinaturas:** estendemos o filtro SQL `pularJaCobradas` em `listarAssinaturasACobrarNoBanco` (`src/blocos/dinheiro/assinaturas.ts`) para considerar uma competência de assinatura recorrente já resolvida (pulada na query de paginação) quando ela possui item em `cobranca_itens` **ou** está coberta por:
  1. uma pausa individual ativa em `public.pausas` cobrindo o vencimento calculado daquela competência; ou
  2. uma regra geral `'pausar'` que cobre o mês inteiro sem nenhuma regra de local sobrepondo aquele mês.
- Assim, assinaturas pausadas individualmente ou por férias gerais do mês inteiro **não consomem o orçamento de 1.000 assinaturas por execução** nem são reavaliadas em execuções repetidas no mesmo dia ou nos dias seguintes.
- **Limite remanescente conhecido:** apenas no cenário combinado de um espaço com mais de 1.000 assinaturas recorrentes ativas e uma regra geral `'pausar'` acompanhada de exceção por local no mesmo mês (quando o filtro SQL precisa delegar a avaliação de `local_id` à página via `privado.locais_dos_vinculos`), as assinaturas pausadas pela regra geral ainda contam na janela de 1.000 por execução. Caso um espaço atinja essa escala, a saída planejada é persistir cursor entre execuções da rotina diária (mesma evolução registrada na DIN.7) ou expor filtro em SQL por `local_id` via função estreita.

## 3. Fora do escopo

- Aviso automático de férias ou pausas aos responsáveis (RET.4, V3).
- Alteração automática de cobranças já geradas antes da criação da regra ou pausa.

## 4. Decisões para o Gustavo

1. **Encerramento lógico por `ativa = false` em `regras_periodo` e `pausas`:** adotado para manter `app_usuario` sem `DELETE`/`TRUNCATE`, preservar o período histórico sem violar `fim >= inicio` em regras/pausas futuras e liberar o período para nova criação após encerramento. Em `PATCH /api/pausas/:id`, também é aceito antecipar `fim`.
2. **Rota adicional `GET /api/pausas`:** acrescentada sob `/api/pausas` (papel `dono`, `CLASSIFICACAO_ROTAS`) para alimentar a lista de pausas individuais ativas e futuras em `Configurações > Férias e pausas` em uma única consulta sem N+1.
3. **`EXECUTE` de `privado.locais_dos_vinculos(uuid[])` restrito a `app_sistema`:** não concedido a `app_usuario` para impedir qualquer contorno de RLS da `equipe` sobre `public.vinculos`; as telas do dono seguem lendo vínculos sob RLS normal.
4. **Preservação de `pausas` na exclusão LGPD com `assinatura_id = NULL`:** como a exclusão apaga `public.assinaturas` do titular e a FK é `ON DELETE RESTRICT`, `pausas.assinatura_id` aceita `NULL` apenas quando `ativa = false` (`CHECK`), permitindo manter o registro histórico sem `motivo` (`NULL`) e sem ligação pessoal.
5. **Otimização de `pularJaCobradas` para pausas:** o filtro SQL agora pula assinaturas recorrentes cobertas por pausa individual ou por pausa geral sem exceção local, evitando que o teto de 1.000 assinaturas da rotina diária trave em períodos pausados; o único cenário remanescente (mais de 1.000 assinaturas com pausa geral + exceção por local no mesmo mês) fica documentado acima.
