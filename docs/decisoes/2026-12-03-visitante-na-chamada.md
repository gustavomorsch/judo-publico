# Decisão: Visitante e aula experimental na chamada (PRE.4)

- **Data:** 2026-12-03
- **Card:** PRE.4 (`t_8eb3c50d`), bloco `presenca`
- **Status:** Implementada localmente (Gemini, branch `gemini/pre4-visitante-na-chamada`), aguardando revisão independente e merge do Gustavo
- **Superfície sensível:** gravação pela fila (`POST /api/fila/presenca`), migrations (`0077` e `0078`), RLS de `public.presencas_ligacoes`, visualização `public.presenca_atual`, rota `GET /api/presencas/visitantes/:id` e ligação atômica em `POST /api/pessoas/cadastro-rapido`

## 1. Modelo de dados sem abrir UPDATE em `public.presencas`

### Alteração compatível do CHECK `presencas_visitante_ou_pessoa` (migration 0077)
- `public.presencas` continua histórico somente de acréscimo (`app_usuario` mantém apenas `SELECT` e `INSERT`, sem `UPDATE` nem `DELETE`).
- Antes deste card, o CHECK `presencas_visitante_ou_pessoa` (migration `0051`) só aceitava `pessoa_id IS NULL` com `nome_visitante` preenchido na situação `'visitante'`, exigindo `pessoa_id NOT NULL` em `'experimental'`.
- A migration `0077` recria o CHECK de forma compatível com a versão anterior:
  - `'visitante'` e `'experimental'` aceitam `pessoa_id IS NULL` e `nome_visitante` preenchido (1 a 120 caracteres sem espaços nas pontas);
  - `'experimental'` continua aceitando `pessoa_id NOT NULL` e `nome_visitante IS NULL` (compatibilidade com dados e testes anteriores da PRE.1 e PRE.7);
  - `'presente'`, `'falta'` e `'falta_justificada'` continuam exigindo `pessoa_id NOT NULL` e `nome_visitante IS NULL`.
- O gatilho `privado.conferir_presenca` (migration `0052`) já dispensa vínculo ativo na data para `'visitante'` e `'experimental'`, enquanto mantém as proteções de aula cancelada (`PRE03`), aula futura (`PRE04`), janela da equipe (`PRE01`) e limite do relógio do celular.

### Tabela de ligação `public.presencas_ligacoes` (migrations 0077 e 0078)
- Para ligar a presença de um visitante ou experimental à pessoa recém-cadastrada sem abrir `UPDATE` em `public.presencas` e sem criar uma segunda linha duplicada na aula, criamos `public.presencas_ligacoes`:
  - **O que guarda:** vínculo 1:1 entre uma marcação sem `pessoa_id` (`presenca_id`) e a pessoa cadastrada posteriormente (`pessoa_id`).
  - **Colunas:** `id` (PK), `espaco_id` (NOT NULL, FK `espacos(id)`), `presenca_id` (NOT NULL, FK composta `(espaco_id, presenca_id)` -> `presencas(espaco_id, id)` `ON DELETE RESTRICT`), `pessoa_id` (NOT NULL, FK composta `(espaco_id, pessoa_id)` -> `pessoas(espaco_id, id)` `ON DELETE RESTRICT`), `ligado_por` (FK composta `(espaco_id, ligado_por)` -> `membros(espaco_id, usuario_id)` `ON DELETE RESTRICT`), `criado_em` e `atualizado_em` (`timestamptz`).
  - **Chaves naturais e índices:** `UNIQUE (espaco_id, id)`, `UNIQUE (espaco_id, presenca_id)` (evita corrida ou dupla ligação da mesma marcação) e índice `(espaco_id, pessoa_id)` para consultas por titular.
  - **Quem lê e quem escreve:** `app_usuario` tem apenas `SELECT` (qualquer membro do espaço ativo) e `INSERT` (`dono` e `rahz` do espaço ativo). `app_sistema`, `app_auth` e `app_publico` ficam sem acesso. Sem `UPDATE` nem `DELETE`.
  - **Gatilhos:** `privado.impedir_troca_de_espaco()` e `privado.definir_atualizado_em()` em `BEFORE UPDATE`; `privado.conferir_presenca_ligacao()` em `BEFORE INSERT` (preenche `ligado_por` com `app.usuario_id` e garante que a marcação referenciada em `public.presencas` tenha `pessoa_id IS NULL`).
