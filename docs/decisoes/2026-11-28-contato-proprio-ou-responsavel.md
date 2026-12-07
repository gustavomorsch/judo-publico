# Decisão: pessoas que podem não ter contato próprio (PES.1)

- **Data:** 2026-11-28
- **Card:** `t_6f03f552` (PES.1, bloco `pessoas`)
- **Status:** Aprovado por Gustavo (Fase 2: implementação; 29/02 completa em 01/03 em anos não bissextos; PATCH sem tocar em contato permitido; mensagens distintas para `'proprio'` e `'proprio_ou_responsavel'`)
- **Relacionadas:** FUN.6 (`pessoas` e `organizacoes`), NUC.1 (`eventos`), NUC.3 (`pacotes` e `blocos`), NUC.4 (`dicionario` e regra de termos), AGD.2 (`espacos.fuso` e `date`), NUC.6 (tela Hoje)

## 1. Contexto e objetivo

Base da premissa PR-01 (confirmada em 20/11): na escola de artes marciais, crianças costumam não ter telefone nem e-mail próprios, mas precisam de um responsável com telefone para a escola conseguir falar com a família.

Este card entrega:
1. As colunas novas `data_nascimento` e `veio_de` em `public.pessoas`, com CHECKs no banco (migration só aditiva gerada pelo Drizzle).
2. A regra de contato tipada na configuração do pacote (`configuracao.pessoas.contato`), usando `'proprio_ou_responsavel'` no pacote `artes-marciais`.
3. A função pura `validarContato` e a função pura `idade` no bloco `pessoas`.
4. A aplicação da regra de contato e das novas colunas em `criar`, `atualizar`, `obter`, `buscarPorTelefone` e `listar`, além das rotas já existentes em `/api/pessoas`.
5. A atualização dos testes e chamadas existentes que criavam pessoas sem contato.

**Fora do escopo deste card:**
- Tabela `public.relacoes` e persistência do vínculo entre pessoa e responsável (PES.2).
- Tela de cadastro de pessoas (PES.4).
- Campos personalizados do pacote (NUC.11).

## 2. Colunas novas e CHECKs em `public.pessoas`

Migration só aditiva (gerada por `pnpm db:gerar`, sem alterar migrations antigas, sem tabela nova e sem alteração de RLS, pois as políticas `pessoas_do_espaco_ativo` e os gatilhos de `atualizado_em` e `espaco_id` já cobrem a tabela inteira).

| Coluna | Tipo SQL (Drizzle) | Nulo | Padrão | Observação |
| --- | --- | --- | --- | --- |
| `data_nascimento` | `date` (`date('data_nascimento', { mode: 'string' })`) | sim | `null` | Data de calendário (`YYYY-MM-DD`), sem fuso horário. |
| `veio_de` | `text` (`text('veio_de')`) | sim | `null` | Academia ou escola anterior de onde a pessoa veio (até 80 caracteres). Separada da coluna `origem` (canal de aquisição), que permanece intacta. |

### 2.1 CHECKs no banco

1. **`pessoas_data_nascimento_valida`**
   ```sql
   "pessoas"."data_nascimento" IS NULL
   OR ("pessoas"."data_nascimento" >= DATE '1900-01-01' AND "pessoas"."data_nascimento" <= CURRENT_DATE)
   ```
   - Impede no banco datas anteriores a `1900-01-01` e datas futuras (`23514`), independentemente de qual código grave na tabela.
   - Na camada de serviço (`criar` e `atualizar`), além da validação de calendário (`YYYY-MM-DD` real, recusando por exemplo `2026-02-30` e `2026-02-29`), o serviço também rejeita data anterior a `1900-01-01` e data posterior ao dia atual no fuso do espaço (`espacos.fuso`) com `400 VALIDATION_FAILED`. Qualquer violação residual do CHECK `23514` no banco também é traduzida para `400 VALIDATION_FAILED`.

2. **`pessoas_veio_de_tamanho`**
   ```sql
   "pessoas"."veio_de" IS NULL
   OR (btrim("pessoas"."veio_de") = "pessoas"."veio_de" AND char_length("pessoas"."veio_de") BETWEEN 1 AND 80)
   ```
   - Garante no banco que `veio_de` não tem espaços sobrando nas pontas, não aceita string vazia e respeita o teto de 80 caracteres (`23514`).
   - Na validação Zod (`esquemaVeioDeOpcional`), faz `.trim()`, converte string vazia (`""` ou só espaços) para `null` e rejeita texto com mais de 80 caracteres com `400 VALIDATION_FAILED`.

