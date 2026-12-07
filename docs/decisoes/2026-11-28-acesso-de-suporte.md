# Decisão: Acesso de suporte com registro (NUC.9)

- **Data:** 2026-11-28
- **Card:** NUC.9 (`t_b79b8d6a`), bloco `nucleo`
- **Status:** Aprovada

## Ajustes confirmados antes da implementação

1. **Âncora `somente_suporte` em `public.membros`:** aprovada. O PR lista cada leitor de `public.membros` (migrations `0003`, `0005`, `0006`, `0019`, `0021`, `0028`, `0042`, `contexto.ts`, `app.ts`, `espacos-api.ts` e `scripts/seed/index.ts`) indicando se filtra `somente_suporte` ou por que não precisa. Teste dedicado garante que operador com acesso vencido e linha âncora recebe recusa em `alterar_bloco`, `alterar_dicionario` e escrita comum (criar local).
2. **Seed (`scripts/seed/`):** os acessos históricos encerrados em `espacoA` e `espacoB` usam um novo operador fictício (`DEMO_IDS.operadorSuporte` / `DEMO_EMAILS.operadorSuporte`, sem alterar nenhum ID ou e-mail existente), e a trava `rahzAlheio` de `scripts/seed/index.ts` ignora linhas `somente_suporte`. O teste de rodar o seed 2 vezes segue passando.
3. **`privado.papel_atual()` como `SECURITY DEFINER`:** mantém `STABLE`, `SET search_path = ''` e os mesmos `REVOKE`/`GRANT` (exclusivo para `app_usuario`).
4. **409 para `rahz` permanente e rótulos `"Abrir espaço"` / `"Entrar em suporte"`:** aprovados.
- **Superfície sensível:** autorização, RLS (`privado.e_membro`, `privado.papel_atual`, `privado.meus_espacos*`), sessão (`espaco_ativo`), auditoria (`public.eventos`) e migration.

## 1. Objetivo

Permitir que um operador global da Rahz (`privado.operadores_rahz`) entre temporariamente (por 2 horas, medidas sempre pelo `now()` do banco) no espaço de um cliente do qual ainda não é membro permanente, informando obrigatoriamente o motivo, exibindo a faixa fixa `"Modo suporte: <nome do espaço>"` vinda do servidor em todas as telas, e registrando cada acesso de forma imutável para consulta do dono em **Configurações > Acessos da Rahz**.

**Fora do escopo:** prazo ajustável, revogação manual pelo dono e notificação em tempo real (NUC.18).

## 2. Migrations (`0044` e `0045`)

### 2.1 `drizzle/0044_acessos_suporte.sql` (gerada pelo Drizzle Kit a partir de `src/blocos/nucleo/esquema.ts`)

1. **Coluna aditiva em `public.membros` (justificada na seção 4):**
   - `somente_suporte boolean NOT NULL DEFAULT false`
   - `CHECK (NOT somente_suporte OR papel = 'rahz')` (`membros_somente_suporte_rahz`)
2. **Tabela `public.acessos_suporte`** (`-- fabrica: sem-atualizado`, somente acréscimo, sem `UPDATE` nem `DELETE`):
   - `id uuid NOT NULL` (UUIDv7)
   - `espaco_id uuid NOT NULL` -> FK `public.espacos(id) ON DELETE RESTRICT`
   - `operador_id uuid NOT NULL` -> FK `auth."user"(id) ON DELETE RESTRICT`
   - `motivo text NOT NULL` -> `CHECK (btrim(motivo) = motivo AND char_length(motivo) BETWEEN 1 AND 500)` (`acessos_suporte_motivo_valido`)
   - `inicio_em timestamptz NOT NULL DEFAULT now()`
   - `fim_em timestamptz NOT NULL` -> `CHECK (fim_em = inicio_em + interval '2 hours')` (`acessos_suporte_duracao_duas_horas`)
   - `PRIMARY KEY (espaco_id, id)`
   - Índices:
     - `acessos_suporte_espaco_inicio_idx (espaco_id, inicio_em DESC, id DESC)` (consulta do dono)
     - `acessos_suporte_operador_vigencia_idx (operador_id, espaco_id, fim_em DESC)` (checagens de vigência em `e_membro`, `papel_atual` e `meus_espacos*`)

