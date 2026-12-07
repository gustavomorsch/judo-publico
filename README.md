# judo

Plataforma de gestão do dia a dia para empreendedor individual e microempresa, pensada a partir de uma escola de judô infantil. É um projeto da Rahz Comunicação, construído pela fábrica de agentes `hermes-fabrica`.

O plano do produto (premissas, regras, vocabulário e os cards) fica no Drive da fábrica, em `08_Fabrica_Software/entrada/judo/`. Dentro do container da fábrica: `/fabrica/entrada/judo/`.

**Estado:** fundação da plataforma na stack nova (prova da stack), cards FUN.0 a FUN.12. Nada em produção.

## Limite das rotas de saúde (FUN.13)

`/api/saude` e todos os seus subcaminhos passam pelo binding Workers Rate Limiting
`LIMITE_SAUDE` antes do handler, com 60 chamadas em 60 segundos por IP e grupo de
saúde. A chave usa somente `CF-Connecting-IP`, fornecido pela Cloudflare em produção.
`X-Forwarded-For` é ignorado. Sem IP no ambiente local, a chave é fixa (`saude:local`).
O app não registra nem persiste IPs, e não mantém contador próprio.

Namespaces exclusivos de judo, aprovados no plano do FUN.13:

| Ambiente no Wrangler | Namespace | Execução local |
| --- | --- | --- |
| Padrão, desenvolvimento | `2026112001301` | `pnpm exec wrangler dev --local` |
| `teste` | `2026112001302` | `pnpm exec wrangler dev --local --env teste` |

Os IDs são identificadores de configuração, não credenciais. Não reutilizar em
outro app ou ambiente. Produção ainda não está configurada: sua publicação futura
precisa declarar um namespace próprio, sem reutilizar desenvolvimento ou teste.
Não houve deploy neste card.

Quando o binding recusa, a resposta é 429, com `Cache-Control: no-store` e
`Retry-After: 60` (orientação de espera, não promessa de reset exato). Binding
ausente ou com erro produz 503 sem executar o handler, também sem cache. As demais
rotas não consultam o binding.

O limite é aproximado por localização da Cloudflare, não global nem estrito. Ele
atua após iniciar o Worker, não elimina a contagem de requisições, não garante
teto de gasto e não substitui proteção de borda. IPs compartilhados também
compartilham a cota. Referência: [documentação oficial](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

Após `pnpm install --frozen-lockfile` e `pnpm build`, `pnpm test:e2e` inicia Wrangler
local no ambiente `teste`. O teste `e2e/limite-saude.spec.ts` usa o binding real, um
IP sintético reservado para documentação e rajadas limitadas, sem exigir recusa
na chamada 61. Anexa ao relatório Playwright a resposta normal, a recusa e os
status observados, sem IP real. Não usa conta, credencial ou banco.
