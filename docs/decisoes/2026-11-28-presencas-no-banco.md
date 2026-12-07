# Decisão: Presenças no banco (PRE.1)

- **Data:** 2026-11-28
- **Card:** PRE.1 (`t_3fddeb9b`), bloco `presenca`
- **Status:** Implementada fora da fábrica (Claude local), aguardando o merge do Gustavo
- **Superfície sensível:** migration, RLS e rota de API que recebe lote

## 1. Tabela `public.presencas` (migration 0051)

`id`, `espaco_id`, `compromisso_id`, `pessoa_id`, `nome_visitante`, `situacao`, `marcado_em`, `marcado_por`, `recebido_em`.

- **`id`:** é UUID v7 gerado no celular. O banco confere a versão e a variante (`presencas_id_v7`), e o serviço recusa outro formato com `ID_INVALIDO`.
- **Situações:** `presente`, `falta`, `falta_justificada`, `experimental` e `visitante`.
  - O visitante leva só o nome (até 120 caracteres), sem pessoa.
  - As outras situações levam a pessoa, sem nome.
- **Chaves estrangeiras compostas:** para `compromissos(espaco_id, id)` e `pessoas(espaco_id, id)`. Elas são ligadas em `src/servidor/esquema.ts` pela fábrica `criarTabelaPresencas`, no mesmo padrão de `vinculos`. Também há uma para `membros(espaco_id, usuario_id)` em `marcado_por`.
- **Histórico só de acréscimo** (`fabrica: sem-atualizado`): não há UPDATE nem DELETE, e todas as marcações ficam.

## 2. RLS e gatilhos (migration 0052)

- **Leitura e gravação:** para qualquer membro do espaço ativo. A equipe grava presenças, que é a exceção do card à regra de escrita só de dono e rahz.
- **Grants:** `app_usuario` só tem SELECT e INSERT; `app_sistema`, `app_auth` e `app_publico` ficam sem acesso.
- **`privado.conferir_presenca` (BEFORE INSERT, SECURITY INVOKER):**
  - `marcado_por` vem de `app.usuario_id` e `recebido_em` vem do relógio do banco, nunca do pedido.
  - **Relógio adiantado no celular:** um `marcado_em` maior que `recebido_em` é limitado a `recebido_em`. Assim uma marcação "do futuro" não vence para sempre as marcações seguintes.
  - Linha de outro espaço passa direto para a RLS recusar (42501). Aula inexistente ou de outro espaço passa direto para a chave estrangeira recusar (23503).
  - **Reenvio de um id já gravado** passa direto, para o `ON CONFLICT` tratar como repetido. Isso vale mesmo fora do prazo.
  - **Aula cancelada** (`PRE03`, "Cancelado na agenda") e **aula de dia futuro** (`PRE04`, "Ainda não aconteceu") são recusadas para todos os papéis. Sem isso, uma marcação numa aula futura a tornaria `realizada` antes de acontecer, e a regeração do AGD.4 já não a apagaria.
  - **Janela de correção:** com o papel equipe, a gravação só é aceita até o fim do dia seguinte ao da aula, no fuso do espaço e pelo relógio do banco. Depois disso, o erro `PRE01` vira "Prazo de correção encerrado". Dono e rahz gravam sempre.
  - **Vínculo ativo na data da aula:** `presente`, `falta` e `falta_justificada` exigem vínculo da pessoa, no grupo da aula quando a aula tem grupo. Sem vínculo, o erro `PRE02` vira "Sem vínculo ativo na data da aula". `experimental` e `visitante` não exigem vínculo: a aula experimental é justamente de quem ainda não tem matrícula.
- **`privado.marcar_compromisso_realizado` (AFTER INSERT, SECURITY DEFINER):** muda a aula da própria linha de `prevista` para `realizada`. É SECURITY DEFINER porque a equipe não edita `compromissos`. A regeração do AGD.4 só mexe em aula `prevista`, então não toca na aula realizada.
- **`public.presenca_atual`:** é uma visão `security_invoker` (respeita a RLS de quem consulta, exige Postgres 15 ou mais novo).
  - Para cada pessoa numa aula, mostra a marcação com maior `marcado_em` e desempata por `recebido_em` e `id`.
  - Cada visitante aparece separado.
