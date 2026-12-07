# Decisão: Trocar de turma, encerrar e reabrir matrícula (PES.8)

- **Data:** 2026-11-29
- **Card:** PES.8 (`t_3255b343`), bloco `pessoas`
- **Status:** Aprovada (feito fora da fábrica, no Claude local, em paralelo com a fila da fábrica, sem revisão extra de código)
- **Superfície sensível:** gravação pelo serviço e papel. Sem migration.

## 1. O que entra

- Seção "Matrícula" na ficha (`src/web/ficha-matricula.tsx`), com o termo do dicionário. Mostra cada matrícula ativa com grupo, local e "Desde MM/AAAA".
- **Dono (e Rahz):**
  - "Trocar de turma": grupo, sem oferecer o atual, e data, com hoje como padrão.
  - "Encerrar": motivo da lista do pacote, sem "troca de turma", data de saída e observação opcional, com "Confirmar saída".
  - Para quem não tem matrícula ativa, "Reabrir matrícula", com o grupo da última matrícula encerrada já escolhido.
- **Equipe:** vê a seção sem os botões. A API já recusava com 403 (PES.3); o teste confere as três rotas.
- Usa as rotas e os serviços do PES.3 (`trocar-grupo`, `encerrar`, `reabrir`). Depois de salvar, a ficha recarrega e a linha do tempo mostra "Mudou de turma", "Saiu de ..." ou "Voltou para ...".
- A ficha (`GET /api/pessoas/:id/ficha`) passou a mandar o `grupoId` de cada matrícula ativa e o `ultimoGrupoId` (o da matrícula encerrada mais recente).

## 2. Decisões

- A seção fica na própria tela da ficha, e não como encaixe: ela é do bloco dono da ficha e tem formulário, e os encaixes só mostram cartões com link.
- O padrão das datas é o dia do aparelho. O servidor continua conferindo no fuso do espaço (a troca recusa data anterior a hoje).
- Arquivo separado para a seção, para encostar o mínimo na `ficha.tsx`, que os outros cards da ficha (PES.7, NIV.2, PRE.7, NUC.11 e DOC.3) também vão tocar.

## 3. Testes

- `src/encaixes/ficha.test.ts` (PES.8):
  - critério 1: a troca mostra o grupo novo e "Mudou de turma";
  - critério 2: encerrar com saída em 30/11 tira o aluno dos ativos e da chamada das aulas depois da data, e o mantém antes;
  - critério 3: reabrir abre matrícula nova e mantém a antiga no histórico;
  - critério 4: a equipe recebe 403 nas três rotas.
- `src/web/ficha-matricula.test.tsx` e `e2e/matricula.spec.ts` (375 px, fonte em 200%). O e2e usa o relógio real, porque a tela usa o dia do aparelho.
- Mutação: mostrar os botões para a equipe quebra dois testes da tela; perder o `ultimoGrupoId` quebra o teste do servidor.
