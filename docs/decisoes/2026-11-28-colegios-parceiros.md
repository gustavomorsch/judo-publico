# Decisão: colégios parceiros (PES.9)

- **Data:** 2026-11-28
- **Card:** `t_59940d0c` (PES.9, bloco `pessoas`)
- **Status:** Aprovado por Gustavo (Fase 2: implementação; Opção B para contatos via `POST /api/organizacoes/:id/contatos` com `papelMinimo: 'dono'`; locais ativos e inativos com selo "Inativo" via `GET /api/locais?organizacaoId=...`; eventos `organizacao.criada` e `organizacao.atualizada` sem pessoa e sem texto livre)
- **Relacionadas:** FUN.6 (`pessoas` e `organizacoes`), NUC.1 (`eventos`), NUC.2 (`privado.papel_atual()` e autorização), NUC.3 (`pacotes` e `blocos`), NUC.4 (`dicionario` e termos), AGD.1 (`locais` e `GET /api/locais/organizacoes`), NUC.6 (tela Hoje), PES.1 (`validarContato`)

## 1. Contexto e objetivo

Implementa PES-07: separar a entidade de negócio organização (no pacote de artes marciais, "colégio parceiro") da ideia de local físico de aula (`public.locais`, AGD.1). Um mesmo colégio parceiro pode ter vários contatos (pessoas ligadas via `pessoas.organizacao_id`) e vários locais ou endereços (unidades ligadas via `locais.organizacao_id`).

Na V0, somente o `dono` (e o operador `rahz`) vê e edita organizações na interface e na API, e uma organização nunca é excluída (`DELETE` permanece proibido no banco e ausente na interface).

**Fora do escopo deste card:**
- Quem recebe o pagamento no colégio (DIN.4).
- Funil de parcerias (VND.11).
- Exclusão ou desativação de organizações.

## 2. Migration do `tipo`, coluna `observacao` e CHECKs

Hoje `public.organizacoes` tem `tipo text not null` com o CHECK apenas de tamanho (`organizacoes_tipo_tamanho`), e o seed usa `'colegio'`. A conversão precisa ocorrer **antes** da criação do CHECK de domínio para não falhar em bancos já populados (versões de teste e produção).

### 2.1 Domínio fechado no pacote (`src/pacotes/` e `src/lib/organizacoes.ts`)

Em `src/pacotes/tipos.ts`:
```ts
export const TIPOS_ORGANIZACAO = ['parceira', 'cliente', 'outra'] as const
export type TipoOrganizacao = (typeof TIPOS_ORGANIZACAO)[number]

export interface ConfiguracaoPessoasPacote {
  readonly contato: RegraContatoPessoa
  readonly tiposOrganizacao: readonly TipoOrganizacao[]
}
```

Em `src/pacotes/artes-marciais/index.ts`:
```ts
configuracao: {
  pessoas: {
    contato: 'proprio_ou_responsavel',
    tiposOrganizacao: TIPOS_ORGANIZACAO,
  },
  agenda: {
    tiposLocal: ROTULOS_TIPO_LOCAL,
  },
},
```

- Valor fora de `'parceira' | 'cliente' | 'outra'` falha na compilação do TypeScript (provado com `@ts-expect-error` em `src/pacotes/pacotes.test.ts`).
- `obterTiposOrganizacaoPacote(pacote)` em `src/pacotes/index.ts` devolve a lista configurada pelo pacote do espaço, evitando codificar a lista fixa nos blocos.
- Rótulos de tela ficam em `src/lib/organizacoes.ts` (`parceira: 'Parceira'`, `cliente: 'Cliente'`, `outra: 'Outra'`).

### 2.2 Sequência de migrations em `drizzle/`

1. **`0032_converter_tipo_organizacoes.sql`** (customizada, idempotente, executada antes do CHECK novo):
   ```sql
   UPDATE "public"."organizacoes"
   SET "tipo" = CASE
     WHEN "tipo" = 'colegio' THEN 'parceira'
     WHEN "tipo" IN ('parceira', 'cliente', 'outra') THEN "tipo"
     ELSE 'outra'
   END
   WHERE "tipo" NOT IN ('parceira', 'cliente', 'outra');
   ```
   - `'colegio'` vira `'parceira'`, valores já válidos são preservados e qualquer outro valor antigo vira `'outra'`.
   - Não altera `espaco_id`, portanto respeita o gatilho `organizacoes_espaco_fixo`.

