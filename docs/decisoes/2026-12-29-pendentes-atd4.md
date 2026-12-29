# Decisão: Lista de pendentes e indicador de resposta em 24 horas (ATD.4)

- **Data:** 2026-12-29
- **Card:** ATD.4 (`t_88831778`), módulo compartilhado `src/pendentes` e bloco `atendimento`
- **Base:** `fadb33cdf9939f357c8bec83c1536f71147e7386` (`main`, com COM.7)
- **Branch:** `gemini/atd4-pendentes`
- **Superfície sensível:** migrations (`0165` e `0166`), RLS e privilégio de UPDATE por coluna em `public.contatos_recebidos`, gatilho de autor pela sessão, política restritiva de evento em `public.eventos`, rotas de API (`/api/pendentes` e `/api/pendentes/:fonte/:id/resolver`), sanitização do Sentry e LGPD.
- **Relacionadas:** ATD.1 (`contatos_recebidos` e eco do celular), ATD.2 (funil de interessados pelo WhatsApp), ATD.8 ("Não é interessado"), COM.7 ("SAIR"), NUC.6 (Hoje por encaixes), GES.1 (catálogo de indicadores), NUC.12 (LGPD). Fora deste card: lembrete de pendente (ATD.5), resposta automática (ATD.3), mensagem de cuidado (RET.1), pendências de reputação (REP.3), caixa de entrada com texto das mensagens e chamada real à Meta.

## 1. Objetivo

Concentrar em uma única tela (`/pendentes`) tudo o que espera resposta humana, montado por encaixes de bloco sem ciclo de imports, com atalho no Hoje (`"3 pendentes"` / `"1 pendente"`) e indicador mensal de contatos com resposta humana em até 24 horas.

## 2. Regras implementadas

### Contrato compartilhado de pendentes (`src/pendentes/`)

- `src/pendentes/tipos.ts` define `FontePendentes` (`id`, `bloco`, `papelMinimo`, `listar`, `contar` e `resolver`).
- `src/pendentes/index.ts` centraliza `FONTES_PENDENTES_PRODUCAO` (hoje apenas `FONTE_PENDENTES_ATENDIMENTO`, fora de `src/blocos/` para evitar ciclos) e o encaixe `criarEncaixeHojePendentes` (id `pendentes.resumo`, prioridade 11, bloco `nucleo`, papel mínimo `dono`).
- `src/pendentes/teste.ts` expõe `criarFontePendentesExemplo` e `criarFontePendentesComFalhaSql`, usados somente em testes e nunca registrados em `FONTES_PENDENTES_PRODUCAO`.
- **Isolamento de falhas por savepoint:** cada fonte elegível executa dentro de `tx.transaction(...)` (savepoint PostgreSQL). Se uma fonte falhar, as demais seguem normalmente, o código técnico do erro é registrado em log apenas com IDs (tanto em `/api/pendentes` quanto no encaixe do Hoje) e a resposta informa `fontesComFalha` para a tela exibir aviso sem nunca mascarar erro como lista vazia. No Hoje, se todas as fontes falharem com total zero, o encaixe lança erro para aparecer o cartão de erro.

### Fonte do atendimento e resolução manual (`src/blocos/atendimento/`)