- **Índice único `eventos_chamada_registrada_unica_uidx`:** um único evento de registro por aula, mesmo com lotes chegando ao mesmo tempo.

## 3. Rota

`POST /api/fila/presenca`, no contrato da fila do FUN.10:

- O tipo `presenca` entra em `TIPOS_FILA` com papel mínimo `equipe` e o bloco `presenca`.
- O insert usa `on conflict do nothing` sobre `(espaco_id, id)`.
- Cada item roda no seu savepoint. Um item recusado não derruba o lote.
- A fila ganhou `RecusaItemFila` (em `src/lib`), para o bloco devolver código e mensagem próprios por item. Os códigos de banco recusados de antes continuam iguais.

## 4. Eventos

- **`presenca.chamada_registrada`:** um por aula, na primeira marcação, gravado de forma idempotente pelo índice único. O alvo é o compromisso, e `dados` vai vazio.
- **`presenca.ausencia_registrada`:** um por marcação de `falta` ou `falta_justificada`. Leva a pessoa e o alvo é a presença, com `dados` `{ compromissoId, situacao }` e nunca o nome.

O nome `presenca.chamada_registrada` vem do card. Como o lint de vocabulário proíbe a palavra no código dos blocos, o valor fica em `src/lib/presencas.ts` (constante `TIPO_EVENTO_REGISTRO_DA_AULA`) e o índice parcial fica só na migration SQL (0052).

## 5. O registro de rotas da presença saiu do `index.ts` do bloco

`src/web/blocos.tsx` importava `REGISTRO_PRESENCA` do `index.ts` do bloco. Agora esse `index.ts` também exporta a tabela e o serviço do servidor, e isso levava o Drizzle para o pacote inicial do celular. Medi: o pacote foi de 197 KB para 275 KB, acima do teto de 200 KB. O registro (as duas rotas de demonstração) passou para `blocos.tsx`, como o dos outros blocos, e o tamanho voltou a 197,55 KB.

## 6. Seed

`scripts/seed/presenca.ts` grava, no `semearDepois` (depois dos vínculos), uma aula passada em cada espaço (19/11 no A e 18/11 no B, com IDs fixos) e uma presença nela. A aula passa a `realizada`.
- **Fica no passado de propósito:** assim não muda a semana que a agenda regera.
- **É do tipo `extra`, com o grupo,** para não colidir com a aula de grupo que a rotina gera no mesmo dia e horário quando o relógio da seed cai nessa semana.

Três testes do AGD.4 que apagam todas as aulas da seed agora apagam antes as presenças.

## 7. Fora do escopo

A tela (PRE.2), o funcionamento sem sinal (PRE.3) e a frequência (PRE.7). O card fala em "rota de demonstração" no Como testar: não há tela nova. O envio repetido do lote é provado nos testes contra a rota real.

## 8. Revisão independente (28/11) e renumeração

**Renumeração:** depois do merge do AGD.5 (migration 0050), as migrations deste card passaram a ser `0051` (tabela) e `0052` (RLS, gatilhos, visão e índice).

**Corrigido nesta branch:**
- aula cancelada e aula de dia futuro recusadas no gatilho;
- seed com aula `extra`;
- CHECK do UUID v7 com a variante;
- `listarPresencaAtual` validando o id;
- teste da visão: `security_invoker`, privilégios dos quatro papéis e leitura com o membro dos dois espaços.

**Fica registrado para depois:**
- **Achado 3, travamentos nas migrations em produção:** as migrations pendentes rodam numa transação só, sem `lock_timeout`. As chaves estrangeiras e o `CREATE UNIQUE INDEX` em `eventos` travam tabelas durante a migration. Com banco pequeno o efeito é de milissegundos, mas antes de ter tráfego real vale configurar `lock_timeout` e `statement_timeout` em `scripts/migrar.ts` e criar índices em tabelas grandes com `CONCURRENTLY`. Isso muda o migrador de todos os cards, então é card próprio.
- **Achado 5, data mínima para `marcado_em`:** `marcado_em` não tem limite inferior. É melhoria sem risco de segurança: o prazo e a autoria não dependem dele.
- **Achado 6, segunda parte:** a chave primária em `id` mais o índice único `(espaco_id, id)` seguem o padrão de `demo_marcacoes`. A troca não foi feita.
