# Decisão: Modelos de mensagem (COM.1)

- **Data:** 2026-12-14
- **Card:** COM.1 (`t_9971d67c`), bloco `comunicacao`
- **Status:** proposta (implementada localmente para revisão independente)
- **Superfície sensível:** Migration (`0108` e `0109`), RLS e autorização por papel (`dono` vs `equipe`).
- **Relacionadas:** NUC.3 (`2026-11-26-pacotes-e-blocos.md`), NUC.4 (`2026-11-28-dicionario-do-nicho.md`), DOC.1 (`2026-11-28-termos-e-aceites.md`), DOC.3 (`2026-12-02-pendencias-de-aceite.md`), GES.1 (`2026-12-12-catalogo-de-indicadores.md`).

## Contexto

O card COM.1 implementa a feature COM-08: todo texto que sai do sistema fica no tom do dono, com modelos padrão vindos do pacote de nicho e personalização salva por espaço apenas quando alterada. O texto do envio do link de consentimento da DOC.3 passa a vir daqui, e a tela Configurações > Mensagens permite listar, editar com prévia preenchida com dados fictícios e restaurar o padrão, restrita ao papel `dono`.

Restrições importantes desta base:
- **Trabalho paralelo com DIN.13:** o card DIN.13 corre em paralelo no bloco `dinheiro` com migration própria.
- **Imutabilidade dos termos legais (DOC.1):** `termos`, `termo_versoes` e `aceites` têm valor legal e não podem ser alterados ao ligar o consentimento aos modelos de mensagem.
- **Vocabulário de nicho e fronteira de blocos:** `src/blocos/comunicacao` e `src/blocos/documentos` não podem conter termos fixos de nicho (checagem `checar:termos`), e a tela só pode importar `src/lib/`, `@/components/ui/` e o registro `src/web/blocos.tsx`.

## Opções avaliadas

### 1. Entrada do bloco `comunicacao` em `BLOCOS` (`espacos.blocos_ligados`)

- **Opção A (escolhida): manter `comunicacao` fora de `BLOCOS` por ora e classificar as rotas sob `bloco: 'nucleo'` (precedente do GES.1).**
  - Prós: não altera `public.espacos` (`espacos_blocos_ligados_validos`, default e `privado.alterar_bloco`), evita conflitos desnecessários com o trabalho paralelo e garante que a DOC.3 (`documentos`) sempre consiga ler o modelo `consentimento` sem depender de uma chave de bloco separada.
  - Contras: `comunicacao` ainda não aparece como bloco desligável individualmente em `/nucleo/blocos`. Pode entrar numa migration dedicada em COM.2 ou V2 se o envio por WhatsApp passar a ser módulo opcional.
- **Opção B:** incluir `'comunicacao'` em `BLOCOS` já neste card, alterando a constraint de `espacos`, o default e `privado.alterar_bloco`.
  - Contras: escopo maior fora do pedido do card, com impacto em testes de `nucleo`, `pacotes` e `espacos` sem benefício imediato para COM.1.

### 2. RLS de leitura (`SELECT`) em `public.modelos_mensagem` para o papel `equipe`

- **Opção A (escolhida): restringir `SELECT`, `INSERT`, `UPDATE` e `DELETE` a `dono` e `rahz` (`privado.papel_atual() IN ('dono', 'rahz')`).**
  - Prós: defesa em profundidade alinhada ao CA5 ("Só o dono") e às demais tabelas de configuração restritas ao dono (`categorias`, `descontos`, `ofertas`, `regras_periodo`). A DOC.3 (`POST /api/documentos/links-aceite`) e o envio assistido do dono (COM.2) rodam como `dono`, e a rotina diária do DIN.15 rodará como `app_sistema` (que receberá `GRANT SELECT` estreito no card que criar a rotina, seguindo privilégio mínimo).
  - Contras: se uma feature futura precisar que `equipe` prepare mensagens usando modelos, será preciso liberar `SELECT` para `equipe` ou expor função estreita.
- **Opção B:** liberar `SELECT` para `equipe` no banco e bloquear apenas na rota HTTP.
  - Contras: defesa em profundidade menor para textos de cobrança editados pelo dono.

