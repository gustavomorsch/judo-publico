# Decisão: Cadastro rápido (PES.4)

- **Data:** 2026-11-28
- **Card:** PES.4 (`t_8ad93073`), bloco `pessoas`
- **Status:** Aprovada (feito fora da fábrica, no Claude local, sem revisão extra de código)
- **Superfície sensível:** RLS de `public.vinculos` (inserção), autorização de rotas e migration.

## Decisão do Gustavo

A equipe (por exemplo, o professor auxiliar) também abre matrícula. Encerrar, reabrir e trocar de grupo continuam só com `dono` e `rahz`.

## 1. O que entra

1. **Tela `/clientes/novo`** (carregada sob demanda, botão "Novo aluno" no topo da lista): nome, data de nascimento, grupo e telefone do responsável. Grupos compatíveis com a idade vêm primeiro; os demais aparecem com "(fora da idade)". "Mais informações" guarda o campo "Veio de".
2. **Busca pelo telefone** (`GET /api/pessoas/responsavel-por-telefone`, equipe): com 10 dígitos ou mais e 400 ms sem digitar, mostra quem já tem esse telefone e de quem é responsável. "Ligar a X" usa a pessoa existente com um toque; sem resultado, a tela pede nome e relação do responsável novo.
3. **Cadastro numa transação** (`POST /api/pessoas/cadastro-rapido`, equipe): responsável (novo ou existente), criança, relação (contato principal e financeiro) e matrícula. Qualquer recusa desfaz tudo; em erro a tela mantém o que foi digitado.

## 2. Regras

- Responsável novo com telefone que já existe no espaço: 409, para a tela oferecer ligar à pessoa existente em vez de duplicar.
- Responsável existente sem tipo informado herda o tipo da primeira relação dele (contato principal primeiro); sem relação anterior, 400 pedindo o tipo.
- A matrícula usa as mesmas regras do PES.3 (`abrirVinculoNaTransacao`, extraída de `abrirVinculo`): grupo ativo, conflito de período e aviso de capacidade sem bloquear.
- Ids de outro espaço (grupo ou responsável) dão 404.

## 3. Migration `0057_vinculos_insercao_equipe.sql` (customizada)

Recria a política `vinculos_insert` aceitando `equipe`, `dono` e `rahz`, sempre no espaço ativo. A política de UPDATE não muda. As rotas de reabrir, encerrar e trocar de grupo seguem com papel mínimo `dono`.

## 4. Trava do grupo

`buscarGrupoNoEspaco` deixou de usar `FOR KEY SHARE`. Sob RLS, a trava aplica a política de UPDATE de `grupos` (só `dono` e `rahz`) e o grupo sumia para a equipe. A chave estrangeira composta de `vinculos` já trava a chave do grupo ao inserir, então a proteção contra apagar o grupo no meio da transação continua.

## 5. Testes

- `src/blocos/pessoas/cadastro-rapido.test.ts`: os quatro registros (CA1), busca e ligação ao responsável existente (CA2), desfazer tudo quando a matrícula é recusada (CA3), telefone repetido, herança do tipo, isolamento entre espaços e HTTP da equipe (cadastra, mas recebe 403 ao encerrar).
- `src/web/cliente-novo.test.tsx`: ordem por idade, `inputMode="tel"`, erro que preserva o digitado, ligação com um toque.
- `e2e/cliente-novo.spec.ts` (375 px): equipe cadastra "Bia Exemplo" com o telefone da Clara, sem rolagem horizontal, também com fonte em 200%.
- Mutação: trocar o desfazer por um retorno simples quebra o CA3; tirar `equipe` da política quebra três testes.

## 6. Pendência fora do escopo

`pessoas.test.ts` ("atualiza atualizado_em por gatilho") falha às vezes na suíte completa: o próprio gatilho sobrescreve o carimbo antigo forçado no teste, e as duas gravações podem cair no mesmo milissegundo. É anterior a este card (20/11) e passa quando roda sozinho.
