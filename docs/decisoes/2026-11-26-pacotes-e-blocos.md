# Decisão aprovada: pacotes e blocos por espaço

- **Data:** 2026-11-26
- **Card:** `t_559411fa`, NUC.3
- **Status:** opção A aprovada por Gustavo no card, com os complementos abaixo
- **Base inspecionada:** `4d6f8e1515516ab197ed7b0aba1537db3d0e3794`, com NUC.2 integrada

## Contexto

O card define o pacote em código e exige bloquear API, rotas e menu por espaço,
sem apagar dados. A NUC.2 já possui classificação executável de rotas e guardas
por papel. O contexto consulta `privado.meus_espacos()` e carrega o vínculo do
espaço; essa função deve continuar compatível com a versão anterior.
`app_usuario` só lê `espacos`. Não existe chamada de negócio nem tabela de
presenças nesta base: elas pertencem a PRE.1/PRE.2, posteriores à NUC.3.
O limite de CPU do G0 permanece requisito pendente antes do uso real.

## Opções

### A. Configuração no contexto e mutação estreita no banco

Acrescentar os campos do pacote em `espacos`, carregar os blocos na consulta de
contexto já existente e executar as guardas em memória. Uma função SQL estreita
revalida o vínculo rahz e altera somente a lista de blocos do espaço ativo.

- Prós: nenhuma conexão adicional nas guardas, sem UPDATE geral de `espacos`,
  modelo compatível com o pacote tipado definido pelo card.
- Contras: função adicional e testes de permissões; registro da API, navegador
  e fila precisam concordar sobre o bloco.
- Custo: um card, esta NUC.3. Risco médio, concentrado em autorização e contexto.

### B. Ler a configuração em cada guarda e conceder UPDATE por coluna

Cada guarda consultaria os blocos na transação de dados; a API usaria UPDATE
por coluna com uma policy nova para rahz. É viável como modelo de permissões,
mas a leitura separada na guarda acrescentaria I/O e não atenderia ao contrato
explícito de `blocoLigado`.

- Prós: caminho de escrita convencional de ORM/RLS, sem função de mutação.
- Contras: consulta extra na guarda e ampliação da superfície de UPDATE da raiz.
- Custo: um card. Risco maior para o orçamento e o isolamento da tabela raiz.

## Decisão recomendada

**A.** O pacote e o catálogo são código tipado. A configuração vem do contexto
validado pelo servidor, nunca do corpo do pedido. Manter o núcleo obrigatório
para impedir que o operador desligue o caminho necessário para religar blocos.
A guarda do navegador é apresentação; a API e o banco continuam sendo a proteção.
Essa obrigatoriedade do núcleo precisa de aprovação, pois não está explícita no card.

## Modelo de dados proposto

Sem tabela nova e sem alteração de migrations já aplicadas.

| Tabela | Acréscimo | Compatibilidade e autorização |
|---|---|---|
| `espacos` | `pacote_id text not null default 'artes-marciais'` | Identificador do pacote em código |
| `espacos` | `pacote_versao text not null default '1.0.0'` | Versão inicial proposta, sem editor ou atualizador de pacote |
| `espacos` | `blocos_ligados text[] not null` | Default com nucleo, pessoas, agenda, presenca, niveis, documentos e equipe; domínio fechado e núcleo obrigatório |
| `espacos` | `marca jsonb not null default '{}'` | Objeto tipado com cor principal, logo e telefone opcionais; sem edição nem renderização da marca neste card |

Conservar a PK e a RLS atuais de `espacos`, com leitura pelo próprio `id` e
vínculo validado. Não conceder UPDATE geral nem por coluna a `app_usuario`.
A função de escrita usa espaço e usuário transacionais, verifica o vínculo
atual, usa nomes qualificados e `search_path = ''`. Conceder EXECUTE somente
a `app_usuario`, revogando PUBLIC e os demais papéis do app.
Não precisa de índice novo: as consultas continuam pela PK ou pelo vínculo.
Defaults preservam inserts da versão anterior e o seed existente. Marca não
vai para logs, eventos ou contexto offline. Sem rollback SQL, conforme o guia
da stack: mudança aditiva e compatível, sem remoção de estrutura ou dados.

