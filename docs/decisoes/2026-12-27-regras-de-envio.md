# COM.6: regras de envio

Card Hermes `t_8bb488e4`. Base `609edfc169a52617263560cd8af24eb33b817ff3`, branch `codex/com6-regras-de-envio`, worktree `/Users/gustavomorsch/Projects/judo-wt/com6`.

Implementado localmente, aguardando revisão independente. Sem push, PR, merge ou chamada à Meta real. Nenhum fluxo de produção passou a enviar pela API.

## Comportamento

`comunicacao.podeEnviar(tx, contexto, pessoaId, tipo, opcoes)` é a decisão comum ao pedido da API, à execução da tarefa e ao clique do envio assistido. Usa a transação do chamador, o espaço do contexto e o relógio informado. Os retornos são `pode`, `agendar` (com instante UTC), `so_assistido` e `bloqueado`, com motivo.

Sem aceite da versão vigente do termo de mensagens, a API prepara uma mensagem assistida com a mesma chave de idempotência. Não cria tarefa externa. Se o aceite deixou de valer enquanto a mensagem esperava, o executor faz essa conversão antes da tentativa. O motivo aparece em Mensagens a enviar. O dono continua podendo escrever pelo modo assistido, sujeito ao silêncio e ao limite.

O silêncio padrão começa às 21h e termina às 8h, no fuso do espaço. O começo está incluído, o fim está excluído. Também aceita períodos diurnos. A API cria tarefa com `proxima_tentativa_em` no fim do silêncio. Se o silêncio começou ou mudou durante a espera, encerra a tarefa atual e cria outra, com chave própria e a mesma mensagem. A mensagem continua sem tentativa. O assistido fica na fila e informa data e hora disponíveis; exige novo clique do dono.

Configurações > Mensagens ganhou o formulário de horários e limite, com carregamento, erro, vazio e sucesso. Valores persistem em `espacos`, com CHECK no banco. O limite aceita de 1 a 100 mensagens por semana. GET e PUT exigem dono; o PUT e a função SQL recusam também Rahz. Equipe recebe 403 nas duas rotas. Cada alteração gera evento sem texto pessoal.

A aba em branco do assistido nasce no gesto do clique. Ela só navega para WhatsApp depois da autorização e da marcação no servidor. Se houver bloqueio, fecha e mostra o motivo. Se o navegador bloquear a aba, a mensagem não é marcada. A caixa de urgência aprova apenas a mensagem selecionada e está disponível ao dono.

## Decisões para o Gustavo

1. Semana é de segunda-feira, 00h, até a segunda seguinte, 00h, no fuso do espaço. A contagem soma todas as origens e ambos os canais, por pessoa e espaço. Não há limite por tipo.
2. Contam mensagens com `enviada_em`, mesmo se depois falharam, e as situações `enviando` e `sem_confirmacao`, pela data da tentativa. A incerteza reserva uma vaga porque a mensagem pode ter saído. Preparadas, na fila, agendadas, descartadas e falhas sem saída confirmada não gastam a cota. Uma recusa antes da confirmação de envio libera a vaga. A marcação assistida é a confirmação manual já usada pelo COM.2; desfazer essa marcação também desfaz a contagem.
3. A fila não reserva vagas semanais antecipadamente. Várias mensagens podem esperar; o limite é conferido novamente antes de cada tentativa. A primeira que reserva a última vaga passa, as seguintes ficam com falha visível de limite, sem reenvio automático. AUT.6 poderá tratar novo pedido.
4. Uma trava transacional do PostgreSQL por espaço e pessoa serializa conferir e reservar. O commit grava `enviando` antes da chamada à Meta, preservando o protocolo do COM.4. O sistema mantém uma mensagem sem confirmação em vez de arriscar duplicação. A trava não fica aberta durante a chamada externa.
5. Urgência exige aprovação explícita e contexto de dono. O assistido tem caixa própria. O contrato interno da API recebe `urgente` e `aprovadoPeloDono`; a aprovação validada fica na mensagem. A exceção gera `comunicacao.limite_excedido_urgente`, com ID e canal. Nunca ultrapassa o silêncio. As rotas de demonstração não aceitam aprovação forjada no corpo.
6. Mais de dez destinatários exige aprovação do dono no contrato `quantidadeDestinatarios` de `podeEnviar` e do pedido da API. A tela e a formação do lote continuam no COM.8; os futuros chamadores devem informar a quantidade total, sem dividir o lote para contornar a regra.
7. Pagamento, cancelamento ou acordo que já descartavam os lembretes assistidos agora também encerram mensagens da API ainda `na_fila` da mesma origem. Ficam com `ORIGEM_RESOLVIDA`, sem tentativa, sem gasto da cota e com evento de descarte. A tarefa restante encontra a mensagem resolvida e não envia. Tentativa já iniciada não pode ser retirada.
8. `documentos` já importa os modelos de `comunicacao`. Para preservar a direção dos imports, o ponto compartilhado do aceite é a função SQL estreita `privado.tem_aceite_mensagens`, usada também por `documentos.temAceite`. `SECURITY DEFINER`, `search_path` vazio, espaço ativo e papel conferidos; `app_sistema` continua sem SELECT em `aceites`. Comunicação não lê tabelas de documentos e não importa integrações.
9. Migrations provisórias `0157` e `0158`, geradas pelo Drizzle. Sem tabela nova e sem alteração nas funções LGPD da 0156. A versão anterior do app continua compatível com os defaults. A numeração final fica com o revisor; se mudar a base, regenerar snapshots e journal, nunca apenas renomear arquivos.
10. Sem dependência ou variável de ambiente nova. O texto antigo de erro que incluía nome da pessoa sem telefone foi substituído por mensagem genérica, conforme o cuidado de privacidade do card.

