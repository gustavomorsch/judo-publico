# Decisão: Instalar o app no celular (NUC.16)

- **Data:** 2026-11-28
- **Card:** NUC.16 (`t_bb0c045c`), bloco `nucleo`
- **Status:** Aprovada
- **Superfície sensível:** gravação de evento (`nucleo.app_instalado` em `public.eventos`, reaproveitando rota e índice único do NUC.7).

## Decisões confirmadas antes da implementação

1. **Rota `/instalar` fora do menu `"Funções do espaço"`:** registrada apenas como rota fixa autenticada em `NOMES_TELAS_FIXAS` (`'/instalar': { label: 'Instalar o app' }`), acessível pelo cartão no Hoje e pelo passo da Implantação, sem item fixo em `REGISTRO_BLOCOS`.
2. **Seed e testes existentes:** `scripts/seed/` permanece sem `nucleo.app_instalado`; assertivas de `equipeA` são atualizadas sem retirar verificações, mantendo `"Nada marcado para hoje"` testado para quem já tem o evento e para `rahz`.
3. **Campo opcional `papeisExcluidos` nos encaixes:** não altera o comportamento de nenhum encaixe existente, coberto por teste garantindo que um encaixe sem o campo segue idêntico.

## 1. Objetivo e escopo

Permitir que o dono e cada membro da equipe coloquem o app na tela inicial do celular em menos de um minuto, tanto no Android quanto no iPhone, com orientação adequada ao navegador de cada aparelho. Quando o app é aberto pelo ícone na tela inicial (`display-mode: standalone` ou `navigator.standalone === true`), o evento `nucleo.app_instalado` é gravado uma única vez para aquele membro no espaço ativo e o cartão de instalação desaparece do Hoje daquele membro.

**Fora do escopo:** notificações do navegador; ícone e nome definitivos da marca.

## 2. Reaproveitamento da infraestrutura do NUC.7 (sem migration, rota ou evento novos)

Nenhuma migration SQL, nenhuma rota de API nova e nenhum tipo de evento novo serão criados:

- **Rota existente:** `POST /api/nucleo/app-instalado` (`src/blocos/nucleo/rotas.ts`, classificada em `CLASSIFICACAO_ROTAS` com `{ bloco: 'nucleo', papelMinimo: 'equipe' }`).
- **Evento existente:** `nucleo.app_instalado` (`TIPO_EVENTO_APP_INSTALADO`), gravado via `registrarEventoIdempotente` com `pessoaId: null`, `alvoTipo: 'usuario'`, `alvoId: contexto.usuarioId` e `dados: { modo: 'standalone' }` (sem dados pessoais).
- **Índice único parcial existente:** `eventos_app_instalado_unico_uidx` em `public.eventos (espaco_id, alvo_id) WHERE tipo = 'nucleo.app_instalado' AND alvo_tipo = 'usuario'` (`drizzle/0043_eventos_implantacao_unicos.sql`).
- **Efeito de detecção no cliente existente (`src/web/rotas.tsx`):** ao abrir o app em modo standalone autenticado e com rede, dispara `POST /api/nucleo/app-instalado` no máximo uma vez por aba/sessão por `${usuarioId}:${espacoId}` (memoizado em `sessionStorage`, com idempotência garantida pelo índice único no banco) e, quando `{ registrado: true }`, invalida `['hoje', espaco.id]` e `['implantacao', espaco.id]`.
- **Manifesto PWA existente (`vite.config.ts`):** `VitePWA` já declara `display: 'standalone'`, `start_url: '/hoje'`, `scope: '/'` e os ícones `192x192`, `512x512` e `maskable`.
- **Ajuste mínimo em `index.html`:** acrescentar `<meta name="apple-mobile-web-app-capable" content="yes" />`, `<meta name="mobile-web-app-capable" content="yes" />` e `<meta name="apple-mobile-web-app-title" content="Rahz Escola" />` junto ao `<link rel="apple-touch-icon" href="/icons/icone-192.png" />` já existente, garantindo abertura em tela cheia (`navigator.standalone === true`) quando instalado pelo Safari no iPhone.

