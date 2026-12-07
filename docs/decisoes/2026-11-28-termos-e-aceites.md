# Decisão: Termos com versão e aceites (DOC.1)

- **Data:** 2026-11-28
- **Card:** DOC.1 (`t_68d5f018`), bloco `documentos`
- **Status:** Aprovada (feito fora da fábrica, no Claude local, sem revisão extra de código)
- **Superfície sensível:** migration, RLS e registro com valor legal (consentimento).

## Decisão do Gustavo

O aceite vem só do próprio responsável, pelo link no celular (DOC.2). Não há registro manual de aceite pela equipe ou pelo dono (nem "presencial"). Por isso o `app_usuario` só lê `aceites`; a inserção fica para a política do papel `app_publico` no DOC.2. Isso troca a nota de 27/11, que previa SELECT e INSERT para o `app_usuario`.

## 1. Tabelas (`0058`, gerada pelo Drizzle Kit)

- `termos` (tipo, título, obrigatório): um termo de cada tipo por espaço, exceto `outro` (índice único parcial). Tipos: `consentimento_dados`, `uso_imagem`, `mensagens`, `viagem`, `outro`.
- `termo_versoes` (versão, texto, publicada_em): UNIQUE `(espaco_id, termo_id, versao)`, texto de 1 a 20.000 caracteres sem espaços nas pontas.
- `aceites` (termo_versao_id, aceito_por, em_nome_de, aceito_em, canal): canal só `link`; UNIQUE por versão, criança e responsável.
- **Critério 4:** FK composta `aceites(espaco_id, em_nome_de, aceito_por)` para `relacoes(espaco_id, pessoa_id, relacionada_id)`, ligada em `src/servidor/esquema.ts` (sem ciclo entre blocos). A relação é dirigida: a criança não aceita em nome do responsável.

## 2. RLS e gatilhos (`0059`, customizada)

- Leitura dos três para membros do espaço ativo.
- `termos` e `termo_versoes`: INSERT só `dono` e `rahz` (o gancho de criação roda como `rahz` no espaço novo).
- `aceites`: só SELECT para o `app_usuario`.
- Nenhuma das três recebe UPDATE nem DELETE; `REVOKE` também do `app_publico`, `app_auth` e `app_sistema`.
- `aceito_em` e `publicada_em` são sempre a hora do banco: gatilho `BEFORE INSERT` sobrescreve qualquer valor enviado, para qualquer papel.
- `impedir_troca_de_espaco` como defesa extra, como em `progressoes`.

## 3. Serviço e rotas

- `GET /api/documentos/termos` (equipe): termos com a versão vigente.
- `POST /api/documentos/termos/:id/versoes` (dono): publica a próxima versão. Recusa texto igual ao vigente (409) para não deixar todos pendentes por engano. Duas publicações simultâneas caem na UNIQUE e viram 409. O evento `documentos.versao_publicada` leva só `termoId` e `versao`, sem texto nem título.
- `GET /api/documentos/pessoas/:pessoaId/situacao` (equipe): `situacaoAceites`, os termos obrigatórios com `pendente` quando nenhum responsável aceitou a versão vigente em nome da pessoa.
- Não há rota para alterar ou apagar aceite (critério 2).

## 4. Pacote e tela

- O pacote de artes marciais traz "Consentimento para os dados da criança", obrigatório, com texto base em `src/pacotes/artes-marciais/termos.ts`. **Pendência F-8:** revisar o texto com alguém de direito antes da produção.
- `aoCriarEspacoDocumentos` grava o termo e a versão 1 na criação do espaço (critério 1).
- Configurações > Termos (dono): lê o texto vigente e publica uma versão nova com confirmação ("Todos os responsáveis vão precisar aceitar a versão N").
- Seed: termo nos espaços A e B; Clara aceitou a versão 1 por Gabriel (Davi pendente); no espaço B, Pedro aceitou por Sofia.

## 5. Fora do escopo

A página do link (DOC.2), a lista de pendências (DOC.3) e os demais termos (DOC.4). A situação vale para qualquer pessoa do espaço; quem precisa do consentimento (crianças) fica para o DOC.3 decidir na lista.

## 6. Testes

- `src/blocos/documentos/documentos.test.ts`: pacote, critérios 1 a 4, RLS (app_usuario não altera, apaga nem insere aceites, nem forjando o papel), unicidades e rotas.
- `src/web/termos.test.tsx` e `e2e/termos.spec.ts` (375 px, fonte em 200%).
- Isolamento: `termos` e `termo_versoes` entram como graváveis; `aceites` como só leitura.
- Mutação: tirar o gatilho de `aceito_em` quebra o critério 2; tirar a FK de relação quebra o 4; marcar pendente só quando nunca houve aceite quebra o 3.
