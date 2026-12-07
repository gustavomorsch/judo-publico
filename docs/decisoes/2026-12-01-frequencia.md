# Decisão: Frequência (PRE.7)

- **Data:** 2026-12-01
- **Card:** PRE.7 (`t_4439f885`), bloco `presenca`
- **Status:** Implementada localmente (Gemini, branch `gemini/pre7-frequencia`), aguardando revisão independente e merge do Gustavo
- **Superfície sensível:** migration de índice (`0075_presencas_indice_pessoa_compromisso.sql`) e leitura com RLS (incluindo restrição por alocação da equipe do EQP.2)

## 1. Índice em `public.presencas` (migration 0075)

- Adicionado `presencas_espaco_pessoa_compromisso_idx` em `(espaco_id, pessoa_id, compromisso_id)` em `src/blocos/presenca/esquema.ts`, gerado por `pnpm db:gerar` como `drizzle/0075_presencas_indice_pessoa_compromisso.sql` (com `when` estritamente maior que `0074` no `_journal.json`).
- Snapshot conferido em `tests/banco/esquema.test.ts` (`0075_snapshot.json`) e presença física do índice verificada em `pg_catalog.pg_indexes` nos testes contra PGlite.

## 2. Regras de cálculo (`src/lib/frequencia.ts` e `src/blocos/presenca/frequencia.ts`)

- **Fonte da situação atual:** todas as leituras usam `public.presenca_atual` (`security_invoker = true`), nunca `public.presencas` direto.
- **Fronteira entre blocos sem ciclos:** `presenca` não consulta diretamente `public.compromissos`, `public.grupos`, `public.pessoas` nem `public.vinculos`. As leituras sob transação (`comTransacaoLeitura`) passam por helpers públicos exportados pelos blocos donos:
  - `pessoas`: `listarPeriodosVinculoPessoaNoBanco` e `listarPeriodosVinculoGrupoNoBanco` (`src/blocos/pessoas/index.ts`);
  - `agenda`: `listarCompromissosRealizadosNoBanco` e `listarGruposVisiveisNoBanco` (`src/blocos/agenda/index.ts`).
- **Aulas realizadas e vínculo ativo (`frequencia(pessoaId, periodo)`):**
  - Entram apenas compromissos com `situacao = 'realizada'` dentro do período (padrão: mês atual no fuso do espaço `espacos.fuso`). Compromissos `cancelada` e `prevista` ficam fora.
  - Exige vínculo ativo na data do compromisso: `v.inicio_em <= c.dia` e `(v.fim_em IS NULL OR v.fim_em > c.dia)`, no grupo do compromisso (`v.grupo_id = c.grupo_id`). Aulas anteriores à matrícula ou a partir da data de encerramento não entram.
  - `falta_justificada` conta no denominador (`realizadas`) e aparece separada em `justificadas`, nunca somando como presença.
  - Percentual: `realizadas === 0 ? null : Math.round((presencas / realizadas) * 100)` (ex.: 7 de 8 = 88%; nunca `NaN`).
- **Decisão sobre `experimental` e `visitante`:**
  - `visitante` (`pessoa_id IS NULL`) é ignorado em todas as contas, tanto na mesma aula quanto em uma aula que só tenha visitantes.
  - `experimental` é aula experimental (em regra de quem ainda não tem vínculo ativo, conforme `0052`) e não entra nem no numerador nem no denominador de frequência regular (nem na média da turma). Uma aula que possua apenas marcações de `visitante` ou `experimental` (nenhuma marcação regular `presente`, `falta` ou `falta_justificada`) não entra na conta regular.
- **Média dos 3 meses anteriores (`mediaTresMesesAnteriores`):**
  - Calcula sobre os 3 meses de calendário imediatamente anteriores ao mês de `periodo.inicio` (ex.: novembro/2026 olha agosto a outubro/2026; janeiro/2026 olha outubro a dezembro/2025).
  - Usa razão agregada (`sum(presencas) / sum(realizadas)`) apenas sobre aulas realizadas em que a pessoa tinha vínculo ativo, de modo que meses anteriores à matrícula não derrubem a média e períodos sem aula devolvam `percentual: null`.
- **Ausências seguidas (`ausenciasSeguidas(pessoaId)`):**
  - Percorre os compromissos realizados elegíveis da pessoa até `hoje` (no fuso do espaço), do mais recente ao mais antigo, inclusive atravessando virada de mês.
  - Soma enquanto `situacao = 'falta'`; para ao encontrar `presente`, `falta_justificada` ou ausência de marcação. Aulas canceladas são ignoradas e não interrompem a sequência.
- **Frequência média da turma (`frequenciaGrupo(grupoId, periodo)` e `listarFrequenciaGrupos`):**
  - Calcula a razão agregada `sum(presencas) / sum(realizadas)` sobre os vínculos ativos de cada compromisso realizado do grupo no período, excluindo `visitante` e `experimental`. Quando todos os alunos estiveram ativos no mês inteiro, equivale à média aritmética por aula e por aluno; com entradas no meio do mês, evita que uma matrícula recente de 1 aula distorça a média da turma.

