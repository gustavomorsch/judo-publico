# Decisão: Segundo fator para a Rahz (NUC.15)

- **Data:** 2026-11-28
- **Card:** NUC.15 (`t_cd229b36`), bloco `nucleo`
- **Status:** Aprovada
- **Superfície sensível:** autenticação (sessão, login em duas etapas, TOTP e códigos de recuperação), autorização global/por espaço e migration no schema `auth`.

## Ajustes confirmados antes da implementação

1. **Dependência `uqr` fixada em `0.1.3`:** licença MIT, sem subdependências, importada exclusivamente no chunk `React.lazy` de `src/web/segundo-fator.tsx`.
2. **Desativar com `403` para operadores e bloqueio de `/api/espacos` + `POST /api/espacos/ativo`:** aprovados.
3. **Gancho em `/sign-in/email-otp`:** usa apenas utilitários/API do Better Auth (`createAuthCookie`, `setSignedCookie`, `internalAdapter`, `createAuthMiddleware`), sem copiar criptografia, com comentário citando `signInPaths` e a versão `1.7.26`, e teste do fluxo inteiro (código do e-mail -> TOTP -> sessão válida; código do e-mail -> código de recuperação -> sessão válida) que quebra se uma atualização do Better Auth alterar esse formato.
4. **`segundo_fator_verificado_em` exclusivo do servidor:** gravado somente na verificação de TOTP, na verificação de código de recuperação e na confirmação do primeiro código; testes comprovam que sessão de operador sem 2FA fica com o campo nulo e recebe `SEGUNDO_FATOR_NECESSARIO`, e que nenhuma rota aceita esse campo enviado pelo cliente.
5. **Helper `tests/banco/segundo-fator-teste.ts`:** restrito a `tests/`, nunca importado por código de produção em `src/` nem incluído no build (`dist/`), conferido no PR.

## 1. Objetivo e escopo

Proteger o acesso de quem opera vários espaços pela Rahz (operadores em `privado.operadores_rahz` e sessões com papel `rahz` permanente ou de suporte do NUC.9), exigindo um segundo fator via aplicativo autenticador (TOTP de 6 dígitos) além do código por e-mail. Para donos de escola, o segundo fator é opcional e pode ser ligado em **Configurações > Segurança**.

**Fora do escopo:** chave física (WebAuthn/FIDO2), segundo fator obrigatório para o dono, OTP por e-mail como segundo fator e "confiar neste aparelho" (`trustDevice`).

## 2. Configuração do plugin `twoFactor` (Better Auth 1.7.26)

Em `src/servidor/autenticacao.ts`, adicionaremos `twoFactor(...)` (importado de `'better-auth/plugins'`) em `criarInstanciaAuth`:

```ts
twoFactor({
  issuer: 'Rahz Escola',
  allowPasswordless: true,
  skipVerificationOnEnable: false,
  totpOptions: {
    digits: 6,
    period: 30,
  },
  // otpOptions omitido intencionalmente: OTP por e-mail como 2FA fica desligado (OTP_NOT_CONFIGURED).
  backupCodeOptions: {
    amount: 10,
    length: 10,
    storeBackupCodes: 'encrypted',
  },
  twoFactorCookieMaxAge: 600, // 10 minutos para concluir a verificação no login
  accountLockout: {
    enabled: true,
    maxFailedAttempts: 10,
    durationSeconds: 900, // 15 minutos
  },
})
```

### 2.1 Avaliação de `allowPasswordless`

Na versão 1.7.26 (`node_modules/better-auth/dist/utils/password.mjs`, linhas 72-76):

```js
async function shouldRequirePassword(ctx, userId, allowPasswordless) {
  if (!allowPasswordless) return true;
  const credentialAccount = await ctx.context.internalAdapter.findCredentialAccount(userId);
  return Boolean(credentialAccount?.password);
}
```