### 2.2 Colunas retornadas e eventos (`NUC.1`)

- `COLUNAS_PESSOA` em `src/blocos/pessoas/servico.ts` passa a incluir `dataNascimento` e `veioDe`.
- `CAMPOS_EVENTO_PESSOA` em `src/blocos/pessoas/eventos.ts` passa a incluir `'dataNascimento'` e `'veioDe'`, registrando somente os nomes dos campos alterados em `dados.camposAlterados`, nunca os valores (nenhum dado pessoal em eventos ou logs).

## 3. Tipo fechado da regra de contato no pacote (`src/pacotes/`)

Em `src/pacotes/tipos.ts`:

```ts
export const REGRAS_CONTATO_PESSOA = ['proprio', 'proprio_ou_responsavel'] as const
export type RegraContatoPessoa = (typeof REGRAS_CONTATO_PESSOA)[number]

export interface ConfiguracaoPessoasPacote {
  readonly contato: RegraContatoPessoa
}

export type ConfiguracaoBlocos = Partial<
  Omit<Record<BlocoId, Readonly<Record<string, unknown>>>, 'pessoas'>
> & {
  readonly pessoas?: ConfiguracaoPessoasPacote
}
```

Em `src/pacotes/artes-marciais/index.ts`:

```ts
configuracao: {
  pessoas: {
    contato: 'proprio_ou_responsavel',
  },
  agenda: {
    tiposLocal: ROTULOS_TIPO_LOCAL,
  },
},
```

- Um valor desconhecido em `configuracao.pessoas.contato` (por exemplo `'responsavel'` ou `'qualquer'`) falha na compilação do TypeScript (provado com `@ts-expect-error` em `src/pacotes/pacotes.test.ts`).
- Para evitar que qualquer bloco escreva `'proprio_ou_responsavel'` direto no código, criamos um resolvedor central de pacotes em `src/pacotes/index.ts`:
  - `obterPacote(pacoteId?: string): Pacote | undefined` (centraliza `PACOTES_POR_ID`, reaproveitado também por `src/lib/dicionario.ts`).
  - `obterRegraContatoPacote(pacote?: Pick<Pacote, 'configuracao'>): RegraContatoPessoa`: lê `pacote?.configuracao.pessoas?.contato ?? 'proprio'` (fallback seguro e mais restritivo: nunca assume `'proprio_ou_responsavel'` por padrão).

## 4. Assinaturas de `validarContato` e `idade`

Ambas são funções **puras, sem I/O**, exportadas por `src/blocos/pessoas/index.ts`.

### 4.1 `validarContato`

```ts
export const MENSAGEM_CONTATO_OBRIGATORIO =
  'Informe um telefone ou um responsável com telefone'

export const MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO =
  'Informe um telefone ou um e-mail'

export interface PessoaParaValidarContato {
  telefone?: string | null
  email?: string | null
}

export interface RelacaoParaValidarContato {
  tipo?: 'responsavel' | string
  telefone?: string | null
}

export type ResultadoValidacaoContato =
  | { ok: true }
  | { ok: false; mensagem: string }

export function validarContato(
  pessoa: PessoaParaValidarContato,
  relacoes: ReadonlyArray<RelacaoParaValidarContato>,
  pacote: Pick<Pacote, 'configuracao'>,
): ResultadoValidacaoContato
```

Regras de avaliação:
1. Lê `regra = obterRegraContatoPacote(pacote)` do pacote recebido (nenhum bloco codifica a regra fixa).
2. Verifica se a própria pessoa possui contato útil (`telefone` ou `email` não nulo e não vazio após `.trim()`). Se sim, devolve `{ ok: true }` em qualquer regra.
3. Se `regra === 'proprio'`: ignora `relacoes` e devolve `{ ok: false, mensagem: MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO }` (`"Informe um telefone ou um e-mail"`).
4. Se `regra === 'proprio_ou_responsavel'`: verifica se existe ao menos um item em `relacoes` com `(tipo === undefined || tipo === 'responsavel')` e `telefone` não nulo/não vazio após `.trim()`.
   - Observação: um responsável que só tem e-mail (sem telefone) **não** satisfaz a regra, conforme o objetivo e o critério 1 ("um responsável que tem telefone").
   - Se existir, devolve `{ ok: true }`.
   - Caso contrário, devolve `{ ok: false, mensagem: MENSAGEM_CONTATO_OBRIGATORIO }` (`"Informe um telefone ou um responsável com telefone"`).

