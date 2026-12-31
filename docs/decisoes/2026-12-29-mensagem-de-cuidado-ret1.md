# Decisão: Mensagem de cuidado (RET.1)

- **Data:** 2026-12-29
- **Card:** RET.1 (`t_102f05b0`), receita `retencao.cuidado` e enriquecimento em `src/pendentes/`
- **Base:** `dfdf3e127b18359e11ba4032dda87b3b29b5a0be` (`main`, com COM.10 e GES.5)
- **Branch:** `gemini/ret1-mensagem-de-cuidado`
- **Superfície sensível:** migration `0171_retencao_cuidado_ret1.sql` com quatro funções `SECURITY DEFINER` em `privado` para `app_sistema`, atualização de `privado.previa_titular` e `privado.apagar_dados_titular_bloco` (LGPD), trava transacional no banco, regras de envio COM.6/COM.7 e integração com Pendentes (ATD.4).
- **Relacionadas:** AUT.2 (motor de receitas), AUT.3 (catálogo do pacote), AUT.4 (aprovação em lote), AUT.5 (registro de automações), COM.6 (regras de envio), COM.7 (sair da lista), PRE.7 (frequência e ausências seguidas), RET.2 (sinal de afastamento e pausas), ATD.4 (pendentes). Fora deste card: alerta de afastamento para o dono (RET.2), envio pela API da Meta, aprovação de modelos na Meta (COM.5), reprocessamento (AUT.6), aniversários (COM.9) e as outras sete receitas do pacote.

## 1. Objetivo

Quando uma criança (ou cliente adulto) soma duas faltas seguidas sem justificativa, a receita `retencao.cuidado` prepara uma mensagem do professor perguntando se está tudo bem. No modo padrão (`aprovacao`), a prévia vai para a tela `/aprovar`; depois de aprovada (ou direto no modo `automatico`), a mensagem entra em "Mensagens a enviar" pelo canal assistido. Quando a família responde no WhatsApp em até 72 horas depois do envio, o item daquele telefone em Pendentes passa a aparecer como `"Resposta ao cuidado: Carla (Ana)"`.

## 2. Regras implementadas

### 2.1 Receita `retencao.cuidado` e catálogo

- `src/receitas/cuidado.ts` define `receitaCuidado`, registrada em `RECEITAS_PRODUCAO` (`src/receitas/index.ts`), única receita executável de produção neste momento.
- `src/pacotes/artes-marciais/receitas.ts` marca `retencao.cuidado` como `disponivel: true`. As outras sete receitas permanecem indisponíveis.
- Gatilho: evento `presenca.ausencia_registrada`. A receita continua nascendo desligada e no modo `aprovacao`, respeitando `faltasSeguidas` (padrão 2, limites 2 a 10).
- Blocos necessários: `['pessoas', 'presenca']`. Se qualquer um estiver desligado, o motor não despacha e ignora execuções já agendadas com `BLOCO_DESLIGADO`.
- O histórico anterior à ativação não dispara (garantido por `receitas.ligada_em` e cursor do AUT.2).

### 2.2 Condição e proteção contra duplicidade

Avaliada na hora de agir e novamente depois da aprovação, usando sempre o estado atual do banco:

1. **Trava por pessoa no banco:** `pg_advisory_xact_lock` com semente `4201` em `retencao.cuidado:<espacoId>:<pessoaId>` serializa dois eventos da mesma criança processados em paralelo, sem depender só de leitura.
2. **Vínculo ativo e pausa:** exige vínculo ativo hoje no fuso do espaço (`SEM_VINCULO_ATIVO` se encerrado). Qualquer pausa ativa hoje no vínculo ativo impede a mensagem (`EM_PAUSA`). Pausas anteriores são descontadas dos períodos de vínculo com `descontarPausas` (RET.2) antes da contagem de faltas.
3. **Sequência de ausências (regra única do PRE.7):** reaproveita `calcularAusenciasSeguidas` de `src/lib/frequencia.ts` sobre os compromissos realizados até hoje. Falta justificada, presença ou aula sem marcação interrompem a sequência; aula cancelada e aula só com visitante/experimental são ignoradas. Se a chamada for corrigida antes ou depois da aprovação, a condição retorna `FALTAS_INSUFICIENTES`.
4. **Destinatário, maioridade e telefone:** usa `obterContatoPrincipalPessoaNoBanco` (baseada em `familia()`) sob `app_usuario` e `privado.contato_principal_pessoa_sistema` sob `app_sistema`, ambos trazendo `data_nascimento`, com a mesma regra pura `resolverDestinatarioCuidado`. Se houver responsáveis cadastrados, exige `contato_principal = true` (`SEM_CONTATO_PRINCIPAL` caso contrário). Se não houver responsável cadastrado, só usa a própria pessoa como contato quando ela tem 18 anos ou mais no dia local do espaço (reaproveitando `idade()` de `pessoas`); menor sem responsável ou pessoa sem data de nascimento termina com `SEM_CONTATO_PRINCIPAL`. Contato sem telefone válido termina com `SEM_TELEFONE`.
5. **Saída da lista (COM.6 e COM.7):** chama `podeEnviar` de `comunicacao` com modelo `'cuidado'` (mapeado para o tipo `'cuidado'` em `MAPA_MODELO_TIPO_PREFERENCIA`). Quando `podeEnviar` retorna `bloqueado` com código `PESSOA_SAIU`, a execução é ignorada com `PESSOA_SAIU`. Quem saiu apenas de `avisos` continua recebendo cuidado.
6. **Intervalo de 14 dias por criança:** ignora a própria execução (`ex.id <> execucaoId`) e conta por criança (`ev.pessoa_id`), nunca por responsável (irmãos contam separado). Bloqueiam uma nova execução:
   - outra execução `aguardando_aprovacao` dentro das 48h ou `agendada` já aprovada (`APROVACAO_PENDENTE`);
   - mensagem de cuidado preparada ou enviada nos últimos 14 dias (`COALESCE(m.enviada_em, m.preparada_em) > agora - 14 dias`, motivo `INTERVALO_14_DIAS`; exatamente 14 dias libera);
   - descarte feito pelo dono em `/aprovar` ou em `/mensagens` nos últimos 14 dias (`DESCARTADA_RECENTEMENTE`), ignorando mensagens descartadas automaticamente por substituição.
   - Execução que venceu sem aprovação (`SEM_APROVACAO`) não bloqueia.
   - **Mensagem esquecida na fila (decisão do Gustavo em 29/12/2026):** quando uma nova mensagem de cuidado é preparada para uma criança depois do intervalo de 14 dias, a função `privado.descartar_cuidado_preparado_anterior_sistema` descarta na mesma transação qualquer mensagem de cuidado anterior dessa mesma criança que ainda esteja como `'preparada'`, sem mexer nas mensagens de irmãos.
7. **Registro AUT.5:** todos os motivos novos têm texto claro em `src/lib/registro-automacoes.ts` (`SEM_VINCULO_ATIVO`, `EM_PAUSA`, `APROVACAO_PENDENTE`, `INTERVALO_14_DIAS`, `DESCARTADA_RECENTEMENTE`, `SEM_CONTATO_PRINCIPAL`, `SEM_TELEFONE`, `PESSOA_SAIU`).

### 2.3 Permissões SQL (migration `0171_retencao_cuidado_ret1.sql`)

Em vez de ler o espaço inteiro por execução (como as funções em lote do RET.2), foram criadas quatro funções `SECURITY DEFINER` focadas em uma única pessoa, todas com `SET search_path = ''`, filtro explícito por `app.espaco_id` e `EXECUTE` concedido apenas a `app_sistema`:

