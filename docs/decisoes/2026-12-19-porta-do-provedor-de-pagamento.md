# Decisão: Porta do provedor de pagamento (INT.1)

- **Data:** 2026-12-19
- **Card:** INT.1 (`t_33acd778`), bloco `integracoes`
- **Status:** proposta (implementação local para revisão independente)
- **Superfície sensível:** Segredos, criptografia (AES-GCM 256 bits via WebCrypto), migration (`0117` e `0118`), RLS por papel, privilégios por coluna e integração de webhooks.
- **Relacionadas:** FUN.8 (tarefas e idempotência), FUN.9 (webhooks), DIN.6 (`2026-12-06-cobrancas-e-pagamentos.md`, seção 5.4), NUC.9 (`2026-11-28-acesso-de-suporte.md`), AUT.1 (`2026-12-18-registro-das-rotinas.md`), PR-08.

## 1. Contexto

O card INT.1 cria o bloco `src/blocos/integracoes` para que o sistema fale com qualquer provedor de pagamento pela mesma porta (`ProvedorPagamento`), usando um provedor falso em testes e nas versões de teste. Ele também cria a tabela `public.conexoes` com credenciais cifradas em AES-GCM (WebCrypto) por chave em variável de ambiente, garante zero linhas para o papel `equipe` e expõe a rota de teste "pagar" (somente fora da produção, para operador da Rahz) enviando um aviso assinado pelo mesmo caminho de webhook do provedor real (`POST /webhooks/:origem`, FUN.9). A integração com o primeiro provedor real (INT.2), a baixa automática de cobranças (INT.3) e a tela de conexões para o dono (INT.4) ficam fora deste card.

## 2. Opções avaliadas e decisões

### 2.1 Origem do webhook de pagamento e caminho da rota "pagar"

#### A. Origem `pagamento-falso` em `POST /webhooks/:origem`, reaproveitando `WEBHOOK_TESTE_SEGREDO` e construtor genérico reutilizável
Cada adaptador de pagamento registra uma `DefinicaoOrigemWebhook` em `ORIGENS_WEBHOOK_PADRAO` com nome `pagamento-<provedor>` (neste card, `pagamento-falso`, ativo apenas em `desenvolvimento` e `teste`; na INT.2, `pagamento-<provedor-real>`), usando o mesmo helper `criarOrigemWebhookPagamento(provedor, opcoes)` que delega assinatura a `provedor.conferirAviso` e leitura do payload a `provedor.traduzirAviso`. A rota `POST /api/rahz/teste/pagar/:id` monta o aviso, assina com HMAC SHA-256 usando `WEBHOOK_TESTE_SEGREDO` e despacha internamente para o mesmo handler de `POST /webhooks/pagamento-falso` (passando por rate limit, conferência HMAC, gravação em `privado.avisos_recebidos`, deduplicação e enfileiramento da tarefa `webhook.pagamento-falso`).
- **Prós:** não cria nova rota pública (mantém a lista fechada de `CLASSIFICACAO_ROTAS`), reutiliza 100% da infraestrutura de FUN.9 sem atalho e evita uma variável de ambiente extra só para o provedor falso.
- **Contras:** o nome da origem usa hífen (`pagamento-falso`) em vez de barra (`pagamento/falso`) porque `:origem` no Hono casa um único segmento de URL.
- **Custo:** 1 card (este). **Risco:** baixo, pois o mesmo padrão serve direto para INT.2 e INT.3.

#### B. Nova rota pública `POST /webhooks/pagamento/:provedor`
Cria um segundo endpoint público separado de `POST /webhooks/:origem`, repetindo middleware de rate limit, leitura de corpo bruto, conferência de assinatura e gravação em `privado.avisos_recebidos`.
- **Prós:** permite o formato literal `pagamento/<provedor>` na URL.
- **Contras:** duplica a fronteira pública de webhook da FUN.9 e exige ampliar a lista de rotas públicas sem ganho técnico.
- **Custo:** 1 card + manutenção dupla. **Risco:** médio, por divergir da trilha já auditada da FUN.9.

#### C. Origem única `pagamento` (`POST /webhooks/pagamento`) inferindo o provedor pelo corpo
Recebe todos os provedores no mesmo URL e lê o JSON antes de escolher o segredo.
- **Prós:** uma única origem registrada.
- **Contras:** exige fazer parse de JSON não autenticado antes da verificação de assinatura, enfraquecendo a fronteira de segurança e dificultando convivência entre provedor falso e real.
- **Custo:** 1 card. **Risco:** alto, por enfraquecer a verificação de assinatura sobre corpo bruto.