*(Ponto para confirmar: na regra `'proprio'`, a mensagem `"Informe um telefone ou um e-mail"` é mais precisa para nichos sem responsável; se preferir a mesma mensagem do critério 2 nos dois modos, ajustamos antes de codar.)*

### 4.2 `idade` e virada de dia no fuso do espaço

```ts
export type DataCalendario = string // formato 'YYYY-MM-DD'

export function diaNoFuso(agora: Date, fuso: string): DataCalendario

export function idade(
  pessoa: { dataNascimento?: DataCalendario | null },
  dia: DataCalendario,
): number | null
```

- `idade` é 100% pura: recebe `dia` já calculado no fuso do espaço (`YYYY-MM-DD`) e nunca chama `new Date()` nem usa o fuso do servidor.
- Sem `dataNascimento` (`null` ou `undefined`), devolve `null`.
- Faz parse estrito de `YYYY-MM-DD` validando data real de calendário (ex.: recusa `2026-02-29`, `2026-04-31`, mês `13`). Se `dia < dataNascimento` (data de referência anterior ao nascimento) ou formato inválido, devolve `null`.
- Cálculo:
  ```ts
  let anos = diaAno - nascAno
  const jaFezAniversario =
    diaMes > nascMes || (diaMes === nascMes && diaDia >= nascDia)
  if (!jaFezAniversario) anos -= 1
  ```
- **Critério 3:** para nascimento `'2018-11-20'`:
  - Em `'2026-11-19'`: `diaDia (19) < nascDia (20)` -> `7`.
  - Em `'2026-11-20'`: `diaDia (20) >= nascDia (20)` -> `8`.
- **Regra proposta para nascidos em 29 de fevereiro:**
  - Em **anos bissextos** (ex.: `2024` para quem nasceu em `2020-02-29`): em `2024-02-28` tem `3`; em `2024-02-29` completa `4`.
  - Em **anos não bissextos** (ex.: `2026` para quem nasceu em `2020-02-29`): em `2026-02-28` ainda tem `5`; completa `6` em **`2026-03-01` (1º de março)**.
  - **Motivo:** segue a contagem civil brasileira (o ano só se completa após transcorrido o último dia do mês de fevereiro) e coincide exatamente com `extract(year from age(dia, data_nascimento))` do PostgreSQL, evitando divergência futura entre TypeScript e consultas SQL de faixa etária de turmas (`grupos.idade_min` / `idade_max`).
- `diaNoFuso(agora, fuso)` usa `Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' })` para provar nos testes a virada do dia no fuso do espaço (por exemplo, `2026-11-20T02:30:00Z` ainda é `2026-11-19` em `America/Sao_Paulo`, dando idade `7`, enquanto `2026-11-20T03:30:00Z` já é `2026-11-20`, dando idade `8`).

## 5. Como `criar` recebe e confere os responsáveis (e ponte para PES.2 e PES.4)

### 5.1 Na PES.1 (agora)

- `esquemaCriarPessoa` ganha os campos opcionais:
  - `dataNascimento`: string `YYYY-MM-DD` (validada como data real de calendário e `>= '1900-01-01'`) ou `null` / omitido.
  - `veioDe`: string (trim, vazio vira `null`, máximo 80 caracteres) ou `null` / omitido.
  - `responsaveisIds`: array opcional de UUIDs (máximo 10 itens, deduplicado no serviço).
