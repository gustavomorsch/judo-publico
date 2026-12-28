# Decisão: Conectar o número oficial do WhatsApp (COM.3)

- **Data:** 2026-12-26
- **Card:** COM.3 (`t_02154f6d`), bloco `integracoes`
- **Status:** Implementado localmente, aguardando revisão independente local. **Critério 2: construído, conferência no celular pendente.**
- **Superfície sensível:** segredos, webhook, rota pública, chamada externa e migrations `0143` e `0144`
- **Relacionadas:** INT.1 (conexões cifradas), FUN.8 (tarefas), FUN.9 (webhooks), NUC.9 (suporte). Fora deste card: COM.4 (envio pelo sistema), ATD.1 (conversas), INT.4 (tela do dono) e Embedded Signup.

## 1. Objetivo

A Rahz cola o ID do número, o ID da conta e o token em `/rahz/espacos/:id/conexoes`. O sistema confere os dados com a Meta, guarda o token cifrado e mostra "WhatsApp ligado" com o número. A mesma tela manda o modelo `hello_world`. O endereço `/webhooks/whatsapp` recebe os avisos da Meta e acha o espaço pelo ID do número.

## 2. Decisões para o Gustavo

1. **O segredo do aplicativo fica no ambiente do Worker, e não na tela, como o card pedia.** Ele é um só por aplicativo da Meta e vale para todas as escolas. A assinatura precisa ser conferida antes de confiar em qualquer campo do aviso, inclusive no ID do número, que é o que diz de qual escola ele é. Vale enquanto houver um aplicativo só.
2. **O critério 2 não foi atendido.** O envio foi testado só com a Graph API simulada: sucesso, token inválido (190) e o bloqueio 130497. Falta a mensagem aparecer num celular real, e hoje a Meta bloqueia o envio do número de teste para celular brasileiro.
3. **Ser operador da Rahz não basta para ver ou mudar as conexões.** É preciso ter vínculo com a escola ou entrar em suporte, que dura 2 horas e aparece para o dono. Sem isso, a tela leva para "Entrar em suporte".
4. **Aviso de número desconhecido é guardado sem o conteúdo**: só o ID do número, a data e um resumo. Ele pode ser de uma pessoa que não tem relação com nenhuma escola nossa.
5. **O mesmo número não pode estar ligado a duas escolas.** A tela recusa.
6. **Falha no teste não desliga a conexão nem é repetida sozinha.** A tela mostra o motivo e o código da Meta.
7. **Não há botão "Desligar"**: o card não pede e fica para o INT.4. Trocar número ou token já é possível.
8. **As duas variáveis novas não estão na tabela da seção 2 do `AGENTS.md`**, que o executor não altera: `WHATSAPP_APP_SEGREDO` e `WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO`. Estão no `.env.example`, sem valor.
9. **Dependências novas:** nenhuma.
10. **O texto das conversas não é guardado.** De cada mensagem recebida ficam só o identificador da mensagem, o telefone e o identificador de quem mandou, a hora e o tipo (texto, imagem e assim por diante). Nem o nome do perfil fica. O ATD.1 vai trabalhar com isso: não há como mostrar depois uma conversa que não foi guardada.
11. **A exportação e a exclusão de dados do titular ainda não alcançam os avisos recebidos.** `privado.avisos_recebidos` guarda o telefone e o identificador de quem escreveu por até 30 dias. Prazo sugerido para resolver: antes de ligar o número real de uma escola em produção, ou no ATD.1, o que vier primeiro.

## 3. Os nove pontos do documento de gestão

