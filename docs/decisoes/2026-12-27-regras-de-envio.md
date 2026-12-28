# COM.6: regras de envio

Card Hermes `t_8bb488e4`. Base `609edfc169a52617263560cd8af24eb33b817ff3`, branch `codex/com6-regras-de-envio`, worktree `/Users/gustavomorsch/Projects/judo-wt/com6`.

Implementado localmente. A revisão independente do commit `328b0339fa59922d1e1c0074286e1835ff284e9e` pediu correções, aplicadas nesta rodada e sujeitas a novo parecer. Sem push, PR, merge ou chamada à Meta real. Nenhum fluxo de produção passou a enviar pela API.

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
7. Baixa manual, cancelamento ou acordo, executados como dono ou Rahz, que já descartavam os lembretes assistidos agora também encerram mensagens da API ainda `na_fila` da mesma origem. A baixa automática por `app_sistema` continua pendente, conforme o pré-requisito do COM.5 abaixo. Ficam com `ORIGEM_RESOLVIDA`, sem tentativa, sem gasto da cota e com evento de descarte. A tarefa restante encontra a mensagem resolvida e não envia. Tentativa já iniciada não pode ser retirada.
8. `documentos` já importa os modelos de `comunicacao`. Para preservar a direção dos imports, o ponto compartilhado do aceite é a função SQL estreita `privado.tem_aceite_mensagens`, usada também por `documentos.temAceite`. `SECURITY DEFINER`, `search_path` vazio, espaço ativo e papel conferidos; `app_sistema` continua sem SELECT em `aceites`. Comunicação não lê tabelas de documentos e não importa integrações.
9. As migrations `0157` e `0158` têm numeração definitiva para este card. A revisão altera somente o SQL da `0158`, por autorização explícita de Gustavo, sem mudar o `when` do journal. Nenhum outro card foi integrado. Não há tabela nova nem alteração nas funções LGPD da 0156; a exportação acrescenta campos de comunicação na consulta do próprio bloco.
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

## Verificação local da versão inicial, 328b033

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


## Revisão independente de 328b033

Os dois obrigatórios foram reproduzidos antes da correção. Em 27/12/2026, `pnpm exec vitest run src/lib/whatsapp.test.ts tests/isolamento/regras-envio.test.ts --maxWorkers=2`, sob a trava comum e com `mise exec --`, terminou com código 1: seis falhas esperadas e dois controles aprovados. Quatro falhas mostraram os dois tipos de evento para a equipe, no banco e na linha do tempo; as outras duas mostraram a atribuição indevida de falha à Meta. Os controles confirmaram leitura pelo dono e por Rahz antes da correção.

A `0158` agora restringe a leitura de `comunicacao.limite_excedido_urgente` e `comunicacao.regras_alteradas` a dono e Rahz, no padrão da `0115`. Os testes mantêm controles positivos e conferem equipe, outro espaço e membro de dois espaços com B ativo. Os códigos `LIMITE_SEMANAL` e `ORIGEM_RESOLVIDA` têm frases próprias, sem atribuir recusa à Meta. A conferência dos códigos deste card não encontrou outro código de falha de mensagem sem frase; os demais códigos novos são respostas HTTP, não `falha_codigo` de uma mensagem.

Os itens 3 a 7 da revisão também foram tratados:

- As três entradas, pedido da API, tentativa da API e clique assistido, têm teste da chamada à trava antes da contagem. A instrumentação observa `execute` e mantém as consultas reais no PGlite. Há controle positivo do aceite vigente para dono e sistema, e negação explícita para equipe.
- O navegador testa o clique às 22h com API e banco reais locais: a mensagem permanece preparada, o aviso informa 8h, a aba intermediária fecha e nenhuma URL do WhatsApp é aberta.
- Falha anterior à chamada externa limpa `agendada_para` e `motivo_regra`, preservando o código que explica a falha.
- Texto livre é validado no pedido contra o horário previsto de envio. Se a janela terminar antes ou exatamente no fim do silêncio, o pedido é recusado sem criar mensagem ou tarefa. A janela ainda é conferida novamente na tentativa.
- A exportação do titular inclui `motivoRegra`, `agendadaPara` e `urgenteAprovada`, com teste no fluxo real de exportação.
- O comentário da localização voltou para cima de `uf`.

As mutações também foram executadas, com restauração dos arquivos ao terminar: remover a trava produziu três falhas nos testes de ordem (código 1); permitir equipe na função de aceite produziu uma falha na negação do aceite vigente (código 1). Esses são controles negativos focados, não omissões da suíte completa. Depois da correção normal, os 77 testes dirigidos passaram com código 0.

A preparação também passou com código 0 em typecheck, lint, vocabulário, geração de schema, build, tamanho e três testes de navegador do envio assistido. `db:gerar` informou que não há mudança de schema e não criou arquivo. A comparação do journal com `328b033` confirmou conteúdo idêntico.

A bateria completa desta rodada é executada no novo commit, sem amend. Comandos, totais, códigos de saída e SHA final ficam no repasse. A numeração das migrations e o journal permanecem iguais aos do commit revisado.

### Pré-requisito do COM.5: baixa automática

A baixa automática sob `app_sistema` ainda não cancela a mensagem da API que continua na fila. `privado.cancelar_api_na_fila` recusa esse papel com `42501`; a cobrança pode estar paga enquanto o envio pendente ainda sai. **Esse fluxo precisa ser resolvido e testado antes de ligar qualquer envio real pela API.** Esta rodada mantém a restrição, sem conceder nova permissão ao sistema ou integrar trabalho de outro card.

### Contrato de leitura do aceite pela equipe

`privado.tem_aceite_mensagens` sempre devolve falso para equipe, mesmo com aceite vigente. Antes do COM.6, `documentos.temAceite` devolvia o valor real para esse papel. Ao reutilizar a função estreita, esse comportamento mudou. Nenhum consumidor atual usa a consulta como equipe. A negação está testada e precisa ser considerada antes de expor essa consulta à equipe em um fluxo futuro.

### Limites do envio assistido

Links diretos do WhatsApp, incluindo o envio do termo pela ficha e os botões de contato, não passam pelo silêncio nem contam no limite. A proteção implementada aqui abrange a fila de mensagens.

Se a rede cair no clique, depois de o servidor gravar a marcação e antes de o navegador receber a resposta, a mensagem pode permanecer marcada como enviada sem que o WhatsApp tenha aberto.

A aba intermediária em branco foi testada no Chromium, com destino simulado, inclusive para o bloqueio no silêncio. **Não foi testada no aplicativo instalado no iPhone.** Também não houve envio pela Meta real, teste na Neon ou medição de CPU de produção.