2. **`0033_organizacoes_tipo_e_observacao.sql`** (gerada por `pnpm db:gerar` a partir de `src/blocos/pessoas/esquema.ts`):
   - Remove `organizacoes_tipo_tamanho`.
   - Acrescenta coluna `observacao text` (opcional, `null` por padrão).
   - Acrescenta `organizacoes_tipo_valido`:
     ```sql
     "organizacoes"."tipo" IN ('parceira', 'cliente', 'outra')
     ```
   - Acrescenta `organizacoes_observacao_tamanho`:
     ```sql
     "organizacoes"."observacao" IS NULL
     OR (btrim("organizacoes"."observacao") = "organizacoes"."observacao" AND char_length("organizacoes"."observacao") BETWEEN 1 AND 1000)
     ```
   - Na validação Zod (`esquemaObservacaoOpcional`), faz `.trim()`, converte string vazia para `null` e rejeita texto acima de 1000 caracteres com `400 VALIDATION_FAILED`.

3. **`0034_rls_organizacoes.sql`** (customizada):
   - Substitui a política `FOR ALL` (`organizacoes_do_espaco_ativo`) por políticas separadas por operação (mesmo modelo de `0023_rls_locais.sql`).

### 2.3 Teste da migration com valor antigo

Um teste dedicado aplicará as migrations até `0031` em um PGlite limpo, inserirá organizações com `tipo = 'colegio'`, `tipo = 'valor_antigo_qualquer'` e `tipo = 'cliente'`, aplicará `0032`, `0033` e `0034` na sequência e comprovará que `'colegio'` virou `'parceira'`, `'valor_antigo_qualquer'` virou `'outra'`, `'cliente'` permaneceu `'cliente'` e novos valores fora do domínio falham com `23514`.

## 3. Troca da política de RLS e grants em `public.organizacoes`

### 3.1 Políticas novas (`0034_rls_organizacoes.sql`)

```sql
DROP POLICY organizacoes_do_espaco_ativo ON public.organizacoes;
--> statement-breakpoint
CREATE POLICY organizacoes_select ON public.organizacoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY organizacoes_insert ON public.organizacoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY organizacoes_update ON public.organizacoes
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
```

- **Por que `SELECT` permanece para qualquer membro do espaço ativo?** Porque `GET /api/locais` (acessível à `equipe`) faz `LEFT JOIN public.organizacoes` para mostrar o nome do colégio em cada local.
- **`INSERT` e `UPDATE`:** exigem `espaco_id = app.espaco_id` e `privado.papel_atual() IN ('dono', 'rahz')`, com `USING` e `WITH CHECK` no `UPDATE`.
- **Sem `DELETE`:** os grants de `0008` (`GRANT SELECT, INSERT, UPDATE ON TABLE public.organizacoes TO app_usuario`, sem `DELETE` nem `TRUNCATE`) permanecem inalterados; qualquer tentativa de `DELETE` continua devolvendo `42501`.
- **Política de `public.pessoas`:** permanece intocada neste card.
- **Gatilhos existentes:** `organizacoes_atualizado_em` e `organizacoes_espaco_fixo` permanecem intactos.

## 4. Rotas da API, classificação e criação de contatos

### 4.1 Rotas de organizações (`src/blocos/pessoas/`, montadas em `/api/organizacoes`)