- **Visão `public.presenca_atual` (`security_invoker = true`):** atualizada em `0078` com `LEFT JOIN public.presencas_ligacoes` expondo `COALESCE(p.pessoa_id, pl.pessoa_id) AS pessoa_id` e agrupando por `COALESCE(p.pessoa_id, pl.pessoa_id, p.id)`.
  - Antes de completar o cadastro, a presença aparece com `pessoa_id = NULL` e `nome_visitante = 'Lucas'`.
  - Depois de completar o cadastro, a mesma presença passa a aparecer ligada ao `pessoa_id` novo, sem duplicar linhas na chamada e sem exigir vínculo retroativo na data da aula.
- **Privacidade do titular (NUC.14):** `privado.previa_titular` e `privado.apagar_dados_titular_bloco` (bloco `'presenca'`) foram atualizados em `0078` para contar e apagar tanto `presencas_ligacoes` quanto a linha original em `public.presencas` ligada à pessoa, evitando manter `nome_visitante` órfão após exclusão a pedido do titular. `dadosDaPessoa` em `src/blocos/presenca/dados-titular.ts` inclui as presenças ligadas na exportação.
- **Gatilho `privado.marcar_compromisso_realizado`:** uma chamada contendo apenas visitante ou experimental marca o compromisso como `'realizada'`. Isso é o desejado e consistente com `PRE.1`, `PRE.6` (`percentualComChamada` considera qualquer compromisso com ao menos uma linha em `public.presencas`) e `PRE.7` (`frequencia.ts` já exclui da conta regular tanto marcações `'visitante'`/`'experimental'` quanto compromissos que tenham apenas marcações não regulares).

## 2. Integração sem ciclo entre `pessoas` e `presenca`

- Como `src/blocos/presenca/frequencia.ts` já importa `src/blocos/pessoas/index.ts`, o bloco `pessoas` não importa `presenca`.
- `src/blocos/presenca/visitantes.ts` exporta `ligarPresencaVisitanteNaTransacao(tx, contexto, presencaId, pessoaId)` no `src/blocos/presenca/index.ts`.
- `src/blocos/pessoas/cadastro-rapido.ts` aceita `presencaId` opcional em `esquemaCadastroRapido` e recebe o callback `aoVincularPresenca` via `OpcoesServicoPessoas`, injetado na composição em `src/servidor/app.ts`.
- Quando `presencaId` é informado em `POST /api/pessoas/cadastro-rapido`:
  - a ligação roda na **mesma transação** da criação do responsável, criança, relação e matrícula;
  - qualquer recusa (papel `equipe` -> `403`, presença inexistente ou de outro espaço -> `404`, presença já ligada -> `409`) desfaz a transação inteira via `ErroRollbackCadastro`;
  - exige papel mínimo `'dono'` (dono ou rahz) para ligar presença de visitante, mantendo o cadastro rápido comum liberado para `equipe`.

## 3. Fluxo na chamada, fila offline e privacidade no aparelho