### 3. Integração com o consentimento da DOC.3

- **Escolha:** integrar exclusivamente o **texto da mensagem de envio do link de aceite** (`POST /api/documentos/links-aceite`, DOC.3) ao modelo `consentimento` de `comunicacao`, preservando intactas as tabelas `termos`, `termo_versoes` e `aceites` da DOC.1.
  - Quando o dono personaliza `consentimento` em Configurações > Mensagens, `gerarLinkAceite` lê o texto personalizado via `comunicacao.obterModeloPersonalizadoNoBanco` (pelo `index.ts` do bloco) e preenche `{{responsavel}}`, `{{aluno}}` (primeiro nome ou lista de primeiros nomes no escopo família), `{{link}}` e `{{escola}}`.
  - Quando `consentimento` está no padrão do pacote (sem linha no banco), `gerarLinkAceite` mantém a montagem padrão com concordância singular/plural do dicionário (`t('vinculo', { artigo: true, plural })`), preservando 100% do comportamento de DOC.3 para irmãos.
  - Ao clicar em "Restaurar padrão", a linha é apagada e a DOC.3 volta imediatamente ao texto padrão do pacote.

## Modelo de dados

Tabela `public.modelos_mensagem` (migration `0108_comunicacao_modelos_mensagem.sql`):
- **O que guarda:** apenas os modelos de mensagem alterados pelo dono em cada espaço. Restaurar o padrão (ou salvar texto idêntico ao padrão do pacote) apaga a linha.
- **Colunas:** `id` (UUID v7 PK), `espaco_id` (UUID NOT NULL, FK para `public.espacos(id)` `ON DELETE RESTRICT`), `chave` (text NOT NULL), `titulo` (text NOT NULL), `texto` (text NOT NULL), `categoria_meta` (text NOT NULL), `criado_em` (timestamptz NOT NULL default now()), `atualizado_em` (timestamptz NOT NULL default now()).
- **Chaves e restrições:** `UNIQUE (espaco_id, id)`, `UNIQUE (espaco_id, chave)` (também atende a busca por espaço e chave), `CHECK` para `chave` (`^[a-z][a-z0-9_]{1,59}$`), `titulo` (1..120 sem espaços nas pontas), `texto` (1..2000 sem espaços nas pontas) e `categoria_meta in ('utilidade', 'marketing')`.
- **RLS e gatilhos** (migration `0109_rls_modelos_mensagem.sql`): RLS habilitada; `REVOKE ALL` de todos os papéis; `GRANT SELECT, INSERT, UPDATE, DELETE` apenas para `app_usuario` com políticas exigindo `espaco_id = app.espaco_id`, `privado.e_membro(espaco_id)` e `privado.papel_atual() IN ('dono', 'rahz')`; gatilhos `privado.impedir_troca_de_espaco()` e `privado.definir_atualizado_em()`.
- **Eventos:** `comunicacao.modelo_atualizado` e `comunicacao.modelo_restaurado`, gravados na mesma transação com `dados: { chave }` apenas. O campo `texto` nunca entra em evento, log ou Sentry.

## Contratos

- **Pacote (`src/pacotes/artes-marciais/mensagens.ts`):** declara os 5 modelos padrão (`lembrete_antes`, `lembrete_depois`, `consentimento`, `boas_vindas`, `reativacao`), cada um com lista própria de variáveis permitidas (`responsavel`, `aluno`, `valor`, `vencimento`, `link`, `escola` conforme o modelo), variáveis obrigatórias por modelo (`obrigatorias: ['link']` em `consentimento`) e categoria Meta (`utilidade` ou `marketing`).
- **Motor puro (`src/lib/comunicacao.ts`):**
  - `validarTextoModelo(texto, variaveisPermitidas, variaveisObrigatorias?)`: valida chaves malformadas (`{{ aluno }}`, `{{`, `}}`, `{{}}`, `{{{aluno}}}`), variáveis desconhecidas (`"Variável desconhecida: cpf"`), variáveis fora da lista do modelo (`"Variável não permitida neste modelo: ..."`) e variáveis obrigatórias ausentes (`"Este modelo precisa da variável {{link}}."`).
  - `renderizarTextoModelo(texto, valores)`: substituição de texto simples em passagem única, sem HTML e sem reinterpretação de valores.
  - `gerarPreviaModeloMensagem(texto, t)`: preenche com dados fixos e fictícios (`Carla`, `Ana`, `R$ 150,00`, `10/12`, `https://app.example/l/exemplo`, `${t('espaco', { maiuscula: true })} Exemplo`).
