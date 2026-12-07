import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'

test('o binding local real permite saúde e recusa uma rajada sem afetar outras rotas', async ({ request }, testInfo) => {
  // IP de documentação sintético, isolado das chamadas de prontidão e da PWA.
  const headers = { 'CF-Connecting-IP': '192.0.2.130' }
  const normal = await request.get('/api/saude', { headers })
  const corpoNormal = await normal.json()
  expect(normal.status()).toBe(200)
  expect(corpoNormal).toEqual({
    ok: true,
    versao: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  })
  expect(normal.headers()['cache-control']).toBe('no-store')

  const statusRajada: number[] = []
  let recusa: { status: number; retryAfter: string; cacheControl: string; corpo: unknown } | undefined
  // O limite é aproximado. Procurar uma recusa, não exigir a chamada 61 exata.
  for (let lote = 0; lote < 24 && !recusa; lote++) {
    const respostas = await Promise.all(Array.from({ length: 10 }, () => request.get('/api/saude', { headers })))
    for (const resposta of respostas) {
      statusRajada.push(resposta.status())
      expect([200, 429]).toContain(resposta.status())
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
  const outroIp = await request.get('/api/saude', { headers: { 'CF-Connecting-IP': '192.0.2.131' } })
  expect(outroIp.status()).toBe(200)
  expect(await outroIp.json()).toEqual(corpoNormal)
  const outra = await request.get('/api/inexistente', { headers })
  expect(outra.status()).toBe(401)
  expect(await outra.json()).toEqual({
    error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' },
  })

  const evidencia = testInfo.outputPath('evidencia-limite-saude.json')
  await writeFile(evidencia, JSON.stringify({
    ambiente: 'Wrangler local, env teste, binding real 60/60',
    normal: { status: normal.status(), cacheControl: normal.headers()['cache-control'], corpo: corpoNormal },
    rajada: { chamadas: statusRajada.length, status: statusRajada },
    recusa,
    outroIp: { status: outroIp.status() },
    outraRota: { status: outra.status() },
  }, null, 2))
  await testInfo.attach('evidencia-limite-saude', { path: evidencia, contentType: 'application/json' })
})
