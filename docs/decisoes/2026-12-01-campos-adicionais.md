# Decisão: Campos adicionais do pacote (NUC.11)

- **Data:** 2026-12-01
- **Card:** NUC.11 (`t_180ddc8e`), bloco `nucleo` / `pessoas`
- **Status:** Implementado para revisão independente
- **Superfície sensível:** Migration (coluna `campos_extras` em `public.pessoas`) e validação de entrada por pacote.

## 1. O que entra

1. **Declaração tipada no pacote (`src/pacotes/tipos.ts`, `src/pacotes/artes-marciais/index.ts`, `src/pacotes/index.ts`):**
   - `Pacote.camposExtras?.pessoa` aceita uma lista de definições nos quatro tipos previstos: `texto` (com `maximo`), `numero` (com `minimo`, `maximo`, `inteiro`), `data` e `lista` (com `opcoes`).
   - O pacote `artes-marciais` declara `registro_federacao` ("Registro na federação", tipo `texto`, `maximo: 30`).
   - `obterCamposExtrasPessoaPacote(pacote)` devolve `[]` para qualquer pacote que não declare campos adicionais (ou pacote desconhecido), sem criar pacote de nicho fictício em produção.
2. **Validação gerada do pacote (`src/lib/campos-extras.ts`):**
   - `criarEsquemaCamposExtras(definicoes)` gera um esquema Zod estrito para o pacote do espaço ativo.
   - Recusa qualquer chave fora da declaração com `"Campo não permitido neste pacote."` (inclusive chaves de protótipo ou quando o pacote declara zero campos).
   - Recusa texto acima de `maximo` com `"Use até <maximo> caracteres"` (para 30, `"Use até 30 caracteres"`).
   - Valida os quatro tipos (`texto`, `numero`, `data` ISO válida no calendário, `lista` dentro de `opcoes`). Valores vazios (`""` ou `null`) limpam a chave no objeto gravado.
3. **Banco e migration (`drizzle/0076_pessoas_campos_extras.sql`):**
   - Acréscimo aditivo e compatível com a versão anterior em `public.pessoas`: `campos_extras jsonb NOT NULL DEFAULT '{}'::jsonb` e `CHECK (jsonb_typeof(campos_extras) = 'object')`.
   - `gravarPessoasImportacao` (NUC.13) segue gravando sem alterações, herdando o default `'{}'::jsonb`.
   - `dadosDaPessoa` e `apagarDadosDaPessoa` (NUC.14): a exportação JSON/CSV inclui `camposExtras`, e o apagamento do titular exclui a linha de `public.pessoas` e anonimiza eventos.
4. **Serviço, autorização e eventos (`src/blocos/pessoas/servico.ts`, `rotas.ts`, `cadastro-rapido.ts`):**
   - Nova rota `PATCH /api/pessoas/:id/campos-extras` registrada em `CLASSIFICACAO_ROTAS` com `{ bloco: 'pessoas', papelMinimo: 'dono' }` e `exigirPapel('dono')`.
   - Segmento `'campos-extras'` adicionado à allowlist de `src/lib/sanitizar-sentry.ts`.
   - Gravação de `camposExtras` também suportada na criação (`POST /api/pessoas`, `POST /api/pessoas/cadastro-rapido`) e atualização (`PATCH /api/pessoas/:id`), sempre exigindo papel mínimo `dono` quando `camposExtras` é enviado (equipe recebe `403`, impedindo contorno da rota dedicada).
   - Toda alteração grava evento `pessoa.atualizada` na mesma transação com `dados: { camposAlterados: ['camposExtras'], chavesCamposExtras: [...] }`: apenas nomes de chaves, nunca os valores (proteção de dado pessoal).
   - `GET /api/pessoas/:id/ficha` inclui `camposExtras: { definicoes, valores }` sem consulta extra ao banco; `GET /api/espacos/ativo` inclui `camposExtrasPessoa` para o formulário de cadastro rápido.
5. **Telas (`src/web/ficha-campos-extras.tsx`, `src/web/campos-extras-inputs.tsx`, `src/web/ficha.tsx`, `src/web/cliente-novo.tsx`):**
   - Na ficha, a seção "Informações adicionais" só aparece quando o pacote do espaço declara campos (`definicoes.length > 0`).
   - No cadastro rápido (`/clientes/novo`), os campos aparecem recolhidos em "Mais informações" apenas para `dono` e `rahz` quando o pacote declara campos.
   - Os quatro estados estão cobertos (vazio, carregando/salvando, erro por campo com foco e erro geral com "Tentar de novo" preservando o digitado, sucesso com invalidação da ficha).

## 2. Decisões tomadas

- **Acesso da equipe:** o card determina que o dono preenche. A equipe tem leitura na ficha (modo somente leitura, sem formulário nem botão Salvar, apenas para alunos a que já tem acesso pela RLS de alocações do EQP.2), não vê os campos no cadastro rápido e recebe `403` em qualquer tentativa de gravação. Decisão registrada no PR para confirmação do Gustavo.
- **Prova do critério 4 sem pacote fictício em produção:** só existe o pacote `artes-marciais` em produção. A ausência do campo em outro pacote é provada nos testes unitários, de banco/HTTP, de componente e E2E com um espaço configurado com `pacote_id = 'outro-pacote'` (sem declaração em `PACOTES_POR_ID`, devolvendo lista vazia) e fixtures sem `camposExtras`.
- **Sem truncar `maxLength` no input de texto:** o `<Input>` na ficha e no cadastro não aplica `maxLength={def.maximo}` para que tentar salvar 40 caracteres dispare a validação do serviço e exiba `"Use até 30 caracteres"`, conforme o roteiro "Como testar" do card.

## 3. Seed de demonstração

Em `scripts/seed/pessoas.ts`, alunos de demonstração recebem mistura de preenchidos (`Lucas Exemplo`, `Gabriel Exemplo`, `Pedro Filial`) e vazios (`Marina Exemplo`, `Davi Exemplo`, `Sofia Filial`).

## 4. Fora do escopo

- Campos adicionais criados pelo dono.
- Campos adicionais em outras entidades (previstos na EVT.1).