### 2.2 `drizzle/0045_rls_e_funcoes_suporte.sql` (migration customizada)

1. **Privilégios e RLS em `public.acessos_suporte`:**
   - `REVOKE ALL ON TABLE public.acessos_suporte FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
   - `GRANT SELECT ON TABLE public.acessos_suporte TO app_usuario;` (nenhum papel do app recebe `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE`).
   - `ALTER TABLE public.acessos_suporte ENABLE ROW LEVEL SECURITY;`
   - Gatilho `acessos_suporte_espaco_fixo` (`BEFORE UPDATE`, `privado.impedir_troca_de_espaco()`).
   - Política `acessos_suporte_leitura_dono_rahz`:
     ```sql
     CREATE POLICY acessos_suporte_leitura_dono_rahz ON public.acessos_suporte
       FOR SELECT TO app_usuario
       USING (
         espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
         AND privado.papel_atual() IN ('dono', 'rahz')
       );
     ```
2. **Função de abertura `privado.abrir_acesso_suporte(p_acesso_id uuid, p_espaco_id uuid, p_motivo text, p_evento_id uuid)`:**
   - `SECURITY DEFINER`, `SET search_path = ''`, `REVOKE ALL` de todos e `GRANT EXECUTE` apenas para `app_usuario`.
   - Sequência atômica dentro da transação:
     1. Lê `v_operador_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid`. Se ausente/inválido ou `NOT privado.e_operador_rahz()`, lança `42501`.
     2. Lê `v_operador_nome` de `auth."user"`. Se não encontrado, lança `42501`.
     3. Valida `p_acesso_id`, `p_espaco_id`, `p_evento_id` (`22023`) e `v_motivo := pg_catalog.btrim(p_motivo)` com `char_length(v_motivo) BETWEEN 1 AND 500` (se vazio, lança `22023` com `'Informe o motivo do acesso'`).
     4. Verifica existência do espaço `p_espaco_id` em `public.espacos` (se não existir, lança `P0002`).
     5. Verifica que o operador não é membro permanente `'rahz'` do espaço (`EXISTS (SELECT 1 FROM public.membros m WHERE m.espaco_id = p_espaco_id AND m.usuario_id = v_operador_id AND m.papel = 'rahz' AND NOT m.somente_suporte)` -> lança `23505`, mapeado para `409 Conflict`).
     6. Fixa `v_inicio := pg_catalog.now()` e `v_fim := v_inicio + interval '2 hours'` (sempre hora do banco) e insere em `public.acessos_suporte`.
     7. Garante a âncora de autoria em `public.membros`:
        ```sql
        INSERT INTO public.membros (espaco_id, usuario_id, nome, papel, somente_suporte)
        VALUES (p_espaco_id, v_operador_id, v_operador_nome, 'rahz', true)
        ON CONFLICT (espaco_id, usuario_id) DO NOTHING;
        ```
     8. Grava na **mesma transação** o evento `nucleo.suporte_iniciado` em `public.eventos` (`pessoa_id = NULL`, `alvo_tipo = 'acesso_suporte'`, `alvo_id = p_acesso_id`, `dados = jsonb_build_object('acessoSuporteId', p_acesso_id, 'inicioEm', ..., 'fimEm', ...)`). O gatilho `eventos_autoria_confiavel` fixa `ator_id = app.usuario_id` e `ocorrido_em = clock_timestamp()`. O texto livre de `motivo` fica apenas em `public.acessos_suporte.motivo`, nunca em `eventos.dados`.
     9. Devolve `(id, espaco_id, espaco_nome, operador_id, inicio_em, fim_em)`.

## 3. Mapa completo de funções e políticas que mudam

### 3.1 Funções em `privado` atualizadas em `0045_rls_e_funcoes_suporte.sql`

Todas mantêm `SET search_path = ''`, grants mínimos exclusivos para `app_usuario` e vigência estrita por `pg_catalog.now() >= a.inicio_em AND pg_catalog.now() < a.fim_em` combinada com vínculo ativo em `privado.operadores_rahz`:

| Função | Origem | Mudança |
|---|---|---|
| `privado.e_membro(p_espaco_id uuid)` | `0003` | Passa a aceitar membro permanente (`public.membros` com `NOT m.somente_suporte`) **ou** acesso de suporte vigente (`public.acessos_suporte` + `privado.operadores_rahz` com `now() >= inicio_em AND now() < fim_em`). |
| `privado.papel_atual()` | `0019` | Passa para `SECURITY DEFINER SET search_path = ''` (evitando recursão com a RLS de `public.acessos_suporte` que chama `papel_atual()` e permitindo conferir `privado.operadores_rahz`). Devolve `m.papel` se for membro permanente (`NOT m.somente_suporte`), ou `'rahz'` se houver acesso de suporte vigente, ou `NULL`. |
| `privado.meus_espacos()` | `0006` | Mantém assinatura `(id, nome, papel)`. Lista espaços de membro permanente (`NOT m.somente_suporte`) unidos aos espaços com acesso de suporte vigente (`papel = 'rahz'`), sem duplicar. |
| `privado.meus_espacos_com_pacote()` | `0021` | Mantém assinatura original. Mesma união de vínculo permanente + acesso de suporte vigente (`papel = 'rahz'`). |
| `privado.meus_espacos_com_contexto()` | `0028` | Mantém assinatura original. Mesma união de vínculo permanente + acesso de suporte vigente (`papel = 'rahz'`). |
| `privado.alterar_bloco(p_bloco, p_ligado)` | `0021` | Remove o `EXISTS` redundante em `public.membros` no `UPDATE ... WHERE`, confiando na checagem já existente `privado.papel_atual() IS DISTINCT FROM 'rahz'` para funcionar durante suporte vigente e bloquear após o vencimento. |
| `privado.alterar_dicionario(...)` | `0028` | Remove o `EXISTS` redundante em `public.membros` no `UPDATE ... WHERE`, confiando na checagem já existente `privado.papel_atual() NOT IN ('dono', 'rahz')`. |

### 3.2 Função explicitamente NÃO alterada

- `privado.usuario_e_membro(uuid)` (`0042`): mantida intacta conforme regra do card (já aceita qualquer usuário em `privado.operadores_rahz`).

### 3.3 Políticas RLS

- **Política nova:** `acessos_suporte_leitura_dono_rahz` (`FOR SELECT TO app_usuario` em `public.acessos_suporte`).
- **Políticas existentes (0 alterações necessárias):** todas as políticas das demais 13 tabelas em `public` (`espacos`, `membros`, `organizacoes`, `pessoas`, `relacoes`, `vinculos`, `locais`, `grupos`, `compromissos`, `eventos`, `links_acesso`, `tarefas`, `demo_marcacoes`) já usam exclusivamente `privado.e_membro(...)` e `privado.papel_atual()`. Ao atualizar essas duas funções, todas passam automaticamente a respeitar o acesso de suporte durante a janela de 2 horas e a negar acesso assim que vence.

## 4. Decisão sobre `eventos.ator_id` (FK `eventos_espaco_ator_fk`)

A FK `eventos_espaco_ator_fk (espaco_id, ator_id) -> public.membros(espaco_id, usuario_id) ON DELETE RESTRICT` não pode ser afrouxada nem removida. Durante o modo suporte, não só `nucleo.suporte_iniciado` é gravado, como qualquer ação corretiva do operador (criar/editar local, turma, pessoa, vínculo ou link) grava eventos com `ator_id = app.usuario_id` via gatilho `eventos_autoria_confiavel`.

### Alternativas avaliadas

1. **Escolhida: âncora de autoria em `public.membros` com `somente_suporte = true` (e `CHECK (NOT somente_suporte OR papel = 'rahz')`).**
   - Criada via `ON CONFLICT DO NOTHING` dentro de `privado.abrir_acesso_suporte`.
   - **Nunca concede acesso por si só:** `privado.e_membro`, `privado.papel_atual` e as três `privado.meus_espacos*` ignoram linhas com `somente_suporte = true`; o acesso vale **exclusivamente** enquanto `now() >= inicio_em AND now() < fim_em` em `public.acessos_suporte` e o usuário continuar em `privado.operadores_rahz`.
   - **Nunca é apagada:** preserva integralmente `eventos_espaco_ator_fk ON DELETE RESTRICT` e mantém a autoria humana real (`ator_id`) em todos os eventos históricos.
   - **Invisível na lista de membros permanentes:** `lerResumoEspacoAtivoNoBanco` filtra `somente_suporte = false`, mantendo `/membros` limpo enquanto o dono consulta o histórico completo de suporte em **Configurações > Acessos da Rahz**.
   - Permite ainda que `GET /api/nucleo/acessos-suporte` faça `JOIN` direto entre `public.acessos_suporte` e `public.membros` sob RLS para exibir o nome do operador, sem precisar de nova função `SECURITY DEFINER` de leitura.
2. **Rejeitada: gravar `ator_id = NULL` nos eventos em modo suporte.**
   - Perderia o registro de qual operador praticou cada ação (misturando ação humana de suporte com tarefas automáticas de `app_sistema`) e exigiria contornar o gatilho `eventos_autoria_confiavel`.

## 5. Como o vencimento chega ao 403 e à faixa `"Modo suporte"`

- **Enquanto vigente (`now() >= inicio_em AND now() < fim_em`):**
  - `privado.meus_espacos_com_contexto()` retorna o espaço com `papel = 'rahz'`.
  - `GET /api/espacos/ativo` (dentro da transação de `comTransacao`) consulta `public.acessos_suporte` + `public.membros` e devolve `espaco.modoSuporte: true` (e `suporteFimEm`), **sempre derivado do banco**, nunca apenas de estado do navegador.
  - `LayoutPrincipal` exibe no topo de todas as telas a faixa fixa `"Modo suporte: <nome do espaço>"` enquanto `espaco.modoSuporte === true`.
- **No instante em que vence (`now() >= fim_em`):**
  - Na próxima requisição a qualquer rota com espaço ativo, o middleware chama `obterContexto()` -> `privado.meus_espacos_com_contexto()` não retorna mais aquele espaço.
  - Como o cookie `espaco_ativo` ainda traz o UUID vencido, `obterContexto()` devolve `{ ok: false, tipo: 'FORBIDDEN', limparCookie: true }`.
  - `src/servidor/app.ts` limpa o cookie (`Set-Cookie: espaco_ativo=; Max-Age=0`) e devolve **HTTP 403** (`FORBIDDEN`).
  - No nível do banco (RLS direta), `privado.e_membro` retorna `false` e `privado.papel_atual()` retorna `NULL`, resultando em 0 linhas em `SELECT` e `42501` em escrita.
  - Nos testes, o vencimento é simulado alterando `inicio_em` e `fim_em` no banco para o passado (ex.: `-3 hours` e `-1 hour`, preservando o CHECK `fim_em = inicio_em + interval '2 hours'`), sem `sleep`.

## 6. Rotas, autorização e Sentry

### Novas rotas de API

| Rota | Classe em `CLASSIFICACAO_ROTAS` | Comportamento |
|---|---|---|
| `POST /api/rahz/espacos/:id/suporte` | `{ operadorRahz: true, motivo: 'Abertura de acesso de suporte restrita a operadores da Rahz.' }` | Valida UUID `:id` e `{ motivo }` (obrigatório após `trim`, 1 a 500 chars; vazio devolve `400` com `"Informe o motivo do acesso"`). Chama `privado.abrir_acesso_suporte`, grava cookie `espaco_ativo` e devolve `201 { acesso }`. Se operador já for `rahz` permanente, devolve `409`. Se espaço não existir, `404`. Nunca loga o texto de `motivo`. |
| `GET /api/nucleo/acessos-suporte` | `{ bloco: 'nucleo', papelMinimo: 'dono' }` | Roda em transação somente leitura (`comTransacaoLeitura`) sob RLS. Faz `SELECT` em `public.acessos_suporte` + `public.membros` e devolve `{ fuso, acessos: [{ id, operadorNome, motivo, inicioEm, fimEm, vigente }] }` (sem e-mail). |

- Atualizar `src/servidor/autorizacao.test.ts` (cobertura do registro).
- Atualizar `SEGMENTOS_ROTA_PERMITIDOS` em `src/lib/sanitizar-sentry.ts` com `'suporte'`, `'acessos-suporte'` e `'acessos-rahz'`.

## 7. Telas (375 px + fonte 200%, chunks lazy)

1. **`/rahz/espacos/$id/suporte`** (`TelaSuporteEspacoRahz`, lazy-loaded, protegida por `GuardaOperadorRahz`):
   - Exibe nome do espaço, campo `"Motivo do acesso"`, validação com `"Informe o motivo do acesso"`, botão `"Entrar em modo suporte"` (`min-h-11`).
   - Ao confirmar, chama `POST /api/rahz/espacos/:id/suporte`, invalida `['espacos']` e `['espaco-ativo']` e navega para `/hoje`.
   - Em `/rahz/espacos`, cada cartão de espaço mostra o link `"Entrar em suporte"` apontando para `/rahz/espacos/$id/suporte` (ou `"Abrir espaço"` se o operador já for membro permanente daquele espaço).
2. **Faixa fixa `"Modo suporte: <nome do espaço>"`** em `LayoutPrincipal` (`src/web/rotas.tsx`):
   - Visível no topo de todas as telas autenticadas sempre que `espacoVisivel?.modoSuporte === true` (vindo de `GET /api/espacos/ativo`).
   - Tokens do tema (`border-warning/60 bg-warning/15 text-foreground`), `role="status"`, `min-w-0 wrap-anywhere`, sem overflow em 375 px e 320 px com fonte 200%.
3. **`/configuracoes/acessos-rahz`** (`TelaAcessosRahz`, lazy-loaded em `src/web/acessos-rahz.tsx`, registrada em `REGISTRO_BLOCOS.nucleo.rotas` com `label: 'Configurações > Acessos da Rahz'` e `papelMinimo: 'dono'`):
   - Restrita a `dono`/`rahz` (`equipe` vê acesso restrito sem chamar a API).
   - 4 estados (carregando, erro com `"Tentar de novo"`, vazio e lista com data/hora no fuso do espaço `dd/mm/aaaa hh:mm`, operador, motivo e selo `"Em andamento"` quando vigente).
4. **Nomes de tela (NUC.8):** declarar `/rahz/espacos/$id/suporte` (`"Acesso de suporte"`) em `NOMES_TELAS_FIXAS` e `/configuracoes/acessos-rahz` via `ROTAS_BLOCOS` para manter o teste de cobertura de rotas verde.

## 8. Seed de demonstração e motor de isolamento

- **`scripts/seed/nucleo.ts`:** semear 1 registro histórico **já encerrado** (`inicio_em = '2026-11-10T10:00:00.000Z'`, `fim_em = '2026-11-10T12:00:00.000Z'`) em `espacoA` (`DEMO_IDS.acessoSuporteA`) e 1 em `espacoB` (`DEMO_IDS.acessoSuporteB`), garantindo amostras nos dois espaços para o motor de isolamento **sem** ativar `"Modo suporte"` na demonstração.
- **`tests/isolamento/motor.ts`:** `public.acessos_suporte` é a primeira tabela em `public` com `SELECT` restrito a `dono`/`rahz`. Declarar `TABELAS_LEITURA_RESTRITA_DONO = new Set(['acessos_suporte'])` no motor para exigir `0` linhas de `equipeA` (comprovando o bloqueio!) e `> 0` linhas do próprio espaço (`0` do alheio) para `donoA`, `donoB` e `membroAmbos`.
- Atualizar `TABELAS_SEMEADAS` em `tests/banco/seed-demo.test.ts` (17 tabelas).

## 9. Plano de testes e matriz critério -> evidência

| Critério de aceite | Evidência planejada |
|---|---|
| 1. Operador da Rahz entra num espaço informando motivo, e o topo mostra `"Modo suporte"` o tempo todo | `src/blocos/nucleo/suporte.test.ts` (`POST /api/rahz/espacos/:id/suporte` + `GET /api/espacos/ativo` retornando `modoSuporte: true`), `src/web/suporte.test.tsx` (faixa fixa `"Modo suporte: <nome>"` vindo do servidor em `/hoje` e em outra tela) e `e2e/suporte.spec.ts` |
| 2. Dono vê em `Configurações > Acessos da Rahz` a data, o operador e o motivo de cada acesso | `src/blocos/nucleo/suporte.test.ts` (`GET /api/nucleo/acessos-suporte` para dono vs 403 para equipe), `src/web/suporte.test.tsx` (4 estados) e `e2e/suporte.spec.ts` |
| 3. Depois de 2 horas, a API devolve 403 para o operador naquele espaço | `src/blocos/nucleo/suporte.test.ts` (adiantando/recuando `inicio_em`/`fim_em` no banco sem `sleep`, verificando `403` + limpeza de `espaco_ativo` + `meus_espacos*` sem o espaço) e `tests/isolamento/suporte.test.ts` |
| 4. Sistema recusa acesso sem motivo com `"Informe o motivo do acesso"` | `src/blocos/nucleo/suporte.test.ts` (HTTP 400 + erro `22023` direto na função SQL para vazio e só espaços), `src/web/suporte.test.tsx` e `e2e/suporte.spec.ts` |

Testes adicionais obrigatórios:
- **Isolamento (`tests/isolamento/suporte.test.ts`):** operador (que não é membro permanente de A nem B) com acesso vigente em A lê/atua em A (inclusive gravando evento com `ator_id` real) e **não lê nada de B**; depois de vencido (`fim_em < now()`), **não lê nada de A** (nem via RLS direta nem via `meus_espacos*`, nem via `alterar_bloco`/`alterar_dicionario`); tentativa de `INSERT`/`UPDATE`/`DELETE` direto em `public.acessos_suporte` como `app_usuario` dá `42501`; `equipe` lê 0 linhas em `public.acessos_suporte`.
- **Operador já membro permanente `rahz`:** recebe `409` ao tentar abrir acesso de suporte no espaço que criou no NUC.5 e não ativa faixa `"Modo suporte"`.
- **Evento na mesma transação:** `nucleo.suporte_iniciado` gravado atomicamente com `ator_id = operador_id` e zero texto de `motivo` ou PII em `dados`.
- **Privacidade em logs/erros e Sentry:** nenhum log de erro imprime conexão, e-mail nem o motivo digitado; segmentos novos preservados em `normalizarCaminhoRota`.
- **E2E (`e2e/suporte.spec.ts`):** fluxo completo em 375 px + fonte 200% (operador sem vínculo permanente entra no espaço via `/rahz/espacos/:id/suporte`, tenta sem motivo e vê `"Informe o motivo do acesso"`, informa motivo, vê faixa `"Modo suporte: ..."` fixa em `/hoje` e `/locais`, dono vê data/operador/motivo em `Configurações > Acessos da Rahz`, e após expirar a janela no banco a API devolve `403`).

## 10. Riscos e mitigações

- **Recursão infinita de RLS em `privado.papel_atual()`:** mitigado definindo `privado.papel_atual()` como `SECURITY DEFINER SET search_path = ''`, lendo diretamente `public.membros`, `public.acessos_suporte` e `privado.operadores_rahz` sem passar pela RLS de `acessos_suporte`.
- **Quebra da FK `eventos_espaco_ator_fk`:** mitigado pela linha âncora `somente_suporte = true` em `public.membros`, nunca apagada e nunca capaz de conceder acesso fora da janela vigente.
- **Estouro do teto do bundle inicial (hoje 194.57 KB gzip, teto 200 KB):** mitigado mantendo as duas telas novas (`/rahz/espacos/$id/suporte` e `/configuracoes/acessos-rahz`) em chunks `React.lazy`, deixando no bundle inicial apenas a pequena faixa condicional em `LayoutPrincipal`.
- **Vazamento de segredo/motivo em testes ou logs:** nenhum valor de alta entropia nos testes (`'x'.repeat(40)`) e nenhum log imprimindo `motivo`, e-mail ou `DATABASE_URL`.
