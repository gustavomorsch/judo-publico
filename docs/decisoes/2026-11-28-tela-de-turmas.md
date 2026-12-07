# Decisão: Tela de turmas (AGD.3)

- **Data:** 2026-11-28
- **Card:** AGD.3 (`t_38be081c`), bloco `agenda`
- **Status:** Implementada fora da fábrica (Claude local), aguardando o merge do Gustavo
- **Superfície sensível:** papel e gravação pelo serviço. O card não tem migration nem rota nova.

## 1. Escopo

Tela `/grupos`, que no pacote de artes marciais se chama "Turmas" pelo dicionário:

- **Por local** (a visão padrão): as turmas agrupadas pelo local, com os locais em ordem alfabética e, dentro de cada um, as turmas em ordem de horário. Cada turma mostra "Ter e Qui, 17h00", a faixa etária e a ocupação: "18 de 25 alunos", ou "18 alunos" quando não há capacidade.
- **Semana:** de segunda a domingo, cada dia com as turmas em ordem de horário. Dia sem turma mostra "Sem turmas".
- **Criar e editar, só para o dono e a rahz:** chips de dia, de horário (07h00, 08h00, 09h00, 17h00, 18h00, 19h00 e 20h00, mais um campo para outro horário), de duração (45, 60 e 90 min, mais o campo) e de idade (4 a 5, 6 a 9, 10 a 13, 14 a 17, a partir de 18 e qualquer idade, mais os campos de mínima e máxima). A capacidade é opcional.
- **A equipe só vê.**

**Fora do escopo:** lista de espera e exceções de calendário (do card); encerrar turma, que continua na demonstração do AGD.2.

## 2. Gravação

A tela usa as rotas que já existem desde o AGD.2: `POST /api/grupos` e `PATCH /api/grupos/:id`, com papel mínimo dono. Nenhuma regra de gravação mudou.

## 3. Ocupação

- `GET /api/grupos` ganha o campo `ativos` em cada turma (é um acréscimo, compatível com quem já usa a rota).
- **A agenda não lê `public.vinculos`.** O bloco de pessoas oferece `contarVinculosAtivosPorGrupo(tx, espacoId, agoraIso)`, que faz **uma consulta agregada** (`group by grupo_id`) com a mesma regra de matrícula ativa do PES.3: começou até hoje e não terminou, no dia local do espaço.
- `listarGrupos` chama essa contagem dentro da mesma transação da lista. São sempre duas consultas, qualquer que seja o número de turmas, e há teste que confere isso.

## 4. Implantação

O passo `agenda.grupos` agora aponta para `/grupos`, sem `linkDemo`: o link aparece também fora do modo de demonstração.

## 5. Testes

- **`src/blocos/agenda/ocupacao.test.ts`:** cobre a contagem por turma (matrícula encerrada e futura não contam), a virada de dia no fuso, a equipe vendo o mesmo número, o isolamento entre espaços e a consulta agregada única com várias turmas.
- **`src/lib/grupos.test.ts`:** cobre os formatos "Ter e Qui, 17h00" e a faixa etária.
- **`src/web/grupos.test.tsx`:** cobre o menu, o agrupamento por local, os critérios 1 a 4, a edição, o formulário sem dia, a equipe só lendo, os estados vazio e erro e o bloco desligado.
- **`e2e/turmas.spec.ts`:** testa em 375 px o roteiro "Como testar" do card ("Adulto, Sede, Seg e Qua 19h" e a segunda-feira na visão Semana) e a equipe só lendo.