**Decisão recomendada:** **A**, porque reaproveita integralmente `POST /webhooks/:origem` (FUN.9), mantém a lista de rotas públicas intacta, não cria segredo extra para ambiente de teste e entrega um construtor genérico que a INT.2 e a INT.3 reaproveitam sem reescrita. Abrimos mão apenas da barra no segmento da URL, adotando `pagamento-<provedor>`.

### 2.2 Proteção da coluna `credencial_cifrada` e privilégios em `public.conexoes`

#### A. Grant de `SELECT` por coluna (sem `credencial_cifrada`) para `app_usuario` + `SELECT` completo somente leitura para `app_sistema`
`app_usuario` recebe `GRANT SELECT (id, espaco_id, tipo, provedor, situacao, criado_em, atualizado_em)` e `GRANT INSERT, UPDATE` sob RLS restrita a `privado.papel_atual() IN ('dono', 'rahz')` (sem `DELETE` nem `TRUNCATE`). Assim, `equipe` recebe zero linhas, e mesmo `dono` e `rahz` não conseguem ler `credencial_cifrada` via `app_usuario` (`42501` no Postgres). A leitura da credencial para decifrar no servidor ocorre exclusivamente em transações `app_sistema` (tarefas de saída da FUN.8, com `GRANT SELECT` sob RLS `espaco_id = app.espaco_id`, sem escrita).
- **Prós:** defesa em profundidade imposta pelo próprio Postgres (nenhuma consulta de rota de usuário vaza `credencial_cifrada`), atende exatamente as colunas do card e combina com o modelo de tarefas de saída sob `app_sistema`.
- **Contras:** qualquer consulta sob `app_usuario` precisa listar explicitamente as colunas sem segredo (nunca `SELECT *`), e o serviço que precisar testar credencial em tempo de pedido precisa usar caminho de sistema ou validar antes de gravar.
- **Custo:** 1 migration de RLS. **Risco:** baixo, verificado por testes no PGlite e pelo motor de isolamento.

#### B. `GRANT SELECT` completo para `app_usuario` filtrando `credencial_cifrada` só no código TypeScript
`app_usuario` tem `SELECT` na tabela toda e os serviços removem `credencial_cifrada` no DTO de resposta.
- **Prós:** permite `SELECT *` em qualquer consulta de `app_usuario`.
- **Contras:** depende apenas de disciplina da aplicação; um `tx.select().from(conexoes)` futuro pode expor o ciphertext em resposta HTTP ou erro.
- **Custo:** 1 migration. **Risco:** médio, defesa em profundidade mais fraca.

#### C. Tabela separada `privado.conexoes_credenciais`
Separa metadados em `public.conexoes` e ciphertext em `privado.conexoes_credenciais`.
- **Prós:** isolamento físico do segredo no schema `privado`.
- **Contras:** diverge do schema pedido no card (`credencial_cifrada` em `public.conexoes`) e duplica gestão de linha e integridade referencial.
- **Custo:** 2 tabelas e funções extras. **Risco:** baixo, mas complexidade desnecessária.

**Decisão recomendada:** **A**, porque mantém exatamente o schema pedido no card e usa um recurso nativo do Postgres (privilégio por coluna) para impedir que `app_usuario` leia `credencial_cifrada`, enquanto `app_sistema` lê sob RLS por espaço somente no momento de chamar o provedor. Além disso, a RLS usa `privado.papel_atual() IN ('dono', 'rahz')` em vez de `privado.pode_ver_dinheiro()`, porque `conexoes` também abrigará WhatsApp e Google na V2/V3 e um futuro perfil financeiro não deve administrar credenciais de API.

### 2.3 Criptografia de credenciais e rotação de chave

