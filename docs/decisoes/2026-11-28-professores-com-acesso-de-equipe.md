# Decisão: Professores com acesso de equipe (EQP.1)

- **Data:** 2026-11-28
- **Card:** EQP.1 (`t_af256c17`), bloco `equipe`
- **Status:** Aprovada
- **Superfície sensível:** migration, RLS, encerramento de membro em `public.membros`, funções `SECURITY DEFINER`, criação/reaproveitamento de usuário de login em `auth."user"`.

## Ajustes confirmados antes da implementação

1. **`usuario_id` em `public.contratos_equipe` com FK composta para `public.membros`:** aprovado.
2. **Códigos técnicos de `funcao`:** `'principal' | 'instrutor' | 'auxiliar'` (evita reutilizar `"titular"`, reservado para a EQP.2). O rótulo de `'principal'` na tela vem de `t('pessoa_equipe', { maiuscula: true })`.
3. **Recontratação:** reativa a linha existente em `public.membros` (`encerrado_em = NULL`) e cria contrato novo em linha nova (preservando histórico de contratos). Recusa `409` para operador da Rahz, para `rahz` no espaço e para `equipe` já ativo.
4. **Seed em `espacoB`:** contrato/membro histórico já encerrado (`equipeB`) em `espacoB`, preservando os membros ativos de `espacoA` e `espacoB`.
5. **Dono como professor:** e-mail de quem já é `dono` do espaço **não** é recusado; cria apenas o contrato ligado ao membro `dono` já existente, sem criar membro novo e sem alterar o papel. Encerrar o contrato do dono grava `fim_em` no contrato e **nunca** marca o membro `dono` como encerrado. `rahz` e operadores da Rahz continuam recusados (`409`).
6. **`privado.usuario_e_membro`:** acrescenta exclusivamente `AND m.encerrado_em IS NULL` (sem tocar em `somente_suporte`), preservando o fluxo de suporte do NUC.9.
7. **Teto do pacote:** seguir o teto vigente na `main` após `git rebase origin/main` (PR #44 sobe para 250 KB na fase de teste), mantendo `/equipe` em chunk `React.lazy`.

## 1. Objetivo e escopo

Permitir que o dono cadastre as pessoas da equipe da escola (no pacote de artes marciais, professores) criando ou reaproveitando uma pessoa já cadastrada (como um ex-aluno encontrado pela busca da PES.5), concedendo acesso de login por código no e-mail com papel `equipe` (ou ligando ao membro `dono` já existente quando o próprio dono se cadastra como professor), e encerrando o contrato quando a pessoa sair para revogar imediatamente o acesso de equipe naquele espaço sem apagar nenhum histórico.

**Fora do escopo:** remuneração, ausência e pagamento (V4); turmas de cada professor (EQP.2).

## 2. Tabela `public.contratos_equipe` e bloco `src/blocos/equipe/`

Seguindo o modelo do bloco `niveis` (`esquema.ts`, `config.ts`, `eventos.ts`, `validacao.ts`, `servico.ts`, `rotas.ts`, `index.ts`), o bloco `equipe` (já presente em `BLOCOS`) nasce sem termos de nicho em `src/blocos/equipe/`.

### 2.1 Códigos técnicos e listas do pacote (respeitando `checar:termos`)

Como `scripts/checar-termos.mjs` bloqueia `"professor"` em `src/blocos/` e `src/encaixes/`, os códigos técnicos ficam livres de vocabulário de nicho e os rótulos vêm do pacote e do dicionário (`t('pessoa_equipe')` é `"professor"`):

- **Funções (`FUNCOES_CONTRATO_EQUIPE`):**
  - `'principal'` (exibido na tela via `t('pessoa_equipe', { maiuscula: true })`, ou seja, `"Professor"` em `artes-marciais`, acompanhando trocas de dicionário do NUC.4)
  - `'instrutor'` (`"Instrutor"`)
  - `'auxiliar'` (`"Auxiliar"`)
- **Formas de contratação (`FORMAS_CONTRATO_EQUIPE`):**
  - `'clt'` (`"CLT"`)
  - `'mei'` (`"MEI"`)
  - `'autonomo'` (`"Autônomo"`)
  - `'voluntario'` (`"Voluntário"`)

Em `src/pacotes/artes-marciais/index.ts`, adicionamos a seção `configuracao.equipe`:

```ts
equipe: {
  funcoes: ['principal', 'instrutor', 'auxiliar'],
  formas: ['clt', 'mei', 'autonomo', 'voluntario'],
}
```

Os tipos e rótulos compartilhados entre servidor e tela ficam em `src/lib/equipe.ts` (a tela nunca importa `src/blocos/*/index.ts`).

### 2.2 Estrutura de `public.contratos_equipe`

| Coluna | Tipo | Nulo | Regra / Observação |
| --- | --- | --- | --- |
| `id` | `uuid` | não | UUIDv7 gerado pelo servidor |
| `espaco_id` | `uuid` | não | FK `public.espacos(id) ON DELETE RESTRICT` |
| `pessoa_id` | `uuid` | não | FK composta `(espaco_id, pessoa_id) -> public.pessoas(espaco_id, id) ON DELETE RESTRICT` |
| `usuario_id` | `uuid` | não | FK composta `(espaco_id, usuario_id) -> public.membros(espaco_id, usuario_id) ON DELETE RESTRICT`. Liga o contrato ao membro sem depender de `pessoas.email` (mutável) |
| `funcao` | `text` | não | Código técnico da função |
| `forma` | `text` | não | Código técnico da forma de contratação |
| `inicio_em` | `date` | não | Data de início do contrato (`YYYY-MM-DD`, no fuso do espaço) |
| `fim_em` | `date` | sim | Nulo enquanto aberto; preenchido ao encerrar |
| `criado_em` | `timestamptz` | não | `default now()` |
| `atualizado_em` | `timestamptz` | não | `default now()`, atualizado por gatilho |

- **Chave primária:** `PRIMARY KEY (espaco_id, id)`.
- **Chaves estrangeiras compostas:**
  - `contratos_equipe_espaco_id_espacos_id_fk`: `(espaco_id) -> public.espacos(id) ON DELETE RESTRICT`
  - `contratos_equipe_espaco_pessoa_fk`: `(espaco_id, pessoa_id) -> public.pessoas(espaco_id, id) ON DELETE RESTRICT`
  - `contratos_equipe_espaco_membro_fk`: `(espaco_id, usuario_id) -> public.membros(espaco_id, usuario_id) ON DELETE RESTRICT`
- **Restrições `CHECK` (com `IS NOT NULL` explícito no domínio):**
  - `contratos_equipe_funcao_valida`: `funcao IS NOT NULL AND funcao IN ('principal', 'instrutor', 'auxiliar')`
  - `contratos_equipe_forma_valida`: `forma IS NOT NULL AND forma IN ('clt', 'mei', 'autonomo', 'voluntario')`
  - `contratos_equipe_periodo_valido`: `fim_em IS NULL OR fim_em >= inicio_em`
- **Índices:**
  - `contratos_equipe_espaco_pessoa_aberto_uidx`: `UNIQUE (espaco_id, pessoa_id) WHERE fim_em IS NULL`
  - `contratos_equipe_espaco_usuario_aberto_uidx`: `UNIQUE (espaco_id, usuario_id) WHERE fim_em IS NULL`
  - `contratos_equipe_espaco_fim_idx`: `(espaco_id, fim_em, inicio_em, id)`
- **Gatilhos:**
  - `contratos_equipe_atualizado_em`: `BEFORE UPDATE EXECUTE FUNCTION privado.definir_atualizado_em()`
  - `contratos_equipe_espaco_fixo`: `BEFORE UPDATE EXECUTE FUNCTION privado.impedir_troca_de_espaco()`
- **Privilégios (`GRANT`/`REVOKE`) e RLS:**
  - `REVOKE ALL ON TABLE public.contratos_equipe FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
  - `GRANT SELECT, INSERT, UPDATE ON TABLE public.contratos_equipe TO app_usuario;` (sem `DELETE` nem `TRUNCATE`: histórico nunca é apagado).
  - `ALTER TABLE public.contratos_equipe ENABLE ROW LEVEL SECURITY;`
  - Políticas RLS para `app_usuario`:
    - `contratos_equipe_leitura_dono_rahz` (`FOR SELECT`): `espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono', 'rahz')`
    - `contratos_equipe_insercao_dono_rahz` (`FOR INSERT`): mesmo predicado em `WITH CHECK`
    - `contratos_equipe_atualizacao_dono_rahz` (`FOR UPDATE`): mesmo predicado em `USING` e `WITH CHECK`
  - Em `tests/isolamento/motor.ts`, incluímos `'contratos_equipe'` em `TABELAS_LEITURA_RESTRITA_DONO` e ajustamos o clone de controle positivo de `INSERT` para usar `fim_em: inicio_em`.

## 3. Encerramento de membro em `public.membros` e todos os leitores

### 3.1 Coluna em `public.membros`

Como `public.eventos.ator_id`, `public.progressoes.concedida_por`, `public.presencas.marcado_por` e `public.contratos_equipe.usuario_id` têm FK composta para `public.membros(espaco_id, usuario_id) ON DELETE RESTRICT`, encerrar um contrato **nunca** apaga a linha em `public.membros`.

Acrescentamos de forma aditiva em `public.membros`:
- `encerrado_em timestamptz NULL` (padrão `NULL`).
- `CHECK membros_encerrado_nao_suporte`: `encerrado_em IS NULL OR NOT somente_suporte`.

Um vínculo em `public.membros` é **permanente ativo** se e somente se `NOT m.somente_suporte AND m.encerrado_em IS NULL`.

### 3.2 Mapa completo de TODOS os leitores de `public.membros` no repositório

| # | Localização | Leitor / Função | Como trata `m.encerrado_em` |
| --- | --- | --- | --- |
| 1 | `drizzle/0003` -> `0045` -> nova migration | `privado.e_membro(p_espaco_id uuid)` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL`. Membro encerrado retorna `false`, bloqueando todas as políticas RLS. |
| 2 | `drizzle/0005` -> `0042` -> nova migration | `privado.usuario_e_membro(p_usuario_id uuid)` | **Atualizar:** adiciona apenas `AND m.encerrado_em IS NULL` no `EXISTS` em `public.membros` (preservando `OR EXISTS` em `privado.operadores_rahz` e sem alterar o tratamento de `somente_suporte`). |
| 3 | `drizzle/0019` -> `0045` -> nova migration | `privado.papel_atual()` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL`. Membro encerrado retorna `NULL`. |
| 4 | `drizzle/0006` -> `0045` -> nova migration | `privado.meus_espacos()` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL` nos dois pontos (vínculo permanente e `NOT EXISTS` do ramo de suporte). |
| 5 | `drizzle/0021` -> `0045` -> nova migration | `privado.meus_espacos_com_pacote()` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL` nos dois pontos. |
| 6 | `drizzle/0028` -> `0045` -> nova migration | `privado.meus_espacos_com_contexto()` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL` nos dois pontos (`obterContexto()` e `selecionarEspacoAtivo()`). |
| 7 | `drizzle/0045` -> nova migration | `privado.abrir_acesso_suporte(...)` | **Atualizar:** adiciona `AND m.encerrado_em IS NULL` na verificação de `rahz` permanente ativo. |
| 8 | `drizzle/0021`, `0028` -> `0045` | `privado.alterar_bloco(...)` e `privado.alterar_dicionario(...)` | Já confiam exclusivamente em `privado.papel_atual()` desde a `0045`; protegidas automaticamente. |
| 9 | `drizzle/0003` (`membros_leitura_ativo`) | Política RLS `SELECT` de `public.membros` | Usa `privado.e_membro(espaco_id)`: membro encerrado vê `0` linhas; membros ativos seguem podendo ler nomes históricos. |
| 10 | `src/blocos/nucleo/contexto.ts` (`lerResumoEspacoAtivoNoBanco`) | `GET /api/espacos/ativo` (alimenta `/membros`) | **Atualizar:** filtra `!m.somenteSuporte && m.encerradoEm === null`. |
| 11 | `src/blocos/nucleo/config.ts` (`condicaoAppInstalado`) | Passo de implantação `nucleo.app_instalado` (NUC.16) | **Atualizar:** adiciona `and m.encerrado_em is null` nas duas subconsultas sobre `public.membros`. |
| 12 | `src/blocos/nucleo/suporte.ts` (`listarAcessosSuporteNoBanco`) | `GET /api/nucleo/acessos-suporte` | **Não filtra `encerrado_em`:** `INNER JOIN` histórico para exibir `operadorNome`. |
| 13 | `scripts/seed/index.ts` (`rahzAlheio`) | Trava de colisão do seed | Mantida sem filtro de `encerrado_em` (mais conservadora contra colisão de `rahz` alheio). |
| 14 | `src/web/membros.tsx`, `src/web/rotas.tsx`, `src/web/espacos-api.ts`, `src/servidor/app.ts` | Transporte e renderização de `/membros` | Consomem o retorno já filtrado de `lerResumoEspacoAtivoNoBanco`. |
| 15 | `drizzle/0017`, `0048`, `0051` (`eventos`, `progressoes`, `presencas`) | FKs compostas para `public.membros` | Preservadas intactas porque `public.membros` nunca sofre `DELETE`. |

### 3.3 Comportamento da sessão do Rodolfo no pedido seguinte (Critério 3)

- **Se Rodolfo só pertencia àquele espaço:** no pedido seguinte, `obterSessaoNoBanco` chama `privado.usuario_e_membro(u.id)` que retorna `false` -> API recusa com **`401 UNAUTHENTICATED`** e `pedir-codigo` deixa de gerar código.
- **Se Rodolfo também for membro ativo de outro espaço:** `privado.usuario_e_membro(u.id)` continua `true`, mas `obterContexto()` chama `privado.meus_espacos_com_contexto()`, não encontra o espaço encerrado e a API recusa com **`403 FORBIDDEN`** + limpeza do cookie `espaco_ativo`, mantendo acesso normal (`200 OK`) ao outro espaço.

## 4. Funções `SECURITY DEFINER` e criação/reaproveitamento do usuário de login

Ambas com `SECURITY DEFINER`, `SET search_path = ''`, `REVOKE ALL` de todos os papéis e `GRANT EXECUTE` exclusivo para `app_usuario`.

### 4.1 `privado.conceder_acesso_equipe(p_usuario_id_novo uuid, p_email text, p_nome text)`

```sql
CREATE FUNCTION privado.conceder_acesso_equipe(
  p_usuario_id_novo uuid,
  p_email text,
  p_nome text
)
RETURNS TABLE (
  usuario_id uuid,
  usuario_criado boolean,
  membro_reativado boolean,
  papel_membro text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
```

**Sequência de execução:**
1. Lê `app.usuario_id` e `app.espaco_id` da transação e confere `privado.papel_atual() IN ('dono', 'rahz')`; caso contrário, lança `42501`.
2. Valida `p_usuario_id_novo`, `p_email` (normalizado, 3..254, com `@`) e `p_nome` (1..200, sem espaços nas pontas); caso contrário, `22023`.
3. Cria ou reaproveita `auth."user"` no mesmo formato de `privado.criar_espaco` (NUC.5), com `email_verified = true`, sem alterar `name`/`email` se já existir.
4. **Casos recusados (`409`):**
   - Usuário presente em `privado.operadores_rahz`: recusa com SQLSTATE `'P0011'` (`"Este e-mail não pode ser cadastrado como acesso de equipe."`).
   - Usuário com linha em `public.membros` no espaço ativo de papel `'rahz'` (permanente ou `somente_suporte`): recusa com SQLSTATE `'P0012'` (`"Este e-mail não pode ser cadastrado como acesso de equipe."`).
   - Usuário com linha `papel = 'equipe'` e `encerrado_em IS NULL`: recusa com SQLSTATE `'23505'` (`"Este e-mail já possui acesso ativo de equipe neste espaço."`).
   - Usuário com linha `papel = 'dono'` e `encerrado_em IS NOT NULL`: recusa com SQLSTATE `'P0012'`.
5. **Dono como professor:** se o usuário já existe em `public.membros` no espaço ativo com `papel = 'dono'` e `encerrado_em IS NULL`, **não** cria membro novo e **não** altera o papel; devolve `(v_usuario_id, v_usuario_criado, false, 'dono')`. O índice único parcial `contratos_equipe_espaco_usuario_aberto_uidx` impede dois contratos abertos para o mesmo dono (`409`).
6. **Recontratação:** se já existe linha `papel = 'equipe'` com `encerrado_em IS NOT NULL`, executa `UPDATE public.membros SET encerrado_em = NULL, nome = p_nome WHERE espaco_id = v_espaco_id AND usuario_id = v_usuario_id` e devolve `(v_usuario_id, v_usuario_criado, true, 'equipe')`.
7. **Novo membro equipe:** insere `(v_espaco_id, v_usuario_id, p_nome, 'equipe', false, NULL)` em `public.membros` e devolve `(v_usuario_id, v_usuario_criado, false, 'equipe')`.

### 4.2 `privado.encerrar_acesso_equipe(p_usuario_id uuid)`

```sql
CREATE FUNCTION privado.encerrar_acesso_equipe(
  p_usuario_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
```

**Sequência de execução:**
1. Lê `app.usuario_id` e `app.espaco_id` da transação e confere `privado.papel_atual() IN ('dono', 'rahz')`; caso contrário, lança `42501`.
2. Valida `p_usuario_id IS NOT NULL` (`22023`).
3. Consulta o membro em `public.membros` no espaço ativo (`FOR UPDATE`):
   - Se não existir -> lança `P0002`.
   - Se `m.papel = 'dono'` -> **nunca** marca `encerrado_em`; devolve `NULL` (o contrato é encerrado com `fim_em` e o dono mantém acesso integral ao espaço).
   - Se `m.papel = 'rahz'` ou `m.somente_suporte` -> lança `42501`.
   - Se `m.papel = 'equipe'`: se `m.encerrado_em IS NULL`, grava `encerrado_em = pg_catalog.now()` e devolve `encerrado_em`; se já estiver encerrado, devolve o `encerrado_em` atual. Nunca faz `DELETE`.

## 5. Operações da camada de serviço (transação única e eventos)

### 5.1 Cadastrar (`cadastrarPessoaEquipe` em `src/blocos/equipe/servico.ts`)

Em **1 única transação**:
1. Valida entrada com Zod e confere `funcao` e `forma` contra `configuracao.equipe` do pacote do espaço.
2. Cria ou reaproveita pessoa pela porta pública `../pessoas/index.ts` rodando na mesma `tx`:
   - Com `pessoaId`: confere existência no espaço (`404` se ausente), atualiza `email`/`telefone` se necessário preservando vínculos, relações e histórico da ficha.
   - Sem `pessoaId`: cria pessoa via `pessoas.criar` com `{ nome, email, telefone, origem: 'equipe' }`.
3. Chama `privado.conceder_acesso_equipe(...)`.
4. Insere o contrato em `public.contratos_equipe` (se houver contrato aberto duplicado -> `409` com rollback completo).
5. Grava evento `equipe.contrato_criado` na mesma transação (`pessoaId`, `alvoTipo: 'contrato_equipe'`, `alvoId: contrato.id`, `dados: { contratoId, usuarioId, usuarioCriado, membroReativado, pessoaCriada, papelMembro, funcao, forma, inicioEm }` sem nome, e-mail ou telefone).

### 5.2 Encerrar (`encerrarContratoEquipe` em `src/blocos/equipe/servico.ts`)

Em **1 única transação**:
1. Busca contrato aberto por `(espacoId, contratoId)` (`404` se ausente, `409` se já encerrado).
2. Resolve `fimEm` (informado ou hoje no fuso do espaço) e valida `fimEm >= inicioEm` (`400`).
3. Grava `fim_em` em `public.contratos_equipe`.
4. Chama `privado.encerrar_acesso_equipe(contrato.usuarioId)` (grava `encerrado_em` para `equipe`; preserva intacto se for `dono`).
5. Grava evento `equipe.contrato_encerrado` (`pessoaId`, `alvoTipo: 'contrato_equipe'`, `alvoId: contrato.id`, `dados: { contratoId, usuarioId, fimEm, acessoEncerrado }`).

### 5.3 Listar (`listarEquipe` em `src/blocos/equipe/servico.ts`)

Transação somente leitura em **1 única consulta SQL** juntando `public.contratos_equipe`, `public.pessoas` e `public.membros`, ordenando ativos primeiro e por nome em português.

## 6. Rotas HTTP, tela `/equipe` e Sentry

- **Rotas em `CLASSIFICACAO_ROTAS` (`bloco: 'equipe'`, `papelMinimo: 'dono'`):**
  - `GET /api/equipe`
  - `POST /api/equipe`
  - `POST /api/equipe/:id/encerrar`
- **Tela `/equipe` (`src/web/equipe.tsx`, `React.lazy`):**
  - Registrada em `REGISTRO_BLOCOS.equipe.rotas` com `label: 'Equipe'` e `papelMinimo: 'dono'` (invisível no menu para `equipe`; acesso direto mostra permissão negada sem chamar a API).
  - Não importa `index.ts` de nenhum bloco (usa `src/lib/equipe.ts`).
  - 4 estados (carregando, erro com `"Tentar de novo"`, vazio com dicionário, sucesso), busca de ex-aluno via `GET /api/pessoas/lista?busca=...&situacao=todos&limite=10`, formulário cadastrar (nome, telefone, e-mail, função, forma, início), encerrar contrato inline, 375 px + fonte 200% sem rolagem horizontal.
- **Sentry:** adicionar `'equipe'` em `SEGMENTOS_ROTA_PERMITIDOS`.

## 7. Passo de implantação (NUC.7)

- `PASSOS_IMPLANTACAO_EQUIPE` em `src/blocos/equipe/config.ts`, ligado em `src/implantacao/index.ts`:
  - `id: 'equipe.pessoas_equipe'`, `bloco: 'equipe'`, `ordem: 25`, `texto: (t) => 'Cadastrar ' + t('pessoa_equipe', { plural: true })`, `link: '/equipe'`, `condicaoSql`: `exists (select 1 from public.contratos_equipe ce where ce.espaco_id = ... and ce.fim_em is null)`.
  - Total de passos passa de `5` para `6` (`0 de 6` em espaço novo, `5 de 6` no espaço demo A).

## 8. Seed e listas de tabelas

- `scripts/seed/equipe.ts` em `SEEDS_BLOCOS`:
  - `espacoA`: pessoa `DEMO_IDS.pessoaEquipeA` (`Rodolfo`) + contrato ativo `DEMO_IDS.contratoEquipeA` ligado a `DEMO_IDS.equipeA` (`funcao: 'principal'`, `forma: 'clt'`, `inicioEm: '2026-01-10'`).
  - `espacoB`: usuário `DEMO_IDS.equipeB` (`Carlos Filial`), membro encerrado (`encerradoEm: '2026-06-30T23:59:59.000Z'`), pessoa `DEMO_IDS.pessoaEquipeB` e contrato histórico encerrado `DEMO_IDS.contratoEquipeB` (`inicioEm: '2026-01-10'`, `fimEm: '2026-06-30'`).
- Listas de tabelas atualizadas em `tests/banco/checar-tabelas.test.ts`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/motor.ts`, `tests/isolamento/papeis-sistema.test.ts`, `tests/banco/seed-demo.test.ts` e `tests/banco/esquema.test.ts`.

## 9. Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
| --- | --- |
| 1. Dono cadastra o professor `"Rodolfo"` com o e-mail, e ele entra pelo código no e-mail e vê o Hoje com papel de equipe | `src/blocos/equipe/equipe.test.ts` e `e2e/equipe.spec.ts` |
| 2. Busca acha um ex-aluno já cadastrado, e ele fica com a ficha de aluno e o contrato de professor | `src/blocos/equipe/equipe.test.ts`, `src/web/equipe.test.tsx` e `e2e/equipe.spec.ts` |
| 3. Depois de encerrar o contrato do Rodolfo, a API recusa a sessão dele naquele espaço no pedido seguinte | `src/blocos/equipe/equipe.test.ts` (`401` sem outro espaço e `403` + acesso preservado em outro espaço), `tests/isolamento/equipe.test.ts` e `e2e/equipe.spec.ts` |
| 4. A equipe não vê o menu `"Equipe"` e recebe `403` na rota | `src/blocos/equipe/equipe.test.ts`, `src/web/equipe.test.tsx` e `e2e/equipe.spec.ts` |
| Dono como professor (cria contrato sem mudar papel; encerrar não encerra membro dono) | `src/blocos/equipe/equipe.test.ts` |
| Recontratação e casos recusados (`409` operador Rahz, `rahz`, `equipe` ativo) | `src/blocos/equipe/equipe.test.ts` e `tests/isolamento/equipe.test.ts` |
| Operador Rahz com acesso de suporte (NUC.9) segue entrando | `src/blocos/equipe/equipe.test.ts` + suíte existente de `suporte.test.ts` |
