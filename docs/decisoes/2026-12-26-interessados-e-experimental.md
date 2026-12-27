# Decisão: Interessado e aula experimental (VND.1)

- **Data:** 2026-12-26
- **Card:** VND.1 (`t_5b9a446b`), bloco novo `vendas`
- **Status:** Implementado sobre `c31854a9a51927ac1f69d6ea0ac34761ff3a2874`. Aguarda revisão independente
- **Superfície sensível:** nome e telefone de quem ainda não é cadastro, nome de criança, RLS, funções `SECURITY DEFINER`, LGPD, fila sem sinal e migrations (`0148` e `0149`)
- **Relacionadas:** PRE.2, PRE.3 e PRE.4 (chamada, sem sinal e visitantes), PES.4 (cadastro rápido), ATD.2, VND.2, VND.5 e VND.6 (cards futuros)

## 1. O que faz

- **`/interessados`**, só do dono: cadastra a responsável (nome, telefone e relação), a criança (nome e idade) e a origem, e marca a experimental escolhendo turma e dia entre as aulas da agenda.
- **Chamada:** a criança aparece na lista daquela aula como "Experimental", também sem sinal. A equipe toca para marcar que veio.
- **Etapa sozinha:** a presença muda para "compareceu". No dia seguinte, o Hoje do dono mostra "Perguntar à Marina como foi a aula do Lucas". Sem presença, a rotina da madrugada muda para "não compareceu", com a próxima ação "Remarcar".
- **Matricular** abre o cadastro rápido preenchido. A etapa só vira "matriculado" quando o cadastro é gravado, na mesma transação.

## 2. Opções

| Opção | Prós | Contras |
| --- | --- | --- |
| **A. Tabela `oportunidades` e uma coluna em `presencas` (escolhida)** | Uma só chamada e uma só fila; a presença continua sendo a única fonte de quem veio | Mexe na visão `presenca_atual` e no gatilho de presença |
| B. Criar a pessoa já na experimental | Nenhuma mudança na chamada | Enche o cadastro de quem nunca volta, conta como cadastro nos painéis e guarda mais dados de criança |
| C. Tabela própria de experimentais, com presença própria | Não toca em presenças | Segundo caminho de presença, com outra fila e outra correção |

A opção A segue a decisão do Gustavo de 26/12: funil mínimo, com etapas fixas, sem etapas configuráveis.

## 3. Modelo

`oportunidades`: `etapa`, `responsavel_nome`, `telefone`, `tipo_relacao`, `crianca_nome`, `crianca_idade`, `origem`, `proxima_acao`, `proxima_acao_em`, `compromisso_id` e, só depois da matrícula, `pessoa_id` e `responsavel_id`.

- Etapas: `novo`, `experimental_marcada`, `compareceu`, `nao_compareceu`, `matriculado`, `perdido`.
- Um interessado em andamento por telefone e nome da criança (índice único parcial). Irmãos com o mesmo telefone são interessados diferentes.
- `presencas.oportunidade_id` liga a marcação ao interessado. Situações aceitas: `experimental` (veio) e `falta` (não veio). A visão `presenca_atual` esconde essa falta, para nenhum painel a confundir com visita. Os cálculos de frequência (`src/blocos/presenca/frequencia.ts`) e `privado.marcacoes_retencao_sistema` a leem de volta como experimental: a aula só com interessados não conta como falta dos alunos, e quem se matricula no mesmo dia não começa com ausência.
- Só o ID do interessado, a aula e a etapa vão para `eventos`. Nome e telefone nunca.

Rotas, todas de dono: `GET` e `POST /api/interessados`, `GET /datas`, `GET` e `PATCH /:id`, `POST /:id/experimental`, `/pergunta-feita`, `/perder`, `/usar-cadastro` e `/apagar`.

**Quem vê o quê.** A RLS de `oportunidades` só atende dono e Rahz em suporte. A equipe recebe da função `privado.experimentais_dos_compromissos` o identificador, o nome da criança e a marcação, e só das aulas das turmas dela. `app_sistema` não lê a tabela: só executa `privado.encerrar_experimentais_do_dia`, que devolve identificadores.

**Sem ciclo.** `vendas` usa `presenca`, `pessoas` e `nucleo` pelo `index.ts`. O cadastro rápido não conhece `vendas`: recebe a função `aoLigarOportunidade`, ligada em `src/servidor/app.ts`. A etapa muda por gatilho em `presencas`. As rotas, o cartão e o menu acompanham o bloco `pessoas`, e a rotina acompanha `presenca`.

## 4. Casos que o card não descreve

| Caso | O que acontece |
| --- | --- |
| Fechar a chamada sem tocar no nome | Grava "não veio". No próprio dia a etapa continua "experimental marcada" |
| Marcou e desmarcou no mesmo dia | Volta a "experimental marcada" |
| Desmarcou depois do dia | "Não compareceu" na hora, com "Remarcar" |
| Presença corrigida depois da rotina | Vira "compareceu", e o Hoje pergunta |
| Fila reenviada ou fora de ordem | Mesma marcação não duplica. Vale a mais recente pelo horário do celular |
| Chamada não foi feita | Ninguém é dado como ausente. A tela avisa que falta o registro e leva à chamada |
| Aula cancelada, feriado ou apagada da grade | Não é ausência. A tela mostra "Remarcar" |
| Visitante com o mesmo primeiro nome naquela aula | A rotina não afirma a ausência. O dono confere |
| Celular com a lista baixada antes da marcação | A experimental não aparece naquele aparelho. A equipe pode usar "+ Visitante", e vale a linha anterior |
| Remarcou, e chega presença da aula antiga | Fica gravada na aula antiga e não muda a etapa |
| Marcada de novo na aula em que a criança já veio | Vai direto para "compareceu", com a pergunta no dia seguinte |
| Quem já compareceu | Não marca outra experimental (PR-19: uma, gratuita) |
| "Perdido" | Não reabre por presença atrasada. Marcar nova data reabre |
| "Matricular" enviado duas vezes | O segundo pedido espera o primeiro e recebe 409. Não nasce segundo cadastro |
| Falha no meio do cadastro | Nada é gravado e a etapa não muda |
| Responsável já cadastrado | O cadastro rápido já oferece quem tem aquele telefone. O dono escolhe |
| Criança já cadastrada | A tela avisa quando um dependente tem o mesmo primeiro nome e oferece "Usar o cadastro de". Nada é unido sozinho |
| Presença que chega depois da matrícula | Já nasce ligada à pessoa |

