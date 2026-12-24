# Decisão: Disponível agora (AGD.7)

- **Data:** 2026-12-24
- **Card:** AGD.7 (`t_354dd337`), bloco `agenda` (com consulta auxiliar de leitura em `equipe`)
- **Status:** proposta (implementação local para revisão independente)
- **Superfície sensível:** leitura entre blocos (`agenda` e `equipe`) e conferência de privilégios de `app_sistema` para o ATD.3. Sem migration, sem rota HTTP e sem tela nova.
- **Relacionadas:** AGD.4 (`2026-11-28-aulas-da-semana.md`), AGD.5 (`2026-11-28-cancelar-remarcar-aula-extra.md`), EQP.1 (`2026-11-28-professores-com-acesso-de-equipe.md`), EQP.2 (alocações) e ATD.3 (resposta quando o professor está em aula).

## 1. Contrato e regra de negócio

Exposto em `src/blocos/agenda/index.ts` (implementado em `src/blocos/agenda/disponibilidade.ts`):

- `estaDisponivel(executar, contexto, pessoaId, momento, { consultarAlocacoes })`: executa dentro de uma transação do espaço ativo (`comTransacao` ou `comTransacaoLeitura`). Recusa `contexto.papel === 'equipe'` com erro explícito antes de consultar o banco.
- `estaDisponivelNoBanco(tx, espacoId, pessoaId, momento, { consultarAlocacoes })`: variante para reutilização dentro de uma transação já aberta que enxergue as alocações (`dono` ou `rahz`; `app_sistema` somente após a liberação de leitura de alocações no ATD.3). Lança erro explícito caso o espaço ativo não seja visível na transação.
- `MARGEM_DISPONIBILIDADE_MIN = 10`.

Regras aplicadas:

1. **Situação e tipo:** bloqueia disponibilidade qualquer compromisso com `situacao <> 'cancelada'` (ou seja, `'prevista'` e `'realizada'`, tanto `tipo = 'grupo'` quanto `tipo = 'extra'`, inclusive remarcados). Compromissos cancelados (inclusive o original cancelado por remarcação) não bloqueiam.
2. **Margem exata (intervalo fechado):** `[início - 10 min, fim + 10 min]` no fuso do espaço (`espacos.fuso`). Para um compromisso das `17:00` às `18:00`, `16:50:00` e `18:10:00` devolvem `false`; `16:49:59` e `18:10:01` devolvem `true`.
3. **Fuso horário e meia-noite:** `momento` chega em UTC (`Date`). A consulta calcula `diaAnterior` e `diaSeguinte` (`[diaLocal - 1, diaLocal + 1]`) via `(${momentoIso}::timestamptz AT TIME ZONE e.fuso)::date`, cobrindo compromissos da véspera que ultrapassam a meia-noite (duração máxima de 480 min + 10 min de margem) e compromissos do dia seguinte cuja margem anterior de 10 min começa antes da meia-noite. A comparação de janela usa `((c.dia + c.hora_inicio) AT TIME ZONE e.fuso)` em `timestamptz`.
4. **Vigência da alocação no dia do compromisso:** aplica a semântica semiaberta `[inicio_em, fim_em)` de `public.alocacoes` (titular ou auxiliar) comparada com `compromissos.dia`, e não com o dia do `momento`. Assim, uma aula que começa em `01/12` às `23:30` e passa da meia-noite usa a alocação vigente em `01/12`, e a margem anterior às `23:55` de `02/12` para uma aula de `03/12` às `00:05` usa a alocação vigente em `03/12`.

## 2. Fronteira entre `agenda` e `equipe` sem ciclo

- `src/blocos/equipe/esquema.ts` já importa `grupos` de `../agenda/index.ts` (`equipe -> agenda`). Importar `equipe` dentro de `agenda` (mesmo `import type`) quebraria `tests/ciclos-blocos.test.ts`, e ler `public.alocacoes` diretamente violaria a fronteira entre blocos.
- **Escolha:** `estaDisponivel` / `estaDisponivelNoBanco` recebe `consultarAlocacoes: ConsultarAlocacoesPessoaNoPeriodo` por injeção (tipos definidos apenas em `agenda`).
- **Acréscimo mínimo em `src/blocos/equipe/`:** `listarAlocacoesPessoaNoPeriodoNoBanco(tx, espacoId, pessoaId, { diaInicio, diaFim })` em `src/blocos/equipe/alocacoes.ts`, exportada por `src/blocos/equipe/index.ts`. Lê exclusivamente `public.alocacoes` sob RLS da transação, apoiada no índice existente `alocacoes_pessoa_periodo_idx`, filtrando `espaco_id` explicitamente e descartando intervalos vazios (`fim_em <= inicio_em`).
- Chamadores externos (como o futuro bloco `atendimento` no ATD.3) podem importar tanto `agenda/index.ts` quanto `equipe/index.ts` sem criar ciclo (`atendimento -> agenda`, `atendimento -> equipe`, `equipe -> agenda`).

## 3. Limites de visibilidade por papel (`equipe` e `app_sistema`)

Verificado contra o banco real (PGlite) com todas as migrations aplicadas e registrado em testes dedicados em `src/blocos/agenda/disponibilidade.test.ts`:

