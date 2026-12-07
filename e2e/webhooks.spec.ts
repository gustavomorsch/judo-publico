import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

test('POST /webhooks/* passa pelo Worker (run_worker_first) e aplica LIMITE_WEBHOOK real sob rajada', async ({ request }, testInfo) => {
  const headers = {
    'CF-Connecting-IP': '192.0.2.190',
    'Content-Type': 'application/json',
  }

  // Origem desconhecida prova que POST /webhooks/* chega ao Worker em vez de cair no fallback SPA dos assets.
  const desconhecida = await request.post('/webhooks/origem-inexistente', {
    headers,
    data: { id: 'e2e-1' },
  })
  expect(desconhecida.status()).toBe(404)
  expect(desconhecida.headers()['cache-control']).toBe('no-store')
  expect(await desconhecida.json()).toEqual({
    error: { code: 'NOT_FOUND', message: 'Origem não encontrada.' },
  })

  // Origem teste sem sessão chega ao handler do webhook (401 sem assinatura válida ou 503 se sem segredo no ambiente do CI), nunca 200 HTML nem 401 de sessão.
  const rotaTeste = await request.post('/webhooks/teste', {
    headers,
    data: { id: 'e2e-2' },
  })
  expect([401, 503]).toContain(rotaTeste.status())
  expect(rotaTeste.headers()['content-type']).toContain('application/json')
  const corpoRotaTeste = (await rotaTeste.json()) as { error?: { code?: string } }
  expect(corpoRotaTeste.error?.code).not.toBe('UNAUTHENTICATED')

  // Rajada pelo mesmo IP aciona o binding local real LIMITE_WEBHOOK (60/60).
  const statusRajada: number[] = []
  let recusa: { status: number; retryAfter: string; cacheControl: string; corpo: unknown } | undefined
  for (let lote = 0; lote < 24 && !recusa; lote += 1) {
    const respostas = await Promise.all(
      Array.from({ length: 10 }, () =>
        request.post('/webhooks/origem-inexistente', { headers, data: { id: `rajada-${lote}` } }),
      ),
    )
    for (const resposta of respostas) {
      statusRajada.push(resposta.status())
      expect([404, 429]).toContain(resposta.status())
      if (resposta.status() === 429) {
        recusa = {
          status: resposta.status(),
          retryAfter: resposta.headers()['retry-after'],
          cacheControl: resposta.headers()['cache-control'],
          corpo: await resposta.json(),
        }
      }
      await resposta.dispose()
    }
  }

  expect(recusa).toEqual({
    status: 429,
    retryAfter: '60',
    cacheControl: 'no-store',
    corpo: { error: { code: 'RATE_LIMITED', message: 'Muitas chamadas. Tente novamente em instantes.' } },
  })

  // Outro IP continua liberado, e /api/saude do mesmo IP não foi afetado pelo limite de webhooks.
  const outroIp = await request.post('/webhooks/origem-inexistente', {
    headers: { 'CF-Connecting-IP': '192.0.2.191', 'Content-Type': 'application/json' },
    data: { id: 'e2e-outro-ip' },
  })
  expect(outroIp.status()).toBe(404)

  const saude = await request.get('/api/saude', { headers: { 'CF-Connecting-IP': '192.0.2.190' } })
  expect(saude.status()).toBe(200)

  const evidencia = testInfo.outputPath('evidencia-webhooks.json')
  await writeFile(
    evidencia,
    JSON.stringify(
      {
        ambiente: 'Wrangler local, env teste, run_worker_first + LIMITE_WEBHOOK real 60/60',
        desconhecida: { status: desconhecida.status() },
        rotaTeste: { status: rotaTeste.status(), code: corpoRotaTeste.error?.code },
        rajada: { chamadas: statusRajada.length, status: statusRajada },
        recusa,
        outroIp: { status: outroIp.status() },
        saudeMesmoIp: { status: saude.status() },
      },
      null,
      2,
    ),
  )
  await testInfo.attach('evidencia-webhooks', { path: evidencia, contentType: 'application/json' })
})
