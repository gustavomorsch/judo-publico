# NUC.14: dados do titular

Base: main 708fb1ac58ea6b09f59cec03371556364f275bd8. Card t_616c8ee2, board judo.

## Decisão

Cada bloco expõe dadosDaPessoa e apagarDadosDaPessoa pela sua porta index.ts. A composição fica no servidor, sem ler tabelas de outro bloco. Uma transação envolve a exclusão inteira. Funções estreitas no schema privado permitem apagar somente os registros vinculados ao titular no espaço ativo, mediante papel dono conferido no banco. Não se concede UPDATE/DELETE geral nas tabelas de auditoria.

Alternativa: conceder DELETE por RLS em todas as tabelas e orquestrar pelo ORM. Facilita SQL, mas abre operações isoladas sobre históricos imutáveis. A opção escolhida mantém esses privilégios fechados e concentra a exceção de privacidade em funções testadas.

## Dados e contratos

pedidos_titular é um registro de acréscimo: chave composta espaço/id, tipo (exportacao ou exclusao), feito_por (membro do mesmo espaço), feito_em, criado_em e resumo com contagens por tipo. Sem nome, contato, conteúdo ou ID da pessoa no resumo. Leitura e inserção só para dono do espaço ativo. Sem UPDATE/DELETE do app.

GET /api/dados-titular/:id: prévia com nome atual, contagens e impedimento por filhos ativos. POST /api/dados-titular/:id/exportar: dados dos blocos ligados e registro do pedido na mesma transação. POST /api/dados-titular/:id/apagar: nome obrigatório conferido contra o cadastro atual; devolve só o ID do pedido. GET /api/dados-titular/pedidos: histórico paginado com data, autor e contagens. Todas só para dono, inclusive a conferência no banco; equipe e suporte Rahz recebem 403. Sem sessão 401, pessoa de outro espaço 404, nome incorreto 400, filhos ativos 409.

A exportação produz JSON e CSV no navegador; não guarda arquivos no servidor. Inclui somente o titular e suas relações, sem expandir recursivamente dados dos familiares. O CSV tem uma linha por campo e registro, preserva acentos, aspas e quebras de linha e neutraliza fórmulas de planilhas. Não exporta hashes de links, sessões, credenciais ou dados globais de autenticação.

A exclusão cobre todos os blocos, inclusive desligados, para não deixar dados ocultos. Remove leituras de saúde, observações, presenças, progressões, aceites, vínculos, relações, links e contratos da pessoa. Eventos ligados por pessoa, alvo ou referência em dados são anonimizados antes da exclusão, sem conceder edição geral de eventos. O nome é confirmado novamente sob trava da pessoa; filhos relacionados também são travados antes de conferir matrículas ativas, usando o fuso do espaço e fim exclusivo. Exportação de saúde registra a leitura.

Prévias de importação que contêm identificadores ou contatos do titular devem ser saneadas para não conservarem dados nem recriarem o cadastro. A integração futura de NUC.13 exige estender a limpeza às suas linhas persistidas. Dados globais de login e caches de outros dispositivos não pertencem a este pedido por espaço; a sessão atual limpa seu cache de consultas depois de apagar.

## Integração e limites

NIV.2 (#56), NUC.13 (#57) e EQP.2 (#58) não são base deste PR. Na integração, reconciliar o journal/snapshots de migrations, a inclusão da seção na ficha, correções de progressão, dados de importação e alocações. Não aplicar este PR sobre esses modelos sem conferir suas novas referências. Sem merge, deploy, produção ou mudança de workflows. CI/Gitleaks/Semgrep remotos pendentes pelo limite da conta.

## Provas

CA1: exportação de todos os blocos ligados e autoria do pedido, banco + navegador. CA2: contagens, confirmação no navegador e servidor, componente + banco. CA3: ausência em lista/busca/chamada e anonimização, banco + navegador. CA4: responsável com filhos ativos recusado sem mudança, banco. CA5: 403 para equipe nas ações e funções do banco, HTTP + isolamento. Extras: rollback integral, espaço ativo, quatro usuários, bloco desligado, CSV seguro, estados de tela e nome longo em 320/375/768/1280 px com fonte 200%.

criado_em segue a convenção de tabelas novas e recebe o mesmo instante confiável de feito_em; não existe atualizado_em porque pedidos são imutáveis.