## 3. Nova regra do passo "Instalar o app" e consulta SQL única

### 3.1 Regra de conclusão

Em `src/blocos/nucleo/config.ts`, o passo `nucleo.app_instalado` passa a ser considerado concluído quando:

1. Existe ao menos um membro elegível no espaço (`papel IN ('dono', 'equipe') AND NOT somente_suporte`); e
2. **Todos** os membros elegíveis desse espaço possuem o evento `nucleo.app_instalado` (`alvo_tipo = 'usuario'` e `alvo_id = m.usuario_id`) registrado no mesmo `espaco_id`.

Consequências diretas:
- **Membros `rahz` permanentes** não entram na conta (`papel NOT IN ('dono', 'equipe')`).
- **Linhas âncora `somente_suporte = true` (NUC.9)** não entram na conta (`NOT m.somente_suporte`, além de já terem `papel = 'rahz'`).
- **Espaço sem equipe** (somente o dono): basta o dono ter o evento.
- **Espaço com dono e 1 membro de equipe:** só conclui quando ambos tiverem o evento.
- **Isolamento por espaço (RLS + predicado):** `e.espaco_id = m.espaco_id` garante que o evento no espaço B nunca satisfaça o passo do espaço A.

### 3.2 Consulta SQL (`condicaoAppInstalado`)

```sql
exists (
  select 1
  from public.membros m
  where m.espaco_id = ${espacoId}::uuid
    and m.papel in ('dono', 'equipe')
    and not m.somente_suporte
)
and not exists (
  select 1
  from public.membros m
  where m.espaco_id = ${espacoId}::uuid
    and m.papel in ('dono', 'equipe')
    and not m.somente_suporte
    and not exists (
      select 1
      from public.eventos e
      where e.espaco_id = m.espaco_id
        and e.tipo = ${TIPO_EVENTO_APP_INSTALADO}
        and e.alvo_tipo = 'usuario'
        and e.alvo_id = m.usuario_id
    )
)
```

- **Sem N+1:** `condicaoAppInstalado` continua sendo composta diretamente na única instrução `SELECT` de `avaliarImplantacao` (`src/implantacao/index.ts`) e no avaliador isolado `criarAvaliadorPasso(condicaoAppInstalado)`.
- **Privilégios e RLS:** `app_usuario` já possui `SELECT` em `public.membros` e `public.eventos`, ambos protegidos por RLS com `espaco_id = current_setting('app.espaco_id')`.
- **Link do passo:** `PASSOS_IMPLANTACAO_NUCLEO[0]` troca `link: null` e `orientacao` por `link: '/instalar'` (sem `orientacao` em texto). Em `src/web/implantacao.tsx`, o passo exibe o link clicável para `/instalar` com altura mínima de 44 px (`min-h-11`).

## 4. Detecção de plataforma (função pura)

Novo módulo puro `src/lib/instalar-app.ts` (sem acesso direto a `window` ou `navigator` na função de decisão):

```ts
export type PlataformaInstalacao =
  | 'standalone'
  | 'android-prompt'
  | 'android-sem-prompt'
  | 'ios-safari'
  | 'ios-outro-navegador'
  | 'outro'

export interface EntradaDeteccaoPlataforma {
  userAgent: string
  maxTouchPoints?: number
  standalone: boolean
  temPromptInstalacao: boolean
}
```

Ordem determinística de classificação em `detectarPlataformaInstalacao(entrada)`:

1. **`standalone === true`** -> `'standalone'` (independe do user agent; já aberto pelo ícone).
2. **Dispositivo iOS/iPadOS:** `/iPhone|iPad|iPod/i.test(ua)` ou (`/Macintosh/i.test(ua) && (maxTouchPoints ?? 0) > 1` para iPadOS em modo desktop):
   - Se contiver token de outro navegador ou webview no iOS (`/(CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser|GSA\/|FBAN|FBAV|Instagram|Line\/)/i`) **ou** não contiver `Safari/` **ou** não contiver `Version/`: -> `'ios-outro-navegador'`.
   - Caso contrário (Safari real no iOS/iPadOS): -> `'ios-safari'`.