- **Botão "+ Visitante" em `src/web/chamada.tsx`:** disponível sempre que a aula não está cancelada nem no futuro (inclusive se a turma ainda não tiver alunos matriculados na data).
- **Entrada em 2 toques:** toque 1 em `"+ Visitante"` abre o formulário inline com foco no campo `"Nome"`; após digitar o nome, toque 2 em `"Aula experimental"` (via `t('experiencia', { maiuscula: true })`) ou `"Visitante"` valida o nome e acrescenta a pessoa imediatamente à lista da chamada com o selo correspondente.
- **Fila sem sinal:** ao fechar a chamada, visitantes/experimentais novos são enfileirados junto com as demais marcações no mesmo lote de `TIPO_FILA_PRESENCA`, com `pessoaId: null`, `nomeVisitante` e `situacao` (`'experimental'` ou `'visitante'`), usando UUID v7 como chave de idempotência. Nenhum outro dado pessoal (telefone, nascimento ou observação) vai na fila.
- **Preparo do dia (`src/servidor/preparo-dia.ts` e `src/web/preparo-dia.ts`):** `ListaDia` inclui os visitantes já gravados (`id`, `nome`, `situacao`, `marcadoEm`), e `listaLocal` mescla os visitantes pendentes da fila do IndexedDB para que reabrir a chamada sem sinal preserve o visitante adicionado.

## 4. Cartão no Hoje do dono e tela de cadastro rápido

- **Encaixe `presenca.completar_cadastro` (`src/blocos/presenca/encaixes.ts`):** `tela: 'hoje'`, `bloco: 'presenca'`, `prioridade: 14`, `papelMinimo: 'dono'`.
  - Consulta única na transação do `/api/hoje`: lista até 50 presenças sem `pessoa_id` que ainda não possuem ligação em `public.presencas_ligacoes`, ordenadas pela data do compromisso e horário da marcação.
  - Formata cada item com `t('experiencia')` para `'experimental'` e `t('visitante')` para `'visitante'` (termo `visitante` adicionado ao dicionário em `src/pacotes/tipos.ts`, `src/lib/dicionario.ts` e `src/pacotes/artes-marciais/index.ts`), usando a data `DD/MM` do compromisso (já no fuso do espaço): `Completar cadastro: Lucas (aula experimental em 19/11)`.
  - O link aponta para `/clientes/novo?presencaId=<uuid>` sem expor o nome da criança na URL.
  - Assim que o cadastro é concluído e gravado em `presencas_ligacoes`, o item deixa de aparecer no Hoje.
- **Rota `GET /api/presencas/visitantes/:id`:** classificada em `CLASSIFICACAO_ROTAS` com `bloco: 'presenca', papelMinimo: 'dono'`, transação somente leitura sob RLS, `Cache-Control: no-store`. Segmento `'visitantes'` adicionado em `SEGMENTOS_ROTA_PERMITIDOS` (`src/lib/sanitizar-sentry.ts`).
- **Tela `/clientes/novo` (`src/web/cliente-novo.tsx`):** ao receber `presencaId` na query string, busca os dados em `GET /api/presencas/visitantes/:id` (com os quatro estados: carregando, erro com "Tentar de novo", já vinculado e sucesso), pré-preenche o nome (e o grupo da aula quando disponível), envia `presencaId` em `POST /api/pessoas/cadastro-rapido` e invalida `['hoje', espaco.id]` e `['presenca-compromisso', espaco.id]` ao salvar.

## 5. Impacto em frequência (PRE.7) e seed de demonstração

- **Frequência (CA4):** `src/blocos/presenca/frequencia.ts` já exclui `'visitante'` e `'experimental'` da frequência da pessoa e da média da turma. Mesmo depois de completar o cadastro e ligar a presença em `presencas_ligacoes` (fazendo `presenca_atual` associar a presença à pessoa nova), a situação permanece `'experimental'` ou `'visitante'`, garantindo que o visitante não altere a média da turma e a pessoa recém-cadastrada não ganhe frequência retroativa errada.
- **Seed de demonstração (`scripts/seed/presenca.ts`):** acrescenta `presencaVisitanteB` no espaço B e uma ligação semeada em `public.presencas_ligacoes` em cada espaço (`presencaVisitanteA8 -> pessoaA1` no espaço A e `presencaVisitanteB -> pessoaB1` no espaço B), cobrindo o isolamento genérico de `tests/isolamento/motor.ts` sem poluir os cartões iniciais do Hoje nos testes existentes.