- Como `emailAndPassword.enabled` é `false` no projeto e nenhum usuário possui conta `credential` com senha (o login é 100% sem senha via `emailOTP`), sem `allowPasswordless: true` os endpoints `enableTwoFactor`, `disableTwoFactor` e `generateBackupCodes` sempre falhariam com `INVALID_PASSWORD`.
- Com `allowPasswordless: true`, o plugin permite ligar e gerenciar o segundo fator sem exigir senha quando não existe conta com senha, mantendo a exigência se algum dia existir uma conta `credential`.
- **Contrapartida de segurança mitigada nas nossas rotas:** como não há confirmação por senha ao gerenciar um 2FA já ativo, nossas rotas `POST /api/auth/segundo-fator/codigos-recuperacao` e `POST /api/auth/segundo-fator/desativar` exigirão **sessão autenticada com 2FA já verificado** mais um **código TOTP atual de 6 dígitos** conferido antes de executar a ação. Além disso, `desativar` recusa com `403` para operadores em `privado.operadores_rahz` (que precisam manter o segundo fator ligado).

### 2.2 Garantias contra OTP por e-mail e `trustDevice`

- Não montamos o roteador genérico do Better Auth; expomos apenas nossas rotas Hono explícitas com validação Zod estrita.
- `otpOptions` não é configurado (`sendOTP` indefinido), então o método `'otp'` é recusado pelo próprio plugin (`OTP_NOT_CONFIGURED`) e nossas rotas sempre fixam `method: 'totp'`.
- Nossas rotas nunca aceitam nem repassam `trustDevice`: sempre chamam `verifyTOTP` e `verifyBackupCode` com `trustDevice: false`, impedindo emissão ou leitura do cookie `trust_device`.
- Os 10 códigos de recuperação são devolvidos uma única vez na resposta de `POST /api/auth/segundo-fator/iniciar` (e, quando regenerados, uma única vez em `POST /api/auth/segundo-fator/codigos-recuperacao`). `viewBackupCodes` (que já é `serverOnly` no plugin) nunca é exposto.

## 3. Prova de que `/sign-in/email-otp` não é interceptado e checagem própria

### 3.1 Por que o Better Auth 1.7.26 não intercepta o nosso login

Em `node_modules/better-auth/dist/plugins/two-factor/index.mjs` (linhas 22-26 e 303-306):

```js
const signInPaths = new Set([
  "/sign-in/email",
  "/sign-in/username",
  "/sign-in/phone-number",
]);
```

O `hooks.after` do plugin só dispara quando `signInPaths.has(context.path ?? "")`. Como o nosso login usa `auth.api.signInEmailOTP` (caminho `/sign-in/email-otp`), o hook do plugin **nunca executa**: mesmo com `user.twoFactorEnabled = true`, `signInEmailOTP` devolve imediatamente uma sessão válida e o cookie `session_token`, sem criar desafio nem cookie `two_factor`.

### 3.2 Teste de prova (sem alterar `node_modules`)

Escreveremos um teste dedicado em `src/blocos/nucleo/segundo-fator.test.ts` que:
1. Instancia `betterAuth` apenas com `emailOTP` + `twoFactor` (sem a nossa checagem própria), ativa o 2FA de um usuário e chama `auth.api.signInEmailOTP`: prova que o Better Auth 1.7.26 **não** gera `twoFactorRedirect` nem o cookie `two_factor` e cria sessão direta (comprovando o comportamento atual do pacote).
2. Repete o mesmo login passando pela nossa instância/camada (`verificarCodigoNoBanco` / `POST /api/auth/verificar-codigo`): prova que a sessão temporária é destruída na mesma transação, nenhum cookie de sessão é emitido e apenas o cookie assinado `two_factor` + resposta `{ segundoFatorPendente: true }` são devolvidos.

### 3.3 Checagem própria (sem patch em `node_modules`)

Registraremos um pequeno plugin local em `src/servidor/autenticacao.ts` (`interceptarEmailOtpComSegundoFator`) após `twoFactor(...)` em `plugins`:

1. `hooks.after` com `matcher: (ctx) => ctx.path === '/sign-in/email-otp'`.
2. Quando `ctx.context.newSession?.user?.twoFactorEnabled === true`, confere na tabela `auth.two_factor` que o usuário possui registro com `verified = true`.
3. Na mesma transação `app_auth`:
   - Apaga a sessão recém-criada (`ctx.context.internalAdapter.deleteSession(data.session.token)`) e chama `ctx.context.setNewSession(null)`.
   - Expira/remove qualquer `Set-Cookie` de sessão da resposta.
   - Cria os dois registros nativos em `auth.verification` com validade de 10 minutos (`twoFactorCookieMaxAge = 600`):
     - `identifier = '2fa-' + tokenAleatorio` com `value = userId`;
     - `identifier = '2fa-attempts-' + identifier` com `value = '0'`.
   - Grava o cookie assinado nativo `two_factor` via `ctx.context.createAuthCookie('two_factor', { maxAge: 600 })` e `ctx.setSignedCookie(...)`.
   - Devolve `ctx.json({ twoFactorRedirect: true })`.
4. Benefício direto: na etapa seguinte (`POST /api/auth/segundo-fator/verificar`), `auth.api.verifyTOTP` e `auth.api.verifyBackupCode` executam **100% nativamente** pelo `verifyTwoFactor(ctx)` do Better Auth, incluindo:
   - validação e consumo atômico do desafio (`consumeVerificationValue`);
   - contagem atômica de tentativas por desafio (`beginAttempt(5)`);
   - bloqueio temporário por conta (`accountLockout`: 10 falhas consecutivas -> 15 minutos);
   - consumo atômico de uso único dos códigos de recuperação (`incrementOne` com comparação otimista no campo `backupCodes`, recusando qualquer reuso na segunda tentativa).

## 4. Ciclo de vida da sessão: pendente vs verificada

Combinamos dois estados complementares no banco (sem estado confiável apenas no navegador):

1. **Login com 2FA já ligado (`twoFactorEnabled = true`, operador ou dono):**
   - Depois do código do e-mail, **não existe linha em `auth.session`** (a sessão fica pendente apenas no desafio assinado `two_factor` em `auth.verification`, por até 10 minutos). Qualquer rota autenticada devolve `401 UNAUTHENTICATED`.
   - Ao validar o código TOTP ou de recuperação em `POST /api/auth/segundo-fator/verificar`, o Better Auth cria a `auth.session`, expira o cookie `two_factor` e devolve o cookie de sessão; na mesma transação `app_auth`, gravamos `UPDATE auth.session SET segundo_fator_verificado_em = pg_catalog.now() WHERE token = ...`.
2. **Primeira entrada de operador sem 2FA ligado (`twoFactorEnabled = false`):**
   - O login por e-mail cria a `auth.session` com `segundo_fator_verificado_em = NULL`.
   - `obterSessaoNoBanco` lê em uma única consulta sob `app_auth`: `usuario_e_membro(u.id)`, `usuario_e_operador_rahz(u.id)`, `u.two_factor_enabled` e `s.segundo_fator_verificado_em`.
   - Enquanto `ehOperadorRahz === true` e `!(segundoFatorAtivo && segundoFatorVerificado)`, a sessão inteira do operador fica bloqueada no servidor (devolvendo `403 SEGUNDO_FATOR_NECESSARIO`), liberando apenas sessão, configuração e confirmação do segundo fator.
   - Ao confirmar o primeiro código TOTP em `POST /api/auth/segundo-fator/confirmar`, o Better Auth ativa `two_factor_enabled = true`, marca `auth.two_factor.verified = true` e rotaciona a sessão; na mesma transação, gravamos `segundo_fator_verificado_em = pg_catalog.now()` na nova sessão e revogamos eventuais sessões anteriores daquele usuário (`DELETE FROM auth.session WHERE user_id = ... AND token <> ...`) para que nenhuma sessão antiga sem 2FA sobreviva em outro aparelho.
3. **Sessão com papel `rahz` em um espaço (permanente ou suporte do NUC.9):**
   - Mesmo após `obterContexto`, se `contexto.papel === 'rahz'` e `!(sessao.segundoFatorAtivo && sessao.segundoFatorVerificado)`, o servidor também devolve `403 SEGUNDO_FATOR_NECESSARIO`.

## 5. Rotas liberadas e bloqueadas

### 5.1 Novas rotas da API em `CLASSIFICACAO_ROTAS` (`src/servidor/autorizacao.ts`)