- `privado.vinculos_e_pausas_pessoa_sistema(uuid)`: vínculos e pausas ativas da pessoa (só IDs e datas).
- `privado.marcacoes_pessoa_sistema(uuid, uuid[])`: marcações atuais da pessoa nos compromissos informados e flag de compromissos só com visitante/experimental (mesma SQL do PRE.7).
- `privado.contato_principal_pessoa_sistema(uuid)`: dados mínimos do contato principal (ID, nome, telefone e `data_nascimento`).
- `privado.descartar_cuidado_preparado_anterior_sistema(uuid, uuid)`: descarta na mesma transação mensagens de cuidado anteriores ainda em `'preparada'` da mesma criança (`execucoes.resultado ->> 'clienteId'`), preservando irmãos e sem ampliar `UPDATE` direto de `app_sistema` em `public.mensagens`.

Na mesma migration (ainda não publicada), `privado.previa_titular` e `privado.apagar_dados_titular_bloco` foram recriadas a partir da versão mais recente (`0164_rls_preferencias_envio_com7.sql`), preservando dono, `SECURITY DEFINER`, `SET search_path = ''` e `EXECUTE` apenas para `app_usuario`.

`app_sistema` continua sem `SELECT` direto em `public.presencas`, `public.vinculos`, `public.pessoas` e `public.relacoes`. A prévia sob `app_usuario` (tela `/aprovar`) e sob `app_sistema` (rechecagem pós-aprovação) usa a mesma montagem de variáveis e a mesma checagem de idade no dia local, produzindo texto e hash SHA-256 idênticos.

### 2.4 Mensagem e aluno adulto

- Novo modelo `'cuidado'` no pacote `artes-marciais`: `"Oi, {{responsavel}}! Senti falta de {{aluno}} nas últimas aulas. Está tudo bem?"`, categoria provisória `'utilidade'` (a confirmar no COM.5).
- Usa apenas primeiro nome. Nunca inclui saúde, observação, número de faltas ou dinheiro.
- **Aluno adulto que é o próprio contato:** quando a pessoa não tem responsáveis e é o próprio destinatário, a receita preenche `{{aluno}}` com `"você"`, produzindo `"Oi, João! Senti falta de você nas últimas aulas. Está tudo bem?"`. Isso evita criar um segundo modelo e preserva personalizações do dono.
- A ação usa `prepararMensagemNoBanco` com `origem: { bloco: 'automacoes', id: execucaoId }`, chave `automacoes:retencao.cuidado:<execucaoId>`, guarda `previaEsperada` e canal `whatsapp_assistido` (também no modo automático). Nenhuma chamada à API da Meta é feita.

### 2.5 Resposta da família em Pendentes

- Implementado em `src/pendentes/cuidado.ts`, envolvendo `FONTE_PENDENTES_ATENDIMENTO` sob o mesmo `id: 'atendimento'` e usando apenas portas públicas (`index.ts`) de `atendimento`, `comunicacao`, `automacoes` e `pessoas`, sem ciclo de imports.
- A contagem (`contar`), a resolução (`resolver`), o eco do celular, a reabertura do ATD.4, a supressão de `"Não é interessado"` (ATD.8) e o indicador `atendimento.respostas_em_24h` permanecem inalterados. O item do telefone continua único na lista e no Hoje.
- Compara telefones com `telefoneWhatsappCanonico` (com e sem nono dígito).
- Conta apenas mensagens recebidas estritamente depois de `mensagens.enviada_em` e até exatamente 72 horas depois (`enviada_em < esperando <= enviada_em + 72h`). Mensagem apenas preparada (sem `enviada_em`) e contato que já estava pendente antes do envio não viram resposta ao cuidado; 72h + 1s também não conta.
- Formatos:
  - 1 criança: `"Resposta ao cuidado: Carla (Ana)"`
  - 2 ou mais irmãos no mesmo telefone: `"Resposta ao cuidado: Carla (Ana e Bento)"`
  - aluno adulto (próprio contato): `"Resposta ao cuidado: João"`
  - `tipo`: `"Resposta ao cuidado"`

### 2.6 LGPD e seed