| Ponto | Solução |
| --- | --- |
| 1. Espaço pelo ID do número | Colunas em claro em `conexoes` e índice único parcial entre as ativas. `privado.espacos_dos_numeros_whatsapp(text[])` devolve só o par número e espaço dos números perguntados, só para `app_sistema` |
| 2. Aviso de número desconhecido | Tabela `privado.avisos_ignorados`, sem corpo. Nenhum papel lê nem grava direto: a única entrada é `privado.registrar_avisos_ignorados`. `avisos_recebidos.espaco_id` continua obrigatório e a política não mudou |
| 3. Segredo do aplicativo | `WHATSAPP_APP_SEGREDO`, no Worker (decisão 1) |
| 4. Verificação por `GET` | `GET /webhooks/:origem` devolve o desafio em texto puro só com o token certo, comparado em tempo constante. Errado, 403. Sem token configurado, 503. Origem sem verificação, 404 |
| 5. Chave de repetição | SHA-256 de ID do número, tipo, identificador da mensagem e situação. "Entregue" e "lida" da mesma mensagem são avisos diferentes |
| 6. Avisos agrupados | Cada mensagem ou situação vira um aviso próprio, gravado em bloco por espaço. Item malformado é descartado com registro e não derruba os outros |
| 7. Dados pessoais | Antes de gravar, o aviso é reduzido a uma lista fechada: `id`, `from`, `from_user_id`, `timestamp` e `type` na mensagem; `id`, `status` e o código do erro na situação. Campo novo ou tipo desconhecido da Meta fica de fora por padrão. A assinatura é conferida antes, sobre o corpo bruto. O identificador da Meta (`wamid`) contém o telefone. Fora do corpo reduzido do aviso, apagado em 30 dias, só circula o resumo |
| 8. Tela | `/rahz/espacos/:id/conexoes`, com link em cada espaço da lista |
| 9. Versão de teste | Segredos no Worker de teste, uma vez só: o workflow preserva os que já existem. Lista na seção 7 |

## 4. Decisões técnicas

- **Ligar confere antes de gravar**, com `GET /{conta}/phone_numbers`: valida token, conta e número de uma vez e traz o número de exibição. É leitura síncrona, sem tarefa, porque nada muda fora do sistema.
- **O teste sai por tarefa**, com o UUID do pedido na chave de idempotência. O celular vai cifrado na tarefa e é apagado dela no fim. Teste parado por mais de 10 minutos é cancelado, para ninguém receber mensagem horas depois.
- **O bloqueio 130497 pode chegar depois do aceite**, como aviso `failed`. A tela acompanha por 5 minutos, e a situação só anda para a frente, porque os avisos chegam fora de ordem.
- **`app_sistema` só atualiza as quatro colunas do teste** em `conexoes`. Número, credencial e situação continuam fora do alcance dele.
- **No máximo 10 avisos do lote são processados na hora.** O resto fica para o agendador, pelo teto de 10 ms de CPU.
- **HMAC foi movido** de `webhooks.ts` para `src/servidor/hmac.ts`, sem mudança, para não criar ciclo de import com o bloco.
- **`from_user_id` identifica quem escreveu quando a Meta omite o telefone**, o que acontece com quem usa nome de usuário. O formato conferido (país em duas letras, ponto e até 128 letras ou algarismos) é o da [documentação da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/).

## 5. Limitações

- Aviso acima de 64 KB recebe 413, e a Meta o repete por até 7 dias. O limite geral é de 60 avisos por minuto por IP: escola com muito volume pode exigir um limite próprio.
- O registro de cada contato recebido é guardado, mas ainda não aparece em tela nenhuma (ATD.1). O corpo reduzido é apagado em 30 dias: o ATD.1 precisa levar antes o que quiser manter.
- Se o aviso de situação chegar antes de o envio terminar de gravar, essa situação se perde e a tela fica na anterior.
- Quando a Meta não responde, não há como saber se a mensagem saiu. A tela pede para conferir o celular antes de repetir.
- O envio de teste segura uma transação do banco enquanto espera a Meta, por até 10 segundos.

**Riscos para os próximos cards:**