- **Rotas API (`src/blocos/comunicacao/rotas.ts`, classificadas em `CLASSIFICACAO_ROTAS` como `{ bloco: 'nucleo', papelMinimo: 'dono' }`):**
  - `GET /api/comunicacao/modelos`: lista os modelos do pacote combinados com as personalizações do espaço ativo e prévia preenchida.
  - `PUT /api/comunicacao/modelos/:chave`: valida e grava personalização (ou remove a linha se igual ao padrão do pacote).
  - `DELETE /api/comunicacao/modelos/:chave`: apaga a personalização e devolve o padrão do pacote.
- **Tela (`src/web/mensagens.tsx`, rota `/configuracoes/mensagens`):** registrada em `src/web/blocos.tsx` com `papelMinimo: 'dono'`, carregada sob demanda via `React.lazy`, com os quatro estados (carregando, erro com "Tentar de novo", vazio e sucesso), edição inline com inserção de variáveis permitidas, prévia ao vivo e botão "Restaurar padrão".

## Decisões para o Gustavo

1. **Bloco `comunicacao` fora de `BLOCOS` por enquanto:** classificamos as rotas sob `bloco: 'nucleo'` (como o GES.1) para não mexer em `espacos_blocos_ligados_validos` e `privado.alterar_bloco` em paralelo ao DIN.13 e para manter a DOC.3 sempre com acesso ao modelo `consentimento`. Se quiser `comunicacao` ligável/desligável por espaço, podemos incluir em COM.2.
2. **RLS de leitura restrita a `dono` e `rahz`:** a equipe recebe 403 nas rotas e zero linhas no banco. Quando COM.2 ou DIN.15 precisar ler modelos a partir do agendador (`app_sistema`), concederemos `SELECT` apenas para `app_sistema` sob RLS por espaço naquele card.
3. **Consentimento da DOC.3 vs termos da DOC.1 e padrão singular/plural:** ligamos ao modelo `consentimento` o texto da mensagem de envio do link (DOC.3), exigindo `{{link}}` como variável obrigatória para o responsável não receber mensagem sem link de aceite, e sem alterar `termos` nem `termo_versoes` (DOC.1). Quando não há personalização salva no espaço, a tela Configurações > Mensagens exibe o texto padrão singular do pacote, enquanto `gerarLinkAceite` (DOC.3) continua usando `MENSAGEM_ENVIO_LINK_ACEITE_ARTES_MARCIAIS` (`um`/`varios`) para manter a concordância singular/plural (`a matrícula` vs `as matrículas`) e o dicionário do espaço. Se quiser unificar o padrão em texto único ou criar uma variante plural editável no futuro, fica em aberto para decisão no PR.

## Riscos e mitigações

| Risco | Mitigação |
|---|---|
| Vazamento de texto livre do dono em eventos, logs ou Sentry | Eventos gravam apenas `{ chave }`; logs de erro registram apenas rota, código SQL e IDs; `src/lib/sanitizar-sentry.ts` libera apenas os segmentos literais `comunicacao`, `modelos` e `mensagens`. |
| Injeção de HTML ou dupla interpolação na prévia e na mensagem | Substituição em passagem única com `Object.hasOwn`, renderizada como texto simples pelo React, sem `dangerouslySetInnerHTML`. |
| Acesso indevido de `equipe` ou outro espaço | Guarda de papel na tela (`papelMinimo: 'dono'`), middleware `CLASSIFICACAO_ROTAS` + `exigirPapel('dono')` na API e RLS restrita a `dono`/`rahz` do espaço ativo no Postgres, provados em testes de unidade, HTTP, isolamento e E2E. |

## Fora do escopo

- Aprovação e sincronização de modelos na Meta (COM.5, V2).
- Fila e envio assistido pelo WhatsApp do dono (COM.2).
- Lembretes automáticos de cobrança (DIN.15).