- **Regra única de agrupamento e contagem:** `consultarGruposPendentesAtendimentoNoBanco` alimenta tanto `listar` quanto `contar`, garantindo que o total do Hoje e da lista nunca divergem.
- **Um item por telefone:** vários contatos pendentes do mesmo número em dias diferentes aparecem como 1 item, ordenado pelos mais antigos primeiro (`esperando_desde ASC`), com paginação (`pagina`, `limite` até 50).
- **Resolução por `resolvido_ate`:** `public.contatos_recebidos` guarda `resolvido_por` (FK composta para `membros`), `resolvido_em` (hora real do toque do dono) e `resolvido_ate` (`ultima_mensagem_em` conhecida no momento da resolução), com CHECK `contatos_recebidos_resolvido_coerente` exigindo os três preenchidos ou os três nulos. `situacao` permanece em `('pendente', 'respondido')`. Um contato só está resolvido enquanto `resolvido_ate >= ultima_mensagem_em`: se uma mensagem escrita antes do toque chegar atrasada pelo webhook (`ultima_mensagem_em > resolvido_ate`), o contato volta sozinho para Pendentes e para a base do indicador.
- **Cálculo da espera por `pendente_desde`:** a coluna `pendente_desde` é gravada quando o contato nasce e quando reabre após resposta humana ou resolução manual, sem reiniciar a cada nova mensagem enquanto o contato continua pendente (recuando apenas se uma mensagem atrasada chegar depois do último marco tratado e antes de `pendente_desde`). Na leitura, `COALESCE(pendente_desde, recebido_em)` mantém compatibilidade com linhas gravadas pelo Worker anterior. O item do telefone usa `MIN` da espera e `MAX(ultima_mensagem_em)` como `vistoAte`.
- **Exclusão de "Não é interessado" (ATD.8) restrita a desconhecidos:** o atendimento consulta `listarTelefonesNaoInteressadosAtivosNoBanco` pela porta pública `src/blocos/vendas/index.ts`, nunca lendo `public.oportunidades` diretamente. A marca do ATD.8 (com ou sem nono dígito) suprime apenas contatos com `tipo_reconhecido = 'desconhecido'`, na lista, na contagem e no indicador. Se a pessoa for cadastrada fora do cartão depois da marca e voltar a escrever (chegando como `cadastro`, `cliente`, `contato_relacionado` ou `ex_cliente`), o contato aparece normalmente.
- **Eco do celular (ATD.1):** ao chegar `smb_message_echoes`, `situacao` vira `'respondido'`, `pendente_desde` é limpa e o contato some sozinho de Pendentes.
- **Proteção contra corrida e clique repetido:** `resolverContatoPendenteNoBanco` adquire a trava transacional por `(espaco_id, telefone_canonico)` com a semente `4101` (mesma de ATD.1, ATD.2 e ATD.8) antes de atualizar. Atualiza apenas contatos pendentes com `ultima_mensagem_em <= vistoAte`:
  - se chegou mensagem nova no mesmo contato (`ultima_mensagem_em > vistoAte`), devolve `409` sem resolver;
  - se chegou contato novo após `vistoAte`, resolve os anteriores e mantém o mais recente pendente (`temMaisRecente: true`);
  - repetir o pedido é idempotente (`jaResolvido: true`) e não grava outro evento.
- **Permissões no banco (`0166`):** `app_usuario` recebe `GRANT UPDATE (resolvido_por, resolvido_em, resolvido_ate)` apenas nessas três colunas, com política RLS `contatos_recebidos_update` restrita a `privado.papel_atual() = 'dono'`. O gatilho `privado.validar_resolucao_contato_recebido` define `resolvido_por` a partir de `app.usuario_id`, recusa outro usuário com `42501`, impede alteração de outras colunas (inclusive `primeira_resposta_humana_em` e `pendente_desde`), impede limpar a resolução via `app_usuario` e recusa `resolvido_ate > ultima_mensagem_em` (`23514`).
- **Evento próprio:** `atendimento.contato_resolvido`, gravado apenas com IDs (`alvoId`, `pessoaId`, `dados: { canal, resolvidoPor }`, sem telefone nem nome) e bloqueado para o papel `equipe` pela política restritiva `eventos_atd4_leitura_restrita`.

### Rotas, papéis, tela `/pendentes` e Hoje

- **Rotas:** `GET /api/pendentes` (dono e Rahz; equipe 403) e `POST /api/pendentes/:fonte/:id/resolver` (somente dono; Rahz e equipe 403), registradas em `src/servidor/autorizacao.ts` e com o segmento `resolver` liberado em `src/lib/sanitizar-sentry.ts`. Telefone nunca entra na URL da API, em logs ou em mensagens de erro.
- **Tela `/pendentes` (`src/web/pendentes.tsx`):** carregada sob demanda via `lazy()` em `src/web/rotas.tsx`, com link `"Pendentes"` no menu do dono (`src/web/blocos.tsx`). Mostra nome (ou telefone formatado), tipo traduzido via dicionário, espera (`"há 25 min"`, horas ou dias), `"Abrir conversa"` (`https://wa.me/...` em nova aba, sem resolver o item) e `"Resolvido"` (oculto para Rahz, protegido contra clique duplo). Cobre os quatro estados (carregando, erro total/parcial, vazio e sucesso) e evita rolagem horizontal em 375 px mesmo com nome longo ou telefone sem cadastro.
- **Hoje:** cartão `"3 pendentes"` (`"1 pendente"` no singular) com link para `/pendentes`, visível apenas para dono e Rahz, omitido quando há zero pendentes.

