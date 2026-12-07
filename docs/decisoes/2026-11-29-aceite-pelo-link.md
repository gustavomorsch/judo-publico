# Decisão: Aceite pelo link (DOC.2)

- **Data:** 2026-11-29
- **Card:** DOC.2 (`t_15c11e95`), bloco `documentos`
- **Status:** Aprovada (feito fora da fábrica, no Claude local, sem revisão extra de código)
- **Superfície sensível:** rota pública, token, papel público do banco, RLS e dados de criança.

## 1. O que entra

- **Finalidade `aceite`** nos links pessoais (migration `0060`, CHECK de `links_acesso`). Vale 30 dias: `gerarLink` usa 30 por padrão e recusa prazo maior.
- **`POST /api/publico/link`** (já existia): na finalidade `aceite`, a mesma transação devolve `aceite: { escola, criancas: [{ id, primeiroNome, pendentes: [{ termoVersaoId, titulo, versao, texto }] }] }`. Só aparecem as crianças com termo obrigatório cuja versão vigente ninguém aceitou por elas. Com o bloco documentos desligado, o link responde como inválido.
- **`POST /api/publico/aceite`** (nova, pública, mesmo limite por IP do link): `{ token, criancaId, termoVersaoId }`. Resolve o link de novo, exige finalidade `aceite`, a versão vigente de um termo obrigatório e uma criança do responsável, e grava com `canal = 'link'` e `aceito_por` = o responsável do link. Repetir devolve a hora do primeiro aceite. Link inválido, vencido, de outra finalidade ou com bloco desligado: 404 igual ao de link inválido. Termo que mudou: 409.
- **Página `/l/:token`**: nome da escola, "Termos para aceitar", uma seção por criança (primeiro nome) com o texto e o botão "Li e aceito". Depois: "Aceite registrado em 19/11/2026 14:30". Sem nada pendente: "Tudo certo: nenhum termo pendente".
- **Rota de demonstração** `POST /api/demo/links` aceita `finalidade: 'aceite'` (só desenvolvimento e teste). O envio real pela ficha vem no DOC.3.

## 2. Papel `app_publico` (migration `0061`)

- `privado.criancas_do_link()` devolve só id e primeiro nome das crianças do responsável do link. `app_publico` continua sem acesso às tabelas `pessoas` e `relacoes`.
- `privado.espaco_do_link()` devolve o nome da escola e se o bloco documentos está ligado; `privado.e_dependente_do_link(id)` sustenta as políticas.
- `termos` e `termo_versoes`: SELECT só do espaço do link, e só com link resolvido.
- `aceites`: SELECT dos aceites das crianças do responsável (inclusive os do outro responsável, para saber o que já está aceito); INSERT só com `aceito_por` = responsável do link, criança dependente dele, canal `link` e espaço do link. Sem UPDATE e sem DELETE.
- A hora do aceite segue sendo a do banco (gatilho do DOC.1), e a FK para `relacoes` continua valendo.
- Sem evento em `eventos`: o próprio aceite é o registro, e `app_publico` não grava eventos.

## 3. Testes

- `src/blocos/documentos/aceite-link.test.ts`: prazo de 30 dias, critérios 1 a 3 pela rota (escola, primeiro nome, aceite, repetição, versão 2, criança alheia), critério 4 no banco como `app_publico` e critério 5 (vencido, outra finalidade, bloco desligado).
- Isolamento: `termos`, `termo_versoes` e `aceites` entram como tabelas do `app_publico`; o motor grava o aceite de prova pelo link da Clara, que tem dependentes.
- `src/web/aceite-link.test.tsx` e `e2e/aceite-link.spec.ts` (375 px, fonte em 200%).
- Mutação: abrir a política de INSERT quebra o critério 4; aceitar versão antiga quebra o 3.

## 4. Revisão do Codex (29/11)

O Codex revisou o PR e não achou falha grave. Achou uma de gravidade média, corrigida aqui:

- **Corrida entre publicar e aceitar:** o serviço conferia que a versão era a vigente e depois gravava. Se a escola publicasse a versão seguinte no meio, o aceite da antiga entrava como sucesso, e a criança continuava pendente. Agora quem garante é o banco (migration `0063`): publicar uma versão (gatilho em `termo_versoes`) e gravar um aceite (gatilho em `aceites`) pegam a mesma trava do termo (`pg_advisory_xact_lock(4201, hashtext(termo_id))`). Depois da trava, o aceite só entra se a versão for a de número mais alto, para qualquer papel (erro `23514`, que a rota devolve como 409 "termo indisponível"). O serviço deixou de conferir a vigência por conta própria e grava em savepoint.
- **30 dias também no banco** (migration `0062`): o CHECK de `links_acesso` limita a finalidade `aceite` a 30 dias; as demais continuam em 90.
- Ficou como está: 404 e 409 distinguem token inválido de aceite recusado com token válido. Isso só confirma um token inteiro já conhecido e não ajuda a adivinhar os 256 bits.
- Teste: como o PGlite tem uma conexão só, a corrida não se encena. O teste prova as três peças: o banco recusa a versão antiga depois da nova (como `app_publico` e como dono da tabela), publicar e aceitar pegam a trava, e a recusa chega à tela como 409. Mutação: tirar a trava da publicação ou a conferência do gatilho quebra os testes.

## 5. Ajuste fora do card

`e2e/chamada.spec.ts` (PRE.2) esperava o bloco "Sáb, 28/11" fixo e quebrou com a virada do dia. Os rótulos agora saem de `formatarCabecalhoDia` sobre o dia real em que o teste roda.