- Dentro da **mesma transação** de `criar(executar, contexto, entrada, opcoes?)`:
  1. `opcoes` opcional recebe `{ pacoteId?: string; fuso?: string; agora?: () => Date }`.
     - Nas rotas HTTP (`src/blocos/pessoas/rotas.ts`), `pacoteId` vem direto de `c.get('espacoAtivo').pacoteId` (já carregado no middleware de contexto, **zero consulta extra**).
     - Quando `criar` é chamado diretamente sem `opcoes.pacoteId` (ex.: testes de serviço), lê `pacote_id` (e `fuso`) de `public.espacos` na mesma `tx`.
  2. Se `responsaveisIds` tiver 1 ou mais IDs deduplicados:
     - Executa **uma única consulta** na mesma `tx` (sob RLS de `app_usuario`, mesma conexão):
       ```sql
       SELECT id, telefone
       FROM public.pessoas
       WHERE espaco_id = contexto.espacoId
         AND id = ANY(responsaveisIds)
       ```
     - ID de outro espaço ou inexistente não retorna pela RLS + filtro `espaco_id`.
     - Pessoa do mesmo espaço sem telefone retorna com `telefone: null` e não conta como responsável válido em `validarContato`.
     - Se `responsaveisIds` for omitido ou vazio, **zero consulta extra** é executada.
  3. Chama `validarContato({ telefone, email }, responsaveisEncontrados, pacote)`.
     - Se falhar, retorna `400 VALIDATION_FAILED` com `message: resultado.mensagem` (`"Informe um telefone ou um responsável com telefone"`) e `details: { contato: [resultado.mensagem] }`, sem inserir pessoa e sem registrar evento.
  4. Se `dataNascimento` foi informada e o fuso estiver disponível, valida `dataNascimento <= diaNoFuso(agora(), fuso)`. No `INSERT`, o CHECK `pessoas_data_nascimento_valida` garante a barreira no banco mesmo sem consulta extra a `espacos` nas chamadas HTTP.
  5. Insere em `public.pessoas` e grava o evento `pessoa.criada` na mesma transação.

### 5.2 O que acontece até a PES.2 e como PES.2 e PES.4 fecham o ciclo

- **Até a PES.2:** a tabela `public.relacoes` ainda não existe, então `responsaveisIds` serve exclusivamente para validar a entrada no `criar`. A ligação entre a criança e o responsável **não fica gravada no banco** nesta fase. Como a tela de cadastro só nasce na PES.4, nenhuma escola real consegue ainda cadastrar crianças pela interface sem persistir a relação.
- **Na PES.2 (Relações entre pessoas):** cria `public.relacoes` (com `espaco_id`, FKs compostas para `pessoas(espaco_id, id)` e RLS), adiciona a função de serviço para gravar a relação na mesma `tx` e expõe a consulta de responsáveis persistidos com telefone para validação em edições.
- **Na PES.4 (Tela de cadastro):** quando a escola cadastra uma criança (escolhendo um responsável existente ou cadastrando responsável + criança juntos no mesmo formulário), o serviço executa tudo em **uma única transação**: cria o responsável (se novo), valida o contato e cria a criança, e insere o vínculo em `public.relacoes`. Se a gravação da relação falhar, a transação sofre rollback inteiro. Assim, quando a tela existir, nenhuma pessoa sem contato próprio poderá ser gravada sem um vínculo persistido a um responsável com telefone.

## 6. Regra de edição (`atualizar` / `PATCH /api/pessoas/:id`)

- `esquemaAtualizarPessoa` passa a aceitar também `dataNascimento` e `veioDe` (incluindo `null` ou `""` para limpar qualquer um dos dois), atualizando o `.refine` para permitir editar só um desses campos.
- `atualizar` já faz `SELECT ... FROM pessoas WHERE espaco_id = ... AND id = ... FOR UPDATE`. Alteramos essa leitura para um `INNER JOIN public.espacos ON espacos.id = pessoas.espaco_id` (chave primária de `espacos`, **zero consulta extra**), obtendo `anterior`, `espacos.pacote_id` e `espacos.fuso` na mesma query.
- **Regra para remoção de contato próprio:**
  - Calcula `telefoneFinal` e `emailFinal` combinando `anterior` com os campos recebidos no `PATCH`.
  - Se o `PATCH` tocar em `telefone` ou `email` (isto é, `campos.telefone !== undefined || campos.email !== undefined`), chama `validarContato({ telefone: telefoneFinal, email: emailFinal }, [], pacote)`.
  - Enquanto não houver tabela `public.relacoes` (PES.2), tentar remover telefone e e-mail deixando a pessoa sem contato próprio (ex.: `{ telefone: null }` em quem só tinha telefone, ou `{ telefone: null, email: null }`) é **recusado** com `400 VALIDATION_FAILED` e a **mesma mensagem** (`"Informe um telefone ou um responsável com telefone"` no pacote `artes-marciais`).
  - Limpar apenas `telefone: null` em quem ainda mantém `email` válido (ou vice-versa) continua permitido, pois a pessoa preserva contato próprio.
  - Se o `PATCH` **não** alterar `telefone` nem `email` (ex.: atualizar apenas `nome`, `veioDe`, `dataNascimento` ou `origem` de uma criança já criada sem contato próprio via PES.1), a edição é **permitida** sem bloquear o cadastro enquanto a tabela `relacoes` não existe.
  - Assim que a PES.2 existir, `atualizar` passará a ler os responsáveis persistidos em `public.relacoes` na mesma transação antes de chamar `validarContato`, permitindo inclusive remover o telefone próprio de uma criança que já possua responsável com telefone persistido.