## Pacote e contexto

`src/pacotes/tipos.ts` define o identificador fechado dos sete blocos, `Pacote`
e um contrato extensível de configuração por bloco. O pacote artes-marciais
contém id, versão, nome, blocos, dicionário e configurações por bloco.
Não antecipar `useTermos`, personalização do dicionário ou editor de pacotes.

Criar uma função de leitura expandida, sem mudar o retorno da função
`privado.meus_espacos()` já existente. O carregamento de contexto passa a chamar
a função expandida em lugar da antiga, conservando uma consulta e uma conexão
nesse ponto. A lista continua restrita aos vínculos da identidade transacional.
`blocoLigado` só testa os blocos desse espaço já carregado.

Configuração ausente ou bloco desconhecido não concede acesso. Contexto offline
antigo sem os campos novos não habilita implicitamente os sete blocos. A fila
não apaga itens pendentes ao desligar um bloco; o servidor nega seu envio
antes da gravação enquanto ele estiver desligado.

## Contratos propostos

| Tipo | Nome | Entrada | Saída e erros |
|---|---|---|---|
| Função pura | `nucleo.blocoLigado(espaco, bloco)` | Espaço carregado e identificador tipado | booleano, sem I/O |
| Middleware | `exigirBloco(bloco)` | Contexto validado do pedido | 404 `NOT_FOUND` se desligado, sem executar o handler |
| API | `PATCH /api/nucleo/blocos/:bloco` | `{ ligado: boolean }`; espaço vem do contexto | Configuração atualizada; 401 sem sessão, 403 dono/equipe, 400 bloco inválido ou tentativa de desligar núcleo |
| SQL | Função estreita de alteração de bloco | Identificador e estado; usuário/espaço da transação | Lista atualizada; rejeita vínculo insuficiente ou contexto inválido |
| Registro de API | Classificação da NUC.2 | Método, caminho, bloco e papel mínimo | Cobertura falha sem bloco ou papel; exceções públicas/de inicialização continuam explícitas |
| Registro da fila | Bloco e papel por tipo | Tipo registrado, não valor arbitrário do cliente | 404 para bloco desligado antes de processar o lote |
| Navegador | Registro de rotas e menu por bloco | Configuração validada e papel do espaço ativo | Oculta menu e impede montar conteúdo/consulta de bloco desligado |

A interface mínima de controle no ambiente de teste fica restrita a rahz,
com botão em espera, erro acionável e invalidação do contexto após sucesso.
Rotas técnicas retornam 404 fora de desenvolvimento/teste, inclusive sem ambiente.
Nenhuma saída externa, integração ou rotina nova se aplica.

## Prova dos critérios e limite de escopo

**Decisão pendente:** usar uma prova técnica de presença somente em
desenvolvimento/teste, com item de menu Chamada e identificação explícita de
demonstração, reutilizando marcações sintéticas persistidas em `demo_marcacoes`.
Preservar o papel rahz existente nessa demonstração. Isso testa os mecanismos
reais de registro, guarda e persistência sem criar a chamada funcional PRE.2.
Não considerar uma fixture em memória como prova de preservação de dados.

| Critério | Evidência planejada |
|---|---|
| 1 | API real em PGlite devolve 404 com presença desligada e não executa handler; componente e E2E ocultam Chamada e impedem acesso direto/consulta |
| 2 | Criar marcação sintética persistida, desligar e religar via API; conferir mesmo ID e conteúdo no banco e na tela técnica, sem exclusão |
| 3 | API e SQL recusam dono/equipe; rahz só altera espaço ativo; quatro usuários e membro dos dois espaços exercitados |
| 4 | Pacote válido compila; fixture com bloco inexistente usa `@ts-expect-error`, cuja ausência de erro faz o typecheck falhar |

