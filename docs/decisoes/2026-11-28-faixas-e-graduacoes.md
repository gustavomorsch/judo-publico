# Decisão: Faixas e graduações (NIV.1)

- **Data:** 2026-11-28
- **Card:** NIV.1 (`t_4c1671df`), bloco `niveis`
- **Status:** Implementada fora da fábrica (Claude local), aguardando o merge do Gustavo
- **Superfície sensível:** migration e RLS (`public.niveis` e `public.progressoes`)

## 1. Objetivo e escopo

Cada escola recebe a escala de faixas do judô infantil pronta na criação do espaço, e cada troca de faixa fica registrada com o dia e quem concedeu. O dono reordena e desativa faixas em Configurações > Faixas.

**Fora do escopo (do card):** a tela de graduação (NIV.2) e os critérios de exame (NIV.3).

**Fica para a PES.5:** o filtro "faixa" na lista de alunos. O contrato `filtros.ts` nasce na PES.5, que ainda não está na `main`; pelo próprio card, a PES.5 acrescenta o filtro de faixa quando chegar.

## 2. Banco

### `public.niveis`

`id`, `espaco_id`, `escala`, `nome`, `ordem`, `cor`, `ativo`, `criado_em`, `atualizado_em`.

- Chave `(espaco_id, id)` e chave estrangeira para `espacos`.
- `escala` é uma chave técnica (`judo_infantil`), com o formato conferido no banco.
- `cor` é opcional e, quando existe, é `#rrggbb` em minúsculas. A tela ainda não mostra a cor: ela fica para a Ficha e a NIV.2.
- Não há índice único em `(espaco_id, escala, ordem)` nem em `nome`. A troca de ordem acontece numa transação só, com a escala inteira travada (`for update`), e o serviço confere que a lista recebida é exatamente a escala atual. Um índice único em `ordem` obrigaria a gravar em duas passadas e também quebraria o teste genérico de isolamento, que clona linhas sem mexer em colunas inteiras.

### `public.progressoes`

`id`, `espaco_id`, `pessoa_id`, `nivel_id`, `concedida_em`, `concedida_por`, `origem`, `observacao`, `criado_em`.

- Chaves estrangeiras compostas para `pessoas(espaco_id, id)`, `niveis(espaco_id, id)` (é o que prova o critério 3) e `membros(espaco_id, usuario_id)` em `concedida_por`, o mesmo padrão de `eventos.ator_id`.
- `concedida_em` é `date`: uma graduação é um dia, no fuso do espaço, e a importação só traz a data.
- `concedida_por` é o membro que concedeu. Sem valor informado, é quem registra; `null` serve para a importação, quando ninguém sabe quem concedeu.
- `origem` é `importacao`, `exame` ou `manual`.
- `observacao` é opcional, com até 500 caracteres, e nunca vai para `eventos`.
- É um histórico só de acréscimo: não há UPDATE nem DELETE, nem `atualizado_em` (marcado `fabrica: sem-atualizado` na migration). Corrigir uma graduação errada fica para a NIV.2, se precisar.

### RLS e permissões (migration 0049)

- **Leitura:** membros do espaço ativo (`privado.e_membro`), nas duas tabelas. A equipe vê a faixa dos alunos, mas não grava.
- **Gravação:** só quando `privado.papel_atual()` é `dono` ou `rahz`.
- **Grants:** `app_usuario` tem SELECT, INSERT e UPDATE em `niveis`, e SELECT e INSERT em `progressoes`. DELETE e TRUNCATE dão 42501. `app_sistema`, `app_auth` e `app_publico` ficam sem acesso.
- **Gatilhos:** `definir_atualizado_em` em `niveis`; `impedir_troca_de_espaco` nas duas tabelas.

## 3. Pacote e criação do espaço