Todas registradas em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`) com `bloco: 'pessoas'` e `papelMinimo: 'dono'`:

| Rota | Papel mínimo | Bloco | O que faz |
| --- | --- | --- | --- |
| `GET /api/organizacoes` | `dono` | `pessoas` | Lista organizações do espaço ativo ordenadas por nome, incluindo `totalContatos` via subconsulta escalar na mesma query (1 consulta). |
| `GET /api/organizacoes/:id` | `dono` | `pessoas` | Retorna a organização do espaço ativo + lista de `contatos` (`pessoas` com `organizacao_id = :id`, ordenados por nome). `404` se inexistente ou de outro espaço. |
| `POST /api/organizacoes` | `dono` | `pessoas` | Cria organização (`nome`, `tipo`, `observacao?`) validando `tipo` pelo pacote do espaço e grava evento `organizacao.criada` na mesma transação (`pessoaId: null`, `alvoTipo: 'organizacao'`, `alvoId: org.id`, `dados: { camposAlterados }`). |
| `PATCH /api/organizacoes/:id` | `dono` | `pessoas` | Atualiza `nome`, `tipo` e/ou `observacao` da organização no espaço ativo e grava evento `organizacao.atualizada` na mesma transação (`camposAlterados` só com nomes dos campos). |

| `POST /api/organizacoes/:id/contatos` | `dono` | `pessoas` | Confere a organização no espaço ativo (404 se ausente) e delega na mesma transação para a criação de pessoa com `organizacaoId = :id` (mesma regra de contato da PES.1 e mesmo evento `pessoa.criada`). |

- Nenhuma rota `DELETE /api/organizacoes/:id` existe.
- `GET /api/locais/organizacoes` (AGD.1) continua funcionando sem quebra.
- Em `src/lib/sanitizar-sentry.ts`, `'organizacoes'` já consta em `SEGMENTOS_ROTA_PERMITIDOS` e acrescentamos `'contatos'` para cobrir `/api/organizacoes/:id/contatos`. Adicionaremos testes garantindo que `/organizacoes`, `/organizacoes/:id`, `/api/organizacoes`, `/api/organizacoes/:id` e `/api/organizacoes/:id/contatos` mascaram IDs e nomes livres como `:param`, e que `observacao` nunca aparece em logs ou eventos.

### 4.2 Decisão aprovada: criação de contatos por rota própria do colégio (Opção B)

- **Opção B (aprovada):** `POST /api/organizacoes/:id/contatos` (`bloco: 'pessoas'`, `papelMinimo: 'dono'`), que confere a existência da organização no espaço ativo e delega na mesma transação para a lógica de `pessoas.criar` com `organizacaoId = :id` (mesma regra de contato da PES.1 e mesmo evento `pessoa.criada`).
- **Motivo:** `POST /api/pessoas` aceita `equipe`, e a equipe vê `organizacaoId` na lista de locais, podendo ligar contatos a um colégio se a tela dependesse apenas de `POST /api/pessoas`. A rota dedicada garante `403` para `equipe` também na criação de contatos do colégio.

## 5. Como os locais ligados chegam à página do colégio sem ciclo entre blocos

Hoje `agenda` importa `pessoas` (`src/blocos/agenda/esquema.ts` e `src/blocos/agenda/servico.ts`). Por isso, `src/blocos/pessoas/` **não pode** importar nada de `src/blocos/agenda/` (nem `import type`), sob pena de quebrar `tests/ciclos-blocos.test.ts`.

Avaliamos duas alternativas:

- **Opção A (recomendada): filtro opcional `GET /api/locais?organizacaoId=<uuid>` no bloco `agenda`.**
  - `esquemaListarLocais` em `src/blocos/agenda/validacao.ts` passa a aceitar `organizacaoId` opcional (UUID válido).
  - `listarLocais` em `src/blocos/agenda/servico.ts` adiciona `eq(locais.organizacaoId, organizacaoId)` ao `WHERE` quando informado (mantendo `incluirInativos` opcional; na página do colégio consultamos `GET /api/locais?organizacaoId=<id>&incluirInativos=true` para mostrar todos os locais ligados e sinalizar com selo "Inativo" caso algum esteja desativado, ou apenas ativos por padrão).
  - Na página do colégio (`src/web/organizacoes.tsx`), a consulta a `/api/locais?organizacaoId=<id>` só roda quando `useBloco(espaco).ligado('agenda')` for `true`. Se o bloco `agenda` estiver desligado no espaço, nenhuma consulta a `/api/locais` é disparada e a página do colégio continua funcionando normalmente.
  - Zero ciclo entre blocos (`agenda -> pessoas` permanece estritamente unidirecional), zero acoplamento artificial em `src/servidor/app.ts` e reaproveita 100% da query, RLS e `gruposAtivos` da AGD.1/AGD.2.
- **Opção B: composição em `src/servidor/app.ts` combinando `pessoas` e `agenda` na resposta de `GET /api/organizacoes/:id`.**
  - Reduz para 1 requisição HTTP, mas obriga `app.ts` a montar um endpoint híbrido fora dos blocos e misturar autorização/desligamento de dois blocos distintos na mesma rota.

**Recomendação:** **Opção A** (`GET /api/locais?organizacaoId=<uuid>` no bloco `agenda`, consultado em paralelo pela página do colégio quando o bloco `agenda` estiver ligado).

## 6. Botão de WhatsApp

Função pura em `src/lib/organizacoes.ts`:

```ts
export function gerarLinkWhatsApp(telefone?: string | null): string | null {
  if (!telefone) return null
  const digitos = telefone.replace(/\D/g, '')
  if (!digitos) return null
  return `https://wa.me/${digitos}`
}
```

- Recebe o telefone E.164 salvo no banco (ex.: `'+5521999990001'`) e gera `'https://wa.me/5521999990001'`.
- Renderizado como `<a href={link} target="_blank" rel="noopener noreferrer">` com área clicável mínima de 44 px (`min-h-11`).
- Só é renderizado quando o contato possui telefone (contato apenas com e-mail não mostra botão de WhatsApp).

## 7. Telas, navegação, dicionário e estados

### 7.1 Registro e carregamento sob demanda (`React.lazy`)

- Em `src/web/blocos.tsx`, `REGISTRO_BLOCOS.pessoas.rotas` recebe:
  - `{ caminho: '/organizacoes', termoLabel: 'organizacao', termoPlural: true, papelMinimo: 'dono', tela: 'organizacoes' }`
  - No pacote `artes-marciais`, `t('organizacao', { plural: true, maiuscula: true })` exibe **"Colégios parceiros"** no menu e nos títulos (e acompanha automaticamente personalizações do dicionário da NUC.4).
- Em `src/web/rotas.tsx`, duas rotas sob demanda (`React.lazy` a partir de `src/web/organizacoes.tsx`, ficando **fora do pacote inicial**):
  - `/organizacoes` -> lista e criação.
  - `/organizacoes/$id` -> detalhe do colégio, edição, contatos (com WhatsApp e formulário para novo contato) e locais ligados.
- Ambas protegidas por `<RotaAutenticada>` -> `<ConteudoComEspaco papelMinimo="dono">` -> `<GuardaBloco bloco="pessoas">`:
  - `equipe` não vê o item no menu e, ao abrir `/organizacoes` ou `/organizacoes/<id>` diretamente, vê `"Você não tem acesso a esta tela"` sem consultar `/api/organizacoes` nem `/api/locais`.
  - Com bloco `pessoas` desligado, ambas mostram `"Página não encontrada"` sem consultar a API.

### 7.2 Estados e responsividade (375 px e fonte em 200%)

- **Lista (`/organizacoes`):**
  - **Carregando:** skeleton com `aria-busy="true"`.
  - **Erro:** alerta com botão `"Tentar de novo"` (nunca confundido com lista vazia).
  - **Vazio:** mensagem usando o dicionário + ação para cadastrar o primeiro.
  - **Sucesso:** lista de cards (nome, tipo, contagem de contatos, observação resumida e link para abrir a página do colégio) + formulário de criação (`Nome`, `Tipo`, `Observação (opcional)`). **Nenhum botão de excluir.**
- **Página do colégio (`/organizacoes/$id`):**
  - **Carregando / 404 / Erro:** estados explícitos com `"Tentar de novo"` ou link de retorno para `/organizacoes`.
  - **Sucesso:**
    - Dados do colégio (nome, tipo, observação) + botão `"Editar"` (formulário inline de edição). **Nenhum botão de excluir.**
    - **Contatos:** lista de contatos com nome, telefone, e-mail e botão `"WhatsApp"` (`https://wa.me/<dígitos>`, `target="_blank"`, `rel="noopener noreferrer"` só quando há telefone) + formulário `"Novo contato"` (nome, telefone, e-mail) chamando `POST /api/pessoas` com `organizacaoId`.
    - **Locais ligados** (quando `agenda` ligado): estados próprios de carregando / erro / vazio / sucesso; lista cada local ligado com nome, tipo, endereço e selo "Inativo" quando aplicável, mais link para `/locais`. Um colégio com dois endereços mostra os dois.
