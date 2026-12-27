# Decisão: Enviar pela API oficial do WhatsApp (COM.4)

- **Data:** 2026-12-26
- **Card:** COM.4 (`t_d45cb140`), bloco `comunicacao`
- **Status:** Implementado localmente, aguardando revisão independente local. **Conferência no celular pendente.**
- **Superfície sensível:** chamada externa, webhook, RLS, LGPD, agendador e migrations `0148` e `0149`
- **Relacionadas:** COM.2 (mensagens), COM.3 (conexão), FUN.8 (tarefas), FUN.9 (webhooks). Fora deste card: COM.5 (modelos), COM.6 (automações pela API), COM.7, ATD.1 (conversas), imagem e documento.

## 1. Objetivo

O sistema manda uma mensagem pelo número oficial da escola e acompanha a situação dela pelos avisos da Meta. Texto livre só sai até 24 horas depois da última mensagem da pessoa; fora disso, só modelo aprovado.

**Nenhum fluxo de produção envia pela API.** A única entrada é a rota de demonstração, que responde 404 fora de `desenvolvimento` e `teste`. O envio assistido continua como estava.

## 2. Decisões para o Gustavo

1. **Na dúvida, o sistema não reenvia.** Se a Meta não responde a tempo, dá erro interno ou o servidor cai no meio, a mensagem fica como "Sem confirmação" e a lista pede para conferir com a pessoa. Preferi uma mensagem perdida e visível a uma mensagem repetida para um responsável. Se um aviso da Meta chegar depois, a situação se corrige sozinha.
2. **Recusa da Meta também não é repetida sozinha**, nem as passageiras, como limite de ritmo (130429). Enviar de novo é um pedido novo, com outra chave. O COM.6 pode rever isso.
3. **Só o modelo `hello_world` está liberado.** Ele já vem aprovado em toda conta da Meta. O COM.5 troca essa lista fixa pelos modelos de cada escola. Por isso o campo `variaveis`, que o card cita, ainda não é aceito: o `hello_world` não tem variáveis.
4. **As mensagens da API aparecem na aba "Enviadas"**, com a situação e, quando falham, o motivo e o código. Entram ali também as que falharam ou ficaram sem confirmação, e contam no número da aba.
5. **A demonstração não tem botão.** O card pede só a rota. A seção 7 traz o comando pronto.
6. **Da mensagem recebida, este card guarda só o telefone e até quando a janela vale.** Vale também para quem não está no cadastro. A janela vencida é apagada quando chega a próxima mensagem naquele espaço.
7. **Dependências e variáveis de ambiente novas:** nenhuma.

## 3. Como o envio em dobro é evitado

| Etapa | O que acontece | Se cair aqui |
| --- | --- | --- |
| 1. Pedido | Mensagem (`na_fila`) e tarefa entram na mesma transação. A chave é única por espaço | Nada foi gravado: pode pedir de novo |
| 2. Tentativa | A tarefa muda a mensagem para `enviando`, grava `tentativa_em` e faz o commit | A mensagem volta a `na_fila` ou já está `enviando`, e nada saiu |
| 3. Pedido à Meta | Fora de qualquer transação, com limite de 10 segundos | Fica `enviando`. Depois de 15 minutos o agendador devolve a tarefa, que vê a tentativa e marca `sem_confirmacao`, sem chamar a Meta |
| 4. Resultado | Outra transação grava `enviada`, `falhou` ou `sem_confirmacao` e conclui a tarefa | Igual à etapa 3 |

Para isso o agendador ganhou um recurso: o executor de uma tarefa pode devolver uma ação para rodar depois do commit (`AcaoAposCommit`). Os executores que não devolvem nada seguem o caminho de antes.

Contam como incerteza: sem resposta, HTTP 408, todo HTTP 5xx (com qualquer código no corpo), resposta sem identificador e os códigos 1, 2, 131000 e 131016. Os outros códigos são recusa.

Ao gravar a tentativa, o executor zera o contador de falhas da própria tarefa, na mesma transação. Sem isso, uma queda na quarta tentativa faria a tarefa desistir direto no banco, e a mensagem ficaria presa em `enviando`. O caminho comum do agendador não mudou. Com este card, duas áreas alteram `tarefas` direto: `integracoes`, no envio de teste do COM.3, e `comunicacao`, aqui. Uma função do núcleo para isso pode vir em outro card.

## 4. Decisões técnicas