- **Algoritmo:** AES-GCM de 256 bits usando exclusivamente `crypto.subtle` (WebCrypto nativo do Cloudflare Workers e do Node 22+, zero dependência nova).
- **IV:** 12 bytes (96 bits) gerados com `crypto.getRandomValues` a cada gravação, nunca reaproveitado.
- **Dados adicionais autenticados (AAD):** UTF-8 de `conexoes:<versao>:<espaco_id_minusculo>:<conexao_id_minusculo>`. Copiar `credencial_cifrada` para outra linha ou outro espaço invalida a tag GCM e impede a decifragem.
- **Envelope armazenado:** `v<versao>:<ivBase64Url>:<ciphertextComTagBase64Url>` (ex.: `v1:<16 chars>:<base64url>`).
- **Variável de ambiente:** `CONEXOES_CHAVE_CIFRA` (32 bytes em base64, gerada fora do repositório). Aceita tanto `<base64-32-bytes>` (interpretado como `v1`) quanto uma lista versionada para rotação futura sem indisponibilidade (`v2:<base64>,v1:<base64>`, cifrando com a primeira e decifrando com qualquer versão presente).
- **Falha fechada:** sem `CONEXOES_CHAVE_CIFRA` válida, cifrar ou decifrar lança `ErroCriptografiaConexao` com código fechado (`CONEXOES_CHAVE_AUSENTE`, `CONEXOES_CHAVE_INVALIDA`, `CONEXOES_CIFRA_INVALIDA`, `CONEXOES_DECIFRAGEM_FALHOU`), sem incluir chave, credencial ou ciphertext na mensagem.
- **Provedor falso:** não depende de `CONEXOES_CHAVE_CIFRA`. No banco, `credencial_cifrada` pode ser `NULL` apenas quando `provedor = 'falso'`; para qualquer outro provedor, o `CHECK` obriga `credencial_cifrada IS NOT NULL` no formato de envelope `^v[1-9][0-9]*:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$`.

### 2.4 Bloco `integracoes` fora de `BLOCOS` (`espacos.blocos_ligados`)

Seguindo o padrão de `comunicacao` (COM.1/COM.2), `gestao` (GES.1) e `automacoes` (AUT.1), `src/blocos/integracoes` nasce como infraestrutura transversal sem alterar `BLOCOS` (`src/pacotes/tipos.ts`), `espacos_blocos_ligados_validos` ou `privado.alterar_bloco`. As rotas de teste usam `operadorRahz: true` com restrição de ambiente (`['desenvolvimento', 'teste']`), e futuras rotas de dono (INT.4) podem usar `{ bloco: 'nucleo', papelMinimo: 'dono' }` (ou incluir `integracoes` em `BLOCOS` se Gustavo optar por torná-lo ligável por espaço).

## 3. Modelo de dados

```mermaid
erDiagram
  espacos ||--o{ conexoes : possui
  espacos ||--o{ tarefas : agenda
  espacos ||--o{ avisos_recebidos : recebe
```

| Tabela | Colunas | Relações | RLS e privilégios | Índices e restrições |
|---|---|---|---|---|
| `public.conexoes` | `id uuid PK`, `espaco_id uuid not null`, `tipo text not null`, `provedor text not null`, `credencial_cifrada text`, `situacao text not null default 'ativa'`, `criado_em timestamptz not null default now()`, `atualizado_em timestamptz not null default now()` | `espaco_id -> public.espacos(id)` (`ON DELETE RESTRICT`) | RLS habilitada. `app_usuario`: `SELECT (id, espaco_id, tipo, provedor, situacao, criado_em, atualizado_em)` + `INSERT, UPDATE`, política exige `espaco_id = app.espaco_id`, `privado.e_membro(espaco_id)` e `privado.papel_atual() IN ('dono', 'rahz')` (equipe recebe 0 linhas; `SELECT credencial_cifrada` dá `42501`). `app_sistema`: apenas `SELECT` sob `espaco_id = app.espaco_id`. `app_auth` e `app_publico`: zero privilégios. Gatilhos `impedir_troca_de_espaco` e `definir_atualizado_em`. | `UNIQUE (espaco_id, id)`; índice único parcial `conexoes_espaco_tipo_ativa_uidx` em `(espaco_id, tipo) WHERE situacao = 'ativa'`; índice `conexoes_espaco_tipo_idx (espaco_id, tipo, situacao)`. `CHECK`: `tipo IN ('pagamento', 'whatsapp', 'google')`, `provedor ~ '^[a-z0-9][a-z0-9_-]*$'` (1..60), `situacao IN ('ativa', 'inativa', 'erro')`, `credencial_cifrada` nula somente para `provedor = 'falso'` e, quando preenchida, no formato `^v[1-9][0-9]*:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$` (32..8192). |