### Indicador, compatibilidade com Worker anterior, LGPD e seed

- **Indicador (`atendimento.respostas_em_24h`):** `"Contatos com resposta humana em até 24 horas"`, percentual, melhor quando sobe, papel mínimo `dono`, no catálogo `src/indicadores/index.ts`. Usa a **primeira resposta humana** do contato, gravada em `primeira_resposta_humana_em` quando vazia e corrigida para a hora mais antiga quando um eco anterior chega atrasado (com leitura via `LEAST(primeira_resposta_humana_em, respondido_humano_em)`, garantindo fallback em `respondido_humano_em`). Considera contatos recebidos no mês no fuso do espaço que já têm resposta humana ou completaram 24 horas sem resposta. Exclui contatos ainda dentro das 24 horas sem resposta, resolvidos sem resposta (`resolvido_ate >= ultima_mensagem_em`) e contatos `desconhecido` de telefones marcados como "Não é interessado" (ATD.8). Sem base, retorna `null` (nunca `0`).
- **Compatibilidade com Worker anterior:** todas as cinco colunas novas aceitam `NULL`, os CHECKs de `primeira_resposta_humana_em` e `pendente_desde` permitem `NULL`, a `0166` preenche os registros existentes a partir de `respondido_humano_em` e `recebido_em`/`ultima_mensagem_em`, e as consultas usam fallback para as colunas anteriores quando as novas estiverem vazias.
- **LGPD:** `src/blocos/atendimento/dados-titular.ts` exporta `resolvidoPor`, `resolvidoEm`, `resolvidoAte`, `primeiraRespostaHumanaEm` e `pendenteDesde`. A exclusão em `privado.apagar_dados_titular_bloco` (já vigente desde a `0152`/`0164`) remove integralmente as linhas de `contatos_recebidos`, cobrindo as colunas novas sem precisar alterar as funções da `0164`.
- **Seed (`scripts/seed/atendimento.ts`):** inclui 3 contatos pendentes de idades diferentes (2 dias, 3 horas e 25 minutos relativos a `ctx.momentoSeed`) e 1 contato resolvido manualmente, todos com telefones sintéticos.

## 3. Decisões para o Gustavo

1. **"Resolvido" não altera o funil de interessados:** marcar um contato como resolvido em `/pendentes` registra `resolvido_por`, `resolvido_em` e `resolvido_ate` em `contatos_recebidos`, mas não altera a etapa nem a próxima ação em `public.oportunidades`. Se o dono quiser tirar o interessado do funil ou marcar "Já respondi", faz isso na tela `/interessados`.
2. **Quem manda só "SAIR" também aparece em Pendentes:** uma mensagem contendo apenas `"SAIR"` (COM.7) continua sendo registrada como contato recebido pelo ATD.1 e aparece em Pendentes; por enquanto fica assim. Se no futuro o dono não quiser ver pedidos automáticos de saída na fila humana, vale decidir isso em card próprio.
3. **Sem dependência nova e sem variável de ambiente nova.**

## 4. Limitações conhecidas

- **Nenhuma chamada real à Meta:** todos os cenários de mensagem recebida e eco do celular foram exercitados com webhooks simulados assinados localmente com HMAC SHA-256.
- **Concorrência real no PGlite:** os testes provam a aquisição da trava transacional `pg_advisory_xact_lock` (semente `4101`) antes do UPDATE, mas o PGlite usa conexão única e não executa duas sessões simultâneas em paralelo.
- **Migrations provisórias (`0165` e `0166`):** geradas sobre a `0164` (COM.7). Se outra migration (como a do COM.10) entrar antes na `main`, gere novamente com `pnpm db:gerar` e `drizzle-kit generate --custom`, nunca apenas renomeie, porque o migrador ignora arquivos com `when` anterior ao último aplicado.