- Todos os textos longos usam `min-w-0` e `wrap-anywhere` para garantir zero rolagem horizontal em 375 px e fonte a 200%.

## 8. Impacto no que já existe

| Arquivo | Impacto e ajuste |
| --- | --- |
| `scripts/seed-demo.ts` | Atualizar `tipo: 'colegio'` -> `tipo: 'parceira'` nas 3 organizações do seed e preencher `observacao` no `Colégio X`. Manter os IDs e nomes existentes. |
| `tests/banco/esquema.test.ts` | Atualizar snapshot alvo para `0034_snapshot.json` (ou o último snapshot gerado) e conferir que `public.organizacoes` preservou colunas, índices e FKs de `0018`, trocando apenas `organizacoes_tipo_tamanho` por `organizacoes_tipo_valido` e adicionando `observacao` + `organizacoes_observacao_tamanho`. |
| `src/servidor/app.test.ts` | Incluir `GET/POST /api/organizacoes` e `GET/PATCH /api/organizacoes/:id` na matriz de autorização da NUC.2 (`minimo: 'dono'`). |
| `src/web/blocos.test.tsx`, `src/web/dicionario.test.tsx` | Conferir se algum teste lista todos os links de menu do `dono` e garantir que `"Colégios parceiros"` respeita `papelMinimo: 'dono'` e `bloco: 'pessoas'` (e acompanha troca de termo no dicionário). |
| `tests/isolamento/isolamento.test.ts` | `organizacoes` permanece em `tabelasGravaveisTestadas` (motor testa com `donoA`, `donoB`, `membroAmbos`). Nenhuma verificação afrouxada. |