- **O número vai para a Meta com o `+`**, também na mensagem de teste do COM.3. Sem ele, a Meta põe na frente o código do país de quem envia, e a mensagem pode ir para outra pessoa ([documentação](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)).
- **A rota de demonstração aceita 10 pedidos por hora por usuário**, no mesmo contador do login (`auth.limites_login`). Acima disso, responde 429.
- **Situações do canal `api`:** `na_fila`, `enviando`, `enviada`, `entregue`, `lida`, `falhou` e `sem_confirmacao`. Um CHECK impede misturar com as do envio assistido. O aceite da Meta já vale como `enviada`.
- **Avisos só andam para a frente.** Repetidos e fora de ordem não mudam nada, e `falhou` não apaga `entregue` nem `lida`.
- **O envio leva o ID interno da mensagem em `biz_opaque_callback_data`**, que a Meta devolve no aviso de situação ([documentação](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status)). É o que liga o aviso à mensagem quando ele chega antes da resposta ou quando a resposta se perdeu. O ID só vale dentro do espaço dono do número e enquanto o identificador da Meta não foi gravado.
- **O identificador da Meta (`wamid`) contém o telefone**, então a mensagem guarda só o resumo SHA-256.
- **A janela conta da hora em que a pessoa escreveu**, não da chegada do aviso, porque a Meta repete avisos por até 7 dias. Ela é conferida no pedido e de novo na hora de enviar.
- **Nono dígito:** os dois lados da comparação passam por `telefoneWhatsappCanonico`. A mesma regra existe em `privado.telefone_whatsapp`, para a LGPD, e um teste confere que as duas concordam.
- **Texto livre usa `texto_livre` em `modelo_chave`.** A coluna continua obrigatória, e o tipo usado por AUT.4 e REP.4 não muda.
- **RLS:** `app_usuario` só grava mensagem do envio assistido, então nem o dono forja uma mensagem da API ou muda a situação dela. `app_sistema` altera cinco colunas de andamento, e só nas mensagens da API. `janelas_whatsapp` é gravada só por `app_sistema` e lida por dono e Rahz.
- **`comunicacao` e `integracoes` não se importam**, porque isso fecharia um ciclo por `dinheiro`. Quem liga os dois é `src/servidor`: entrega a `comunicacao` a função que abre o envio e liga os avisos aos ouvintes dela. O token não sai de `integracoes`. O contrato comum está em `src/lib/whatsapp.ts`.
- **LGPD:** as três funções partem da versão mais recente de cada uma (`fixar_pedido_titular` da `0142`, `previa_titular` e `apagar_dados_titular_bloco` da `0147`, do DIN.18), com `janelas_whatsapp` na prévia, no resumo e na exclusão. A exportação traz a janela e o código da falha.

## 5. Critérios de aceite

| Critério | Situação | Prova em `src/blocos/comunicacao/envio-api.test.ts` |
| --- | --- | --- |
| 1. Modelo fica "enviada", depois "entregue" e "lida" | Atendido com a Meta simulada. **Falta ver num celular** | Três testes "CA1" |
| 2. A mesma chave não sai 2 vezes, mesmo se a tarefa rodar de novo | Atendido com a Meta simulada | Testes "CA2": chave repetida, tarefa repetida, queda depois do envio, tempo esgotado e erro interno |
| 3. Fora da janela, recusa texto livre com a frase do card | Atendido | Testes "CA3", da janela e do nono dígito |
| 4. Recusa fica "falhou", com código e explicação | Atendido com a Meta simulada | "CA4"; a tela em `src/web/mensagens-enviar.test.tsx` |
| 5. Aviso de outro espaço não muda nada neste | Atendido | "CA5" |

## 6. Limitações

- **Nada foi conferido contra a Meta real.** Hoje ela bloqueia o envio do número de teste para celular brasileiro (130497). O retorno de `biz_opaque_callback_data` vem da documentação e também precisa ser visto num aviso de verdade.
- Quem usa nome de usuário no WhatsApp e não mostra o telefone não abre janela.
- Celular novo que o WhatsApp informe sem o nono dígito e com número começando em 2 a 5 parece telefone fixo. A janela dele não casa e o texto livre é recusado, nunca enviado por engano.
- **Antes de ligar um número real, `janelas_whatsapp` precisa de limpeza por prazo**, junto com a dos avisos, já apontada no COM.3. Hoje, se nenhuma outra mensagem chegar ao espaço, a janela vencida continua gravada, com o telefone.
- **A rodada do agendador é sequencial.** Com a Meta parada, 50 mensagens esperando 10 segundos cada seguram as outras tarefas por até 8 min 20 s. COM.6 e COM.7 precisam rever o ritmo antes de enviar em volume.
- `privado.avisos_recebidos` continua fora da exportação e da exclusão do titular (decisão 11 do COM.3).
- Baixar uma cobrança descarta o lembrete assistido ainda não enviado, mas não uma mensagem da API na fila. Hoje nenhum fluxo gera essa situação: o COM.6 precisa tratar.
- Depois de uma queda no meio do envio, a mensagem só continuaria em "Enviando" se a gravação de "Sem confirmação" falhasse três vezes seguidas.
- Se a própria tarefa desistir por erro do banco antes da tentativa, a mensagem fica como "Na fila". Aparece no resumo diário de falhas.

