# Decisão: Observação durante a chamada (PRE.5)

- **Data:** 2026-12-03
- **Card:** PRE.5 (`t_0cb50085`), blocos `pessoas` e `presenca`
- **Status:** Implementada localmente (Gemini, branch `gemini/pre5-observacao-na-chamada`), aguardando revisão independente e merge do Gustavo
- **Superfície sensível:** dado sensível de saúde, armazenamento temporário no celular (IndexedDB), gravação pela fila (`POST /api/fila/observacao`), migration de RLS e função `SECURITY DEFINER` (`0080_rls_observacoes_compromisso.sql`)

## 1. Fila do servidor (`POST /api/fila/observacao`) e autorização

- O tipo `observacao` (`TIPO_FILA_OBSERVACAO = 'observacao'` em `src/lib/observacoes.ts`) foi registrado em `TIPOS_FILA` (`src/servidor/fila.ts`) com `bloco: 'pessoas'`, `papelMinimo: 'equipe'` e esquema Zod estrito (`esquemaDadosFilaObservacao`: `pessoaId`, `compromissoId`, `texto` de 1 a 1.000 caracteres com trim, `saude` booleano).
- O servidor importa o serviço apenas pelo `src/blocos/pessoas/index.ts`, preservando a fronteira entre blocos e mantendo o grafo sem ciclos (`tests/ciclos-blocos.test.ts`).
- `obterAutorizacaoTipoFila('observacao')` entrega `{ bloco: 'pessoas', papelMinimo: 'equipe' }` para o middleware global de autorização (`src/servidor/autorizacao.ts`). Sem sessão responde `401`; abaixo de `equipe` responde `403`; com o bloco `pessoas` desligado responde `404` (`exigirBloco`), sempre com `Cache-Control: no-store`.
- O segmento `'observacao'` entrou em `SEGMENTOS_ROTA_PERMITIDOS` (`src/lib/sanitizar-sentry.ts`). Erros de validação e logs do servidor nunca registram `texto`, `saude` nem dados pessoais, apenas IDs e código técnico.

## 2. Regras da PES.7, idempotência sem `RETURNING` e RLS da EQP.2 (migration 0080)

### Por que o `INSERT` não usa `ON CONFLICT` nem `RETURNING`
- Na PES.7 + EQP.2, equipe auxiliar pode gravar observação marcada `saude = true`, mas a política de leitura (`observacoes_leitura`) impede que releia a linha.
- Em PostgreSQL, tanto `INSERT ... RETURNING` quanto `INSERT ... ON CONFLICT (espaco_id, id) DO NOTHING` avaliam a política `SELECT` na linha inserida, o que faria a equipe auxiliar receber erro `42501` ao anotar saúde pela chamada.
- Por isso, `inserirObservacaoNaTransacao` (compartilhada entre `criarObservacao` e `gravarObservacaoFila` em `src/blocos/pessoas/observacoes.ts`) mantém o `INSERT` simples sem `RETURNING` e sem `ON CONFLICT`, protegido por `savepoint inserir_observacao`.

### Idempotência e proteção entre espaços (`0080_rls_observacoes_compromisso.sql`)
- `gravarObservacaoFila` usa o UUID v7 do item da fila (`item.id`) como `id` da observação.
- Se o `INSERT` falhar com `23505`, o savepoint é desfeito e a função estreita `privado.observacao_ja_existe_no_espaco(p_id uuid, p_pessoa_id uuid)` (`SECURITY DEFINER`, `SET search_path = ''`, `EXECUTE` exclusivo para `app_usuario`) verifica se `(espaco_id ativo, id, pessoa_id)` já existe no espaço ativo para um cadastro acessível via `privado.pode_acessar_pessoa(o.pessoa_id)`:
  - se existir, devolve `'repetido'` sem duplicar a linha nem o evento `pessoas.observacao_criada`;
  - se o UUID colidir com outro espaço ou outra pessoa fora do acesso, devolve `'recusado'` (`ITEM_RECUSADO`) sem revelar existência.
- O evento `pessoas.observacao_criada` continua levando somente `{ observacaoId }`, nunca texto nem a marcação de saúde.
- A mesma migration `0080` reforça a política restritiva `observacoes_alocacao_insert` em `public.observacoes` para exigir que, quando `compromisso_id IS NOT NULL`, o usuário seja `dono`/`rahz` ou tenha acesso ao grupo daquele compromisso via `privado.pode_acessar_grupo(c.grupo_id)`. O serviço também confere acesso à pessoa e ao compromisso sob RLS antes do `INSERT`, recusando qualquer referência fora do espaço ou da alocação sem revelar se existe.

## 3. Privacidade no celular e comportamento em recusa (CA4)

