# Decisão: Pesquisa de saída (RET.3)

- **Data:** 2026-12-25 (atualizado em 2026-12-26 após revisão local)
- **Card:** RET.3 (`t_71e62edd`), bloco `retencao`
- **Status:** Implementado localmente sobre o GES.4 (`497853ef1580feab50e389b519054c823501746c`), aguardando revisão independente local
- **Superfície sensível:** Rota pública, link pessoal sem senha, papel público do banco (`app_publico`), `app_sistema`, RLS, LGPD, `wrangler.toml` (`APP_URL`) e migrations (`0133` e `0134`).
- **Relacionadas:** NUC.10 (`2026-11-27-links-pessoais.md`), DOC.2 (`2026-11-29-aceite-pelo-link.md`), COM.1 (`2026-12-14-modelos-de-mensagem.md`), COM.2 (`2026-12-17-envio-assistido.md`), RET.2 (`2026-12-24-sinal-de-afastamento.md`).

## 1. Objetivo

Quando um aluno encerra a matrícula, dois dias depois a escola prepara uma pesquisa de saída de um toque para o contato principal, com motivos vindos do pacote e comentário opcional, e o dono vê na ficha tanto o motivo que registrou ao encerrar quanto o retorno informado pela família.

## 2. Escopo e escolhas

### 2.1 Envio assistido (COM.2) no lugar da API oficial (COM.4)

O card original cita envio pela API oficial do WhatsApp (COM.4), que está parada fora do escopo atual. Seguindo o escopo decidido, toda pesquisa preparada entra na fila de envio assistido (`public.mensagens`, tela "Mensagens a enviar") por meio de `comunicacao.prepararMensagemNoBanco`, sem criar nada da API da Meta.

Para que o link preparado pela rotina diária abra no WhatsApp, o endereço público do ambiente (`APP_URL`, variável não secreta em `wrangler.toml`) é levado pelo agendador até o executor da rotina. O link completo (`https://.../l/<token>`) fica salvo em `public.mensagens.texto_final` (e, por consequência, no link `https://wa.me/...` gerado pelo envio assistido), ficando restrito aos papéis que leem `mensagens` (`dono` e `rahz`) e apagado na exclusão LGPD. Quando `APP_URL` está ausente ou inválido, a rotina não cria link nem mensagem, registra apenas aviso estruturado com `espacoId` (`PESQUISA_SAIDA_SEM_ENDERECO_PUBLICO`) e deixa a saída elegível para a próxima rodada.

### 2.2 Quando dispara, data de corte e casos de borda

- **Uma pesquisa por saída da pessoa, 2 dias após o último encerramento:** `privado.saidas_elegiveis_pesquisa_sistema` escolhe primeiro o último vínculo da pessoa no espaço (ordenando vínculo aberto `fim_em IS NULL` antes de encerrados, seguido de `fim_em DESC, inicio_em DESC, (motivo_saida <> 'troca_de_grupo') DESC, id DESC`), e só depois aplica a janela de prazo (`fim_em` entre `GREATEST(p_data_inicio, p_hoje - 30)` e `p_hoje - 2`), o motivo diferente de `troca_de_grupo` e a verificação de resposta ou mensagem já existente para aquele vínculo (`retencao.pesquisa_saida:<vinculo_id>`). Com isso:
  - Quem encerra duas turmas no mesmo dia ou com dias de diferença recebe uma única pesquisa, 2 dias após o último encerramento, sem duplicar nas rodadas seguintes pelo vínculo mais antigo.
  - Quem volta para a escola depois e encerra novamente no futuro tem um novo último vínculo e pode receber outra pesquisa.