| Rota | Classe em `CLASSIFICACAO_ROTAS` | Papel / Condição |
| --- | --- | --- |
| `POST /api/auth/segundo-fator/verificar` | `{ publica: true, motivo: '...' }` | Conclui o login validando código TOTP (`tipo: 'totp'`) ou de recuperação (`tipo: 'recuperacao'`) usando o cookie assinado `two_factor`, sob limite em `auth.limites_login` e `accountLockout`. |
| `GET /api/auth/segundo-fator/estado` | `{ autenticadaSemEspaco: true, motivo: '...' }` | Devolve `{ ativo, verificadoNestaSessao, obrigatorio, codigosRecuperacaoRestantes }` (sem nunca retornar segredo nem códigos). |
| `POST /api/auth/segundo-fator/iniciar` | `{ autenticadaSemEspaco: true, motivo: '...' }` | Inicia configuração TOTP (`method: 'totp'`); devolve `{ totpURI, chaveManual, codigosRecuperacao }` uma única vez. Recusa com `409` se já estiver ativo. |
| `POST /api/auth/segundo-fator/confirmar` | `{ autenticadaSemEspaco: true, motivo: '...' }` | Valida o primeiro código de 6 dígitos TOTP (com limite em `auth.limites_login`), ativa `twoFactorEnabled`, marca `segundo_fator_verificado_em = now()` na sessão rotacionada e revoga outras sessões do usuário. |
| `POST /api/auth/segundo-fator/codigos-recuperacao` | `{ autenticadaSemEspaco: true, motivo: '...' }` | Exige 2FA ativo e verificado nesta sessão + código TOTP atual (com limite em `auth.limites_login`); gera 10 novos códigos e invalida os anteriores. |
| `POST /api/auth/segundo-fator/desativar` | `{ autenticadaSemEspaco: true, motivo: '...' }` | Recusa com `403` se `ehOperadorRahz` for `true`. Para dono/outros com 2FA ativo e verificado, exige código TOTP atual (com limite em `auth.limites_login`) e desativa o 2FA. |

### 5.2 Matriz de liberação e bloqueio para operador da Rahz sem 2FA verificado

| Grupo de rotas | Rotas | Resultado para operador sem 2FA verificado na sessão |
| --- | --- | --- |
| **Públicas** | `GET /api/saude`, `GET /api/saude/banco`, `POST /api/auth/pedir-codigo`, `POST /api/auth/verificar-codigo`, `POST /api/auth/segundo-fator/verificar`, `POST /api/publico/link`, `POST /webhooks/:origem` | Liberadas |
| **Sessão** | `GET /api/auth/sessao`, `POST /api/auth/sair` | **Liberadas** |
| **Configuração/verificação do 2FA** | `GET /api/auth/segundo-fator/estado`, `POST /api/auth/segundo-fator/iniciar`, `POST /api/auth/segundo-fator/confirmar` | **Liberadas** |
| **Gerenciamento pós-2FA** | `POST /api/auth/segundo-fator/codigos-recuperacao`, `POST /api/auth/segundo-fator/desativar` | **Bloqueadas** (`403 SEGUNDO_FATOR_NECESSARIO` / `403` para `desativar` de operador) |
| **Operador global `/api/rahz/*`** | `GET /api/rahz/acesso`, `GET /api/rahz/espacos`, `POST /api/rahz/espacos`, `POST /api/rahz/espacos/:id/suporte` | **Bloqueadas** (`403 SEGUNDO_FATOR_NECESSARIO`) |
| **Seleção de espaço** | `GET /api/espacos`, `POST /api/espacos/ativo` | **Bloqueadas** (`403 SEGUNDO_FATOR_NECESSARIO`) |
| **Rotas de espaço** | `GET /api/espacos/ativo`, `GET /api/hoje`, `/api/nucleo/*`, `/api/pessoas/*`, `/api/organizacoes/*`, `/api/locais/*`, `/api/grupos/*`, `/api/agenda/*`, `/api/fila/*`, `/api/admin/*`, `/api/demo/*`, `/api/teste/*` | **Bloqueadas** (`403 SEGUNDO_FATOR_NECESSARIO`), tanto pelo bloqueio de sessão do operador quanto pela checagem de `contexto.papel === 'rahz'` (cobrindo `rahz` permanente e suporte do NUC.9) |