- `PACOTE_ARTES_MARCIAIS.configuracao.niveis` traz a escala `judo_infantil` em ordem, com as faixas de ponta: Branca, Branca ponta cinza, Cinza, Cinza ponta azul, Azul, Azul ponta amarela, Amarela, Amarela ponta laranja, Laranja, Laranja ponta verde, Verde, Roxa, Marrom e Preta. **A lista é provisória:** ela varia por federação e é conferida com o professor na implantação.
- O tipo `ConfiguracaoBlocos` não muda. A configuração é conferida em tempo de execução (`esquemaConfiguracaoNiveisPacote`), e uma escala malformada desfaz a criação do espaço inteiro.
- `aoCriarEspacoNiveis` entra em `GANCHOS_CRIACAO_ESPACO` e grava a escala sob RLS, na mesma transação da criação. Ele usa o `app.espaco_id` do espaço novo, como no teste do NUC.5.
- **Espaços que já existem não recebem a escala.** Os de teste recebem pelo seed; a produção ainda não tem escola real. A tela mostra o estado vazio quando não há escala.

## 4. Serviço (`src/blocos/niveis`)

| Função | O que faz |
| --- | --- |
| `listarNiveis` | Devolve a escala em ordem. Sem `incluirInativos`, só os ativos, que são os que podem receber novas graduações |
| `atualizarNivel` | Muda só `ativo`, para desativar ou reativar |
| `reordenarNiveis` | Recebe a escala inteira na nova ordem e grava `ordem` de 1 a n. Lista diferente da atual devolve 409; lista com repetição, 400 |
| `registrarProgressao` | Sem rota neste card (a tela é da NIV.2). Recusa nível desativado, salvo na importação (409), e data futura no fuso do espaço (400). Grava o evento `niveis.progressao_registrada` só com IDs e a origem |
| `nivelAtual` | Pega a progressão mais recente: maior `concedida_em`, depois `criado_em`. Devolve o nível, o dia e os meses completos até hoje no fuso do espaço |
| `listarProgressoes` | Histórico da pessoa, incluindo níveis já desativados |

## 5. Rotas

| Rota | Papel mínimo |
| --- | --- |
| `GET /api/niveis?incluirInativos=true` | equipe |
| `PUT /api/niveis/ordem` | dono |
| `PATCH /api/niveis/:id` | dono |

As três estão classificadas em `CLASSIFICACAO_ROTAS` com o bloco `niveis`. As mensagens de erro da API usam o termo genérico "nível".

## 6. Tela

- `/configuracoes/niveis` fica no registro do bloco `niveis` (`papelMinimo` dono). O rótulo vem do dicionário: no pacote de artes marciais, o item do menu se chama "Faixas".
- A tela é carregada sob demanda (lazy). Ela tem os quatro estados, uma lista em ordem com os botões Subir, Descer e Desativar/Reativar (alvo de 44 px), e a faixa desativada continua na lista, riscada e com o selo "Desativada".
- Todo termo de nicho na tela vem do dicionário, incluindo o gênero.
- O pacote inicial cresceu cerca de 0,4 KB (197,4 KB de um teto de 200 KB).

## 7. Testes

- **`src/blocos/niveis/niveis.test.ts`:** cobre os critérios 1 a 4, a RLS (equipe lê e não grava; DELETE, UPDATE de progressão, TRUNCATE e troca de espaço dão 42501), o evento sem a observação, a reordenação e as rotas (403 para a equipe, 400 e 404).
- **`src/web/niveis.test.tsx`:** cobre o menu, a ordem, desativar e reativar, reordenar, o erro ao reordenar, os estados vazio e erro, a equipe sem acesso e o bloco desligado.
- **`e2e/niveis.spec.ts`:** testa em 375 px o dono desativando uma faixa de ponta e reordenando, com a ordem mantida depois de recarregar, e a equipe sem o item no menu.
- **Seed:** `scripts/seed/niveis.ts` grava a escala nos dois espaços de demonstração e quatro progressões, com IDs fixos.
- **Testes existentes:** as listas de tabelas em isolamento, `checar:tabelas`, `app_sistema`, seed e esquema foram atualizadas para incluir as duas tabelas.
