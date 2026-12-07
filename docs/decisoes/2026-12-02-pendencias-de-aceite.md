# Decisão: Pendências de aceite e envio do link (DOC.3)

- **Data:** 2026-12-02
- **Card:** DOC.3 (`t_07f9602e`), bloco `documentos`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Geração de link pessoal sem senha (`finalidade = 'aceite'`) e papel (`dono` vs `equipe`). Sem migration.

## 1. O que entra

1. **Rotas reais no bloco `documentos` (`src/blocos/documentos/rotas.ts`, `servico.ts`, `src/servidor/autorizacao.ts`):**
   - `GET /api/documentos/pendentes` (`bloco: 'documentos'`, `papelMinimo: 'dono'`): consulta única agregada (limite 500 clientes ativos pendentes) listando famílias com termos obrigatórios pendentes entre clientes com vínculo ativo hoje no fuso do espaço.
   - `POST /api/documentos/links-aceite` (`bloco: 'documentos'`, `papelMinimo: 'dono'`): recebe `{ criancaId, responsavelId?, escopo? }`, confere no servidor que a criança pertence ao espaço ativo e que o responsável (se enviado) consta em `public.relacoes` para aquela criança no espaço ativo, gera o link pessoal via `nucleo.gerarLink` (`finalidade: 'aceite'`, prazo de 30 dias, só o hash SHA-256 gravado em `public.links_acesso`) na mesma transação e devolve o link, a mensagem montada do pacote (só primeiros nomes) e `linkWhatsApp` (ou `null` quando o responsável está sem telefone).
   - `GET /api/documentos/pessoas/:pessoaId/situacao` (já existente, `papelMinimo: 'equipe'`): passou a incluir `fuso` junto com `termos` na mesma consulta para exibir a data do aceite no fuso do espaço (`14/11/2026 14:30`).
2. **Mensagem do pacote e WhatsApp (`src/pacotes/artes-marciais/termos.ts`, `src/pacotes/artes-marciais/index.ts`, `src/lib/documentos.ts`, `src/lib/organizacoes.ts`):**
   - `PACOTE_ARTES_MARCIAIS.configuracao.documentos.mensagemEnvioLink` declara os modelos para 1 criança (`"Olá, {responsavel}! Para {vinculo} de {crianca}, precisamos do seu aceite: {link}"`) e para mais de uma (`"Olá, {responsavel}! Para {vinculos} de {criancas}, precisamos do seu aceite: {link}"`).
   - Os termos de nicho saem do dicionário do espaço (`t('vinculo', { artigo: true })`), e a mensagem leva somente o primeiro nome do responsável e o(s) primeiro(s) nome(s) da(s) criança(s).
   - `gerarLinkWhatsApp(telefone, mensagem)` em `src/lib/organizacoes.ts` acrescenta `?text=` com `encodeURIComponent`.
3. **Cartão no Hoje do dono (`src/blocos/documentos/encaixes.ts`, `src/encaixes/index.ts`):**
   - Encaixe `documentos.aceites_pendentes` (`tela: 'hoje'`, `bloco: 'documentos'`, `papelMinimo: 'dono'`, `prioridade: 15`), em consulta agregada única na transação do pedido. Mostra a contagem de famílias aguardando aceite e o atalho `"Ver pendentes"` para `/termos/pendentes`; some quando a contagem chega a zero e não executa para `equipe`.
4. **Passo do checklist de implantação (`src/blocos/documentos/config.ts`, `src/implantacao/index.ts`):**
   - `documentos.enviar_consentimentos` (ordem `35`, link `/termos/pendentes`, texto `"Enviar consentimentos"`). Fica concluído quando existe ao menos um cliente com vínculo ativo hoje e um termo obrigatório publicado, e nenhum cliente ativo hoje está sem aceite na versão vigente dos termos obrigatórios.