## 6. Limite de tentativas na verificação do código

Reaproveitaremos o mecanismo de rate limit já existente no banco: **`auth.limites_login`** em `src/servidor/limites-login.ts` (incremento atômico por janela de 1 hora, chaves com `HMAC-SHA256` sobre `BETTER_AUTH_SECRET`, sem IP nem identificador em texto claro):

- Nova função `verificarLimiteSegundoFator(tx, { segredo, ip, escopo, agora })`:
  - `ip:2fa:<hmac(ip)>`: máximo **20 tentativas por hora por IP** (`LIMITE_VERIFICAR_2FA_POR_IP = 20`);
  - `escopo:2fa:<hmac(escopo)>`: máximo **10 tentativas por hora** por desafio (cookie `two_factor` no login) ou por `usuarioId` (nas rotas autenticadas `confirmar`, `codigos-recuperacao` e `desativar`) (`LIMITE_VERIFICAR_2FA_POR_ESCOPO = 10`).
- Ao estourar, responde **HTTP 429** (`RATE_LIMITED`) com cabeçalho `Retry-After` antes de chamar a verificação criptográfica.
- Em defesa em profundidade durante o login, somam-se as proteções nativas do plugin: `beginAttempt(5)` (invalida o cookie `two_factor` após 5 erros no mesmo desafio) e `accountLockout` (bloqueia por 15 minutos após 10 falhas consecutivas na conta).

## 7. Migrations e permissões (`auth` exclusivo para `app_auth`)

### 7.1 `drizzle/0046_segundo_fator_auth.sql` (gerada por `pnpm db:gerar`)

- Em `auth."user"`: acrescenta `two_factor_enabled boolean NOT NULL DEFAULT false`.
- Em `auth.session`: acrescenta `segundo_fator_verificado_em timestamptz` (nula por padrão).
- Nova tabela `auth.two_factor` (em `src/blocos/nucleo/esquema.ts` e exportada em `src/servidor/esquema.ts`):
  - `id uuid PRIMARY KEY NOT NULL` (UUIDv7)
  - `secret text NOT NULL`
  - `backup_codes text NOT NULL`
  - `user_id uuid NOT NULL UNIQUE` -> FK `auth."user"(id) ON DELETE CASCADE`
  - `verified boolean NOT NULL DEFAULT false`
  - `failed_verification_count integer NOT NULL DEFAULT 0`
  - `locked_until timestamptz`
  - Índices: `auth_two_factor_user_id_unique` (único em `user_id`) e `auth_two_factor_secret_idx` (em `secret`).

### 7.2 `drizzle/0047_permissoes_segundo_fator.sql` (customizada)

- `REVOKE ALL ON TABLE auth.two_factor FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;`
- `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE auth.two_factor TO app_auth;` (nenhum outro papel do app tem leitura ou escrita em `auth.two_factor`, mantendo `app_usuario`, `app_sistema` e `app_publico` com `42501`).
- Nova função estreita `privado.usuario_e_operador_rahz(p_usuario_id uuid)`:
  - `RETURNS boolean`, `LANGUAGE plpgsql`, `STABLE`, `SECURITY DEFINER`, `SET search_path = ''`.
  - Devolve `EXISTS (SELECT 1 FROM privado.operadores_rahz o WHERE o.usuario_id = p_usuario_id)` (mesmo padrão estreito de `privado.usuario_e_membro(uuid)`).
  - `REVOKE ALL` de todos os papéis; `GRANT EXECUTE` exclusivo para `app_auth`.
- **`checar:tabelas` e testes de permissão:**
  - `scripts/checar-tabelas.ts` segue aprovando as 14 tabelas do schema `public` (pois `two_factor` reside no schema `auth`).
  - Atualizaremos `tests/banco/checar-tabelas.test.ts` (lista de tabelas de `auth` passa a incluir `'two_factor'`), `tests/isolamento/papeis-auth.test.ts` (provar `42501` em `auth.two_factor` para `app_usuario`, `app_sistema` e `app_publico`, e conferir `privado.usuario_e_operador_rahz`) e `tests/banco/esquema.test.ts`.