## Limitações

Não houve envio real pela Meta nem conferência em celular físico. Os testes usam PGlite e o provedor simulado; PGlite serializa transações na mesma conexão, por isso a proteção entre conexões de PostgreSQL também precisa da leitura da trava e da reserva na revisão independente. Não foi necessário acessar Neon ou produção.

O agendador continua sequencial e limitado pela espera do provedor, conforme COM.4. Este card separa o instante do cron do relógio vivo da saída, atualizado depois da trava da pessoa, e verifica as regras antes da reserva; não implementa envio em massa ou paralelismo do provedor. Mudanças depois da reserva e antes da saída externa não conseguem cancelar uma tentativa que já começou.

COM.5, COM.7, COM.8 e AUT.6 continuam fora do escopo. O reconhecimento da chave de uma mensagem convertida ao assistido usa os modelos de API atualmente permitidos (`hello_world` e `texto_livre`); COM.5 precisa preservar essa distinção quando ampliar o catálogo.

## Como testar

1. Rodar `src/blocos/comunicacao/regras-envio.test.ts`: aceite ausente e alterado, 22h, virada do dia, Tóquio, silêncio diurno, limite somado, urgência, disputa da última vaga, falhas, cobrança resolvida e aprovação acima de dez pessoas.
2. Rodar `tests/isolamento/regras-envio.test.ts`: quatro usuários, espaço ativo, proibição de gravação pela equipe/Rahz/sistema e consulta estreita do aceite. A suíte genérica mantém o vazamento proposital.
3. Entrar como dono, abrir Configurações > Mensagens, mudar início para 20h, salvar e recarregar. O e2e em 375 px confere persistência e ausência de rolagem horizontal.
4. Na versão de teste, para pessoa sem aceite, usar a rota de demonstração do COM.4 e conferir a mensagem assistida com motivo. Para pessoa com aceite vigente, pedido às 22h deve ter `agendadaPara` às 8h locais. Não há entrada de API em produção.
5. No assistido, após três mensagens confirmadas na semana para a pessoa, tentar a quarta. Deve mostrar o limite. Marcar a aprovação de aviso urgente e repetir; deve permitir e registrar o evento, desde que fora do silêncio.

## Verificação local

Checks no Mac, sempre com `mise exec --`. A suíte completa foi dividida em três partes, sem pular arquivos ou testes, com `--maxWorkers=3`. O Playwright usa dois workers.

| Comando | Resultado final | Saída |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 657 pacotes, lockfile preservado | 0 |
| `pnpm typecheck` | Aprovado | 0 |
| `pnpm lint` | Aprovado | 0 |
| `pnpm checar:termos` | Aprovado | 0 |
| `pnpm test --shard=1/3 --maxWorkers=3` | 600 testes, 84 arquivos | 0 |
| `pnpm test --shard=2/3 --maxWorkers=3` | 648 testes, 84 arquivos | 0 |
| `pnpm test --shard=3/3 --maxWorkers=3` | 587 testes, 84 arquivos | 0 |
| Testes dirigidos finais | 76 testes, 9 arquivos, comunicação, agendador, Worker e telas alteradas | 0 |
| `pnpm checar:tabelas` | 63 tabelas públicas | 0 |
| `pnpm test:isolamento --maxWorkers=3` | 137 testes, 31 arquivos, incluindo o vazamento proposital | 0 |
| `pnpm build` | Telas, PWA e Worker | 0 |
| `pnpm tamanho` | 213,37 KB gzip, teto de 250 KB | 0 |
| `pnpm test:e2e --workers=2` | 119 testes, Chromium em 375 x 812, incluindo configuração persistida e URL final do WhatsApp | 0 |
| Semgrep 1.185.0, `p/default`, métricas desligadas, dois jobs | 506 regras, 1.163 arquivos, zero achados | 0 |
| Varredura de segurança da skill | 42 arquivos no diff, zero candidatos; funções SQL, permissões e consultas conferidas | 0 |

Total da suíte completa: **1.835 testes em 252 arquivos**. A rodada dirigida posterior também verifica a configuração alterada enquanto a mensagem espera, a aprovação urgente, o relógio vivo e a mensagem sem aceite criada pela rota de demonstração.

As rodadas preliminares detectaram a comparação de parâmetros de horário como texto no PostgreSQL, corrigida com casts explícitos, além de fixtures que enviavam às 6h e esperavam link externo antes da autorização. Os testes mantêm as asserções de envio, URL final, descarte, histórico e idempotência. O primeiro Playwright completo teve 118 aprovados e um seletor ambíguo de “Salvar”, corrigido com correspondência exata; a tabela registra a repetição final.

O Gitleaks é executado **depois do commit**, sem pipe, sobre `origin/main..HEAD`. Seu resultado e o SHA completo ficam no repasse, para não alterar o commit depois da varredura. As levas pesadas usam a trava comum com PID vivo, carga abaixo de 10 e porta 8787 livre. Entre partes da suíte completa a trava é liberada por aproximadamente um minuto. Nenhum timeout foi aumentado.