## 9. Matriz critério -> evidência planejada

| Critério / Regra | Evidência planejada |
| --- | --- |
| CA1: dono cadastra "Colégio X" com dois contatos e a página mostra os dois com botão de WhatsApp | Teste de serviço + API (`src/blocos/pessoas/organizacoes.test.ts`), componente (`src/web/organizacoes.test.tsx`) e E2E (`e2e/organizacoes.spec.ts`) conferindo `https://wa.me/<dígitos>`, `target="_blank"`, `rel="noopener noreferrer"` e ausência do botão quando o contato não tem telefone. |
| CA2: página do colégio lista os locais ligados e um colégio com dois endereços mostra os dois | Teste de API (`GET /api/locais?organizacaoId=...` em `src/blocos/agenda/agenda.test.ts`), componente (`src/web/organizacoes.test.tsx`) e E2E (`e2e/organizacoes.spec.ts`) com dois locais/endereços ligados ao mesmo colégio. |
| CA3: V0 não exclui colégio (tela não oferece excluir e banco continua sem DELETE) | Teste de banco (42501 em `DELETE` para `dono`, `equipe` e `rahz`), ausência de rota `DELETE /api/organizacoes/:id`, teste de componente e E2E confirmando ausência de botão/ação de excluir. |
| CA4: equipe não vê menu "Colégios parceiros" e recebe 403 na rota | Matriz de autorização (`src/servidor/app.test.ts`), testes de RLS no banco (`equipe` não faz `INSERT`/`UPDATE` em `organizacoes`, `donoA` não edita organização de B), componente (`src/web/organizacoes.test.tsx`) e E2E (`e2e/organizacoes.spec.ts`). |
| Migration com valor antigo (`'colegio'` -> `'parceira'`, outro -> `'outra'`) e `observacao` (0..1000) | Teste dedicado de migration aplicando `0032`..`0034` sobre banco com valores antigos + testes de CHECK `23514` para `tipo` inválido e `observacao` com 1001 caracteres ou espaços nas pontas. |
| Zero ciclo entre blocos e pacote inicial dentro do teto | `tests/ciclos-blocos.test.ts` verde, chunk lazy `organizacoes-*.js` separado fora do bundle inicial (`pnpm tamanho` antes vs depois), `pnpm checar:termos`, `pnpm checar:tabelas`, `pnpm test:isolamento` e `pnpm test:e2e` (375 px + 200% fonte). |

## 10. Riscos e mitigações

1. **Bloqueio de `equipe` em `GET /api/locais` se a RLS de `SELECT` em `organizacoes` fosse restrita ao dono:** mitigado mantendo `organizacoes_select` para qualquer membro do espaço ativo (`privado.e_membro(espaco_id)`) enquanto `INSERT`/`UPDATE` exigem `privado.papel_atual() IN ('dono', 'rahz')` e todas as rotas `/api/organizacoes*` exigem `papelMinimo: 'dono'`.
2. **Bloco `agenda` desligado ao abrir `/organizacoes/:id`:** mitigado condicionando a consulta `GET /api/locais?organizacaoId=...` a `useBloco(espaco).ligado('agenda')`, evitando 404 na tela de detalhe quando `agenda` está desligado.
3. **Ciclo de importação entre `pessoas` e `agenda`:** evitado mantendo o filtro `organizacaoId` dentro de `agenda` (`GET /api/locais?organizacaoId=...`), sem nenhum import de `agenda` dentro de `src/blocos/pessoas/`.
4. **Regra de termos do NUC.4 em `src/blocos/`:** nenhum termo de nicho (`aluno`, `turma`, `faixa`, `matrícula`, `professor`, `chamada`) entra em `src/blocos/pessoas/` ou `src/blocos/agenda/`. Os rótulos de UI em `src/web/organizacoes.tsx` vêm de `useTermos` (`t('organizacao', ...)`).