- **Eventos de auditoria:** `integracoes.conexao_salva` e `integracoes.conexao_situacao_alterada` levam apenas `{ conexaoId, tipo, provedor, situacao }` (nunca credencial). Política `RESTRICTIVE` `eventos_int1_leitura_restrita` em `public.eventos` restringe a leitura desses eventos a `dono` e `rahz`.
- **LGPD (dados do titular):** não se aplica, pois `public.conexoes` guarda somente configuração técnica do espaço, sem vínculo com `pessoas`.
- **Privilégios em `cobrancas`, `cobranca_itens` e `recebimentos`:** nenhum grant novo concedido neste card (escopo da INT.3).

## 4. Contratos

| Tipo | Nome | Entrada | Saída e erros |
|---|---|---|---|
| Interface | `ProvedorPagamento` (`src/blocos/integracoes/pagamento/porta.ts`) | `criarCliente`, `criarCobranca`, `cancelarCobranca`, `consultar`, `conferirAviso`, `traduzirAviso` (todos os métodos de escrita recebem `chaveIdempotencia`) | `criarCobranca` devolve `{ idExterno, linkPagamento, pixCopiaECola, enderecoBoleto, estado }`; `traduzirAviso` devolve `{ idEventoExterno, idExterno, espacoId, estado, valorRecebidoCentavos, taxaCentavos, data, forma? }` ou `null`. |
| Serviço | `salvarConexao` / `atualizarSituacaoConexao` / `listarConexoes` / `obterConexaoAtiva` (`src/blocos/integracoes/servico.ts`) | Contexto validado (`dono`/`rahz`), chave de cifra para provedores reais, entrada validada com Zod `.strict()` | Devolve apenas metadados (`ConexaoResumo`, nunca `credencialCifrada`). Erros: `400 VALIDATION_FAILED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 CONFLICT`, `503 SERVICO_INDISPONIVEL` (chave ausente). |
| Serviço (sistema) | `obterCredencialConexaoSistemaNoBanco` (`src/blocos/integracoes/servico.ts`) | Transação `app_sistema`, `espacoId`, `tipo`, `chaveCifra` | Devolve `{ conexao, credencial }` decifrada em memória somente no momento da chamada externa, ou `null`. |
| Origem webhook | `POST /webhooks/pagamento-falso` (via `POST /webhooks/:origem` da FUN.9) | JSON assinado com `X-Webhook-Assinatura: sha256=<hex>` sobre corpo bruto usando `WEBHOOK_TESTE_SEGREDO` (ativo apenas em `desenvolvimento` e `teste`) | `200 { ok: true }` (grava `privado.avisos_recebidos`, deduplica por `(origem, id_externo)` e enfileira tarefa `webhook.pagamento-falso` que valida tradução sem alterar cobranças). Erros: `401` assinatura inválida, `400` payload inválido, `404` em produção, `429` rate limit, `503` segredo ausente. |
| Rota Rahz (teste) | `POST /api/rahz/teste/cobrancas` (`operadorRahz: true`, `ambientes: ['desenvolvimento', 'teste']`) | `{ espacoId, valorCentavos, vencimento, descricao, cobrancaId?, clienteIdExterno? }` | `201 { cobranca: { idExterno, linkPagamento, pixCopiaECola, enderecoBoleto, estado } }`. Erros: `404` em produção, `401` sem sessão, `403` fora de operador Rahz ou sem 2FA, `400` validação. |
| Rota Rahz (teste) | `POST /api/rahz/teste/pagar/:id` (`operadorRahz: true`, `ambientes: ['desenvolvimento', 'teste']`) | `:id` (id externo no provedor falso) + `{ espacoId, valorRecebidoCentavos?, taxaCentavos?, forma?, estado?, idEvento?, data? }` | Monta e assina o aviso e despacha ao handler real de `POST /webhooks/pagamento-falso`. Devolve `200 { ok: true, origem: 'pagamento-falso', idEventoExterno, idExterno, estado, webhookStatus: 200 }`. Erros: `404` em produção, `401`, `403`, `400`, `429`, `503`. |

## 5. Ordem de implementação