- **Papel `equipe` (`app_usuario`):** a política `alocacoes_select` de `public.alocacoes` consulta `public.contratos_equipe`, cuja leitura é restrita a `dono` e `rahz` (`contratos_equipe_leitura_dono_rahz`). Por isso, um `SELECT` direto em `public.alocacoes` sob papel `equipe` devolve lista vazia mesmo para o próprio membro alocado, o que faria a disponibilidade responder `true` por engano. Para falhar fechado sem criar migration nem alterar RLS neste card, `estaDisponivel` recusa `contexto.papel === 'equipe'` com erro explícito antes de consultar o banco, e tanto `estaDisponivelNoBanco` quanto `listarAlocacoesPessoaNoPeriodoNoBanco` documentam que a transação precisa enxergar as alocações (`dono` ou `rahz`; `app_sistema` somente após o ATD.3).
- **O que já funciona sob `app_sistema` (ATD.3):** `public.espacos` (`espacos_select_sistema`) e `public.compromissos` (`compromissos_select_sistema`) já concedem `SELECT` com RLS restrita a `app.espaco_id`. Portanto, `estaDisponivelNoBanco` já executa normalmente em `comTransacaoSistemaNoBanco` quando recebe as alocações.
- **O que ainda falta para o ATD.3:** `public.alocacoes` tem `REVOKE ALL ... FROM app_sistema` (`drizzle/0072_rls_alocacoes.sql`, conferido em `tests/isolamento/papeis-sistema.test.ts`), e `privado.listar_alocacoes()` é exclusiva de `app_usuario`. Chamar `listarAlocacoesPessoaNoPeriodoNoBanco` sob `app_sistema` retorna `42501` (permissão negada).
- Nenhuma migration ou permissão foi criada neste card.

## 4. Matriz critério de aceite -> teste

Todos os testes rodam contra PGlite com relógio simulado (`vi.useFakeTimers({ toFake: ['Date'] })`) em `src/blocos/agenda/disponibilidade.test.ts`, sem depender do dia em que são executados:

| Critério / cenário | Teste em `src/blocos/agenda/disponibilidade.test.ts` |
| --- | --- |
| CA1: 17h20 de terça com compromisso 17h-18h devolve falso para titular (e auxiliar, e já realizado) | `CA1: devolve falso às 17h20 de uma terça com compromisso das 17h às 18h para titular, auxiliar e também quando realizado` |
| CA2: compromisso cancelado devolve verdadeiro | `CA2: devolve verdadeiro quando o compromisso está cancelado` |
| CA3: 16h55 e 18h05 devolvem falso + limites exatos 16:49:59, 16:50:00, 18:10:00 e 18:10:01 | `CA3 e limites exatos: devolve falso às 16h55 e às 18h05 e respeita o intervalo fechado [início - 10 min, fim + 10 min]` |
| CA4: pessoa sem alocação no grupo devolve verdadeiro | `CA4: devolve verdadeiro para membro da equipe sem alocação no grupo` |
| Vigência `[inicio_em, fim_em)` no dia do compromisso e intervalo vazio | `respeita o período [inicio_em, fim_em) da alocação vigente no dia do compromisso` |
| Dia UTC diferente do fuso do espaço e compromissos perto da meia-noite | `trata momento UTC em dia diferente do fuso do espaço e compromissos perto da meia-noite (inclusive troca de vigência)` |
| Compromisso remarcado e compromisso extra | `considera compromisso remarcado (libera original e bloqueia o novo) e compromisso extra` |
| Dois compromissos seguidos e brecha livre entre compromissos | `trata dois compromissos seguidos e intervalo livre entre compromissos no mesmo dia` |
| Isolamento multi-tenant (pessoa de outro espaço) | `isola por espaço (pessoa de outro espaço devolve verdadeiro no espaço ativo)` |
| Conferência de `app_sistema` para o ATD.3 | `conferência para ATD.3 (app_sistema): estaDisponivelNoBanco lê espacos e compromissos sob app_sistema, mas public.alocacoes ainda recusa com 42501` |
| Validação de UUID e data inválida | `rejeita identificadores inválidos e momento inválido sem consultar o banco` |
| Recusa explícita para papel `equipe` (evita falso positivo de disponibilidade) | `recusa sessão com papel equipe antes de consultar o banco (dono recebe falso às 17h20; equipe recebe erro e nunca verdadeiro)` |
| Falha fechada quando o espaço não é visível na transação | `lança erro quando o espaço não é visível na transação, em vez de devolver verdadeiro` |

## 5. Decisões para o Gustavo

1. **Configuração "horário de trabalho" adiada para o ATD.5:** por decisão do Gustavo em 24/12/2026, a configuração de horário de trabalho do espaço foi adiada para o ATD.5 (atualmente parado). O ATD.5 criará a coluna em `public.espacos`, a validação e o padrão das 8h às 21h.
2. **Leitura de alocações por `app_sistema` no ATD.3:** a parte da `agenda` (`estaDisponivelNoBanco`) já funciona sob `app_sistema`, mas `public.alocacoes` atualmente bloqueia `app_sistema` com `42501`. Quando o ATD.3 for executado, recomenda-se incluir uma migration pequena liberando leitura estreita das alocações para `app_sistema` (por função `SECURITY DEFINER` em `privado`, no mesmo padrão de `privado.locais_dos_vinculos` da DIN.11 e `privado.contatos_pessoas_sistema` da DIN.15, ou por `GRANT SELECT` com política RLS em `app.espaco_id`).
3. **Injeção da consulta de alocações em `estaDisponivel`:** adotada para respeitar a arquitetura acíclica entre blocos (`equipe` já importa `agenda`) sem leitura direta de tabela alheia. Caso prefira uma fachada agregadora fora de `src/blocos/` (como `src/rotinas/` ou `src/encaixes/`) na entrada do ATD.3, ela pode simplesmente compor `estaDisponivelNoBanco` com a consulta de `equipe`.
4. **Limites exatos inclusivos da margem de 10 minutos:** definidos como intervalo fechado `[início - 10 min, fim + 10 min]`, de modo que exatamente 10 minutos antes do início e exatamente 10 minutos depois do fim devolvem `false`.
