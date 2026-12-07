import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { normalizarUrlConexaoDireta } from '../../scripts/migrar.ts'

describe('scripts/migrar.ts (FUN.7)', () => {
  it('remove -pooler e channel_binding ao normalizar a conexão direta da Neon', () => {
    const url = new URL('https://ep-demo-pooler.sa-east-1.aws.neon.tech/neondb')
    url.protocol = 'postgresql:'
    url.searchParams.set('sslmode', 'require')
    url.searchParams.set('channel_binding', 'require')

    const normalizada = new URL(normalizarUrlConexaoDireta(url.toString()))
    expect(normalizada.hostname).toBe('ep-demo.sa-east-1.aws.neon.tech')
    expect(normalizada.searchParams.get('sslmode')).toBe('require')
    expect(normalizada.searchParams.has('channel_binding')).toBe(false)
  })

  it('falha com código 1 e mensagem limpa quando DATABASE_URL não está definida', () => {
    const envLimpo = { ...process.env }
    delete envLimpo.DATABASE_URL
    const exec = spawnSync(process.execPath, ['scripts/migrar.ts'], {
      encoding: 'utf8',
      env: envLimpo,
    })

    expect(exec.status).toBe(1)
    expect(exec.stderr).toContain('Defina DATABASE_URL no ambiente')
  })

  it('em erro de conexão imprime apenas código técnico e nunca vaza URL ou credencial', () => {
    const senhaSintetica = 'valor-sintetico-nunca-logar-9988'
    const urlSintetica = new URL('http://127.0.0.1:1/neondb')
    urlSintetica.protocol = 'postgresql:'
    urlSintetica.username = 'usuario_teste'
    urlSintetica.password = senhaSintetica

    const exec = spawnSync(process.execPath, ['scripts/migrar.ts'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: urlSintetica.toString(),
        MIGRAR_TENTATIVAS: '1',
        MIGRAR_ESPERA_MS: '0',
      },
    })

    expect(exec.status).toBe(1)
    const saidaCompleta = `${exec.stdout}\n${exec.stderr}`
    expect(saidaCompleta).toContain('Migrations falharam (código ')
    expect(saidaCompleta).not.toContain(senhaSintetica)
    expect(saidaCompleta).not.toContain('usuario_teste')
    expect(saidaCompleta).not.toContain('127.0.0.1:1')
  })
})