- **Preparo do dia (`src/servidor/preparo-dia.ts`):** mantido inalterado; o cache offline do dia continua sem observações nem texto de saúde (apenas o booleano `temAlerta` calculado sob as regras da PRE.3 e EQP.2).
- **Envio aceito ou repetido (`src/web/fila/motor.ts`):** o motor apaga integralmente o registro da object store `fila` no IndexedDB (`bulkDelete`), removendo texto e marcação de saúde do aparelho assim que o servidor confirma.
- **Item recusado pelo servidor (`src/web/fila/motor.ts`):** decisão adotada: em vez de apagar o item em silêncio (o que esconderia do professor que a nota não foi salva) ou manter o texto no aparelho (o que violaria o critério 4), o motor **apaga imediatamente `texto` e `saude` de `dados`** ao marcar o item como `recusado`, preservando apenas `{ pessoaId, compromissoId }` e a mensagem técnica de recusa para exibição na tela e no rodapé da fila até o usuário descartar.
- Enquanto o aparelho estiver sem sinal (`erroRede`), o item digitado pelo próprio professor permanece em `fila` para envio automático quando a rede voltar, e o logout explícito continua apagando todo o banco local (FUN.10).

## 4. Tela da chamada (`src/web/chamada.tsx`) e ficha (`src/web/ficha-observacoes.tsx`)

- **Chamada:** cada linha de cadastro recebeu um botão irmão dedicado de nota (ícone `StickyNote`, alvo mínimo de `44 x 48 px`, rótulo acessível `"Anotar observação sobre <Nome>"`), separado do botão principal de alternância de presença para que tocar no ícone nunca mude a situação da chamada.
- Ao abrir, o formulário inline foca automaticamente no campo de texto (até 1.000 caracteres, com contador em pt-BR, checkbox `"É sobre saúde"`, aviso de remoção do texto após o envio, validação de campo vazio preservando foco e bloqueio contra clique duplo).
- Quando há observações pendentes na fila para aquele aluno e compromisso, a linha mostra `"1 nota na fila"` (ou plural), sem exibir o texto nem indicar se é de saúde.
- **Ficha:** `listarObservacoes` faz `LEFT JOIN public.compromissos` (sob RLS `compromissos_alocacao_leitura`, sem ciclo entre blocos e sem consultas adicionais) retornando `compromisso: { id, dia, horaInicio } | null`. Quando presente, `src/web/ficha-observacoes.tsx` exibe `"Na aula de DD/MM/AAAA HH:MM"` usando o dicionário do espaço (`t('compromisso')` e `flexaoGenero`, por exemplo `"No treino de ..."`).
- Permanecem intactos `gcTime: 0`, `staleTime: 0`, `refetchOnWindowFocus: false`, `refetchOnReconnect: false`, `Cache-Control: no-store` e a auditoria transacional em `public.leituras_saude`.

## 5. Matriz critério -> evidência

| Critério / Requisito | Evidência |
| --- | --- |
| CA1: ícone de nota na chamada abre campo sem mudar presença e observação salva aparece na ficha ligada à aula | `src/web/chamada.test.tsx`, `src/web/ficha-observacoes.test.tsx`, `src/blocos/pessoas/observacoes.test.ts`, `e2e/observacao-chamada.spec.ts` |
| CA2: sem sinal, observação fica na fila e aparece na ficha quando a rede volta | `src/web/chamada.test.tsx`, `src/web/fila/motor.test.ts`, `e2e/observacao-chamada.spec.ts` (`context.setOffline(true)`) |
| CA3: observação marcada como saúde aparece só para quem tem acesso (dono, rahz, titular), com auditoria `leituras_saude` | `tests/isolamento/observacoes.test.ts` (4 usuários + titular/auxiliar + RLS `0080`), `src/blocos/pessoas/observacoes.test.ts`, `e2e/observacao-chamada.spec.ts` |
| CA4: depois do envio, o texto da observação some do IndexedDB (aceito, repetido e recusado) | `src/web/fila/motor.test.ts`, `src/web/chamada.test.tsx`, `e2e/observacao-chamada.spec.ts` (leitura nativa de `indexedDB.open('rahz-escola-local')`) |
| Idempotência no servidor, autorização (`401`/`403`/`404`) e sanitização Sentry | `src/servidor/fila.test.ts`, `src/servidor/autorizacao.test.ts`, `src/blocos/pessoas/observacoes.test.ts`, `src/lib/sanitizar-sentry.test.ts` |
| 375 px sem rolagem horizontal, termos por `t()`, pacote dentro do teto | `src/web/chamada.test.tsx`, `src/web/ficha-observacoes.test.tsx`, `e2e/observacao-chamada.spec.ts`, `pnpm checar:termos`, `pnpm build`, `pnpm tamanho` |

## 6. Decisões para o Gustavo

1. **Tratamento de observação recusada no celular:** ao receber `recusado` do servidor em `POST /api/fila/observacao`, o app limpa imediatamente `texto` e `saude` do item no IndexedDB, mantendo apenas a notificação de recusa (`pessoaId`, `compromissoId`, `codigoRecusa`, `mensagemRecusa`) até o usuário descartar. Alternativa seria apagar o item inteiro na hora, perdendo o aviso se o envio acontecesse em segundo plano após reconexão.
2. **Migration `0080_rls_observacoes_compromisso.sql`:** além da validação no serviço, endurecemos `observacoes_alocacao_insert` no banco para bloquear `compromisso_id` fora da alocação da equipe também em SQL direto e criamos `privado.observacao_ja_existe_no_espaco(uuid, uuid)` para idempotência compatível com a proibição de leitura de saúde pela equipe auxiliar.