- **Data de corte ao ligar o recurso:** constante `DATA_INICIO_PESQUISA_SAIDA = '2026-12-25'`. Saídas anteriores a essa data nunca disparam pesquisa quando o recurso entra no ar, e a rotina não enfileira tarefas para datas anteriores a ela.
- **Troca de turma (`troca_de_grupo`):** excluída explicitamente na função de elegibilidade, na função do link público, no gatilho `BEFORE INSERT` e no `CHECK` de `public.respostas_saida`.
- **Saiu de uma turma mas continua em outra:** o vínculo aberto (`fim_em IS NULL`) vence como último vínculo e bloqueia o preparo.
- **Voltou antes dos 2 dias:** o novo vínculo aberto (ou com `fim_em` posterior) substitui o encerramento anterior como último vínculo.
- **Dois irmãos saindo juntos:** cada criança gera link e mensagem independentes (`alvo_id = vinculo_id`, chave `retencao.pesquisa_saida:<vinculo_id>`). A pergunta cita o primeiro nome de cada criança, cada irmão pode ter motivo distinto registrado na própria ficha e, no envio assistido, o dono decide como enviar.
- **Responsável sem telefone:** conferido antes de criar o link em `links_acesso` (evita link órfão). O item é contabilizado e registrado apenas em log estruturado com IDs (`PESQUISA_SAIDA_SEM_TELEFONE`), sem interromper a rotina para os demais alunos.
- **Dados apagados e exportados a pedido do titular (LGPD):**
  - `respostas_saida` entra na prévia, na exportação e na exclusão.
  - Na exportação (`src/servidor/dados-titular.ts`), `respostas_saida` acompanha o bloco `pessoas` e é exportada sempre que `pessoas` estiver ligado, mesmo com `presenca` desligado (enquanto `riscos` e `riscos_financeiros` continuam acompanhando `presenca`).
  - Na prévia (`privado.previa_titular`), as contagens de `mensagens` e `links` incluem também as mensagens de `origem_bloco = 'retencao'` e os links `pesquisa_saida` ligados aos vínculos do titular que `privado.apagar_dados_titular_bloco` apaga.
  - Se a exclusão ocorrer antes da resposta, o link e a mensagem são apagados e o link passa a responder `404` (`"Link inválido ou expirado."`).

### 2.3 Visibilidade na ficha e proteção do comentário livre

- **Quem vê a resposta na ficha:** somente `dono` e `rahz`. O comentário livre da família pode mencionar um professor, então `equipe` não vê a seção na tela, recebe `403` na rota `GET /api/retencao/pessoas/:pessoaId/respostas-saida` e lê zero linhas em `public.respostas_saida` por RLS.
- **Seção escondida sem saída:** em `src/web/ficha.tsx`, `SecaoPesquisaSaida` só é montada quando o aluno possui matrícula encerrada (`ficha.ultimoGrupoId !== null` ou `!ficha.situacao.ativo && ficha.situacao.saiuEm !== null`), evitando ruído e chamada extra na ficha de alunos ativos sem saída anterior.
- **Dois motivos na ficha:** o motivo informado pela família é salvo em `respostas_saida` e nunca sobrescreve `vinculos.motivo_saida`. A ficha exibe ambos lado a lado ("Motivo informado pela família" e "Motivo registrado ao encerrar").
- **Comentário seguro:** limite de 1.000 caracteres na interface, na API e no `CHECK` do banco; caractere nulo (`\u0000`) recusado na validação Zod com `400` (`VALIDATION_FAILED`); exibido como texto puro pelo React (sem `dangerouslySetInnerHTML`); nunca gravado em `public.eventos`, logs, URL ou Sentry. Na página pública, o foco em erro `400` é aplicado via `useEffect` apenas depois que o formulário é reabilitado.

### 2.4 Links pessoais, papel `app_publico` e `app_sistema`

- **Finalidade `pesquisa_saida`:** incluída em `src/lib/links.ts` e no `CHECK` de `public.links_acesso` com prazo padrão e máximo de 30 dias (igual a `aceite`).
- **`app_publico` restrito à finalidade `pesquisa_saida` e sem acesso a tabelas pessoais:** `app_publico` continua sem nenhum grant em `pessoas`, `relacoes`, `vinculos` ou `espacos`. `resolverLinkNaTransacaoPublica` grava `app.link_finalidade` na transação (limpa em `aplicarContextoPublicoSemLink`). As políticas RLS de `app_publico` em `public.respostas_saida` (`SELECT` e `INSERT`, sem `UPDATE`, `DELETE` nem `TRUNCATE`) e as funções estreitas `SECURITY DEFINER` com `SET search_path = ''` (`privado.contexto_pesquisa_saida_link` e `privado.e_vinculo_pesquisa_do_link`) exigem `app.link_finalidade = 'pesquisa_saida'` além do vínculo pertencer ao portador do link no espaço ativo.
- **`app_sistema` com mínimo privilégio:** `app_sistema` não recebe acesso direto a `links_acesso` nem a `respostas_saida`. A rotina usa duas funções estreitas `SECURITY DEFINER` com `SET search_path = ''` (`privado.saidas_elegiveis_pesquisa_sistema` e `privado.criar_link_pesquisa_saida_sistema`), limitadas a `app.espaco_id` e exclusivamente à finalidade `pesquisa_saida`.
- **Resposta única sob concorrência:** garantida por `UNIQUE (espaco_id, vinculo_id)` em `public.respostas_saida` com `ON CONFLICT DO NOTHING`. Em dois envios simultâneos, apenas um grava (`201`) e o segundo recebe `409` com `"Obrigado, sua resposta já foi registrada"`.
- **Respostas indistinguíveis para link inválido:** link inventado, vencido, revogado ou de outra finalidade devolvem o mesmo `404` (`LINK_INVALIDO`) sob o rate limit `LIMITE_LINK_PUBLICO` (30 req/min por IP).