- Nenhum nome, telefone ou texto entra em eventos, tarefas, `execucoes.resultado` ou logs (apenas IDs e códigos).
- `execucoes.resultado` guarda `{ mensagemId, clienteId }`.
- **Prévia (`privado.previa_titular`):** a contagem de `mensagens` soma também mensagens de `origem_bloco = 'automacoes'` cuja execução no mesmo espaço tenha `resultado ->> 'clienteId' = p::text`, num único `WHERE` com `OR` para não contar duas vezes o aluno adulto.
- **Exportação (`exportarTitular`):** `src/servidor/dados-titular.ts` consulta `listarIdsExecucoesDaPessoaNoBanco` (porta pública de `automacoes`) e repassa os IDs a `comunicacao.dadosDaPessoa`, que inclui as mensagens sobre a criança sem o telefone do responsável e sem duplicar para o aluno adulto (sem ler tabela de outro bloco).
- **Exclusão (`privado.apagar_dados_titular_bloco`):** na etapa `'comunicacao'`, apaga também mensagens de `'automacoes'` cuja execução tenha `resultado ->> 'clienteId' = p::text` (sem depender de `eventos`, já anonimizados em `'nucleo'`). Tanto mensagens `'preparada'` quanto `'enviada'` ligadas à criança são removidas, preservando mensagens de irmãos. Em seguida, na etapa `'pessoas'`, o gatilho `pessoas_limpar_execucoes` limpa `execucoes.resultado`, e Pendentes deixa de exibir o nome da criança.
- Ao apagar o responsável, `comunicacao` e `atendimento` apagam mensagens e contatos recebidos dele.
- O seed do espaço A já mantém `retencao.cuidado` desligada em `aprovacao` com `faltasSeguidas: 3`, com `Ana` (4 faltas seguidas) e `Davi` (2 faltas seguidas) calculados a partir do dia real e telefones sintéticos, sem alterar nenhuma contagem de testes existentes.

## 3. Decisões para o Gustavo

1. **Aluno adulto usa `"você"` em `{{aluno}}`:** gera `"Oi, João! Senti falta de você nas últimas aulas. Está tudo bem?"` sem duplicar modelo nem exigir configuração separada. Se o dono personalizar o modelo para uma frase em que `"você"` não encaixe bem (ex.: `"como anda o {{aluno}}"`), podemos avaliar um segundo modelo opcional no futuro.
2. **Pessoa que saiu de `"cuidado"` termina como `ignorada` com motivo `PESSOA_SAIU`:** escolhemos `ignorada` em vez de `bloqueada` para manter compatibilidade direta com o contrato `ResultadoAprovacoesDto` do AUT.4 (que contabiliza preparadas, falhas, ignoradas, canceladas e pendentes no acompanhamento de `/aprovar`), preservando o motivo claro no registro do AUT.5.
3. **Execuções em modo assistido não são descartadas pelo horário de silêncio na preparação:** `podeEnviar` é consultado na condição para honrar a saída do tipo `"cuidado"` (COM.7); horário de silêncio e limite semanal continuam aplicados no momento do clique em `/mensagens` (COM.6), para que faltas registradas em aulas noturnas não sejam perdidas.
4. **Categoria Meta provisória `'utilidade'`:** marcada no modelo `'cuidado'` para confirmação no COM.5.
5. **Dependências novas:** nenhuma.

## 4. Limitações conhecidas

- **Concorrência no PGlite:** os testes comprovam a aquisição de `pg_advisory_xact_lock` na condição e o comportamento sequencial de dois eventos juntos, mas o PGlite usa conexão única e não executa duas sessões simultâneas em paralelo como a Neon.
- **CPU no Worker:** as consultas por pessoa foram desenhadas sobre colunas indexadas para evitar varredura do espaço inteiro, mas o tempo real de CPU no Cloudflare Worker não foi medido nesta sessão.
- **Envio pela API da Meta:** continua fora do escopo deste card; todas as mensagens preparadas (inclusive no modo automático) vão para `"Mensagens a enviar"` (`whatsapp_assistido`).

## 5. Matriz de aceite