| # | Card | Depende de | Pode correr em paralelo com |
|---|---|---|---|
| 1 | INT.1 Porta do provedor de pagamento, provedor falso, `conexoes` e criptografia | DIN.6 | GES.1, GES.2, COM.1, COM.2, AUT.1 |
| 2 | INT.2 Primeiro provedor real em ambiente de teste (`clientes_provedor`, tela Rahz de conexões, tarefas de criação/cancelamento) | INT.1, F-9 | DIN.14, DIN.15 |
| 3 | INT.3 Avisos do provedor e baixa automática (conecta `criarOrigemWebhookPagamento` ao bloco `dinheiro` com `origem = 'provedor'`) | INT.2 | DIN.15 |
| 4 | DIN.16 Pix e boleto na cobrança | INT.3, DIN.8 | GES.2 |

## 6. Riscos e mitigações

| Risco | Mitigação |
|---|---|
| Vazamento de credencial em texto aberto no banco, em logs ou no Sentry | Cifra AES-GCM 256 bits com IV único antes de persistir; `CHECK` no banco bloqueia texto aberto fora do envelope; `app_usuario` sem `SELECT` em `credencial_cifrada`; códigos fechados na allowlist do Sentry; teste automatizado verificando banco, `console` e `sanitizarEventoSentry`. |
| Reaproveitamento de `credencial_cifrada` entre linhas ou espaços | AAD vincula versão da chave, `espaco_id` e `id` da conexão; teste comprova falha na decifragem ao alterar `espaco_id` ou `id`. |
| Rota de teste "pagar" acessível em produção ou por não operadores | Bloqueio em duas camadas: middleware de ambiente em `/api/rahz/teste/*` (retorna `404` antes de autenticação em produção) + `CLASSIFICACAO_ROTAS` com `operadorRahz: true` e `ambientes: ['desenvolvimento', 'teste']` + 2FA obrigatório. |
| Atalho na rota "pagar" que pule segurança do webhook | A rota assina o corpo bruto com `WEBHOOK_TESTE_SEGREDO` e invoca o próprio sub-app `criarRotasWebhooks` em `/pagamento-falso`, exercitando rate limit, HMAC, `privado.avisos_recebidos` e tarefa `webhook.pagamento-falso`. |
| Conflito de rebase com GES.2 em arquivos compartilhados | Tocar apenas o mínimo necessário em `app.ts`, `autorizacao.ts`, `autorizacao.test.ts`, `sanitizar-sentry.ts` e `scripts/seed/`. |

## 7. Fora deste desenho

- Adaptador do primeiro provedor real e tabela `clientes_provedor` (INT.2).
- Baixa automática de cobrança, atualização de `estado_provedor` e criação de `recebimentos` a partir do aviso de pagamento (INT.3).
- Tela de conexões para o dono (INT.4, V2).
- Alteração de `.github/workflows/`, `AGENTS.md`, `fabrica.toml` ou provisionamento de segredos em nuvem.

## 8. Decisões para o Gustavo

1. **Nova variável de ambiente `CONEXOES_CHAVE_CIFRA`:** gerar uma chave aleatória de 32 bytes em base64 (`openssl rand -base64 32`), gravar no `.dev.vars` local, configurar como secret da versão de teste (`rahz-escola-teste`) e, antes de usar provedor real em produção (INT.2), na produção (`rahz-escola`), além de acrescentar `CONEXOES_CHAVE_CIFRA` na tabela de variáveis do `AGENTS.md`. O provedor falso e a rota "pagar" não dependem dessa chave.
2. **Origem do webhook de pagamento:** adotada `pagamento-falso` em `POST /webhooks/:origem` (e `pagamento-<provedor>` na INT.2), reaproveitando `WEBHOOK_TESTE_SEGREDO` para o provedor falso (ativo apenas em `desenvolvimento` e `teste`).
3. **Acesso a `public.conexoes`:** `app_usuario` (somente `dono` e `rahz`, equipe recebe zero linhas) lê apenas as colunas sem segredo (grant por coluna no Postgres) e nunca `credencial_cifrada`; somente `app_sistema` lê `credencial_cifrada` sob RLS por espaço para decifrar no servidor ao chamar o provedor.
4. **Bloco `integracoes` fora de `BLOCOS`:** mantido como infraestrutura transversal (como `comunicacao`, `gestao` e `automacoes`), sem alterar `espacos.blocos_ligados`.
5. **Dependências novas:** nenhuma (criptografia feita com WebCrypto nativo).