3. **`temPromptInstalacao === true`** -> `'android-prompt'` (Chrome/Edge/Samsung Internet no Android ou navegador compatível com `beforeinstallprompt`).
4. **`/Android/i.test(ua)`** (sem evento `beforeinstallprompt`) -> `'android-sem-prompt'`.
5. **Demais casos** (ex.: desktop sem `beforeinstallprompt`) -> `'outro'`.

### Captura precoce do `beforeinstallprompt`

Um módulo mínimo `src/web/instalacao-pwa.ts` (importado em `src/web/rotas.tsx`, cerca de 300 bytes gzip) registra um listener global em `window` para:
- `beforeinstallprompt`: chama `event.preventDefault()`, guarda o evento diferido em memória e notifica assinantes (garantindo que o evento disparado ainda em `/hoje` não se perca antes do usuário navegar para `/instalar`, e também capturando eventos disparados depois que `/instalar` já montou).
- `appinstalled`: limpa o evento guardado e sinaliza que a instalação foi disparada.
- `ehModoStandalonePwa()` e assinatura de `matchMedia('(display-mode: standalone)')` para reagir caso o modo mude sem recarga completa.

## 5. Tela `/instalar` (chunk lazy)

- **Arquivo:** `src/web/instalar.tsx`, carregado via `React.lazy(() => import('./instalar'))` em `src/web/rotas.tsx` (zero peso no bundle inicial).
- **Acesso:** rota fixa autenticada com espaço ativo (`<RotaAutenticada><ConteudoComEspaco papelMinimo="equipe">`), registrada em `NOMES_TELAS_FIXAS` (`'/instalar': { label: 'Instalar o app' }`), sem item fixo no menu `"Funções do espaço"`. Com isso, integra automaticamente o nome de tela no NUC.8 (`"Instalar o app"`).
- **Sentry (`src/lib/sanitizar-sentry.ts`):** incluir `'instalar'` em `SEGMENTOS_ROTA_PERMITIDOS`.

### Comportamento por caso na tela `/instalar`

| Caso (`PlataformaInstalacao`) | O que a tela exibe |
|---|---|
| `standalone` | Confirmação `"O app já está instalado neste aparelho"`, explicando que já abre em tela cheia pelo ícone, e link `"Voltar para Hoje"` (`/hoje`). |
| `android-prompt` | Texto curto explicando a instalação em 1 toque e botão primário **`"Instalar"`** (`min-h-11`). Ao clicar, chama `prompt()` e aguarda `userChoice`: em `accepted`, exibe confirmação orientando a abrir pelo ícone na tela inicial; em `dismissed`, limpa o prompt usado e exibe orientação curta de como instalar depois pelo menu do navegador. |
| `android-sem-prompt` | Orientação curta em 2 passos para abrir o menu do navegador (canto superior direito) e tocar em `"Instalar app"` ou `"Adicionar à tela inicial"`, avisando que se já estiver instalado basta abrir pelo ícone. |
| `ios-safari` | Lista ordenada com os **3 passos** e **3 ilustrações próprias em SVG**: (1) tocar em **Compartilhar** na barra inferior do Safari; (2) rolar e tocar em **"Adicionar à Tela de Início"**; (3) tocar em **"Adicionar"** no canto superior direito e abrir o app pelo ícone. |
| `ios-outro-navegador` | Mensagem em destaque **`"Abra este endereço no Safari para instalar"`**, o endereço completo (`/instalar` na origem atual) em bloco selecionável (`wrap-anywhere`) e o botão **`"Copiar endereço"`** (`min-h-11`) com feedback acessível (`role="status"` `"Endereço copiado"` ou alerta amigável em caso de falha na área de transferência). |
| `outro` | Orientação curta para abrir este endereço no celular (Chrome no Android ou Safari no iPhone) ou usar a opção de instalar do navegador. |

### Ilustrações próprias em SVG (Safari do iPhone)