## 8. Privacidade, logs e sanitizador do Sentry

- Nunca registrar em log, evento, resposta de erro ou Sentry: `secret`, `totpURI`, `chaveManual`, `backupCodes`, `codigo`/`code` nem valor do cookie `two_factor`.
- Em `src/lib/sanitizar-sentry.ts`:
  - Acrescentar em `SEGMENTOS_ROTA_PERMITIDOS`: `'segundo-fator'`, `'seguranca'`, `'estado'`, `'iniciar'`, `'confirmar'`, `'verificar'`, `'codigos-recuperacao'`, `'desativar'`, `'two-factor'`, `'enable'`, `'disable'`, `'verify-totp'`, `'verify-backup-code'`, `'generate-backup-codes'`, `'get-totp-uri'`.
  - Acrescentar `'SEGUNDO_FATOR_NECESSARIO'` em `CODIGOS_TECNICOS_PERMITIDOS`.
  - Cobrir com teste automatizado garantindo que qualquer payload com `secret`, `totpURI`, `otpauth://...`, `backupCodes` ou `code` em `extra`, `breadcrumbs`, `request`, `tags` ou `exception.value` seja totalmente descartado por `sanitizarEventoSentry`.

## 9. Telas (375 px, fonte 200%, zero rolagem horizontal, 4 estados)

1. **Etapa de 2º fator no login (`src/web/entrar.tsx`):**
   - Quando `POST /api/auth/verificar-codigo` retorna `{ segundoFatorPendente: true }`, muda para a etapa de segundo fator: pede o código de 6 dígitos do aplicativo autenticador, com alternância para `"Usar código de recuperação"` (`XXXXX-XXXXX`) e botão para voltar ao e-mail.
   - Mantém o pacote inicial enxuto (hoje `194.82 KB gzip`, teto `200 KB`).
2. **Tela de configuração obrigatória `/seguranca/segundo-fator` (`src/web/segundo-fator.tsx`, `React.lazy`):**
   - Justificativa do caminho: `/seguranca/segundo-fator` é independente de espaço ativo (um operador sem 2FA ainda não pode entrar em nenhum espaço nem em `/rahz/*`), enquanto `/configuracoes/seguranca` segue o padrão de `Configurações > ...` dentro do espaço do dono.
   - Redirecionamento no cliente: `RotaAutenticada` redireciona para `/seguranca/segundo-fator` sempre que `sessao.exigeSegundoFator && !sessao.segundoFatorVerificado`, e qualquer `403 SEGUNDO_FATOR_NECESSARIO` em `GuardaOperadorRahz` ou `ConteudoComEspaco` redireciona para `/seguranca/segundo-fator`.
   - Exibe QR code em `<svg>` acessível (gerado no navegador com a biblioteca `uqr`, licença MIT, zero subdependências, ~3 KB gzip, carregada **somente no chunk lazy** de `src/web/segundo-fator.tsx` sem aumentar o pacote inicial nem usar CPU do Worker), a chave em texto (`wrap-anywhere`) com botão `"Copiar chave"`, o campo de confirmação do código de 6 dígitos e, logo após confirmar, a tela de **10 códigos de recuperação** com aviso destacado de que aparecem uma única vez e botão `"Copiar códigos"`.
3. **Tela `Configurações > Segurança` (`/configuracoes/seguranca`, `React.lazy`, `papelMinimo: 'dono'`):**
   - Registrada em `REGISTRO_BLOCOS.nucleo.rotas` com `label: 'Configurações > Segurança'`.
   - Os 4 estados completos (carregando, erro com `"Tentar de novo"`, desativado com botão `"Ativar segundo fator"` e ativo com opção de gerar novos códigos de recuperação e, para donos não operadores, desativar o segundo fator confirmando código TOTP).
4. **Cobertura de nomes de tela (NUC.8):** registrar `/seguranca/segundo-fator` em `NOMES_TELAS_FIXAS` (`"Segundo fator"`) e `/configuracoes/seguranca` via `ROTAS_BLOCOS`.

## 10. Impacto no seed e nos testes existentes

