# Decisão: Falar com a Rahz (NUC.8)

- **Data:** 2026-11-27
- **Card:** NUC.8 (`t_17ca8cee`), requisito NUC-05
- **Status:** Aprovada

## Decisões confirmadas antes da implementação

1. **Número da Rahz:** `NUMERO_WHATSAPP_RAHZ: string | null = null` em `src/lib/contato-rahz.ts` enquanto o número definitivo não é definido. Com `null`, a URL gerada é `https://wa.me/?text=<mensagem>`; quando preenchido com dígitos (país + DDD), `https://wa.me/<número>?text=<mensagem>`. Ambos os casos são testados sem número fixo repetido nos testes.
2. **Fallback e tela sem espaço ativo:** `ROTULO_TELA_GENERICO = 'Início'` para rota fora do registro, e `"Olá, estou na tela <nomeTela>."` quando autenticado sem espaço ativo (ex.: `/espacos`, `/rahz/espacos`).

## 1. Objetivo

Permitir que qualquer usuário autenticado (dono, equipe ou operador) toque em um botão fixo no menu para abrir uma conversa no WhatsApp com a Rahz já informando em qual tela e em qual espaço está, sem levar nenhum dado pessoal ou conteúdo da tela na mensagem.

## 2. Onde fica o número da Rahz

- Constante versionada em `src/lib/contato-rahz.ts` (não é segredo; não usa `.env.*`, `.dev.vars` nem secret):
  - `NUMERO_WHATSAPP_RAHZ`: apenas dígitos, com código do país e DDD (valor definitivo a confirmar com Gustavo antes da Fase 2).
- Todos os testes (unidade, componente e E2E) importam `NUMERO_WHATSAPP_RAHZ` diretamente de `src/lib/contato-rahz.ts`, sem duplicar número fixo.

## 3. Onde fica o botão (menu autenticado)

- Concordamos com a proposta do card: o item **"Falar com a Rahz"** fica no `<nav aria-label="Principal">` do cabeçalho autenticado de `LayoutPrincipal` (`src/web/rotas.tsx`), visível para qualquer papel (`equipe`, `dono`, `rahz`).
- Nas telas sem sessão (`/entrar`, `/l`, `/l/:token`), o botão não é renderizado.
- É um link externo `<a>` seguindo o padrão do PES.9 (`src/web/organizacoes.tsx`):
  - `target="_blank"`
  - `rel="noopener noreferrer"`
  - altura mínima de 44 px (`min-h-11`), `max-w-full wrap-anywhere` dentro do `nav` com `flex-wrap`, garantindo zero rolagem horizontal em 375 px (e 320 px) com fonte em 200%.

## 4. Como cada rota declara o nome legível da tela

Para evitar qualquer vazamento de parâmetros da URL ou dados de tela, o nome da tela é resolvido pelo `routeId` ativo do TanStack Router (`useRouterState`), nunca pelo `pathname` bruto ou pelo estado da tela:

- **Rotas de blocos (`ROTAS_BLOCOS` em `src/web/blocos.tsx` e `REGISTRO_PRESENCA` em `src/blocos/presenca/index.ts`):**
  - Reaproveitam o rótulo já declarado em cada rota (`label` ou `termoLabel` resolvido por `t(..., { maiuscula: true })`, ignorando o sufixo `(demonstração)` quando houver, para manter o nome limpo na mensagem).
  - Exemplo: `/demo/presenca` usa `termoLabel: 'presenca'`, que via `t('presenca', { maiuscula: true })` gera `"Chamada"` no pacote `artes-marciais` (e acompanha qualquer personalização do dicionário NUC.4).
  - `/demo/grupos` gera `"Turmas"` (`t('grupo', { plural: true, maiuscula: true })`), `/organizacoes` gera `"Colégios parceiros"`, `/locais` gera `"Locais"`, `/implantacao` gera `"Implantação"`, `/membros` gera `"Membros"`, `/configuracoes/nomes` gera `"Configurações > Nomes"`.
- **Rotas fixas autenticadas (`NOMES_TELAS_FIXAS` em `src/web/rotas.tsx`):**
  - `/` e `/hoje` -> `"Hoje"`
  - `/espacos` -> `"Espaços"`
  - `/organizacoes/$id` -> `t('organizacao', { maiuscula: true })` (`"Colégio parceiro"`, sem incluir nome ou ID da organização)
  - `/rahz/espacos` -> `"Espaços da Rahz"`
  - `/rahz/espacos/novo` -> `"Novo espaço"`
