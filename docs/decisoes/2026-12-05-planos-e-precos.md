# Decisão: Planos e preços com histórico (DIN.1)

- **Data:** 2026-12-05
- **Card:** DIN.1 (`t_3507b286`), bloco novo `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migration, novo bloco no catálogo (`espacos.blocos_ligados` e `privado.alterar_bloco`), RLS por papel com função única `privado.pode_ver_dinheiro()` e rotas de API restritas a `dono` e `rahz`.
- **Relacionadas:** NUC.2 (`privado.papel_atual()` e autorização), NUC.3 (`pacotes` e `blocos`), AGD.1 (`locais`), PR-11 ajustada em 05/12/2026.

## 1. Contexto e objetivo

Primeiro card da V1 (Dinheiro em dia), implementa a camada de dados e serviço da DIN-01: o espaço cadastra o que vende (plano recorrente, pacote de créditos ou oferta avulsa) com histórico de preços por data de vigência (`vale_desde`), garantindo que um reajuste futuro não altere o preço vigente anterior nem o que já foi combinado.

## 2. Decisões tomadas

### 2.1 Função única `privado.pode_ver_dinheiro()` (PR-11 ajustada em 05/12)

Em vez de consultar `privado.papel_atual()` diretamente nas políticas de RLS, criamos a função `privado.pode_ver_dinheiro()` em `privado` (`LANGUAGE sql`, `STABLE`, sem `SECURITY DEFINER`, `SET search_path = ''`, `GRANT EXECUTE` exclusivo para `app_usuario`):

```sql
CREATE OR REPLACE FUNCTION privado.pode_ver_dinheiro()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(privado.papel_atual() IN ('dono', 'rahz'), false);
$$;
```

- Todas as políticas (`SELECT`, `INSERT`, `UPDATE`) de `public.ofertas` e `public.precos_oferta` usam exclusivamente `privado.pode_ver_dinheiro()` (junto de `espaco_id = app.espaco_id` e `privado.e_membro(espaco_id)`).
- Sem `DELETE` nem `TRUNCATE` para `app_usuario` (oferta se desativa com `ativa = false`; reajuste é linha nova em `precos_oferta`).
- Sem acesso para `app_sistema`, `app_auth` ou `app_publico` neste card. Quando a rotina de cobrança (DIN.7) precisar ler ofertas/preços sob `app_sistema`, o grant estreito será adicionado lá.
- Quando o perfil financeiro (sócio, secretária) entrar em card próprio, basta atualizar `privado.pode_ver_dinheiro()` sem reescrever nenhuma política de RLS do bloco `dinheiro`.

### 2.2 Bloco `dinheiro` em espaços já existentes

- Atualizamos `BLOCOS` em `src/pacotes/tipos.ts`, `ROTULO_FIXO_BLOCO` em `src/lib/dicionario.ts`, `REGISTRO_BLOCOS` em `src/web/blocos.tsx` (com `rotas: []`, pois não há tela neste card), o default e o CHECK `espacos_blocos_ligados_validos` em `src/blocos/nucleo/esquema.ts` (`0081`) e a função `privado.alterar_bloco` (`0082`).
- **Espaços existentes (incluindo produção):** a migration `0082` liga `'dinheiro'` de forma idempotente nos espaços existentes cujo `pacote_id = 'artes-marciais'` (`WHERE pacote_id = 'artes-marciais' AND NOT ('dinheiro' = ANY(blocos_ligados))`).
- **Motivo:** o pacote `artes-marciais` já inclui `dinheiro` para espaços novos, DIN.1 não expõe nenhuma tela ao usuário, evita 404 inesperado quando a DIN.3 chegar à escola existente e preserva a evolução do espaço legado em `tests/banco/pacotes.test.ts`. Se Gustavo preferir ativação manual por espaço pela Rahz em produção, o operador pode desligar via `PATCH /api/nucleo/blocos/dinheiro` ou remover o `UPDATE` antes do merge.

### 2.3 Nome do tipo de oferta para pacote de créditos

Como `Pacote` já identifica o pacote de nicho (`src/pacotes/tipos.ts`), adotamos o domínio fechado `TIPOS_OFERTA = ['recorrente', 'creditos', 'avulsa']` (com rótulo de tela `'Pacote de créditos'` em `src/lib/dinheiro.ts`).

### 2.4 Rotas definitivas em `/api/ofertas` em vez de rota descartável de demonstração

Em lugar de criar uma rota `/api/demo/...` temporária que seria substituída na DIN.3, criamos já as rotas definitivas do bloco `dinheiro` (todas em `CLASSIFICACAO_ROTAS` com `{ bloco: 'dinheiro', papelMinimo: 'dono' }` e segmentos `'dinheiro'`, `'ofertas'` e `'precos'` na allowlist do Sentry):

| Rota | Papel mínimo | O que faz |
| --- | --- | --- |
| `GET /api/ofertas` | `dono` | Lista ofertas do espaço ativo (`?incluirInativas=true`, `?data=AAAA-MM-DD`) com `precoVigente`, `proximoReajuste` e `localNome`. |
| `GET /api/ofertas/:id` | `dono` | Retorna oferta, histórico completo de `precos`, `precoVigente` e `proximoReajuste` na data informada (ou hoje no fuso do espaço). |
| `POST /api/ofertas` | `dono` | Cria oferta + preço inicial em uma única transação e grava evento `dinheiro.oferta_criada`. |
| `PATCH /api/ofertas/:id` | `dono` | Edita nome, local, idades ou `ativa` (desativar/reativar) e grava evento `dinheiro.oferta_atualizada`. |
| `POST /api/ofertas/:id/precos` | `dono` | Registra novo preço/reajuste (`valorCentavos`, `valeDesde`) sem sobrescrever histórico e grava evento `dinheiro.preco_oferta_registrado`. |

## 3. Modelo de dados e integridade

### 3.1 `public.ofertas` (`drizzle/0081_dinheiro_ofertas_e_precos.sql`)

- Colunas: `id` (UUIDv7 PK), `espaco_id`, `nome` (1..120 sem espaços nas pontas), `tipo` (`recorrente`, `creditos`, `avulsa`), `periodicidade` (`mensal`, `trimestral`, `semestral`, `anual`), `creditos` (`1..1000`), `validade_dias` (`1..3650`), `local_id`, `idade_min` (`0..120`), `idade_max` (`0..120`), `ativa` (default `true`), `criado_em`, `atualizado_em`.
- Chave única composta: `UNIQUE (espaco_id, id)`.
- FKs: `(espaco_id) -> public.espacos(id) ON DELETE RESTRICT` e FK composta `(espaco_id, local_id) -> public.locais(espaco_id, id) ON DELETE RESTRICT` (`ofertas_espaco_local_fk`), garantindo no banco a recusa (`23503`) de local de outro espaço.
- CHECKs de integridade no banco: `ofertas_nome_valido`, `ofertas_tipo_valido` (com `IS NOT NULL`), `ofertas_regras_tipo` (recorrente exige periodicidade; `creditos` exige `creditos` e `validade_dias`; `avulsa` exige todos nulos), `ofertas_idade_min_valida`, `ofertas_idade_max_valida`, `ofertas_idade_intervalo_valido`.
- Índices: `ofertas_espaco_ativa_nome_idx (espaco_id, ativa, nome)` e `ofertas_espaco_local_idx (espaco_id, local_id)`.

### 3.2 `public.precos_oferta` (`drizzle/0081_dinheiro_ofertas_e_precos.sql`)

- Colunas: `id` (UUIDv7 PK), `espaco_id`, `oferta_id`, `valor_centavos` (`0..100000000`, centavos inteiros), `vale_desde` (`date` no calendário do espaço), `criado_em`, `atualizado_em`.
- Chaves únicas compostas: `UNIQUE (espaco_id, id)` e `UNIQUE (espaco_id, oferta_id, vale_desde)`.
- FKs: `(espaco_id) -> public.espacos(id) ON DELETE RESTRICT` e FK composta `(espaco_id, oferta_id) -> public.ofertas(espaco_id, id) ON DELETE RESTRICT` (`precos_oferta_espaco_oferta_fk`).
- Índice: `precos_oferta_espaco_oferta_vigencia_idx (espaco_id, oferta_id, vale_desde DESC)`.

### 3.3 Fuso horário, fronteira entre blocos e eventos

- O dia vigente ("hoje") é sempre calculado pelo `espacos.fuso` (`($agora::timestamptz AT TIME ZONE e.fuso)::date`), nunca pelo relógio do servidor.
- `src/blocos/dinheiro/servico.ts` não lê `public.locais` diretamente: consulta via funções públicas `obterLocalNoBanco` e `listarNomesLocaisNoBanco` exportadas em `src/blocos/agenda/index.ts`. O grafo de imports entre blocos permanece sem ciclos (`dinheiro -> nucleo`, `dinheiro -> agenda`).
- Os eventos (`dinheiro.oferta_criada`, `dinheiro.oferta_atualizada`, `dinheiro.preco_oferta_registrado`) são gravados na mesma transação com `pessoaId: null`, levando apenas IDs, tipos, centavos, datas e nomes de campos alterados (sem dado pessoal e sem texto livre).

## 4. Seed de demonstração

`scripts/seed/dinheiro.ts` (registrado em `SEEDS_BLOCOS`) semeia de forma idempotente:
- Espaço A ("Judô Exemplo"): `"Mensal Sede"` (recorrente mensal, R$ 180,00 vigente há 30 dias e reajuste programado de R$ 200,00 para 60 dias à frente, calculados a partir de `agora`), `"Pacote 10 aulas"` (10 créditos, validade 90 dias, R$ 320,00) e `"Taxa de exame"` (avulsa, R$ 120,00).
- Espaço B ("Judô Filial Demo"): `"Mensal Filial"` (recorrente mensal, R$ 160,00), garantindo cobertura do motor de isolamento nos dois espaços.

## 5. Fora do escopo

- Tela de planos (DIN.3) e descontos/bolsas (DIN.2).
- Preço por porte ou por idade dentro da mesma oferta.
- Perfil financeiro dedicado (card futuro).

## 6. Adendo (DIN.3): data mínima em `registrarPrecoOferta`

- Na revisão da DIN.3 (05/12/2026), `registrarPrecoOferta` (`POST /api/ofertas/:id/precos`) passou a comparar `valeDesde` com o dia de hoje no fuso do espaço (`obterHojeNoEspaco`), recusando datas anteriores a hoje com `400 VALIDATION_FAILED` e `details: { valeDesde: ['A data do reajuste não pode ser anterior a hoje.'] }` antes de inserir em `precos_oferta`.
- O dia de hoje e datas futuras continuam permitidos no reajuste. `criarOferta` (`POST /api/ofertas`) não foi alterado e continua aceitando data passada para o registro do preço inicial da oferta.
