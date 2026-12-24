# Decisão: Listas salvas (PES.10)

- **Data:** 2026-12-24
- **Card:** PES.10 (`t_bdbe0560`), bloco `pessoas`
- **Status:** proposta (implementação local para revisão independente)
- **Superfície sensível:** migrations (`0126` e `0127`), RLS e papel mínimo das rotas.
- **Base:** AUT.2 em `c4097161734174d39daed184f624a10e7a365da0` (já contém AGD.7, RET.2 e DOC.4). A primeira versão, sobre `f0d6308`, foi aprovada na revisão no SHA `af1e697`.
- **Relacionadas:** PES.5 (`2026-11-28-lista-e-busca-de-alunos.md`), EQP.2 (alocações), COM.8, VND.10 e EVT.2 (vão usar a lista).

## 1. Contexto

Um filtro usado com frequência vira uma lista com nome, que depois serve de público para avisos e campanhas. A tabela `segmentos` guarda os filtros, nunca as pessoas: quem faz parte é calculado na hora de usar.

## 2. Decisões

### 2.1 Mesma consulta da tela

As condições SQL de `listarPessoasFiltradas` saíram para `montarCondicoesPessoas`, sem mudar o que a tela faz. A tela e `membrosDoSegmento` usam a mesma função, e um teste compara os membros da lista com as duas páginas da tela (95 pessoas). Na tela, abrir uma lista troca os filtros do endereço pelos dela.

### 2.2 Filtro que deixou de valer bloqueia a lista

Regra única: a lista só pode ser usada enquanto cada filtro ainda puder ser escolhido na tela.

| Situação | Motivo devolvido |
| --- | --- |
| Bloco do filtro desligado (`niveis`; `agenda` para turma e local) | `bloco_desligado` |
| Turma encerrada, local ou faixa desativados, ou item não visível para quem pede | `valor_indisponivel` |
| Campo desconhecido, valor fora do formato ou filtro que o servidor não conhece mais | `filtro_invalido` |

Com qualquer problema, `membrosDoSegmento` responde `409` e não devolve ninguém. A tela mostra qual filtro causou o problema e não troca os filtros. Se quem chama o serviço esquecer de passar os blocos ligados ou os filtros externos, o resultado também é a recusa, nunca um público maior.

Alternativas descartadas: ignorar o filtro (aumenta o público sem avisar) e apagar a lista sozinha (o dono perde o registro do que existia).

O contrato `FiltroListaPessoas` ganhou `valorDisponivelSql`, implementado em `src/blocos/niveis/filtros.ts`. Todo filtro novo de outro bloco precisa dizer quando o valor ainda vale.

### 2.3 A busca por nome não é salva

A lista aceita turma, local, situação, idade e faixa. A busca digitada fica de fora: guardaria nome de pessoa dentro da lista, visível para toda a equipe e fora do alcance da exclusão de dados do titular. Com a busca preenchida, a tela pede para limpá-la antes de salvar, para a lista não sair diferente do que está na tela.

### 2.4 Papéis

- Criar e apagar: `dono` (e `rahz`), na rota, no serviço e na RLS. A equipe recebe `403`.
- Ver e abrir: `equipe`. Ela já usa esses filtros na tela, e o resultado continua limitado às turmas em que está alocada. Uma lista de turma que ela não acessa aparece como não disponível.
- `membrosDoSegmento`: só `dono` (e `rahz`). A equipe receberia parte das pessoas e o público sairia incompleto sem ninguém perceber.

### 2.5 Tabela

- Sem edição: não há permissão de `UPDATE` nem `atualizado_em`. Para mudar, apaga e salva de novo.
- Nome único por espaço, sem diferenciar maiúscula. Também evita lista dobrada por toque duplo.
- `criado_por` vem da sessão e a RLS confere.
- Os eventos `pessoas.segmento_criado` e `pessoas.segmento_apagado` levam só o ID e os nomes dos campos filtrados.

## 3. Critérios e evidências

| Critério | Evidência |
| --- | --- |
| 1. Salvar e aparecer no menu | `segmentos.test.ts` (CA1), `clientes.test.tsx` (CA1), `e2e/clientes.spec.ts` |
| 2. Mostra quem atende hoje | `segmentos.test.ts` (CA2, com faixa concedida depois), `clientes.test.tsx` (CA2) |
| 3. Aparece no aviso segmentado | **Pendente do COM.8.** Entregue e testado o serviço: `listarSegmentos` e `membrosDoSegmento`, no `index.ts` |
| 4. Apagar não apaga aluno | `segmentos.test.ts` (CA4), `clientes.test.tsx` (CA4), `e2e/clientes.spec.ts` |

O isolamento foi testado com dono A, equipe A, dono B e o membro dos dois espaços, também com gravação direta no banco.

Os testes com o volume de 500 alunos (`segmentos.test.ts` e `e2e/clientes.spec.ts`) rodam `analyze` depois do seed. O PGlite não tem autovacuum e, sem estatísticas, o filtro por turma levava cerca de 0,9 s em vez de 0,03 s, tanto na base quanto neste card. Com o Mac carregado, isso estourava o tempo dos testes. Nenhuma asserção nem limite mudou.

## 4. Para quem usar o serviço

`membrosDoSegmento(executar, contexto, segmentoId, { blocosLigados, filtrosExternos, agora })` devolve `{ segmento, membros: [{ id, nome }] }`, sem página. Os membros são as pessoas que a tela mostraria: sem a situação "Ativos", entram também ex-alunos e responsáveis cadastrados. O COM.8 ainda precisa chegar ao contato principal de cada um e juntar irmãos.

## 5. Decisões para o Gustavo

1. **Busca por nome fora da lista salva.** O card fala em "os mesmos filtros da lista de alunos". Recomendo manter fora, pelo motivo da seção 2.3.
2. **Turma encerrada bloqueia a lista.** Isso impede usar uma lista salva de ex-alunos de uma turma que acabou. Recomendo manter por segurança e rever no VND.10, se fizer falta.
3. **A equipe vê os nomes das listas.** O nome é texto livre do dono: não convém escrever nele algo que a equipe não deva ler.
4. **Lista sem "Ativos" inclui responsáveis e ex-alunos.** É o que a tela já faz. No COM.8, vale mostrar a contagem antes do envio.
5. **Demonstração.** A lista "Todos com faixa amarela" foi semeada só com o filtro de faixa (por isso o "Todos": inclui quem não é aluno ativo), porque o aluno de faixa amarela da demonstração não tem matrícula aberta e a lista com "Ativos" abriria vazia.

## 6. Ordem de merge

Este card entra depois do AUT.2, que usa as migrations `0124` e `0125`. As deste card foram geradas de novo como `0126_segmentos` e `0127_rls_segmentos`, com o mesmo SQL aprovado na revisão, e nenhuma migration anterior mudou. Com a tabela `segmentos`, o schema `public` passa de 48 para 49 tabelas verificadas.

Se outra migration entrar antes, apague as deste card da pasta `drizzle/` (SQL, snapshot e linhas do journal), rode `pnpm db:gerar --name segmentos`, recrie a de RLS com `drizzle-kit generate --custom --name rls_segmentos`, cole o mesmo SQL e atualize o número do snapshot em `tests/banco/esquema.test.ts` e as contagens de tabelas.