- **O COM.4 não pode copiar o desenho de envio do teste.** Aqui o envio acontece dentro da transação da tarefa. Se o banco cair logo depois do envio, a tarefa volta a pendente e a mensagem sai de novo. Para um teste manual é aceitável, para mensagem a responsáveis não: o COM.4 precisa registrar a tentativa antes de chamar a Meta.
- **Avisos e tarefas ainda não têm limpeza.** O corpo do aviso é apagado em 30 dias, mas as linhas de `avisos_recebidos`, `avisos_ignorados` e `tarefas` ficam para sempre, e cada mensagem gera várias.
- **O limite de 60 avisos por minuto por IP pode atrasar avisos num envio em massa.** Cada mensagem enviada volta em até três avisos (enviada, entregue, lida), todos dos servidores da Meta. O que passar do limite é recusado e depende da repetição dela.

## 6. Como renumerar as migrations se a `main` andar

Já foi feito uma vez: elas nasceram `0141` e `0142` e passaram a `0143` e `0144` para entrar depois do EVT.1, com o mesmo SQL. O REP.4 vem em seguida. Se outra migration entrar antes desta, repetir. Com `SHA` igual ao commit desta branch:

1. Trazer a `main` nova e, no conflito, ficar com o `drizzle/meta/_journal.json` e os snapshots dela. Apagar os dois `.sql` e os dois snapshots deste card.
2. `pnpm db:gerar --name whatsapp_conexoes` recria a primeira a partir dos `esquema.ts`.
3. `pnpm exec drizzle-kit generate --custom --name rls_whatsapp_com3` e copiar o conteúdo de `git show SHA:drizzle/0144_rls_whatsapp_com3.sql`.
4. Atualizar o número do snapshot em `tests/banco/esquema.test.ts`.

## 7. O que o Gustavo precisa configurar

**No Worker de teste (`rahz-escola-teste`), como segredos:**

- `CONEXOES_CHAVE_CIFRA`: 32 bytes aleatórios em base64. Não foi conferido se já existe. Se existir, não trocar: as credenciais gravadas deixariam de abrir. Se for trocada, o teste mostra o aviso e basta colar o token de novo.
- `WHATSAPP_APP_SEGREDO`: a chave secreta do aplicativo da Meta.
- `WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO`: um texto aleatório longo, inventado por ele e repetido na Meta.

Depois de gravar os segredos, a prévia do PR precisa ser gerada de novo.

**Na Meta:**

- Webhook do WhatsApp: endereço `https://pr-<n>-rahz-escola-teste.mtdmanagement.workers.dev/webhooks/whatsapp` (muda a cada PR) e o mesmo token de verificação.
- Assinar o campo `messages`.
- Token de usuário do sistema com `whatsapp_business_messaging` e `whatsapp_business_management`, com acesso à conta.
- ID do número e ID da conta, para colar na tela.
- Celular do teste na lista de destinatários do número de teste.
- Para número real, conferir se o aplicativo está inscrito na conta (`subscribed_apps`).

Produção não faz parte deste card. O Cloudflare Access (F-16), quando for ligado, precisa liberar `/webhooks/*`.

### Atualização de 28/12/2026: linha brasileira própria

O teste deixa de depender do número da Meta: a Rahz registrou uma linha brasileira dedicada na API. Os IDs e a situação do cadastro ficam no documento de gestão, fora deste repositório.

- **Envio:** a Meta aceitou um texto livre dessa linha para um celular brasileiro, fora do sistema. A entrega não foi confirmada, então o critério 2 continua pendente.
- **Aplicativo não publicado:** o painel da Meta avisa que só chegam avisos de teste enviados por ele mesmo. Mensagens e situações de entrega reais exigem publicar o aplicativo.
- **Botão "Enviar mensagem de teste":** usa o modelo `hello_world`. Não foi conferido se ele existe na conta de um número próprio. Se não existir, o botão falha mesmo com a conexão certa.
- **Segredos no Worker de teste:** gravar com `wrangler versions secret put <NOME> --env teste`, que cria uma versão sem publicá-la. Fazer isso antes de abrir o PR, ou gerar a prévia de novo depois.