## 3. Rotas, autorização e RLS

- Montadas em `/api/presencas` com `comTransacaoLeitura` (`SET LOCAL transaction_read_only = on`), `Cache-Control: no-store`, e registradas em `CLASSIFICACAO_ROTAS` (`bloco: 'presenca'`, `papelMinimo: 'equipe'`):
  - `GET /api/presencas/pessoas/:id/frequencia` (retorna frequência do mês, média dos 3 meses anteriores e `ausenciasSeguidas` numa única transação);
  - `GET /api/presencas/grupos/frequencia` (frequência média do mês de todos os grupos visíveis numa única chamada, evitando N+1 na tela `/grupos`);
  - `GET /api/presencas/grupos/:id/frequencia` (frequência de um grupo específico).
- Segmento `'frequencia'` adicionado a `SEGMENTOS_ROTA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts`.
- Respeito ao EQP.2: as políticas `RESTRICTIVE` (`privado.pode_acessar_grupo` e `privado.pode_acessar_pessoa`) garantem que a equipe só enxergue a frequência das turmas em que está alocada e dos respectivos alunos (recebendo 404 para grupos ou pessoas fora da alocação).

## 4. Telas (`ficha-frequencia.tsx` e `grupos.tsx`)

- **Ficha (`src/web/ficha-frequencia.tsx`):** seção independente "Frequência", renderizada em `src/web/ficha.tsx` apenas com o bloco `presenca` ligado. Quatro estados (carregando, erro com "Tentar de novo", vazio sem `NaN%`, sucesso), exibindo `"Frequência no mês: 7 de 8 (88%)"`, faltas justificadas à parte, aviso `"Faltou as 2 últimas aulas"` (a partir de 2 faltas seguidas sem justificativa, adaptado pelo dicionário `t('compromisso')`) e média dos 3 meses anteriores quando disponível.
- **Turmas (`src/web/grupos.tsx`):** consulta única `/api/presencas/grupos/frequencia` quando `presenca` está ligado, exibindo `"Frequência média no mês: X%"` (ou `"Frequência média no mês: nenhuma aula realizada"`), com skeleton de carregamento e banner de erro com `"Tentar de novo"`.
- **Invalidação da fila (`src/web/rotas.tsx`):** `aoEnvioConcluidoFila` invalida `['presenca-frequencia', espaco.id]` e `['presenca-grupos-frequencia', espaco.id]`.

## 5. Seed de demonstração

- `scripts/seed/presenca.ts` passa a semear 4 semanas (8 aulas extras realizadas com datas relativas a `agora`) na turma `Infantil 6 a 9`:
  - `Gabriel Exemplo` (`filhoA1`): 7 presenças + 1 falta justificada;
  - `Davi Exemplo` (`filhoA2`): 6 presenças + 2 faltas seguidas nas 2 últimas aulas;
  - 1 `visitante` (`"Visitante Demo"`) na última aula, comprovando na demonstração que visitantes não alteram a média da turma.
- Reaproveitamos os 2 alunos já matriculados em `Infantil 6 a 9` para manter intactos os testes existentes de ocupação (`2 de 20 alunos`) e chamada. Em `src/blocos/presenca/presencas.test.ts`, as 3 verificações que listavam o conjunto exato de presenças da seed foram atualizadas para conferir o conjunto completo `DEMO_IDS_PRESENCAS_A`.

## 6. Matriz critério -> evidência

| Critério | Evidência |
| --- | --- |
| 1. 7 de 8 aulas realizadas aparece como "Frequência no mês: 7 de 8 (88%)" | `src/lib/frequencia.test.ts`, `src/blocos/presenca/frequencia.test.ts`, `src/web/ficha-frequencia.test.tsx`, `e2e/frequencia.spec.ts` |
| 2. Exclui aulas canceladas e anteriores à matrícula | `src/lib/frequencia.test.ts`, `src/blocos/presenca/frequencia.test.ts` |
| 3. Depois de 2 faltas seguidas sem justificativa, mostra "Faltou as 2 últimas aulas" | `src/lib/frequencia.test.ts`, `src/blocos/presenca/frequencia.test.ts`, `src/web/ficha-frequencia.test.tsx`, `e2e/frequencia.spec.ts` |
| 4. Turma mostra média do mês e visitante não muda a média | `src/blocos/presenca/frequencia.test.ts`, `src/web/grupos.test.tsx`, `e2e/frequencia.spec.ts` |
| 5. `frequencia` devolve também a média dos 3 meses anteriores | `src/lib/frequencia.test.ts`, `src/blocos/presenca/frequencia.test.ts` |
| Isolamento 4 usuários + restrição EQP.2 + índice 0075 | `tests/isolamento/frequencia.test.ts`, `src/blocos/presenca/frequencia.test.ts`, `tests/banco/esquema.test.ts` |
| Pior caso (vazio, 1, 1.000+, 320 px, 375 px, fonte 200%) | `tests/fixtures/frequencia.pior-caso.ts`, `src/web/ficha-frequencia.test.tsx`, `e2e/frequencia.spec.ts` |
