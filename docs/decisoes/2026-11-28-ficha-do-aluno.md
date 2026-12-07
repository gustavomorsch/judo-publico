# Decisão: Ficha do aluno (PES.6)

- **Data:** 2026-11-28
- **Card:** PES.6 (`t_245f5213`), bloco `pessoas`
- **Status:** Aprovada (feito fora da fábrica, no Claude local, sem revisão extra de código)
- **Superfície sensível:** leitura de vários blocos e papel. Sem migration.

## 1. O que entra

- **Rota `GET /api/pessoas/:id/ficha`** (equipe), em `src/servidor/app.ts`: monta a ficha numa transação de leitura com `montarFicha` (`src/encaixes/ficha.ts`). Fica fora de `src/blocos/` porque junta pessoas, os encaixes de todos os blocos e os descritores (mesmo motivo do `/api/hoje`). Pessoa fora do espaço ativo dá 404, inclusive para o membro dos dois espaços com o outro ativo (critério 5).
- **Cabeçalho:** nome, idade no fuso do espaço, matrículas ativas (grupo e local) e a situação. "Ativo desde" é o início do período contínuo que chega até hoje: uma troca de grupo (fim de um vínculo no mesmo dia, ou no seguinte, do início do outro) não reinicia a data. Sem matrícula ativa: "Inativo, saiu em MM/AAAA" (`calcularSituacaoFicha`, em `src/lib/ficha.ts`).
- **Responsáveis:** tipo de relação, telefone, "Contato principal" e os botões "WhatsApp" (`https://wa.me/<dígitos>`) e "Ligar" (`tel:+<dígitos>`) (critério 2). A própria pessoa com telefone ganha os mesmos botões no cabeçalho.
- **Seções dos blocos:** encaixes da tela `ficha` (NUC.6), filtrados por bloco ligado e papel antes de consultar, cada um em savepoint. Uma seção que falha vira o cartão "Não foi possível carregar esta parte" e o resto aparece (critério 4). Nenhum bloco tem seção ainda: PES.7, PES.8, NIV.2, PRE.7, NUC.11 e DOC.3 acrescentam as suas.
- **Linha do tempo:** `nucleo.linhaDoTempo` (50 mais recentes, do mais novo ao mais antigo), com o nome de quem fez (`membros.nome`) e uma frase por evento (critério 3).

## 2. Frases da linha do tempo (`descreverEvento`)

Cada bloco exporta um `DescritorEventos` com os tipos dele; o registro fica em `src/encaixes/ficha.ts`. Os nomes (grupo, local, responsável, nível) são lidos na hora pelos ids do evento, porque o evento nunca guarda nome. Termos de nicho vêm do dicionário.

- pessoas: "Cadastro feito", "Cadastro atualizado: telefone e nome", "Responsável ligado: Clara Exemplo (Mãe)", "Entrou em Infantil 6 a 9 (Colégio X)", "Voltou para ...", "Saiu de ...: Mudou de cidade", "Mudou de turma: Infantil 6 a 9 (Colégio X) para Juvenil (Sede)". A abertura do vínculo novo que a troca grava junto fica escondida, para não repetir.
- niveis: "Faixa Amarela".
- presenca: "Falta na aula de 12/11" (dia da aula, não do envio).
- equipe: "Entrou na equipe como professor", "Saiu da equipe".
- Tipo sem descritor, ou descritor que falha (também em savepoint): "Registro no histórico".

## 3. Tela

`/clientes/:id`, carregada sob demanda. O nome na lista de alunos abre a ficha, e o fim do cadastro rápido ganhou "Abrir ficha". As seções usam o mesmo cartão do Hoje (`CartaoHoje`, agora exportado).

## 4. Fora do escopo

Paginação da linha do tempo (só os 50 mais recentes por enquanto) e as seções de cada bloco (cards da leva 7).

## 5. Testes

- `src/encaixes/ficha.test.ts`: `calcularSituacaoFicha` (inclui "ativo desde 03/2024" com troca no meio), critérios 1 a 3 pela rota (troca de grupo e graduação reais), critério 4 com encaixe e descritor que falham, encaixe só de dono e bloco desligado que não rodam, e critério 5.
- `src/web/ficha.test.tsx` e `e2e/ficha.spec.ts` (375 px, fonte em 200%).
- Mutação: tirar o savepoint da seção quebra o critério 4; mostrar a abertura gravada pela troca quebra o 3.