- Criadas em `src/web/ilustracoes-instalar.tsx`, importado **exclusivamente** por `src/web/instalar.tsx` (fica 100% dentro do chunk lazy, sem nenhuma imagem externa nem ícone copiado da Apple).
- Três SVGs esquemáticos autorais usando apenas geometria simples (retângulos, setas, sinal `+` e texto nativo) e tokens de cor do tema (`currentColor`, `text-primary`, `text-foreground`, `text-muted-foreground`, `border-border`):
  1. `IlustracaoCompartilharIos`: barra inferior esquemática de navegador com botão de compartilhamento geométrico (caixa aberta + seta para cima) destacado.
  2. `IlustracaoAdicionarTelaInicialIos`: item esquemático de folha de ações com ícone geométrico de quadrado + sinal `+` ao lado do rótulo `"Adicionar à Tela de Início"`.
  3. `IlustracaoConfirmarAdicionarIos`: barra superior esquemática de confirmação destacando a ação `"Adicionar"`.
- Acessibilidade e responsividade: `role="img"`, `aria-label` descritivo em português, `viewBox` explícito e `className="h-auto w-full max-w-xs"` para zero estouro em `375 px` com fonte em `200%`.

## 6. Encaixe do Hoje (`nucleo.instalar_app`)

- **Onde fica:** `src/blocos/nucleo/encaixes.ts` (`ENCAIXES_NUCLEO`, já espalhado em `ENCAIXES_PRODUCAO` em `src/encaixes/index.ts`).
- **Metadados do encaixe:**
  - `id: 'nucleo.instalar_app'`
  - `tela: 'hoje'`
  - `bloco: 'nucleo'`
  - `prioridade: 20` (logo abaixo de `nucleo.implantacao`, que tem `prioridade: 10`)
  - `papelMinimo: 'equipe'`
  - `papeisExcluidos: ['rahz']` (novo campo opcional em `Encaixe` em `src/encaixes/tipos.ts`, conferido no filtro prévio de `executarEncaixesHoje` em `src/encaixes/index.ts` **antes** de abrir savepoint ou consultar o banco, além de guarda defensiva em `carregar`).
- **Consulta única do encaixe (0 consultas para `rahz`, 1 consulta para `dono` e `equipe`):**
  ```sql
  select exists (
    select 1
    from public.eventos e
    where e.espaco_id = ${contexto.espacoId}::uuid
      and e.tipo = ${TIPO_EVENTO_APP_INSTALADO}
      and e.alvo_tipo = 'usuario'
      and e.alvo_id = ${contexto.usuarioId}::uuid
  ) as instalado
  ```
- **Cartão devolvido quando `instalado === false`:**
  - `titulo`: `'Instalar o app no celular'`
  - `conteudo`: `{ tipo: 'texto', mensagem: 'Coloque o app na tela inicial para abrir com um toque, mesmo sem sinal.' }` (sem termos de nicho fixos, aprovado em `checar:termos`)
  - `acao`: `{ rotulo: 'Instalar o app', destino: '/instalar' }`
- **Quando `instalado === true` (ou `papel === 'rahz'`):** retorna `[]` e o cartão some do Hoje daquele membro nesse espaço.

### Impacto em testes existentes (sem alterar `scripts/seed/`)

No seed de demonstração (`espacoA`), nem `donoA` nem `equipeA` possuem `nucleo.app_instalado`. Manter o seed como está é útil na versão de teste do PR porque tanto `donoA` quanto `equipeA` já abrem o Hoje vendo o cartão `"Instalar o app no celular"`. Os seguintes testes existentes precisarão ser ajustados ao novo comportamento:
- `src/encaixes/hoje.test.ts`: `ENCAIXES_PRODUCAO` passa a ter `['nucleo.implantacao', 'nucleo.instalar_app']`; `donoA` sem evento vê 2 cartões (`nucleo.implantacao` e `nucleo.instalar_app`) e `equipeA` sem evento vê `nucleo.instalar_app` (mantendo o teste de `"Nada marcado para hoje"` / `cartoes: []` para membro que já instalou e para `rahz`).
- `src/implantacao/implantacao.test.ts`:
  - Contagem de SQL no Hoje com `ENCAIXES_PRODUCAO`: 2 consultas para `donoA` (1 por encaixe: checklist + instalar app) e 1 consulta para `equipeA` (0 do checklist + 1 de instalar app), mais verificação explícita de 0 consultas de `nucleo.instalar_app` para `rahz`.
  - Cenário da linha 653 (que testava a regra antiga do NUC.7 de "qualquer 1 usuário conclui") passa a testar a regra nova (só `equipeA` -> `3 de 4`; `donoA` + `equipeA` -> `4 de 4`).