## 5. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: contato sem resposta humana aparece em Pendentes com "há 25 min" e botão "Abrir conversa" | Atendido | `src/blocos/atendimento/atd4.test.ts`, `src/web/pendentes.test.tsx`, `e2e/pendentes.spec.ts` |
| CA2: depois da resposta pelo celular (eco), contato some de Pendentes sozinho | Atendido (Meta simulada) | `src/blocos/atendimento/atd4.test.ts` ("CA1 e CA2") |
| CA3: "Resolvido" tira o contato da lista, registra quem resolveu e não altera situacao nem funil | Atendido | `src/blocos/atendimento/atd4.test.ts` ("CA3"), `src/web/pendentes.test.tsx`, `e2e/pendentes.spec.ts` |
| CA4: Hoje mostra "3 pendentes" ("1 pendente" no singular, nada com zero) com link para `/pendentes`, só para dono e Rahz | Atendido | `src/blocos/atendimento/atd4.test.ts` ("CA4"), `src/encaixes/hoje.test.ts`, `e2e/pendentes.spec.ts` |
| CA5: fonte de bloco de exemplo aparece na mesma lista e contagem, sem entrar no registro de produção | Atendido | `src/blocos/atendimento/atd4.test.ts` ("CA5 e savepoint") |
| S1: mensagem escrita antes do "Resolvido" e entregue depois volta para Pendentes e para o indicador (`resolvido_ate`) | Atendido | `src/blocos/atendimento/atd4.test.ts` ("S1") |
| S2: pessoa cadastrada fora do cartão após marca do ATD.8 volta a aparecer em Pendentes e no indicador | Atendido | `src/blocos/atendimento/atd4.test.ts` ("S2") |
| S3: indicador de 24h preserva a primeira resposta humana após reabertura e aceita eco anterior atrasado (`primeira_resposta_humana_em`) | Atendido | `src/blocos/atendimento/atd4.test.ts` ("S3") |
| S4: espera após reabertura (depois de resposta ou de "Resolvido") não reinicia a cada nova mensagem (`pendente_desde`) | Atendido | `src/blocos/atendimento/atd4.test.ts` ("S4") |
| Nova mensagem depois de "Resolvido" (dentro e fora das 4h) volta sozinha para a lista | Atendido | `src/blocos/atendimento/atd4.test.ts` |
| Mensagem que chega entre abrir a tela e tocar em "Resolvido" continua pendente (409 no mesmo contato e preservação de contato novo) | Atendido | `src/blocos/atendimento/atd4.test.ts`, `src/web/pendentes.test.tsx` |
| Dois contatos do mesmo telefone em dias diferentes viram 1 item e "Resolvido" resolve ambos | Atendido | `src/blocos/atendimento/atd4.test.ts` |
| Número marcado no ATD.8 não aparece (com ou sem nono dígito) enquanto a marca valer e for desconhecido | Atendido | `src/blocos/atendimento/atd4.test.ts` |
| Clique repetido idempotente sem novo evento e proteção de clique duplo na tela | Atendido | `src/blocos/atendimento/atd4.test.ts`, `src/web/pendentes.test.tsx` |
| Fonte que falha em savepoint não derruba as outras, registra log só com IDs e erro nunca aparece como lista vazia | Atendido | `src/blocos/atendimento/atd4.test.ts`, `src/web/pendentes.test.tsx` |
| Papéis e isolamento: 403 equipe, Rahz lê sem resolver, 4 usuários, UPDATE só em 3 colunas de resolução, autor fixado no banco, evento oculto da equipe e mesmo telefone em outra escola | Atendido | `src/blocos/atendimento/atd4.test.ts`, `tests/isolamento/pendentes.test.ts`, `src/servidor/autorizacao.test.ts`, `src/web/pendentes.test.tsx`, `e2e/pendentes.spec.ts` |
| Indicador sem base (`null`), borda exata de 24h, fuso do espaço e exclusão de resolvidos sem resposta e ATD.8 | Atendido | `src/blocos/atendimento/atd4.test.ts`, `src/blocos/gestao/gestao.test.ts`, `tests/isolamento/indicadores.test.ts` |
| LGPD: exportação inclui as colunas novas e exclusão apaga contatos resolvidos | Atendido | `src/blocos/atendimento/atd4.test.ts` |
| E2E em 375 px sem rolagem horizontal (incluindo nome longo e telefone sem cadastro) | Atendido | `e2e/pendentes.spec.ts` |