| Critério ou risco | Prova |
| --- | --- |
| CA1: após 2ª falta seguida sem justificativa, prepara para contato principal e aparece em Aprovar | `src/receitas/cuidado.test.ts` ("CA1"), `e2e/automacoes.spec.ts` ("RET.1") |
| CA2: falta justificada e aula sem marcação interrompem; aula cancelada é ignorada | `src/receitas/cuidado.test.ts` ("CA2") |
| CA3: mesma criança não recebe outra em menos de 14 dias (14d - 1s bloqueia, 14d exatos libera) | `src/receitas/cuidado.test.ts` ("CA3 e limites de 14 dias") |
| CA4: resposta da mãe em até 72h após `enviada_em` aparece como `"Resposta ao cuidado: Carla (Ana)"` | `src/receitas/cuidado.test.ts` ("CA4"), `e2e/automacoes.spec.ts` ("RET.1") |
| CA5: criança com matrícula encerrada não recebe (`SEM_VINCULO_ATIVO`) | `src/receitas/cuidado.test.ts` ("CA5 e pausa ativa") |
| Receita desligada, histórico anterior à ativação e bloco `pessoas`/`presenca` desligado | `src/receitas/cuidado.test.ts` ("receita desligada e histórico anterior") |
| 3ª falta com aprovação pendente e dois eventos juntos (com prova de `pg_advisory_xact_lock`) | `src/receitas/cuidado.test.ts` ("três faltas com aprovação pendente") |
| Chamada corrigida antes e depois da aprovação | `src/receitas/cuidado.test.ts` ("chamada corrigida") |
| Pausa ativa impede mensagem (`EM_PAUSA`) e pausa já encerrada não conta como falta | `src/receitas/cuidado.test.ts` ("CA5 e pausa ativa", "pausa já encerrada não conta como falta") |
| Dois irmãos com a mesma mãe (14 dias separado e item único `"Carla (Ana e Bento)"`) | `src/receitas/cuidado.test.ts` ("CA3" e "CA4") |
| Aluno adulto (`"você"` e `"Resposta ao cuidado: João"`), menor sem responsável (8 anos, véspera dos 18, sem data de nascimento), dia dos 18 anos, sem contato principal e sem telefone | `src/receitas/cuidado.test.ts` ("aluno adulto", "menor sem responsável ou sem data de nascimento") |
| Mensagem preparada esquecida (> 14 dias) descartada ao preparar nova sem afetar irmão; preparada e descartada bloqueia 14 dias; preparada há 20 dias e enviada há 3 dias bloqueia | `src/receitas/cuidado.test.ts` ("mensagem preparada esquecida", "mensagem preparada e depois descartada") |
| Pessoa que saiu de `cuidado` (`PESSOA_SAIU`) vs quem saiu só de `avisos` | `src/receitas/cuidado.test.ts` ("pessoa que saiu do tipo cuidado") |
| Limite exato de 72h vs 72h + 1s, pendente anterior ao envio (inclusive com outro telefone esperando depois), telefone sem 9º dígito, item único, Resolvido, eco, ATD.8 e indicador 24h | `src/receitas/cuidado.test.ts` ("CA4") |
| Descarte bloqueia 14 dias; vencimento sem aprovação não bloqueia; parâmetro `faltasSeguidas=3` (validado no banco com `FALTAS_INSUFICIENTES` e teste de mutação) | `src/receitas/cuidado.test.ts` ("descarte pelo dono") |
| LGPD: prévia (sem duplicar adulto), exportação da criança sem telefone da mãe e exclusão apagando preparada e enviada sem afetar irmão | `src/receitas/cuidado.test.ts` ("LGPD") |
| Equipe 403, nomes longos e consistência de prévia entre `app_usuario` e `app_sistema` | `src/receitas/cuidado.test.ts` ("equipe recebe 403"), `src/web/pendentes.test.tsx` |
| Isolamento 4 usuários, `marcacoes_pessoa_sistema` no espaço certo e sem espaço, e privilégios mínimos da migration 0171 (`SECURITY DEFINER`, `search_path=""`) | `tests/isolamento/cuidado.test.ts`, `tests/banco/esquema.test.ts` |
| Catálogo exige somente `retencao.cuidado` disponível e as outras 7 indisponíveis | `src/blocos/automacoes/receitas-pacote.test.ts`, `src/web/receitas-pacote.test.tsx`, `e2e/automacoes.spec.ts` |
