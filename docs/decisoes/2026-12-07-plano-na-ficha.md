# Decisão: Plano na matrícula e na ficha (DIN.5)

- **Data:** 2026-12-07
- **Card:** DIN.5 (`t_3a3c1ae3`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Papel (dinheiro, somente `dono` e `rahz`), rotas reais `/api/assinaturas` e gravação pelos serviços existentes de assinaturas. Sem migration nova.
- **Relacionadas:** DIN.3 (`2026-12-05-tela-de-planos.md`, seção 2.3), DIN.4 (`2026-12-05-plano-de-cada-aluno.md`), DIN.7 (`2026-12-06-gerar-cobrancas.md`), DIN.8 (`2026-12-06-mensalidades-do-mes.md`), PES.4 (cadastro rápido), PES.6 (ficha), PES.8 (`2026-11-29-matricula-na-ficha.md`), PR-11 e PR-12.

## 1. Contexto e objetivo

Implementa a interface da feature DIN-02: ao matricular um aluno novo (no último passo opcional do cadastro rápido) ou na ficha, o dono escolhe o plano, o desconto, o pagador, o recebedor (espaço ou organização parceira) e o dia de vencimento, acompanha a situação do mês atual e pode trocar o plano encerrando a assinatura vigente e abrindo a nova com histórico completo. A equipe (professores) não vê nada de dinheiro nem nas telas nem na API (403).

Também fecha duas pendências registradas nos cards vizinhos: o contador `assinaturasAtivas` em `OfertaComPrecoDto` e na tela `/ofertas` (DIN.3, seção 2.3) e o teste de regressão do filtro `r.desfeito_em is null` no resumo do topo de `listarCobrancasMes` (DIN.8).

## 2. Decisões tomadas

### 2.1 Rotas reais `/api/assinaturas` e fronteira limpa com `pessoas`

- Criamos `criarRotasAssinaturas` em `src/blocos/dinheiro/rotas.ts`, montada em `/api/assinaturas` em `src/servidor/app.ts`, com `exigirPapel('dono')` em todas as rotas e classificação explícita em `CLASSIFICACAO_ROTAS` (`{ bloco: 'dinheiro', papelMinimo: 'dono' }`):
  - `GET /api/assinaturas?pessoaId=<uuid>`: chama `obterPlanoEPagamentoPessoa`, devolvendo por vínculo da pessoa a assinatura vigente e o histórico de encerradas, os pagadores elegíveis (responsáveis + a própria pessoa, com `responsavelFinanceiroId`) e a situação das cobranças do mês atual via `obterSituacaoCobrancasMesPessoaNoBanco` (exportada na DIN.8).
  - `POST /api/assinaturas`: reutiliza integralmente `criarAssinatura` (DIN.4 + cobrança imediata de pacote de créditos da DIN.7).
  - `POST /api/assinaturas/:id/trocar`: reutiliza integralmente `trocarPlanoAssinatura` (DIN.4 + regras de continuidade de ciclo e créditos da DIN.7).
- Segmentos `assinaturas` e `trocar` já estavam permitidos em `SEGMENTOS_ROTA_PERMITIDOS` (`src/lib/sanitizar-sentry.ts`).
- **Fronteira `dinheiro` -> `pessoas` sem N+1:** adicionamos em `src/blocos/pessoas/` e exportamos em `src/blocos/pessoas/index.ts` as consultas em lote na transação `listarVinculosPessoaComContextoNoBanco` (1 query para pessoa + vínculos com grupo e local) e `listarResponsaveisPessoaNoBanco` (1 query para responsáveis com marcação `financeiro`), combinadas com `listarNomesPessoasNoBanco` e `listarOrganizacoesNoBanco` já existentes. O bloco `dinheiro` não importa tabelas de `pessoas`.
- Os pagadores elegíveis e a marcação `financeiro` ficam restritos à rota `/api/assinaturas` (papel mínimo `dono`), evitando expor dados financeiros em `GET /api/pessoas/:id/ficha` (que tem papel mínimo `equipe`).

### 2.2 Seção "Plano e pagamento" como componente React próprio (`src/web/ficha-plano.tsx`)

- Os cartões do contrato de encaixes (`src/encaixes/tipos.ts`) são somente leitura (`texto`, `lista`, `indicador`, `erro`) e não comportam formulários de "Escolher plano" nem "Trocar plano" com prévia de valor, validação por campo e confirmação de troca.
- Seguindo o padrão de `SecaoMatricula` (`src/web/ficha-matricula.tsx`), `SecaoNiveis` e `SecaoFrequencia`, implementamos `SecaoPlano` em `src/web/ficha-plano.tsx`, montada em `src/web/ficha.tsx` apenas quando `espaco.blocosLigados?.includes('dinheiro') && pode('dono')`.
- A proteção real está na API (`autorizarRota` + `exigirPapel('dono')` -> 403 para equipe) e na RLS (`privado.pode_ver_dinheiro()`). A tela apenas omite a seção e não dispara nenhuma chamada a `/api/assinaturas` para a equipe.
- **Formato do resumo (critério 1 e recebedor organização):**
  - Recebedor espaço: `"Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10"` (via `formatarResumoAssinaturaFicha` em `src/lib/dinheiro.ts`). Sem desconto, o parêntese é omitido.
  - Recebedor organização: `"Mensal Sede · recebe Colégio X"` no lugar do valor cobrado pelo espaço, acompanhado da nota `"Cobrança pela organização parceira (o espaço não gera cobrança)."`, evitando confundir o dono com vencimento ou valor que o espaço não cobra.
- **Situação do mês (vinda da DIN.8):** exibida no topo da seção usando `formatarSituacaoMesPessoa` (`"Pago"`, `"Parcial · faltam R$ 62,00"`, `"Em aberto"`, `"Vencida há 9 dias"`), sem nenhuma ação de cobrança (a baixa permanece em `/cobrancas`).
- **Histórico (critério 2):** quando há assinaturas encerradas no vínculo, a lista `"Histórico"` exibe a assinatura vigente (com selo `"Atual"` e `"Desde DD/MM/AAAA"`) seguida de todas as encerradas (`"DD/MM/AAAA a DD/MM/AAAA"`), garantindo que após trocar para `"Anual Sede"` as duas assinaturas apareçam no histórico com datas em português.
- **Troca de plano (regra DIN.7):** `descreverImpactoTrocaOferta` apresenta texto curto na confirmação explicando o efeito na cobrança do mês (mesma periodicidade não cobra o mês de novo; periodicidade diferente inicia novo ciclo; pacote de créditos gera a cobrança do pacote hoje; recebedor organização não gera cobrança pelo espaço).
- **Invalidação:** ao escolher ou trocar plano, invalida `['plano-ficha', espaco.id, pessoaId]`, `['ficha', espaco.id, pessoaId]`, `['ofertas', espaco.id]` e `['cobrancas-mes', espaco.id]`.

### 2.3 Passo opcional "Plano" no cadastro rápido em duas chamadas (`src/web/cliente-novo.tsx`)

- O bloco `dinheiro` já importa o bloco `pessoas`. Se `pessoas` chamasse `dinheiro` dentro de `POST /api/pessoas/cadastro-rapido`, criaria dependência circular entre blocos.
- Por isso, o passo `"Plano (opcional)"` entra depois que `POST /api/pessoas/cadastro-rapido` conclui a matrícula, exclusivamente para `dono` e `rahz` quando o bloco `dinheiro` está ligado, reaproveitando `FormularioAssinatura` e chamando `POST /api/assinaturas`.
- Se a segunda chamada falhar, o aluno continua cadastrado (a confirmação no topo permanece visível) e a tela mostra o erro no formulário junto com a orientação e o link direto para escolher o plano pela ficha.
- Para a equipe (professores), o fluxo do cadastro rápido permanece inalterado, sem exibir o passo e sem disparar chamadas ao bloco `dinheiro`.

### 2.4 Contador `assinaturasAtivas` na tela de planos (DIN.3, seção 2.3)

- Acrescentamos `assinaturasAtivas: number` em `OfertaComPrecoDto` (`src/lib/dinheiro.ts`).
- Em `src/blocos/dinheiro/servico.ts`, `contarAssinaturasAtivasPorOfertaNoBanco` executa uma única consulta agregada (`GROUP BY oferta_id`) em `public.assinaturas` filtrando `espaco_id = espacoId` e `(fim_em IS NULL OR fim_em > dataReferencia)` (respeitando a convenção de `fim_em` exclusivo da DIN.4/PES.3), usada em `listarOfertas`, `obterOferta`, `atualizarOferta` e `registrarPrecoOferta` (`0` em `criarOferta`).
- Em `src/web/ofertas.tsx`, quando `oferta.assinaturasAtivas > 0`, exibimos o contador pelo dicionário (`t('cliente', { plural: oferta.assinaturasAtivas !== 1 })`, por exemplo `"3 alunos"` ou `"1 aluno"`), mantendo somente `"Desativar"`/`"Reativar"` (sem `"Excluir"`).

### 2.5 Teste de regressão do DIN.8 (`src/blocos/dinheiro/cobrancas-mes.test.ts`)

- Adicionamos o teste `"resumo do topo em listarCobrancasMes desconta recebimento desfeito (regressão DIN.8)"` provando que `resumo.recebidoCentavos` cai de `16200` para `0` e `resumo.emAbertoCentavos` volta para `16200` após `desfazerRecebimento`.
- Confirmamos por mutação que comentar `and r.desfeito_em is null` na CTE `recebidos_mes` de `listarCobrancasMes` (`src/blocos/dinheiro/cobrancas.ts`) faz o teste falhar imediatamente (`received 16200, expected 0`).

## 3. Seed de demonstração

Em `scripts/seed/tipos.ts` e `scripts/seed/dinheiro.ts`:
- Mantivemos todas as assinaturas e cobranças existentes (Gabriel com `Mensal Sede`, Davi com `Mensal Sede` + `Irmão 10%`, Ana com `Mensal Sede` recebida por `Colégio X`, e Bento sem assinatura para o roteiro de escolher o plano na ficha).
- Acrescentamos a oferta `"Anual Sede"` (`DEMO_IDS.ofertaAnualSedeA`, recorrente anual, R$ 1.800,00, `localA`) com preço inicial calculado a partir da data em que o seed roda, permitindo executar diretamente o critério 2 (trocar para `"Anual Sede"`) na escola de demonstração.

## 4. Decisões para o Gustavo

1. **Seção React própria em vez de encaixe:** `SecaoPlano` foi criada em `src/web/ficha-plano.tsx` (como `SecaoMatricula`), porque os cartões de `src/encaixes/tipos.ts` são somente leitura e não suportam formulários de escolha e troca de plano.
2. **Passo "Plano" no cadastro rápido em duas chamadas:** mantém a direção única `dinheiro -> pessoas` sem criar ciclo entre blocos; se a assinatura falhar, o aluno segue cadastrado e a tela oferece nova tentativa ou caminho direto para a ficha.
3. **Situação do mês vinda da DIN.8:** já exibida na seção `"Plano e pagamento"` em modo somente leitura (`Pago`, `Parcial · faltam ...`, `Em aberto`, `Vencida há ...`), sem botões de baixa.
4. **Formato do recebedor organização:** exibe `"<Plano> · recebe <Organização>"` no lugar do valor/vencimento cobrado pelo espaço, com nota explicando que o espaço não gera cobrança.
5. **Contador `assinaturasAtivas` em `/ofertas`:** conta assinaturas com `fim_em IS NULL OR fim_em > dataReferencia` em uma consulta agregada e exibe `N aluno(s)` pelo dicionário quando maior que zero; mantém apenas `"Desativar"`/`"Reativar"` sem `DELETE`.