- Se `dataNascimento` for enviada no `PATCH` (não nula), valida `dataNascimento <= diaNoFuso(agora(), espaco.fuso)` com `400 VALIDATION_FAILED` antes do `UPDATE`.

## 7. Impacto no que já existe (sem afrouxar verificações)

| Arquivo | Impacto | Ajuste planejado |
| --- | --- | --- |
| `scripts/seed-demo.ts` | As 3 pessoas existentes (`pessoaA1`, `pessoaA2`, `pessoaB1`) já possuem telefone próprio (`+5521999990001` e `+5511999990002`); nenhuma criança sem contato existe no seed hoje. | Opcionalmente preencher `dataNascimento: '2018-11-20'` e `veioDe: 'Academia Bairro Vizinho'` em `pessoaA2` (`Marina Exemplo`), mantendo seu telefone intacto para não quebrar a busca compartilhada em `app.test.ts`. |
| `src/blocos/pessoas/pessoas.test.ts` | 5 chamadas a `criar(...)` hoje não enviam telefone/e-mail (linhas 89, 108, 120, 188, 211) e 1 teste (linha 285) afirma que criar `{ nome: nomeLongo }` sem contato passa. | Adicionar telefone válido nas 5 chamadas que testam rollback, gatilho de evento e FK composta (preservando 100% do que cada teste prova). No teste da linha 285, provar nome longo sem contato próprio **com** `responsaveisIds: [DEMO_IDS.pessoaA1]` e adicionar verificação explícita de que sem contato e sem responsável falha com a mensagem do critério 2. |
| `src/servidor/app.test.ts` | 2 chamadas a `POST /api/pessoas` sem contato: linha 208 (matriz de autorização NUC.2) e linha 706 (teste de 404 para organização de outro espaço). | Incluir `telefone` válido nos dois payloads para que a matriz continue validando `201` nos três papéis e o teste de FK continue chegando ao `404` da organização. |
| `tests/isolamento/motor.ts` e `tests/isolamento/isolamento.test.ts` | Insere via SQL apenas colunas `NOT NULL` sem default. | Sem alteração: `data_nascimento` e `veio_de` são opcionais (`NULL`), mantendo todas as provas de isolamento intactas. |
| `tests/banco/esquema.test.ts` | Confere drift contra `0030_snapshot.json` e compara tabelas contra `0018_snapshot.json`. | Atualizar snapshot alvo para `0031_snapshot.json` e validar que `public.pessoas` preservou todas as colunas, índices e FKs de `0018` adicionando somente `data_nascimento`, `veio_de` e seus dois CHECKs. |
| `src/lib/sanitizar-sentry.ts` | Nenhuma rota nova criada (`/api/pessoas` e `/api/pessoas/:id` já existem). | Sem alteração de segmentos; cobrir nos testes de log que `veioDe` e `dataNascimento` nunca aparecem em logs de erro nem em `eventos.dados`. |

## 8. Matriz critério -> evidência planejada