## 7. Como testar na versão de teste

Com o número ligado em `/rahz/espacos/:id/conexoes`, entre como dono e rode no console do navegador, trocando o ID da pessoa:

```js
await (await fetch('/api/demo/mensagens/enviar-api', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ pessoaId: 'ID-DA-PESSOA', modelo: 'hello_world', chave: crypto.randomUUID() }),
})).json()
```

1. A resposta traz a situação `enviada`. Abra a mensagem no celular e confira "Lida" em Mensagens, aba "Enviadas".
2. Repita com `texto: 'Oi'` no lugar de `modelo`, para alguém que não escreveu nas últimas 24 horas: a resposta é "Fora da janela: use um modelo aprovado".
3. Escreva do celular para o número e repita o passo 2: o texto chega.

A mensagem sai de verdade para o telefone do cadastro.

## 8. Como renumerar as migrations se a `main` andar

Já foi feito uma vez: elas nasceram `0145` e `0146` e passaram a `0148` e `0149`, para entrar depois do REP.4 (`0145`) e do DIN.18 (`0146` e `0147`). O AUT.4 vem depois deste card. Se outra migration entrar antes, repetir.

**Risco de perda silenciosa na LGPD.** A `0149` substitui inteiras três funções: `fixar_pedido_titular`, `previa_titular` e `apagar_dados_titular_bloco`. Se outro card mexer nelas antes, copiar daqui apaga o que ele incluiu, sem erro nenhum na migration. O mesmo vale para o AUT.4 ou qualquer card seguinte: partir da `0149`, não de uma versão anterior.

Com `SHA` igual ao commit desta branch e `BASE` igual ao commit que entrou antes:

1. Trazer `BASE`. **Os snapshots deste card podem ter o mesmo nome dos dela: não apagar por nome.** Trocar a pasta inteira, com `git checkout BASE -- drizzle/meta`, o que repõe o journal e todos os snapshots. Se sobrar snapshot deste card com número que `BASE` não tem, apagar só esse. Depois apagar `drizzle/0148_envio_pela_api.sql` e `drizzle/0149_rls_envio_pela_api_com4.sql`. Ao fim, `git diff BASE -- drizzle` não pode mostrar nada.
2. `pnpm db:gerar --name envio_pela_api` recria a primeira a partir dos `esquema.ts`. **Sempre gerar de novo, nunca só renomear:** a data (`when`) das duas migrations no journal precisa ser maior que a da última já integrada. Num banco que já existe, o Drizzle pula sem erro a migration com data anterior, e os testes não pegam isso porque partem do zero. Conferir as datas no journal depois do passo 3.
3. `pnpm exec drizzle-kit generate --custom --name rls_envio_pela_api_com4` e copiar de `git show SHA:drizzle/0149_rls_envio_pela_api_com4.sql` **tudo, menos as três funções de LGPD**.
4. Refazer as três funções a partir da versão mais recente de cada uma e acrescentar só os trechos deste card: `'janelas_whatsapp'` na lista de `fixar_pedido_titular`, a contagem em `previa_titular` e o `DELETE` em `apagar_dados_titular_bloco`. Conferir com um diff: só esses três acréscimos podem aparecer.
5. Atualizar o número do snapshot em `tests/banco/esquema.test.ts` e, se `BASE` criou tabela, o total em `tests/banco/checar-tabelas.test.ts`.
6. Rodar `envio-api.test.ts`, `src/servidor/dados-titular.test.ts` e os testes de LGPD do DIN.18.

## 9. Verificação

Feita no Mac, em 26/12/2026, sobre a base `3abcc91`, no primeiro commit (`9d88584`):

| Check | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm test` | 1623 de 1623. Uma rodada anterior reprovou por dois defeitos deste card (um ciclo entre blocos e o clone da janela no motor de isolamento), já corrigidos, e por tempo esgotado com o Mac sobrecarregado |
| `pnpm checar:tabelas` | 61 tabelas |
| `pnpm test:isolamento` | 126 de 126 |
| `pnpm build`, `pnpm tamanho` | Aprovados, 212,25 KB de 250 KB |
| `pnpm test:e2e` | 113 de 113 |
| Semgrep 1.185.0 (`p/default`) | Nenhum achado |

Depois das correções da revisão:

| Check | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| Testes dirigidos: comunicação, integrações, agendador, webhooks, Worker, login, autorização, LGPD e ciclos | 174 de 174 |
| `pnpm test:isolamento --maxWorkers=3` | 126 de 126. Com o paralelismo padrão, dois testes passaram dos 15 segundos nas duas vezes; sozinhos, passam com folga |

Depois da integração com o REP.4 e o DIN.18, a bateria completa roda no commit final. O resultado fica no repasse ao revisor, ligado ao SHA.
