# Decisão: Feriados e recessos por local (AGD.8)

- **Data:** 2026-12-25
- **Card:** AGD.8 (`t_c4fe238c`), bloco `agenda`
- **Status:** Implementado localmente, aguardando revisão independente local
- **Superfície sensível:** primeira tabela global do `public`, RLS, função `SECURITY DEFINER` que grava em `espacos`, migrations `0128` a `0130`
- **Relacionadas:** AGD.1 (locais), AGD.4 (geração de aulas), AGD.9 (aplicar o calendário às aulas), DIN.11 (férias e pausas na cobrança).

## 1. Objetivo

Cada espaço vê os feriados que valem onde ele fica, marca os dias em que tem aula mesmo sendo feriado e cadastra férias, recessos e horários especiais por local. Este card só cadastra e mostra: nenhuma aula é criada, cancelada ou alterada.

## 2. Decisões para o Gustavo

1. **Datas de 2027 e 2028 vêm das leis, não de um calendário oficial publicado.** A portaria federal de 2026 foi lida. A de 2027 não foi encontrada até 25/12/2026, e a de 2028 ainda não existe. Vale conferir a de 2027 quando sair.
2. **Paixão de Cristo entrou como feriado nacional.** Não há lei federal que a declare nacional (a Lei 9.093/1995 a trata como feriado religioso municipal), mas a portaria federal a lista como feriado nacional.
3. **Ponto facultativo ficou fora.** Segunda-feira de Carnaval, Quarta-feira de Cinzas, véspera de Natal e de Ano-Novo e emendas não aparecem. A terça-feira de Carnaval e Corpus Christi aparecem porque são feriados estaduais no RJ, por lei. Quem não tem aula num facultativo cadastra o período.
4. **O que não foi possível ler na fonte primária.** Os textos das leis estaduais 5.198/2008, 5.243/2008 e 4.007/2002 não abriram no site da Alerj; foram confirmadas por citações do TJRJ e do STF. A lei municipal 5.146/2010 foi lida no LegisWeb, não no Diário Oficial.
5. **Espaço que já existe começa sem estado e cidade.** Mostra só os feriados nacionais, com um aviso na tela, até o dono escolher. Nada foi preenchido por migration, para não supor onde cada escola fica.
6. **Só o Rio tem feriados estaduais e municipais.** Qualquer estado pode ser escolhido, mas a tela avisa que ainda não há feriados dele. Cidade, só Rio de Janeiro ou "Outra cidade".
7. **O feriado com aula sai da lista e vai para um quadro separado**, "Datas em que vocês têm aula", para o dono poder desfazer.
8. **Períodos sobrepostos são aceitos.** Férias do colégio dentro de um recesso geral é caso comum. A tela mostra "Coincide com: ...". Só é recusada a repetição exata (mesmo local, início e fim).
9. **Período não se edita: apaga e cadastra de novo.** Na AGD.9, criar cancela aulas e apagar as recria. Editar exigiria uma terceira regra.
10. **Só o dono (e a Rahz) abre a tela.** A equipe não vê o calendário por enquanto. O banco já deixa a equipe ler, para a agenda poder mostrar o motivo depois.
11. **"Horário especial" é só cadastro.** Nenhuma regra foi criada para ele.
12. **Dependências novas:** nenhuma.

## 3. Feriados carregados

51 linhas, 17 por ano, de 2026 a 2028.

| Abrangência | Feriado | Base |
| --- | --- | --- |
| Nacional | 01/01, 21/04, 01/05, 07/09, 02/11, 15/11, 25/12 | Lei 662/1949, com a redação da Lei 10.607/2002 |
| Nacional | 12/10, Nossa Senhora Aparecida | Lei 6.802/1980 |
| Nacional | 20/11, Zumbi e Consciência Negra | Lei 14.759/2023 |
| Nacional | Paixão de Cristo | Portaria MGI 11.460/2025 (ver decisão 2) |
| Estadual (RJ) | Terça-feira de Carnaval | Lei 5.243/2008 |
| Estadual (RJ) | 23/04, São Jorge | Lei 5.198/2008 |
| Estadual (RJ) | Corpus Christi | Lei 11.002/2025 |
| Estadual (RJ) | 20/11, Consciência Negra | Lei 4.007/2002 |
| Municipal (Rio, IBGE 3304557) | 20/01, 23/04 e 20/11 | Lei 5.146/2010, art. 8º |