- `e2e/hoje.spec.ts` e `e2e/implantacao.spec.ts`: `equipeA` sem evento no `espacoA` passa a ver o cartão `"Instalar o app no celular"` no Hoje (e `"Nada marcado para hoje"` continua verificado para quem já instalou o app).

## 7. Plano de testes e matriz critério -> evidência

### Testes unitários e de componente
- `src/lib/instalar-app.test.ts`: testa `detectarPlataformaInstalacao` para Android Chrome (com e sem `beforeinstallprompt`), Safari iPhone, Safari iPadOS (desktop UA + `maxTouchPoints`), Chrome iPhone (`CriOS`), Firefox iPhone (`FxiOS`), Edge iPhone (`EdgiOS`), WebView iOS sem `Safari/`, modo `standalone` sobrepondo qualquer UA, e desktop comum.
- `src/web/instalar.test.tsx`: renderização da tela `/instalar` para cada caso (`android-prompt` com clique em `"Instalar"` chamando `prompt()` e lidando com `accepted`/`dismissed`, `android-sem-prompt`, `ios-safari` com 3 passos e 3 ilustrações SVG acessíveis, `ios-outro-navegador` com `"Abra este endereço no Safari para instalar"` e cópia de endereço, `standalone` com `"O app já está instalado neste aparelho"`).
- `src/lib/sanitizar-sentry.ts` (teste em `src/implantacao/implantacao.test.ts`): `normalizarCaminhoRota('/instalar') === '/instalar'`.

### Testes de banco e integração (`src/implantacao/implantacao.test.ts` e `src/encaixes/hoje.test.ts`)
- Nova regra do passo `nucleo.app_instalado` (`condicaoSql` + `avaliarImplantacao`):
  - Espaço com `dono` + 1 `equipe`: só o dono instalou -> passo **não concluído** (`false`).
  - Espaço com `dono` + 1 `equipe`: dono e equipe instalaram -> passo **concluído** (`true`).
  - Espaço com `dono` + 1 `equipe` + `rahz` permanente + `rahz` `somente_suporte = true` sem evento -> passo **concluído** (`true`), provando que `rahz` e `somente_suporte` não atrapalham.
  - Espaço sem equipe (só `dono`): só o dono instalou -> passo **concluído** (`true`).
  - Isolamento RLS: instalação no espaço B não conta no espaço A.
  - Contagem de SQL: `avaliarImplantacao` continua executando **1 única consulta SQL**.
- Encaixe `nucleo.instalar_app` no Hoje:
  - Aparece para `dono` e `equipe` sem o evento no espaço ativo, com link `/instalar`.
  - Desaparece imediatamente para quem já tem `nucleo.app_instalado` naquele espaço (sem afetar o outro membro nem outro espaço).
  - Nunca aparece para `rahz` (permanente ou em modo suporte) e executa **0 consultas** para `rahz`.
  - Executa exatamente **1 consulta** por encaixe para `equipe` e `dono`.
- Passo `nucleo.app_instalado` na resposta de `GET /api/nucleo/implantacao`: devolve `link: '/instalar'` e não devolve mais `orientacao`.