- **Fallback e garantia em teste:**
  - Rota fora do registro (ex.: página não encontrada) usa `ROTULO_TELA_GENERICO = 'Início'`.
  - Um teste automatizado percorre todas as rotas autenticadas registradas em `criarRoteador().flatRoutes` (excluindo `__root__`, `/entrar` e `/l*`) e falha se qualquer uma não tiver nome declarado.

## 5. Função pura da mensagem e URL (`src/lib/contato-rahz.ts`)

```ts
export interface DadosMensagemSuporteRahz {
  nomeTela: string
  nomeEspaco?: string | null
  generoEspaco?: GeneroTermo
}
```

- **Preposição de gênero:** usa o gênero do termo `'espaco'` no dicionário (`dicionario.espaco.genero`, reaproveitando o padrão de flexão do NUC.7 `flexaoGenero(t, 'espaco', 'do', 'da')`):
  - `'f'` (ex.: `escola`) -> `"da"`
  - `'m'` (ex.: `clube` / `espaço`) -> `"do"`
- **Mensagem:**
  - Com espaço ativo (`nomeEspaco` preenchido):
    `"Olá, estou na tela <nomeTela> <da|do> <nomeEspaco>."`
    Exemplo na tela `/demo/presenca` em `Judô Exemplo`:
    `"Olá, estou na tela Chamada da Judô Exemplo."`
  - Em tela autenticada sem espaço selecionado (ex.: `/espacos` ou `/rahz/espacos`):
    `"Olá, estou na tela <nomeTela>."`
- **URL devolvida:**
  - `https://wa.me/${digitos}?text=${encodeURIComponent(mensagem)}`
- A função aceita somente `{ nomeTela, nomeEspaco, generoEspaco }` (e opcionalmente `numero` para testes), garantindo por contrato que nenhum dado de aluno ou conteúdo da tela entra no link.

## 6. Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
|---|---|
| 1. O menu de todas as telas mostra `"Falar com a Rahz"` | Teste de componente (`src/web/contato-rahz.test.tsx`) verificando o link no `<nav aria-label="Principal">` em `/hoje`, em tela de bloco (`/locais`), em `/demo/presenca` e ausência em `/entrar` e `/l/:token`; teste de cobertura garantindo que toda rota autenticada registrada declara nome |
| 2. Tocar no botão na tela de chamada abre o WhatsApp com `"Olá, estou na tela Chamada da Judô Exemplo."` | Teste unitário de `src/lib/contato-rahz.ts` (feminino, masculino, sem espaço, caracteres especiais), teste de componente em `/demo/presenca` conferindo `href`, `target="_blank"` e `rel="noopener noreferrer"`, e E2E (`e2e/falar-com-a-rahz.spec.ts`) em 375 px conferindo o `href` exato |
| 3. O texto não mostra nome de aluno nem nenhum dado da tela: só o nome da tela e o do espaço | Teste de componente e E2E renderizando `/demo/presenca` com os 10 nomes de `NOMES_DEMO_FILA` visíveis na tela e comprovando que nenhum deles aparece no `href` (codificado ou decodificado), além de checagem em `/organizacoes/$id` sem ID ou nome do colégio |

## 7. Riscos e mitigações

- **Quebra de largura em 320 px / 375 px com fonte 200% no cabeçalho:** o `<nav aria-label="Principal">` já usa `flex-wrap`; o link `"Falar com a Rahz"` usará `min-h-11 max-w-full wrap-anywhere` e será validado tanto no novo E2E quanto no teste existente de 320 px (`e2e/espacos.spec.ts`).
- **Aumento do pacote inicial (hoje 194.07 KB gzip, teto 200 KB):** o módulo `src/lib/contato-rahz.ts` tem apenas poucas linhas de JS puro sem dependências externas, mantendo o acréscimo abaixo de 0,5 KB gzip (será medido e reportado antes e depois no PR).
- **Novas rotas futuras esquecerem de declarar nome:** o teste automático sobre `criarRoteador().flatRoutes` falhará imediatamente se uma nova rota autenticada for adicionada sem nome.