Complementar com cobertura de todas as rotas, tipos da fila, núcleo obrigatório,
sem sessão, configuração ausente, troca de espaço, contexto offline antigo,
estados de tela e pior caso a 375 px. Rodar suíte completa, isolamento,
checagem de tabelas, typecheck, lint, build, tamanho e Playwright quando disponível.
Rodar guardas do diff e verificadores de testes, backend, frontend e segurança.

## Ordem de implementação, após aprovação

1. Teste de tipos e contrato do pacote.
2. Migration aditiva gerada por Drizzle, função de leitura e mutação estreita,
   com aplicação do zero, testes de autorização e isolamento no PGlite.
3. Guardas e cobertura do registro da API/fila, sem consultas adicionais.
4. Registro do navegador, controle rahz e prova técnica aprovada, com componente
   e E2E demonstrando desligar/religar sem perda.
5. Verificação completa, PR e revisão pelo dev-revisor. Sem merge ou deploy.

Tudo pertence à NUC.3; não abrir cards de implementação paralelos que concorram
nos mesmos arquivos. PRE.1/PRE.2 permanecem nos cards já previstos pelo produto.

## Riscos

| Risco | Mitigação |
|---|---|
| Confundir prova técnica com chamada real | Aprovação explícita desta limitação, identificação na tela e no PR; sem nova tabela de presenças |
| Alterar retorno SQL e quebrar versão anterior | Nova função de leitura; preservar a anterior e testar compatibilidade |
| Acesso por fila ou endereço direto | Classificar bloco e papel em todos os caminhos, com teste negativo antes da escrita/consulta |
| Herdar configuração de outro espaço | Invalidar consultas na troca e testar membro dos dois espaços |
| Perder acesso ao controle ao desligar núcleo | Núcleo obrigatório, sujeito à aprovação de Gustavo |
| Imports de servidor no navegador ou ciclos | Separar metadados puros, usar a porta pública dos blocos e preservar o teste de ciclos da NUC.2 |
| Disputa em arquivos compartilhados | Registrar hotspots e reconferir base/numeração antes de gerar migrations |

## Complementos da aprovação e integração

Gustavo aprovou a opção A, o núcleo obrigatório e a prova técnica de presença
em desenvolvimento/teste, sem antecipar PRE.1/PRE.2. A implementação inclui:

- CHECK no banco: somente os sete blocos, núcleo obrigatório, lista unidimensional,
  sem elementos nulos nem repetições. A API não é a única defesa.
- `privado.alterar_bloco(text, boolean)` confere `privado.papel_atual()`, nunca
  `app.papel`, e transforma a coluna num único UPDATE preso ao espaço transacional.
- Testes negativos de produção e ambiente ausente: API técnica responde 404
  inclusive antes da sessão; disponibilidade do menu vem do servidor.
- Contexto local antigo sem configuração continua fechado. O booleano de
  disponibilidade validado pelo servidor é preservado separadamente para manter
  a prova offline já existente da FUN.10; não inclui marca ou telefone.
- Função pura compartilhada em `src/lib/blocos.ts`, reexportada pelo núcleo,
  seguindo `lib/papeis.ts`. O navegador não importa a árvore do servidor.
- E2E novo reutiliza o servidor PGlite de `e2e/fila.spec.ts`, sem duplicar
  infraestrutura ou criar a chamada de negócio.

A lista de opções e os riscos abaixo preservam a motivação do plano original.
A aprovação não libera uso real nem encerra o G0.

## Fora deste desenho

- Chamada funcional, tabela `presencas` e regras de aulas/alunos, de PRE.1/PRE.2.
- Criação de espaço NUC.5; suporte em escola real NUC.9; segundo fator NUC.15.
- Personalização do dicionário NUC.4; versões e edição de pacotes OPR.2.
- Exibição/edição de marca, dependências novas, alteração de CI e segredos.
- Aprovação do G0, autorização de dados reais, merge e publicação em produção.