### Testes E2E (`e2e/instalar-app.spec.ts` a 375 px + fonte 200%)
- **CA1 (Android):** com user agent Android e evento `beforeinstallprompt` simulado, `/instalar` mostra o botão `"Instalar"`, o clique dispara `prompt()` e o manifesto publicado confirma `display: "standalone"` e `start_url: "/hoje"` (abertura em tela cheia pelo ícone).
- **CA2 (Safari iOS):** com user agent de Safari no iPhone, `/instalar` exibe os 3 passos e as ilustrações SVG de Compartilhar e `"Adicionar à Tela de Início"`, sem rolagem horizontal em `375 px` nem com fonte em `200%`.
- **CA3 (Chrome iOS):** com user agent `CriOS` no iPhone, `/instalar` exibe `"Abra este endereço no Safari para instalar"` e o botão `"Copiar endereço"`, sem rolagem horizontal em `375 px` nem com fonte em `200%`.
- **CA4 (Standalone + Hoje):** membro (`equipeA`) abre `/hoje` vendo o cartão `"Instalar o app no celular"` com link para `/instalar`; ao abrir novamente com `(display-mode: standalone)` simulado, `POST /api/nucleo/app-instalado` grava o evento no banco, `/instalar` exibe `"O app já está instalado neste aparelho"` e o cartão desaparece do `/hoje` daquele membro (enquanto `rahz` nunca vê o cartão).

### Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
|---|---|
| 1. No Android, a tela mostra o botão `"Instalar"`, e depois de instalar o app abre em tela cheia pelo ícone | `src/lib/instalar-app.test.ts`, `src/web/instalar.test.tsx`, `e2e/instalar-app.spec.ts` (`beforeinstallprompt` simulado + conferência de `manifest.webmanifest` com `display: 'standalone'`) |
| 2. No Safari do iPhone, a tela mostra os 3 passos com as imagens de Compartilhar e de `"Adicionar à Tela de Início"` | `src/lib/instalar-app.test.ts`, `src/web/instalar.test.tsx` e `e2e/instalar-app.spec.ts` (UA Safari iOS, 375 px e fonte 200%) |
| 3. No Chrome do iPhone, a tela mostra `"Abra este endereço no Safari para instalar"` | `src/lib/instalar-app.test.ts`, `src/web/instalar.test.tsx` e `e2e/instalar-app.spec.ts` (UA `CriOS`, botão `"Copiar endereço"`, 375 px e fonte 200%) |
| 4. Aberto pelo ícone, o app registra a instalação, e o cartão de instalação some do Hoje daquele membro | `src/encaixes/hoje.test.ts`, `src/implantacao/implantacao.test.ts` e `e2e/instalar-app.spec.ts` (`display-mode: standalone` simulado gravando `nucleo.app_instalado` e removendo o cartão do `/hoje`) |

## 8. Riscos e mitigações

- **Perda do evento `beforeinstallprompt` antes de abrir `/instalar`:** mitigado capturando o evento desde a montagem inicial do app em `src/web/instalacao-pwa.ts` (armazenando em memória para consumo quando o usuário chegar a `/instalar`).
- **Orçamento do bundle inicial (teto 200 KB gzip, hoje em 196.44 KB gzip):** mitigado colocando toda a tela `/instalar` e os 3 SVGs em chunk `React.lazy` (`src/web/instalar.tsx`), adicionando ao bundle inicial apenas o listener mínimo de `beforeinstallprompt` (~300 bytes gzip) e o registro da rota.
- **Vazamento de papel `rahz` no encaixe `nucleo.instalar_app`:** mitigado com `papeisExcluidos: ['rahz']` avaliado no filtro prévio de `executarEncaixesHoje` (0 consultas e 0 savepoints para `rahz`) mais guarda defensiva em `carregar`.
- **Falso positivo de `NOT EXISTS` em espaço sem dono/equipe:** mitigado exigindo `EXISTS (membro dono/equipe ativo)` antes de `NOT EXISTS (membro sem evento)` em `condicaoAppInstalado`.
- **Cópia de endereço bloqueada em HTTP ou WebView:** mitigado com fallback seguro quando `navigator.clipboard.writeText` não está disponível e feedback claro ao usuário.
- **Zero ativos externos e zero cópia de ícones da Apple:** todas as 3 ilustrações serão SVGs esquemáticos autorais no repositório, sem URLs externas nem capturas de tela.
