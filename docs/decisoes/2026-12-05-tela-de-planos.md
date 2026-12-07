# Decisão: Tela de planos (DIN.3)

- **Data:** 2026-12-05
- **Card:** DIN.3 (`t_f3907edc`), bloco `dinheiro`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Papel (dinheiro, somente `dono` e `rahz`) e gravação pelo serviço via API já existente da DIN.1 (`/api/ofertas`).
- **Relacionadas:** DIN.1 (`2026-12-05-planos-e-precos.md`, tabelas e API `/api/ofertas`), DIN.2 (`2026-12-05-descontos-e-bolsas.md`, tela modelo do bloco `dinheiro`), DIN.4 e DIN.5 (tabela `assinaturas` e contagem futura de matrículas por plano).

## 1. Contexto e objetivo

Implementa a interface da feature DIN-01 no celular: a tela `/ofertas` (exibida pelo dicionário como "Planos" no pacote de artes marciais) permite ao dono ver os planos da escola com tipo, preço vigente, local, faixa etária e próximo reajuste programado, além de criar novos planos, editar nome/local/idades, programar reajustes futuros e desativar ou reativar planos.

Nenhuma migration nem nova rota de API foi necessária: a tela consome integralmente as rotas já criadas e protegidas na DIN.1 (`GET /api/ofertas?incluirInativas=true`, `POST /api/ofertas`, `PATCH /api/ofertas/:id` e `POST /api/ofertas/:id/precos`), todas com `{ bloco: 'dinheiro', papelMinimo: 'dono' }` em `CLASSIFICACAO_ROTAS`.

## 2. Decisões tomadas

### 2.1 Registro no bloco `dinheiro`, dicionário e carregamento tardio

- A rota `/ofertas` foi registrada em `REGISTRO_BLOCOS.dinheiro.rotas` (`src/web/blocos.tsx`) com `termoLabel: 'oferta'`, `termoPlural: true`, `papelMinimo: 'dono'` e `tela: 'ofertas'`.
- Todo texto da tela (título, menu, botões, estado vazio, mensagens de status e validação) usa `useTermos(espaco)` (`t('oferta', ...)` com gênero), sem escrever "Planos" fixo no código.
- Em `src/web/rotas.tsx`, a tela é carregada com `lazy(() => import('./ofertas'))` (chunk isolado de `6,31 kB` gzip) dentro de `RotaAutenticada`, `ConteudoComEspaco papelMinimo="dono"` e `GuardaBloco bloco="dinheiro"`.
- A tela importa apenas de `@/components/ui/`, `@/lib/` (`dinheiro`, `grupos`, `locais`) e `./` (`espacos-api`, `use-bloco`, `use-termos`), sem importar o `index.ts` do bloco servidor. Quando o bloco `agenda` está desligado no espaço, a tela não consulta `/api/locais` e oculta o seletor opcional de local.

### 2.2 Formatação compartilhada, conversão de valores e reajuste

- Reaproveitamos `formatarMoedaCentavos`, `interpretarValorReaisParaCentavos`, `ROTULOS_TIPO_OFERTA` e `ROTULOS_PERIODICIDADE_OFERTA` de `src/lib/dinheiro.ts`, acrescentando apenas helpers puros de apresentação (`formatarDataIsoBr`, `formatarPrecoVigenteOferta`, `formatarProximoReajuste`, `formatarDetalhesCreditosOferta` e `ROTULOS_PERIODICIDADE_SELETOR`).
- O campo de valor aceita `"180"` (`18000` centavos) e `"180,50"` (`18050` centavos), sempre em inteiros sem ponto flutuante.
- Cada item da lista exibe `"{nome} · {preço vigente}"` (por exemplo, `"Mensal Sede · R$ 180,00 por mês"`), tipo, créditos e validade (com singular/plural), local e faixa etária quando informados, e a linha do próximo reajuste no formato `"Passa a R$ 200,00 em DD/MM/AAAA"`.
- No formulário de reajuste (`POST /api/ofertas/:id/precos`), a data mínima é o dia de hoje no fuso do espaço (`oferta.dataReferencia`): o campo `Vale a partir de` usa `min={oferta.dataReferencia}`, valida no cliente e o serviço `registrarPrecoOferta` também recusa `valeDesde` anterior a hoje (`400 VALIDATION_FAILED`, `details: { valeDesde: ['A data do reajuste não pode ser anterior a hoje.'] }`), impedindo que um reajuste altere retroativamente o preço vigente anterior. A data de hoje e datas futuras são permitidas; `criarOferta` continua aceitando data passada para o preço inicial.
- Tanto erros de validação por campo (`details`) quanto conflito de data repetida (`409 CONFLICT`, `"Já existe um preço cadastrado para esta data."`) são exibidos diretamente no campo correspondente, movendo o foco após reabilitar os campos e preservando o que o usuário digitou.

### 2.3 Critério 3 (assinaturas ativas, "Desativar" no lugar de "Excluir" e encaixe no DIN.4/DIN.5)

- A tabela `assinaturas` nasce apenas no card **DIN.4**, e a API da **DIN.1** não oferece rota `DELETE /api/ofertas/:id` (privilégio mínimo sem `DELETE` nem `TRUNCATE` para `app_usuario`).
- Por isso, neste card a tela exibe somente **Desativar** e **Reativar** (nunca **Excluir**), sem criar tabela, rota nem contagem fictícia de assinaturas.
- **Proposta de encaixe no DIN.4/DIN.5:**
  1. No **DIN.4**, incluir `assinaturasAtivas: number` em `OfertaComPrecoDto` (`src/lib/dinheiro.ts`), calculado em `listarOfertas` (e `obterOferta`) com uma única consulta agregada em `public.assinaturas` (`fim_em is null or fim_em >= dataReferencia`) no mesmo espaço.
  2. Na tela `/ofertas` (ajuste pequeno no **DIN.4** ou **DIN.5**), exibir o contador usando o dicionário (`t('cliente', { plural: oferta.assinaturasAtivas !== 1 })`) quando `assinaturasAtivas > 0` e manter **Desativar** sempre que houver assinaturas ativas.
  3. Decisão em aberto para Gustavo no **DIN.4**: manter todas as ofertas como somente desativáveis (como descontos na DIN.2, preservando histórico e privilégio mínimo sem `DELETE`) ou habilitar exclusão apenas quando `assinaturasAtivas === 0` e sem histórico de cobranças.

### 2.4 Estados, acessibilidade e pior caso no celular (375 px)

- Cobertura dos quatro estados em `src/web/ofertas.tsx`: carregando (`aria-busy="true"`), erro (`role="alert"` com botão `"Tentar de novo"`, nunca exibido como lista vazia), vazio (com ação para criar o primeiro item) e sucesso.
- Proteção contra clique duplo em todos os formulários (guarda `if (enviando) return`, botão desabilitado com `"Salvando..."`) e foco automático no primeiro campo inválido após validação cliente ou erro do servidor.
- Sem rolagem horizontal em `375 px` (inclusive com nome de 120 caracteres sem espaço e fonte em 200%, validado em Playwright), utilizando apenas tokens do tema e alvos de toque `min-h-11`.

## 3. Fora do escopo

- Página pública de preços (SIT.3, V5).
- Contagem de assinaturas ativas e regra de exclusão condicionada a assinaturas (DIN.4/DIN.5).
