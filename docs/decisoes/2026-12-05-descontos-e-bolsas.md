# Decisão: Descontos e bolsas (DIN.2)

- **Data:** 2026-12-05
- **Card:** DIN.2 (`t_c48dad70`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migration, RLS por papel com `privado.pode_ver_dinheiro()` e rotas restritas a `dono` e `rahz`.
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`, criação do bloco `dinheiro` e da função `privado.pode_ver_dinheiro()`), PR-11 ajustada em 05/12/2026.

## 1. Contexto e objetivo

Implementa a parte de descontos da feature DIN-01: desconto de irmão, bolsa, pagamento antecipado e combinados passam a ficar registrados com tipo, valor e motivo estruturado, evitando preços avulsos sem histórico. Inclui a função pura `dinheiro.aplicarDesconto` e a tela de gestão em Configurações > Descontos (somente para o dono).

## 2. Decisões tomadas

### 2.1 Arredondamento do meio centavo em `aplicarDesconto`

- `aplicarDesconto(valorCentavos, desconto)` fica em `src/lib/dinheiro.ts` (para uso nas telas sem importar o bloco servidor) e é reexportada em `src/blocos/dinheiro/index.ts`.
- Percentuais são armazenados em centésimos de ponto percentual (`10% = 1000`, `50% = 5000`, `33,33% = 3333`), no intervalo inteiro `0..10000`.
- Valores fixos são armazenados em centavos inteiros (`0..100000000`).
- O cálculo usa exclusivamente aritmética inteira com `BigInt` (`(BigInt(valorCentavos) * BigInt(valor) + 5000n) / 10000n`), sem ponto flutuante.
- **Regra do meio centavo (half-up no abatimento):** quando a parte fracionária do desconto em centavos é exatamente `0,5` centavo (resto `5000 / 10000`) ou maior, o abatimento é arredondado para cima (1 centavo a mais de desconto, favorecendo o pagador). Abaixo de `0,5` centavo, arredonda para baixo.
  - Exemplos: `10%` sobre `R$ 180,00` (`18000`) -> abatimento `1800` -> `R$ 162,00` (`16200`); `33,33%` sobre `R$ 0,10` (`10`) -> abatimento exato `3,333` -> `3` -> `R$ 0,07` (`7`); `50%` sobre `R$ 0,01` (`1`) -> abatimento exato `0,5` -> `1` -> `R$ 0,00` (`0`); `50%` sobre `R$ 0,03` (`3`) -> abatimento exato `1,5` -> `2` -> `R$ 0,01` (`1`).
- Em todos os casos, o valor final é limitado por `Math.max(0, ...)` para nunca resultar negativo (por exemplo, desconto fixo de `R$ 50,00` sobre `R$ 40,00` devolve `0`).

### 2.2 Motivos configurados no pacote e validados no banco

- Definimos o domínio fechado `MOTIVOS_DESCONTO = ['irmao', 'bolsa', 'pagamento_antecipado', 'combinado']` em `src/pacotes/tipos.ts`, exposto em `PACOTE_ARTES_MARCIAIS.configuracao.dinheiro.motivosDesconto` e lido por `obterMotivosDescontoPacote` em `src/pacotes/index.ts`, seguindo o padrão de `motivosSaida`.
- O banco grava a chave (`irmao`, `bolsa`, `pagamento_antecipado`, `combinado`), protegida por `CHECK (motivo is not null and motivo in (...))`.
- O serviço também confere se o motivo está habilitado no pacote do espaço ativo antes de gravar.
- A tela exibe o rótulo em português (`Irmão`, `Bolsa`, `Pagamento antecipado`, `Combinado`) definido em `ROTULOS_MOTIVO_DESCONTO` (`src/lib/dinheiro.ts`).

### 2.3 Política de UPDATE restrita a desativar e reativar (`ativo`)

- Seguindo a lição de privilégio mínimo da revisão do DIN.1, avaliamos se `public.descontos` precisava de `UPDATE`.
- Como a tabela tem o campo `ativo` (default `true`) e um desconto não deve ser excluído depois de usado em assinaturas futuras (DIN.4), a tela oferece desativar e reativar.
- Por isso, `app_usuario` recebe `GRANT SELECT, INSERT, UPDATE` (sem `DELETE` e sem `TRUNCATE`) com política `descontos_update` usando exclusivamente `privado.pode_ver_dinheiro()`.
- No serviço e na rota `PATCH /api/descontos/:id`, o esquema de entrada é `.strict()` contendo apenas `{ ativo: boolean }`: `nome`, `tipo`, `valor` e `motivo` não podem ser editados depois de criados, garantindo estabilidade para o histórico de combinados.

### 2.4 RLS, autorização de rotas e eventos

- Todas as políticas de `public.descontos` (`descontos_select`, `descontos_insert`, `descontos_update` na migration `0084_rls_descontos.sql`) usam exclusivamente `espaco_id = app.espaco_id`, `privado.e_membro(espaco_id)` e `privado.pode_ver_dinheiro()`, sem consultar `privado.papel_atual()` diretamente.
- `app_sistema`, `app_auth` e `app_publico` não recebem nenhuma permissão em `public.descontos`.
- Rotas registradas em `/api/descontos` e declaradas em `CLASSIFICACAO_ROTAS` com `{ bloco: 'dinheiro', papelMinimo: 'dono' }`:
  - `GET /api/descontos` (aceita `?incluirInativos=true|false`)
  - `POST /api/descontos`
  - `PATCH /api/descontos/:id` (somente `{ ativo }`)
- Segmento `'descontos'` adicionado à allowlist de `src/lib/sanitizar-sentry.ts`.
- Eventos gravados na mesma transação via `registrarEvento`, levando apenas IDs e campos estruturados (sem texto livre nem dado pessoal):
  - `dinheiro.desconto_criado` (`tipo`, `valor`, `motivo`)
  - `dinheiro.desconto_atualizado` (`camposAlterados: ['ativo']`, `ativo`)

### 2.5 Tela Configurações > Descontos

- Registrada em `REGISTRO_BLOCOS.dinheiro.rotas` (`src/web/blocos.tsx`) no caminho `/configuracoes/descontos`, rótulo `Configurações > Descontos`, `papelMinimo: 'dono'`, carregamento tardio (`lazy`) em `src/web/rotas.tsx` com `ConteudoComEspaco papelMinimo="dono"` e `GuardaBloco bloco="dinheiro"`.
- Importa apenas de `@/components/ui/`, `@/lib/dinheiro`, `@/pacotes` e `./espacos-api`, sem importar o bloco servidor.
- Cobre os quatro estados (carregando, erro com "Tentar de novo", vazio com ação de criar, sucesso), exibe percentuais como `10%` e valores fixos como `R$ 4.500,00`, e mantém zero rolagem horizontal em 375 px (inclusive com fonte em 200%).

## 3. Modelo de dados e integridade

- `drizzle/0083_dinheiro_descontos.sql`: cria `public.descontos` com PK `id` (UUIDv7), `espaco_id`, `nome`, `tipo`, `valor`, `motivo`, `ativo`, `criado_em`, `atualizado_em`, `UNIQUE (espaco_id, id)`, FK `(espaco_id) -> public.espacos(id) ON DELETE RESTRICT`, índice `(espaco_id, ativo, nome)` e CHECKs `descontos_nome_valido`, `descontos_tipo_valido`, `descontos_valor_valido` e `descontos_motivo_valido`.
- `drizzle/0084_rls_descontos.sql`: ativa RLS, cria as políticas com `privado.pode_ver_dinheiro()`, aplica `REVOKE ALL` / `GRANT SELECT, INSERT, UPDATE` para `app_usuario` e instala os gatilhos `descontos_espaco_fixo` e `descontos_atualizado_em`.

## 4. Seed de demonstração

`scripts/seed/dinheiro.ts` semeia de forma idempotente:
- Espaço A ("Judô Exemplo"): `"Irmão 10%"` (`percentual`, `1000`, motivo `irmao`, `ativo: true`).
- Espaço B ("Judô Filial Demo"): `"Irmão Filial 10%"` (`percentual`, `1000`, motivo `irmao`, `ativo: true`), garantindo cobertura do motor de isolamento nos dois espaços.

## 5. Fora do escopo

- Aplicação do desconto na assinatura e na cobrança (DIN.4).
- Recompensa de indicação (VND.9, V3).