## 8. Matriz de aceite

| Critério | Situação | Prova |
| --- | --- | --- |
| CA1: colar os dados e ver "WhatsApp ligado" com o número | Atendido, com a Meta simulada | `src/blocos/integracoes/whatsapp/whatsapp.test.ts`, `src/web/rahz-conexoes.test.tsx`, `e2e/suporte.spec.ts` |
| CA2: `hello_world` aparece no celular | **Construído, conferência no celular pendente** | Só simulação: `whatsapp.test.ts` (sucesso, 190, 130497 na resposta e por aviso) |
| CA3: desafio só com o token certo, 403 no errado | Atendido | `whatsapp.test.ts` |
| CA4: assinatura errada recebe 401 e não grava | Atendido | `whatsapp.test.ts` |
| CA5: número sem espaço fica como ignorado, sem 500 | Atendido | `whatsapp.test.ts` |
| Nenhum conteúdo de conversa no banco | Atendido | `whatsapp.test.ts`: texto, legenda, mídia, localização, contato, reação, botão, nome de perfil e tipo desconhecido |
| Chave de cifra trocada aparece como erro | Atendido | `whatsapp.test.ts`, `src/web/rahz-conexoes.test.tsx` |
| Isolamento, grants e número único | Atendido | `tests/isolamento/papeis-sistema.test.ts` |

## 9. Verificação local

Base: `406b55fab973562979d3d45dfc59b684e69103fe`. Comandos no Mac, via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (58 tabelas) |
| `pnpm db:gerar` | Sem mudança pendente |
| `pnpm test --maxWorkers=4` | Aprovado (230 arquivos, 1.554 testes) |
| `pnpm test:isolamento --maxWorkers=4` | Aprovado (28 arquivos, 125 testes) |
| `pnpm build` | Aprovado |
| `pnpm tamanho` | Aprovado (211,59 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (112 testes) |
| Semgrep 1.185.0, `p/default` | Nenhum achado, no repositório e nos arquivos deste card |

Uma primeira rodada do isolamento, junto com o e2e, teve um tempo esgotado ao preparar o banco (`papeis.test.ts`). A rodada da tabela foi feita sozinha.

Nenhum teste usou rede, token, segredo, número ou ID reais.

### Correção depois da revisão independente

A revisão do commit `e6cd29e` apontou que o webhook gravava o texto das conversas por até 30 dias, contra a regra de dados mínimos da V2, e que a chave de cifra trocada fazia o teste falhar sem aviso na tela. Os dois pontos foram corrigidos num commit novo, com testes que falham sem a correção.

Nesta correção rodaram: `typecheck`, `lint`, `checar:termos`, `checar:tabelas`, `db:gerar` (sem mudança pendente), `build`, `tamanho` (211,60 KB) e os testes dirigidos de `src/blocos/integracoes`, `webhooks.test.ts` e `rahz-conexoes.test.tsx` (39 testes), todos aprovados. A tabela acima é do primeiro commit.

### Depois da integração com o AUT.5 e o EVT.1

Base: `main` em `1042c99` mais o EVT.1 em `425aa9a`. Código final, com `from_user_id` e as migrations `0143` e `0144`:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (60 tabelas) |
| `pnpm db:gerar` | Sem mudança pendente |
| `pnpm test` | Aprovado na segunda rodada (234 arquivos, 1.601 testes) |
| `pnpm test:isolamento` | Aprovado (29 arquivos, 126 testes) |
| `pnpm build` e `pnpm tamanho` | Aprovados (212,21 KB gzip, teto de 250 KB) |
| `pnpm test:e2e` | Aprovado (113 testes) |

Na primeira rodada de `pnpm test`, o preparo do banco de `src/blocos/pessoas/segmentos.test.ts` passou de 10 segundos e os 26 testes dele não rodaram. O arquivo não faz parte deste card: sozinho, passou em 2,6 segundos, e a suíte inteira repetida passou sem falhas.