- **Seed (`scripts/seed/nucleo.ts`):** mantemos os operadores semeados (`membroAmbos` e `operadorSuporte`) **sem** 2FA pré-ativado no seed, para não guardar nenhum segredo fixo no repositório e para que, nas versões de teste de PR (`versao-teste.yml`), o operador já caia na tela real de configuração do segundo fator (Critério 1).
- **Testes existentes (8 arquivos Vitest HTTP + 8 specs Playwright que logam como `membroAmbos` ou `operadorSuporte`):** como a trava de 2FA vale no servidor em **todos** os ambientes (sem nenhum atalho em `AMBIENTE=teste`), criaremos um helper exclusivo de testes (`tests/banco/segundo-fator-teste.ts`) que ativa e confirma o TOTP em tempo de teste com segredo gerado na hora pelo Better Auth (zero literal de segredo), mantendo toda a suíte legada passando sob a regra real de 2FA.

## 11. Plano de testes e matriz critério -> evidência

### Lista de testes

- **Unitários e integração HTTP (`src/blocos/nucleo/segundo-fator.test.ts`):**
  - Prova da lacuna da 1.7.26 (`signInEmailOTP` sem nossa checagem não intercepta `twoFactorEnabled = true`) e prova da nossa checagem própria (sessão descartada, cookie `two_factor` assinado emitido, `GET /api/auth/sessao` retorna `401` enquanto pendente).
  - Operador sem 2FA recebe `403 SEGUNDO_FATOR_NECESSARIO` em `/api/rahz/acesso`, `/api/rahz/espacos`, `POST /api/rahz/espacos`, `POST /api/rahz/espacos/:id/suporte`, `GET /api/espacos`, `POST /api/espacos/ativo`, `GET /api/hoje` e `GET /api/espacos/ativo`, mantendo liberados `GET /api/auth/sessao`, `POST /api/auth/sair`, `GET /api/auth/segundo-fator/estado`, `POST /api/auth/segundo-fator/iniciar` e `POST /api/auth/segundo-fator/confirmar`.
  - Membro `rahz` permanente e operador em modo suporte (NUC.9) sem 2FA verificado na sessão recebem `403 SEGUNDO_FATOR_NECESSARIO` em rotas do espaço.
  - Ativação completa via `iniciar` -> `confirmar` (usando `auth.api.generateTOTP` em tempo de teste): retorna 10 códigos de recuperação uma vez, libera a sessão atual, revoga outras sessões antigas do mesmo usuário e libera `/api/rahz/*` e rotas de espaço.
  - Login subsequente de operador e de dono com 2FA ligado exige o 2º código; código TOTP válido conclui o login e libera a sessão.
  - Código de recuperação funciona na 1ª vez e é **recusado (`401`) na 2ª vez** (e recusado em chamadas simultâneas).
  - `trustDevice: true` e `method: 'otp'` são recusados/ignorados (nenhum cookie `trust_device` emitido).
  - Rate limit (`auth.limites_login` -> `429` com `Retry-After`) e `accountLockout` em tentativas repetidas de verificação.
  - Dono ativa, regenera códigos e desativa 2FA com código TOTP; operador recebe `403` ao tentar desativar.
  - Sanitizador do Sentry descarta `secret`, `totpURI`, `backupCodes`, `code` e normaliza as novas rotas.
- **Banco e isolamento (`tests/banco/esquema.test.ts`, `tests/banco/checar-tabelas.test.ts`, `tests/isolamento/papeis-auth.test.ts`):**
  - `auth.two_factor` acessível apenas a `app_auth`; `app_usuario`, `app_sistema` e `app_publico` recebem `42501`.
  - `privado.usuario_e_operador_rahz(uuid)` com `SECURITY DEFINER`, `STABLE`, `search_path=""`, `EXECUTE` exclusivo de `app_auth`.
  - `checar:tabelas` segue verde com `two_factor` no schema `auth`.