A rotina roda uma vez por dia, às 6h de Brasília, e só fecha dias já encerrados no fuso do espaço. "No fim do dia" significa, na prática, na madrugada seguinte.

## 5. Dados pessoais (LGPD)

- Da criança, só nome e idade em anos. A data de nascimento é pedida na matrícula.
- **Exportação e exclusão do titular** incluem os interessados ligados à pessoa ou ao dependente dela, e os que têm o telefone dela, mesmo já matriculados: quem fez o contato pode não ser quem ficou como responsável. Na exclusão da responsável, a presença da criança que continua cadastrada fica, sem apontar para o interessado.
- **Quem não virou cadastro** não aparece no fluxo do titular, que parte de `pessoas`. Por isso a tela tem "Apagar dados", só do dono, que apaga também o nome nas marcações de presença.

Limites conhecidos, sem correção neste card:

- **Corrigir o nome da criança** no interessado não corrige o nome nas presenças já gravadas.
- **Nome por identificador:** quem é da equipe e tiver o identificador de um interessado de outra turma consegue ler o nome da criança, gravando uma marcação com ele. O identificador só chega à equipe pelas aulas das turmas dela, então é improvável. A correção ficou para depois, porque a fila de celulares com a lista antiga depende de a marcação ser aceita.
- **Aula que fica sem marcação nenhuma:** se todas as marcações da aula eram do interessado apagado, ela volta a contar como aula sem marcação, com ausência de todos. A exclusão de uma pessoa cadastrada já tem o mesmo efeito.

## 6. Renumerar as migrations

A `0148` foi gerada pelo Drizzle e a `0149` é a custom de RLS. O COM.4 (PR 31) usa os mesmos números e entra antes: a renumeração é certa, e o número final vem do revisor. Para renumerar, gere de novo, nunca só renomeie: o Drizzle pula, sem erro, uma migration com data anterior à última aplicada.

1. guarde o SQL da `0149` fora da pasta e apague `0148`, `0149`, os dois snapshots e as duas entradas do `_journal.json`;
2. atualize a branch com a `main` nova e rode `pnpm exec drizzle-kit generate --name=interessados_vnd1`;
3. rode `pnpm exec drizzle-kit generate --custom --name=rls_interessados_vnd1` e cole o SQL guardado;
4. **refaça a partir da versão mais recente da `main`** o que a `0149` substitui: `fixar_pedido_titular` (aqui, da `0142`), `previa_titular` e `apagar_dados_titular_bloco` (da `0147`), `conferir_presenca` (da `0052`), `marcacoes_retencao_sistema` (da `0122`) e a visão `presenca_atual`. Acrescente só os trechos com `oportunidades`, `oportunidade_id` e o ramo `vendas`. Colar a versão antiga apagaria, sem erro, o que outro card incluiu. **Atenção ao COM.4:** depois dele, as três funções da LGPD partem da `0149` dele, não das versões citadas acima. Partir da base deste card apagaria, sem erro, o trecho de `janelas_whatsapp`. Confira com um `diff` entre a versão da `main` e a nova: só podem aparecer acréscimos deste card;
5. ajuste o número do snapshot em `tests/banco/esquema.test.ts` e as contagens de tabelas em `tests/banco/checar-tabelas.test.ts` e `tests/isolamento/isolamento.test.ts`.

## 7. O que os próximos cards encontram

- **ATD.2:** `criarInteressado` aceita só telefone e origem. Faltam a permissão para `app_sistema`, a próxima ação "Responder" e a marca de dado a confirmar.
- **VND.2 e CRM:** as etapas são texto com CHECK. Um funil configurável acrescenta uma tabela de etapas e uma coluna que aponta para ela, mantendo as etapas de hoje como modelo inicial. Valor, responsável pela venda, motivo de perda e histórico de contatos não existem aqui. O histórico já está em `eventos`: as mudanças do dono e da rotina como `vendas.*`, e as da chamada como `presenca.experimental_registrada`.
- **VND.5 e VND.6:** o link público pode chamar `criarInteressado` com a origem dele. As mensagens podem partir de `proxima_acao` e `proxima_acao_em`.

## 8. Decisões para o Gustavo

1. **Prazo de guarda de quem não se matricula.** Proposta: apagar sozinho 6 meses depois da última mudança, para "perdido" e para quem ficou parado. Não foi implementado: hoje os dados ficam até o dono apagar.
2. **"Não compareceu" sai na madrugada seguinte**, não à meia-noite. Mudar isso pede outro horário no agendador.
3. **Chamada não feita não conta como ausência.** O interessado fica "experimental marcada", com aviso, até alguém registrar.
4. **Uma experimental por criança.** Quem compareceu não marca outra. Se a escola quiser permitir, é um ajuste pequeno.

## 9. Fora deste card

Link público de agendamento (VND.5), mensagens automáticas (VND.6), funil configurável (VND.2) e envio direto pelo WhatsApp.
