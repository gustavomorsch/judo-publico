# PES.7: observações imutáveis e acesso à saúde

## Decisão

Observações são registros de acréscimo, não documentos editáveis. Equipe escreve observações comuns ou de saúde. Saúde é legível somente por dono e rahz nesta etapa, inclusive quando a autoria é de equipe. É a regra mais restritiva do AGENTS.md e a decisão registrada por Gustavo no card t_ada9f783. EQP.2 acrescentará acesso por titularidade. A alternativa de permitir ao autor de equipe reler seu próprio texto foi descartada nesta etapa.

## Opções

1. Retornar saúde à equipe e escondê-la no navegador: descartada, porque o conteúdo já teria vazado na resposta.
2. Retornar somente as linhas autorizadas por RLS e obter a contagem restrita por função estreita: escolhida. A função `privado.contar_saude_restrita(uuid)` é SECURITY DEFINER, com `search_path` vazio, somente EXECUTE para app_usuario, filtro de espaço ativo, membro válido e papel equipe. Não retorna IDs, autoria, momentos ou texto.
3. Duplicar a contagem numa tabela de resumo: dispensado. Exigiria sincronização e mais uma tabela para uma consulta simples.

## Dados e contratos

`observacoes` pertence ao bloco pessoas: id, espaco_id, pessoa_id, texto de 1 a 1.000 caracteres, saude, compromisso_id opcional, autor_id e criado_em. `leituras_saude` guarda id, espaco_id, observacao_id, leitor_id e lido_em. Chaves únicas por espaço/id, FKs compostas com RESTRICT, RLS, momento UTC e gatilho de espaço imutável. Não há atualizado_em porque ambos os registros são imutáveis. Em leituras_saude, lido_em já é o momento de criação do registro; o apontamento genérico do checador sobre a ausência de criado_em é um falso positivo documentado, pois o contrato do card pede lido_em. app_usuario não tem UPDATE, DELETE ou TRUNCATE. Autoria/leitor são fixados pelo contexto do servidor; as políticas impedem forjá-los e exigem o momento da transação.

- `GET /api/pessoas/:id/observacoes?pagina=0`: equipe como papel mínimo; 20 linhas autorizadas, fuso, total visível, contagem restrita e próxima página. Ordenação decrescente por criado_em/id. Pessoa fora do espaço: 404.
- `POST /api/pessoas/:id/observacoes`: texto, saude e compromissoId opcional. Retorna só o novo id, nunca uma leitura de saúde como efeito da escrita. Entrada inválida: 400, por campo; referência fora do espaço: 404.
- `PATCH`, `PUT` e `DELETE` em `/:id/observacoes/:observacaoId`: 405. Corrigir é outro POST, preservando o registro anterior.
- Evento `pessoas.observacao_criada`: apenas observacaoId em dados. Nunca texto ou indicação de saúde.

A API de pessoas usa `lerExibicaoEspacoNoBanco` pelo index do núcleo para obter fuso e nomes de até 20 autores, sem ler tabelas de outro bloco diretamente.

## Auditoria e telas

A leitura de conteúdo de saúde pela API e a inserção de uma auditoria por linha devolvida ocorrem na mesma transação. Se a auditoria falhar, nenhuma resposta com saúde é entregue. Uma nova abertura, página ou atualização explícita consulta novamente e registra nova leitura. Consultar contagem não é ler conteúdo de saúde. Não há refetch automático por foco/reconexão, retry automático ou cache HTTP. O cache em memória do Query é removido quando a consulta deixa de ter observadores (`gcTime: 0`), e sua chave inclui espaço, pessoa e página. Nenhum conteúdo vai ao IndexedDB ou ao service worker.

A ficha monta uma seção independente com estados de carregamento, vazio, erro e conteúdo, formulário preservado em erro, marcação de saúde e correção por nova escrita. Texto e nomes quebram linhas; contagens usam pt-BR e momentos usam o fuso retornado pelo servidor.

## Ordem, riscos e limites

PES.6, NUC.2 e PES.8 já estavam integrados antes desta implementação. As demais seções da ficha devem continuar serializadas para evitar conflito de composição. Nenhuma migration anterior, regra de autenticação, CI ou dependência foi alterada. PRE.5 (observação durante a chamada), transcrição de áudio e acesso por titularidade de EQP.2 ficam fora deste card. O pior caso é exercitado na ficha real com interceptação HTTP exclusiva do Playwright, sem publicar rota de demonstração adicional.

## Integração com a importação (PR #54)

A main incorporou 0064_importacoes e 0065_rls_importacoes antes do merge desta entrega. As migrations de observações foram renumeradas para 0066_observacoes_e_leituras_saude e 0067_rls_observacoes, sem alterar seu SQL. Migrations e snapshots 0064/0065 da main foram preservados integralmente. Os snapshots 0066/0067 incluem os dois conjuntos de tabelas; as listas de privilégios e testes preservam importacoes e leituras_saude.

A prévia antiga do PR #53 pode ter as migrations de observações com a numeração anterior. Nesse caso, seu banco descartável de demonstração precisa ser recriado; não aplicar o histórico renumerado sobre ele nem alterar bancos de produção para acomodar a prévia.