| Datas móveis | 2026 | 2027 | 2028 |
| --- | --- | --- | --- |
| Páscoa (referência) | 05/04 | 28/03 | 16/04 |
| Terça-feira de Carnaval (47 dias antes) | 17/02 | 09/02 | 29/02 |
| Paixão de Cristo (2 dias antes) | 03/04 | 26/03 | 14/04 |
| Corpus Christi (60 dias depois) | 04/06 | 27/05 | 15/06 |

Fontes consultadas:

- Portaria MGI 11.460/2025, feriados e pontos facultativos de 2026: https://www.in.gov.br/web/dou/-/portaria-mgi-n-11.460-de-29-de-dezembro-de-2025-678388627 (lida em cópia em PDF republicada pela UFG).
- Leis federais no site do Planalto.
- Corpus Christi: Lei 11.002/2025, validada pelo STF na ADI 7898: https://noticias.stf.jus.br/postsnoticias/stf-valida-criacao-de-feriado-de-corpus-christi-no-estado-do-rio-de-janeiro/
- São Jorge: lei considerada constitucional na ADI 4092: https://portal.stf.jus.br/noticias/verNoticiaDetalhe.asp?idConteudo=512988
- Carnaval: a ADI 4131, contra a Lei 5.243/2008, não foi conhecida, com trânsito em julgado em 25/10/2018 (andamento no site do STF). A lei segue em vigor.
- Calendário de 2026 do TJRJ: https://www.tjrj.jus.br/documents/d/portal-conhecimento/suspensao-prazos-comarca-capital-e-2a-inst_2026_seesc
- Lei municipal 5.146/2010, no LegisWeb.

Duas datas têm mais de um feriado no Rio: 23/04 (estadual e municipal) e 20/11 (nacional, estadual e municipal). A tela mostra uma linha por data, com todos os nomes.

## 4. Decisões técnicas

### 4.1 Tabelas

- `feriados` é global: sem `espaco_id`, sem RLS, declarada em `scripts/tabelas-globais.ts`. `app_usuario` só tem `SELECT`; os outros papéis não têm acesso. Um `CHECK` impede abrangência incoerente com estado e município.
- `excecoes_local` e `feriados_ignorados`: RLS com leitura para membros do espaço ativo e `INSERT` e `DELETE` só para dono e Rahz. Sem `UPDATE`, por isso sem `atualizado_em`. O gatilho de `espaco_id` fixo existe mesmo assim.
- `feriados_ignorados` guarda só a data: marcar 20/11 vale para os três feriados do dia, e só naquele ano.
- `espacos` ganhou `uf` e `municipio_ibge`, nulos.

### 4.2 Gravar a localização

`espacos` continua sem `UPDATE` para `app_usuario`. A gravação passa por `privado.definir_localizacao_espaco`, que lê o espaço da transação, confere o papel com `privado.papel_atual()` e muda só as duas colunas. É o mesmo desenho de `privado.alterar_dicionario`. Um `GRANT UPDATE` por coluna foi testado e descartado: o `CHECK` do dicionário chama uma função que `app_usuario` não pode executar, e seria preciso abrir mais permissão.

### 4.3 Validação

- Fim antes do início é recusado na tela, na rota (400) e no banco (`CHECK`). O período tem no máximo 366 dias.
- "Temos aula neste feriado" numa data que não é feriado para o espaço recebe 404.
- Eventos levam só IDs, datas, tipo, estado e código da cidade. A descrição, que é texto livre, fica fora.

### 4.4 O que a AGD.9 recebe

`listarDiasFechadosNoBanco(tx, espacoId, { localId, inicio, fim })`, exportada pelo `index.ts` da agenda, devolve os dias fechados com os motivos (feriado, ou período com o ID dele). Feriado ignorado não fecha, mas um período "sem aula" no mesmo dia continua fechando. Ninguém a usa ainda. A AGD.9 precisa conceder a `app_sistema` a leitura de `feriados`, `excecoes_local` e `feriados_ignorados`, que hoje ele não tem.

### 4.5 Seed

Espaço A no Rio de Janeiro, com "Férias do Colégio X" de 01/07 a 31/07; espaço B sem localização, com um recesso geral de fim de ano. Cada um tem 12/10 marcado como dia com aula. O ano é o do dia em que o seed roda.

## 5. Como refazer as migrations se a `main` andar

Já foi preciso duas vezes, sempre com o mesmo SQL: a DOC.4 (PR 17) entrou na `main` com a `0123`, e as três migrations deste card passaram de `0123` a `0125` para `0124` a `0126`; depois, no lote com a PES.10 e a GES.3, a AUT.2 ficou com `0124` e `0125`, a PES.10 com `0126` e `0127`, e as deste card passaram para `0128` a `0130`. Se acontecer de novo, com `SHA` igual ao commit desta branch:

1. Trazer a `main` nova e, no conflito, ficar com o `drizzle/meta/_journal.json` e os snapshots dela. Apagar os três `.sql` e os três snapshots deste card.
2. `pnpm db:gerar --name agenda_calendario` recria a primeira a partir dos `esquema.ts`.
3. `pnpm exec drizzle-kit generate --custom --name rls_calendario_agd8` e copiar para o arquivo novo o conteúdo de `git show SHA:drizzle/0129_rls_calendario_agd8.sql`.
4. `pnpm exec drizzle-kit generate --custom --name feriados_2026_a_2028` e copiar o conteúdo de `git show SHA:drizzle/0130_feriados_2026_a_2028.sql`. A carga é só um `INSERT` com `ON CONFLICT DO NOTHING`, não depende do número.
5. Atualizar o número do snapshot em `tests/banco/esquema.test.ts` e as contagens em `tests/banco/checar-tabelas.test.ts` e `tests/isolamento/isolamento.test.ts`.

Para carregar anos ou lugares novos: outra migration com o mesmo formato de `INSERT` e, se for estado ou cidade nova, a lista em `src/lib/calendario.ts`. Migration aplicada não se edita.

## 6. Matriz de aceite

| Critério | Prova |
| --- | --- |
| CA1: espaço do Rio mostra feriados nacionais, estaduais e municipais | `src/blocos/agenda/calendario.test.ts` (lista de 2026 inteira, contagem e datas móveis dos três anos) e `e2e/calendario.spec.ts` |
| CA2: "Férias do Colégio X" aparece no calendário daquele local | `calendario.test.ts`, `src/web/calendario.test.tsx` e `e2e/calendario.spec.ts` (aparece no colégio e não na sede) |
| CA3: com "Temos aula neste feriado" em 20/11, o feriado sai do calendário | `calendario.test.ts` (três feriados na data), `calendario.test.tsx` e `e2e/calendario.spec.ts` (continua fora depois de recarregar) |
| CA4: `app_usuario` recebe erro ao gravar em `feriados` | `calendario.test.ts` (`42501` em `INSERT`, `UPDATE` e `DELETE`) |
| Isolamento com os quatro usuários | `calendario.test.ts` e `tests/isolamento/isolamento.test.ts` |
| Equipe recebe 403 em todas as rotas e é barrada no banco | `src/blocos/agenda/agenda.test.ts` e `calendario.test.ts` |

## 7. Fora do escopo

- Aplicar feriados e períodos às aulas (AGD.9).
- Importar calendário de arquivo.
- Regra de aplicação do "horário especial".

## 8. Verificação local

**Lote com PES.10 e GES.3** (branch `claude/lote-pes10-ges3-agd8`): `main` em `a30375af4fff908a8f5b4b58a55793c44f55d8ba`, mais a PES.10 (`313667e6ea9a685bf79aeecf8e04230b9feb5abb`) e a GES.3 (`0cc6163e04668a587c3f15732d91a10de062c0ab`). Sem mudança de comportamento neste card: só os números das migrations e as contagens dos testes (51 tabelas em `checar:tabelas`). Os checks rodam no SHA do lote e o resultado vai no repasse e no PR.

**Card sozinho**, aprovado na revisão local em `8c57255c66a05cab6338f24a98976fd27d540238`, com base na `main` em `6277c27d64e8ea5828e5b23492656fc0350bb1a2`. Comandos no Mac, via `mise exec --`:

| Comando | Resultado |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm checar:termos` | Aprovados |
| `pnpm checar:tabelas` | Aprovado (48 tabelas) |
| `pnpm test --maxWorkers=4` | Aprovado (201 arquivos, 1.246 testes) |
| `pnpm test:isolamento --maxWorkers=3` | Aprovado (25 arquivos, 115 testes) |
| `pnpm build` | Aprovado |
| `pnpm tamanho` | Aprovado (208,00 KB gzip, teto de 250 KB) |
| `pnpm test:e2e --workers=2` | Aprovado (103 testes) |

Resultados sobre a base acima, depois de renumerar as migrations. Antes disso houve rodadas que falharam ou foram interrompidas com o Mac sobrecarregado por outras sessões (carga de 30 a mais de 100 em 10 núcleos). As que tiveram o erro lido eram tempo esgotado. Com a carga normal tudo passou, sem mudança no código.