## 3. Modelo de dados e migrations

- **`drizzle/0133_retencao_respostas_saida.sql`** (gerada pelo Drizzle Kit sobre a `0132` do GES.4): cria `public.respostas_saida` (`id`, `espaco_id`, `vinculo_id`, `pessoa_id`, `motivo`, `comentario`, `respondido_em`, `criado_em`, `atualizado_em`), `UNIQUE (espaco_id, id)`, `UNIQUE (espaco_id, vinculo_id)`, FKs compostas para `pessoas` (`ON DELETE RESTRICT`) e `vinculos` (`ON DELETE CASCADE`, seguro porque nenhum papel de aplicação tem `DELETE` em `vinculos`, mantendo compatibilidade com fixtures de teste de outros blocos), índice `(espaco_id, pessoa_id, respondido_em DESC, id DESC)`, `CHECK` de motivo (sem `troca_de_grupo`) e comentário (até 1.000 caracteres), e atualiza os `CHECK`s de `public.links_acesso` para aceitar `pesquisa_saida` com limite de 30 dias.
- **`drizzle/0134_rls_respostas_saida_ret3.sql`** (custom): habilita RLS, aplica grants mínimos, cria gatilhos (`validar_e_fixar_resposta_saida`, `impedir_troca_de_espaco`, `definir_atualizado_em`), cria as quatro funções `SECURITY DEFINER` estreitas e atualiza `privado.fixar_pedido_titular`, `privado.previa_titular` e `privado.apagar_dados_titular_bloco`.

### Como regenerar as migrations sobre uma `main` mais nova

Caso outra migration chegue antes na `main`:

1. Remover `drizzle/0133_retencao_respostas_saida.sql`, `drizzle/0134_rls_respostas_saida_ret3.sql`, os snapshots `drizzle/meta/0133_snapshot.json` e `drizzle/meta/0134_snapshot.json` e as duas entradas no `drizzle/meta/_journal.json`.
2. Atualizar a branch sobre a nova `main`.
3. Rodar `mise exec -- pnpm db:gerar --name=retencao_respostas_saida`.
4. Rodar `mise exec -- pnpm exec drizzle-kit generate --custom --name=rls_respostas_saida_ret3` e copiar o conteúdo da antiga `0134`, conferindo se alguma migration anterior na nova `main` atualizou `privado.fixar_pedido_titular`, `privado.previa_titular` ou `privado.apagar_dados_titular_bloco`.
5. Atualizar o número do snapshot em `tests/banco/esquema.test.ts` e reexecutar `pnpm db:gerar`, `pnpm checar:tabelas`, `pnpm test` e `pnpm test:isolamento`.

## 4. Decisões para o Gustavo