- **Componente (`src/web/segundo-fator.test.tsx`):**
  - Redirecionamento de operador sem 2FA ao abrir `/rahz/espacos` para `/seguranca/segundo-fator`.
  - Tela de configuração renderiza QR code (`svg`), chave em texto, valida código e mostra os 10 códigos de recuperação com aviso de exibição única.
  - Tela de login (`TelaEntrar`) avança para pedido do código de 6 dígitos do aplicativo e alterna para código de recuperação.
  - Tela `Configurações > Segurança` cobre os 4 estados e bloqueia `equipe`.
- **E2E (`e2e/segundo-fator.spec.ts`, 375 px e fonte 200%, zero rolagem horizontal):**
  - Operador sem 2FA tenta abrir `/rahz/espacos`, é redirecionado para `/seguranca/segundo-fator`, vê QR code + chave em texto, confirma o TOTP gerado em tempo de teste, vê os 10 códigos de recuperação com aviso, prossegue e acessa `/rahz/espacos`.
  - Operador sai e entra de novo: após o código do e-mail, o login pede o código do aplicativo; entra usando um código de recuperação (1ª vez aceito), sai, tenta reutilizar o mesmo código de recuperação (recusado) e entra com TOTP.
  - Dono abre **Configurações > Segurança**, ativa o segundo fator, sai e entra novamente confirmando que o login dele também passa a pedir o código do aplicativo.

### Matriz critério -> evidência

| Critério de aceite | Evidência planejada |
| --- | --- |
| 1. Um operador da Rahz sem segundo fator vê a tela de configuração antes de qualquer rota `/rahz`. | `src/blocos/nucleo/segundo-fator.test.ts` (`403 SEGUNDO_FATOR_NECESSARIO` em `/api/rahz/*` e rotas de espaço `rahz`), `src/web/segundo-fator.test.tsx` e `e2e/segundo-fator.spec.ts` (redirecionamento para `/seguranca/segundo-fator` a 375 px e 200%). |
| 2. Com o segundo fator ligado, o login pede o código de 6 dígitos do aplicativo depois do código do e-mail. | `src/blocos/nucleo/segundo-fator.test.ts` (prova da lacuna 1.7.26 + checagem própria devolvendo `segundoFatorPendente: true` sem sessão até validar TOTP), `src/web/segundo-fator.test.tsx` e `e2e/segundo-fator.spec.ts`. |
| 3. O sistema recusa um código de recuperação na segunda vez que ele é usado. | `src/blocos/nucleo/segundo-fator.test.ts` (uso único + reuso devolvendo `401` + teste de concorrência) e `e2e/segundo-fator.spec.ts`. |
| 4. `Configurações > Segurança` permite ao dono ligar o segundo fator. | `src/blocos/nucleo/segundo-fator.test.ts` (ativação pelo dono + login seguinte exigindo TOTP), `src/web/segundo-fator.test.tsx` (4 estados e bloqueio de `equipe`) e `e2e/segundo-fator.spec.ts`. |

## 12. Riscos e mitigações

- **Atualização futura do Better Auth passando a interceptar `/sign-in/email-otp`:** se uma versão futura incluir `/sign-in/email-otp` em `signInPaths`, `ctx.context.newSession` já chegará `null` ao nosso hook local (que faz `if (!data?.user?.twoFactorEnabled) return`), evitando duplicação ou quebra.
- **Teto do pacote inicial (194.82 KB gzip, teto 200 KB):** a biblioteca de QR (`uqr`, MIT) e toda a UI de configuração/segurança ficam em chunk `React.lazy` (`src/web/segundo-fator.tsx`); no bundle inicial entra apenas a etapa curta do formulário em `src/web/entrar.tsx`.
- **Vazamento de segredo TOTP ou códigos de recuperação:** armazenados apenas cifrados pelo Better Auth em `auth.two_factor` (restrita a `app_auth`), nunca logados, fora de `public.eventos`, descartados pelo sanitizador do Sentry e gerados dinamicamente nos testes (sem literais).
- **Sessão antiga aberta antes de ativar o 2FA:** mitigada pela coluna `auth.session.segundo_fator_verificado_em` combinada com a revogação das demais sessões do usuário no momento da confirmação.
- **Uso de código de recuperação em requisições paralelas:** mitigado pela escrita otimista do Better Auth (`incrementOne` condicionada ao valor anterior de `backupCodes`) coberta por teste concorrente.