| Critério / Regra | Evidência planejada |
| --- | --- |
| CA1: grava criança sem telefone quando chega com responsável que tem telefone | Teste de serviço + banco (`src/blocos/pessoas/pessoas.test.ts`) e HTTP `POST /api/pessoas` (`src/servidor/app.test.ts`) criando pessoa com `telefone: null`, `email: null` e `responsaveisIds: [DEMO_IDS.pessoaA1]`. |
| CA2: recusa pessoa sem telefone, sem e-mail e sem responsável com `"Informe um telefone ou um responsável com telefone"` | Teste unitário puro de `validarContato`, teste de serviço `criar`, teste de `atualizar` removendo contato, e HTTP `POST`/`PATCH /api/pessoas` conferindo `400 VALIDATION_FAILED` e mensagem exata; também testa recusa quando `responsaveisIds` aponta para ID de outro espaço (`DEMO_IDS.pessoaB1`), ID inexistente ou pessoa do mesmo espaço sem telefone. |
| CA3: `idade` devolve `7` para `2018-11-20` em `2026-11-19` e `8` em `2026-11-20` | Teste unitário puro de `idade` + teste de virada do dia em `America/Sao_Paulo` (`2026-11-20T02:30:00Z` -> `7` vs `2026-11-20T03:30:00Z` -> `8`), teste de `null` sem `dataNascimento`, e teste de nascido em `2020-02-29` (ano bissexto `2024-02-28`/`29` e não bissexto `2026-02-28`/`2026-03-01`). |
| CA4: `veio_de` aceita até 80 caracteres e fica vazio (`null`) quando não informado | Teste de serviço, HTTP e banco: omitido/vazio/só espaços -> `null`; 80 caracteres -> gravado com trim; 81 caracteres -> `400` no serviço e `23514` no CHECK do banco; espaços nas pontas -> `23514` no CHECK do banco. |
| Regra do pacote tipada (`'proprio' \| 'proprio_ou_responsavel'`) | `src/pacotes/pacotes.test.ts` com `@ts-expect-error` para valor inválido; teste de `validarContato` com pacote `'proprio'` recusando responsável e exigindo contato próprio; teste com pacote `'artes-marciais'` aceitando responsável com telefone. |
| CHECK de `data_nascimento` no banco | Teste direto no banco (`pessoas.test.ts`) provando `23514` para `1899-12-31` e data futura, e aceitação de `1900-01-01` e hoje. |
| Sem consulta extra e sem regressão de bundle | Revisão das queries em `criar`/`atualizar`, `pnpm checar:termos`, `pnpm checar:tabelas`, `pnpm test:isolamento`, `pnpm tamanho` (antes vs depois) e `pnpm test:e2e`. |

## 9. Riscos e mitigações

1. **Diferença entre `CURRENT_DATE` (UTC no Postgres) e o fuso do espaço no CHECK de `data_nascimento`:**
   - Para fusos a oeste de UTC (todo o Brasil, `UTC-2` a `UTC-5`), `CURRENT_DATE` em UTC é sempre `>= hoje_espaco`, então o CHECK nunca recusa um nascimento do dia de hoje no Brasil. Entre 21h e 23h59 de Brasília, `CURRENT_DATE` em UTC já é o dia seguinte; por isso o serviço também confere `dataNascimento <= diaNoFuso(agora, fuso)` quando o fuso está disponível. Se no futuro houver escola a leste de UTC (ex.: `Asia/Tokyo`) cadastrando recém-nascido no exato dia do nascimento antes de 00:00 UTC, o CHECK `<= CURRENT_DATE` precisaria de folga de `+1 day` ou de um gatilho usando `espacos.fuso`. Para o caso de referência (escolas no Brasil), `<= CURRENT_DATE` cumpre exatamente o card com SQL simples e sem gatilho extra.
2. **Ligação temporária não persistida entre PES.1 e PES.2:**
   - Uma criança criada pela API na PES.1 com `responsaveisIds` fica sem vínculo salvo até a PES.2/PES.4. Mitigação: não existe tela de cadastro ainda (PES.4), e a API continua exigindo autenticação de `equipe` ou superior no espaço ativo; a PES.4 só será entregue após a PES.2, gravando criança e relação na mesma transação.
3. **Sem consulta extra em `criar` com `dataNascimento`:**
   - Nas chamadas HTTP de `POST /api/pessoas`, `espacoAtivo` já traz `pacoteId`, mas hoje `privado.meus_espacos_com_contexto()` não retorna `fuso`. Para não criar uma nova função SQL de contexto nem fazer uma query extra em `espacos` em todo `POST /api/pessoas`, a validação de data futura em `POST /api/pessoas` pode usar:
     - **Alternativa A (recomendada):** quando `dataNascimento` é omitida (caso comum), `0` consultas a `espacos`; quando `dataNascimento` é enviada sem `opcoes.fuso`, confiar no CHECK `<= CURRENT_DATE` do banco (ou ler `espacos.fuso` somente quando `dataNascimento` for exatamente igual a `CURRENT_DATE` UTC para checar virada de fuso, sem query extra nos demais casos).
     - **Alternativa B:** aceitar que `POST /api/pessoas` passe `fuso` somente quando já estiver no contexto (a partir de quando `meus_espacos` incluir `fuso`), confiando no CHECK `<= CURRENT_DATE` no banco e validando `diaNoFuso` em `atualizar` (onde `espacos` já entra no `JOIN` do `FOR UPDATE`).
   - Adotamos a **Alternativa B** (com suporte opcional a `opcoes.fuso` em `criar` para quem já tem o fuso em mãos, garantindo **zero consulta extra** em qualquer `POST /api/pessoas`).