1. **Envio só pelo envio assistido (COM.2):** a rotina prepara a pesquisa em "Mensagens a enviar" e o dono envia pelo próprio WhatsApp; nada da API oficial (COM.4) foi implementado.
2. **Visibilidade restrita ao dono (e Rahz) na ficha e na RLS:** a equipe não vê respostas nem comentários da pesquisa de saída porque o texto livre pode citar um professor. A seção também fica oculta na ficha de alunos que ainda não tiveram matrícula encerrada.
3. **Dois irmãos saindo juntos geram uma pesquisa por matrícula:** cada criança tem link e resposta próprios (`vinculo_id`), permitindo motivos distintos por filho; para uma mesma criança saindo de duas turmas, apenas uma pesquisa é preparada 2 dias após o último encerramento.
4. **Pergunta neutra sem deduzir gênero pelo nome:** a página mostra `"Por que <PrimeiroNome> saiu?"` (ex.: `"Por que Ana saiu?"`), seguindo o precedente do RET.2 para não deduzir artigo masculino/feminino pelo nome cadastrado.
5. **Data de corte ao ligar o recurso:** definida em `2026-12-25` (`DATA_INICIO_PESQUISA_SAIDA`) para não disparar pesquisas para saídas antigas.
6. **Endereço público via variável não secreta `APP_URL` no `wrangler.toml` (e link completo em `mensagens.texto_final`):** definido como `http://localhost:8787` em desenvolvimento, `https://rahz-escola-teste.mtdmanagement.workers.dev` em teste e `https://rahz-escola.mtdmanagement.workers.dev` em produção (mesmo endereço de `scripts/publicar-producao.mjs`), e listado vazio em `.env.example`. O agendador passa `APP_URL` para a rotina, que grava a URL completa `https://.../l/<token>` em `public.mensagens.texto_final` para abrir corretamente pelo `https://wa.me/...`. Se `APP_URL` estiver ausente ou inválido, a rotina não cria link nem mensagem, registra aviso só com IDs e mantém a saída elegível para a rodada seguinte. Quando o domínio próprio (G3) entrar, basta trocar `APP_URL` em `[env.producao.vars]`.
7. **Dependências novas:** nenhuma.

## 5. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: 2 dias depois de encerrada a matrícula de Ana, pesquisa fica pronta para Carla (no fuso do espaço, idempotente, link 30 dias, `https://.../l/` no texto e no `wa.me` pelo agendador real) | `src/blocos/retencao/pesquisa-saida.test.ts` e `e2e/pesquisa-saida.spec.ts` |
| CA2: página mostra motivos do pacote (sem troca de turma) e comentário opcional; resposta aparece na ficha com os dois motivos | `src/blocos/retencao/pesquisa-saida.test.ts`, `src/web/pesquisa-saida-link.test.tsx`, `src/web/ficha-pesquisa-saida.test.tsx` e `e2e/pesquisa-saida.spec.ts` |
| CA3: troca de turma não cria pesquisa | `src/blocos/retencao/pesquisa-saida.test.ts` |
| CA4: segunda resposta pelo mesmo link é recusada com `"Obrigado, sua resposta já foi registrada"`, inclusive sob concorrência | `src/blocos/retencao/pesquisa-saida.test.ts`, `src/web/pesquisa-saida-link.test.tsx` e `e2e/pesquisa-saida.spec.ts` |
| Bordas e segurança (sem `APP_URL`, duas turmas no mesmo dia e com 3 dias de diferença, retorno e nova saída, data de corte, segundo vínculo ativo, irmãos, sem telefone, LGPD sem `presenca` e contagem de mensagens/links na prévia, caractere nulo 400, foco pós-reabilitação, ficha oculta sem saída, `app_publico` preso à finalidade `pesquisa_saida`) | `src/blocos/retencao/pesquisa-saida.test.ts`, `src/servidor/dados-titular.test.ts`, `src/web/pesquisa-saida-link.test.tsx`, `src/web/ficha-pesquisa-saida.test.tsx`, `tests/isolamento/isolamento.test.ts`, `tests/isolamento/papeis-publico.test.ts`, `tests/isolamento/papeis-sistema.test.ts` |

## 6. Fora do escopo

- Envio automático pela API oficial do WhatsApp (COM.4).
- Oferta para ficar e campanhas de reativação (VND.10, V3).
- Agregação nos resumos semanais (GES.6).

## 7. Verificação local

Todos os comandos rodaram no Mac com `mise exec --` na worktree `/Users/gustavomorsch/Projects/judo-wt/ret3` (base `497853ef1580feab50e389b519054c823501746c`):

- `mise exec -- pnpm typecheck`: aprovado.
- `mise exec -- pnpm lint`: aprovado (0 avisos).
- `mise exec -- pnpm checar:termos`: aprovado (0 avisos).
- `mise exec -- pnpm checar:tabelas`: aprovado (53 tabelas no schema `public`).
- `mise exec -- pnpm db:gerar`: aprovado (`No schema changes, nothing to migrate`).
- `mise exec -- pnpm test:isolamento`: aprovado (27/27 arquivos, 122/122 testes).
- `mise exec -- pnpm test`: aprovado (216/216 arquivos, 1.416/1.416 testes).
- `mise exec -- pnpm build`: aprovado sem variáveis de ambiente.
- `mise exec -- pnpm tamanho`: aprovado (208,82 KB gzip, teto de 250 KB).
- `mise exec -- pnpm test:e2e`: aprovado (107/107 testes em celular 375 x 812).