## 6. Matriz critério -> evidência

| Critério / Requisito | Evidência |
| --- | --- |
| CA1: "+ Visitante", nome "Lucas" e "Aula experimental" acrescentam à lista como experimental, inclusive sem sinal | `src/web/chamada.test.tsx`, `src/web/preparo-dia.test.ts`, `src/blocos/presenca/visitantes.test.ts`, `e2e/visitante-chamada.spec.ts` (com `context.setOffline(true)`) |
| CA2: Depois do envio, Hoje do dono mostra "Completar cadastro: Lucas (aula experimental em DD/MM)" | `src/blocos/presenca/visitantes.test.ts`, `src/web/hoje.test.tsx`, `e2e/visitante-chamada.spec.ts` |
| CA3: Completar o cadastro pelo cartão cria o aluno, liga a presença daquela aula e faz o cartão sumir | `src/blocos/presenca/visitantes.test.ts`, `src/web/cliente-novo.test.tsx`, `e2e/visitante-chamada.spec.ts` |
| CA4: Frequência da turma não conta o visitante nem o experimental (inclusive após ligar cadastro) | `src/blocos/presenca/visitantes.test.ts`, `src/blocos/presenca/frequencia.test.ts` |
| Isolamento RLS 4 usuários, 403 equipe, sem UPDATE em `presencas` e `percentualComChamada` íntegro | `tests/isolamento/isolamento.test.ts`, `tests/isolamento/visitantes.test.ts`, `src/blocos/presenca/visitantes.test.ts` |
| 375 px sem rolagem horizontal, 4 estados, pior caso e pacote dentro do teto | `src/web/chamada.test.tsx`, `src/web/cliente-novo.test.tsx`, `e2e/visitante-chamada.spec.ts`, `pnpm build`, `pnpm tamanho` |

## 7. Retorno da revisão independente, rodada 1

- **Regra da lista de visitantes na chamada (`obterListaPresencaCompromisso` e `prepararDia`):** quando o cadastro de um visitante ou experimental é completado no mesmo dia da aula, o vínculo abre com início hoje e a pessoa passa a entrar em `elegiveis` (`pessoas`, com `situacaoAtual = 'experimental'` ou `'visitante'` via `public.presenca_atual`). Para evitar duplicação na chamada, a subconsulta de `visitantes` exclui marcações ligadas cujo `pessoa_id` já está entre os elegíveis daquela aula (em `obterListaPresencaCompromisso` e em `src/servidor/preparo-dia.ts`). Quando o cadastro é completado em data posterior à aula (vínculo posterior à data do compromisso), a pessoa não entra em `elegiveis` e o registro permanece em `visitantes` com `pessoaId` preenchido, preservando o histórico daquela aula na tela.
- **Preservação de `experimental` na reabertura da chamada (`src/lib/presencas.ts` e `src/web/chamada.tsx`):** `situacaoInicialPessoa` preserva `situacaoAtual` não regular (`'experimental'` ou `'visitante'`) em vez de convertê-la para `'presente'`, e `selecionarItensParaEnvioPresenca` não reenvia marcações não regulares que não foram tocadas pelo usuário. Assim, a linha aparece uma vez só como `Experimental` e fechar a chamada de novo sem alteração não gera marcação duplicada nem altera a frequência.
- **Dicionário do pacote:** acrescentada a chave `'visitante'` ao catálogo de termos (`TERMOS_CHAVE`, `ROTULOS_GENERICOS_TERMO`, `PACOTE_ARTES_MARCIAIS.dicionario` e migration `0079_dicionario_termo_visitante.sql` atualizando `privado.dicionario_espaco_valido` e `privado.alterar_dicionario`), usada em `presenca.completar_cadastro` (`ctx.t('visitante')`) e no aviso de pré-preenchimento em `src/web/cliente-novo.tsx`.