5. **Telas (`src/web/ficha-termos.tsx`, `src/web/ficha.tsx`, `src/web/termos-pendentes.tsx`, `src/web/blocos.tsx`, `src/web/rotas.tsx`):**
   - `SecaoTermos` na ficha (`/clientes/:id`, quando o bloco `documentos` está ligado): mostra `"Consentimento: pendente"` ou `"Consentimento: aceito em DD/MM/AAAA HH:MM"`. O botão `"Enviar link"` aparece apenas para `dono` e `rahz` quando há termo pendente e responsável cadastrado.
   - Tela `/termos/pendentes` (carregada sob demanda via `React.lazy`, `papelMinimo: 'dono'`, bloco `documentos`): uma linha por família, com os filhos pendentes e o botão `"Enviar link"`. Para responsável com telefone, exibe `"Abrir no WhatsApp"` (`href` com `https://wa.me/...?text=...`) e `"Copiar link"`; sem telefone, exibe o link para copiar sem botão de WhatsApp quebrado.
   - Os quatro estados (carregando, erro com `"Tentar de novo"`, vazio e sucesso) estão cobertos nas duas telas, sem rolagem horizontal em 375 px e com fonte em 200%.
6. **Sanitização de logs e Sentry (`src/lib/sanitizar-sentry.ts`):**
   - Segmentos `'pendentes'` e `'links-aceite'` adicionados à lista permitida (`SEGMENTOS_ROTA_PERMITIDOS`). Nenhum token, URL de link, nome ou telefone entra em log, evento ou erro.

## 2. Decisões tomadas (para confirmação do Gustavo no PR)

- **Família com dois responsáveis e irmãos com contatos principais diferentes:** cada criança ativa pendente é agrupada pelo seu `contato_principal` em `public.relacoes` (com desempate determinístico por responsável com telefone e relação mais antiga caso nenhum esteja marcado como principal). Assim, mãe (contato principal) e pai (secundário) não geram linhas duplicadas; irmãos com o mesmo contato principal ficam numa única linha e recebem um único link (o DOC.2 já exibe todas as crianças daquele responsável); irmãos com contatos principais diferentes aparecem na linha do respectivo contato principal; criança ativa sem responsável cadastrado aparece listada com aviso claro e link para a ficha, sem botão de envio quebrado.
- **Links de aceite anteriores do mesmo responsável:** ao tocar novamente em `"Enviar link"`, um novo link de 30 dias é gerado e os links anteriores permanecem válidos (não são revogados automaticamente). Isso evita invalidar uma mensagem já enviada no WhatsApp caso o dono toque em `"Enviar link"` mais de uma vez ou reenvie para a família; o aceite no banco já é idempotente por versão, criança e responsável.
- **Escola sem alunos ativos no passo `"Enviar consentimentos"`:** o passo exige explicitamente `EXISTS` de vínculo ativo hoje e `EXISTS` de termo obrigatório publicado antes do `NOT EXISTS` de pendência. Numa escola vazia (zero alunos ativos), o passo nunca aparece como concluído.
- **Fluxo de 1 toque sem bloqueio de pop-up:** ao tocar em `"Enviar link"`, o botão gera o token sob demanda na API (`POST /api/documentos/links-aceite`) e exibe imediatamente o botão `"Abrir no WhatsApp"` (`<a href="https://wa.me/..." target="_blank" rel="noopener noreferrer">`) e `"Copiar link"`, evitando bloqueio de `window.open` assíncrono em Safari iOS e evitando gerar tokens ociosos ao carregar a tela.

## 3. Seed de demonstração

Em `scripts/seed/tipos.ts`, `scripts/seed/pessoas.ts` e `scripts/seed/documentos.ts`:
- Acrescentada a família de demonstração `Carla Souza` (`+5521999990020`, contato principal) com dois filhos ativos pendentes (`Ana Souza` e `Bento Souza`), matriculados em `grupoHojeSemEquipe` para não alterar a ocupação nem o histórico de frequência de `grupoA`.
- Mantidos `Gabriel Exemplo` (ativo com consentimento aceito) e `Davi Exemplo` (ativo com consentimento pendente, filho de `Clara Exemplo`), além de `Sofia Filial` (aceita no espaço B).

## 4. Fora do escopo

- Envio automático pela API oficial do WhatsApp (V2).
- Edição do texto da mensagem de envio pela escola (COM.1, V1).
