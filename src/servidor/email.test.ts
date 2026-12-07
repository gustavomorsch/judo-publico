import { describe, expect, it, vi } from 'vitest'
import {
  enviarAlertaConsumoEmail,
  enviarCodigoEmail,
  ErroEnvioEmail,
  URL_RESEND_EMAILS,
  validarRemetente,
} from './email'

describe('envio de e-mail pelo Resend', () => {
  it('exige EMAIL_REMETENTE configurado e no domínio envio.mtd.management', () => {
    expect(() => validarRemetente(undefined)).toThrowError(ErroEnvioEmail)
    expect(() => validarRemetente('   ')).toThrowError(ErroEnvioEmail)
    expect(() => validarRemetente('Acesso <acesso@outro.example>')).toThrowError(ErroEnvioEmail)
    expect(() => validarRemetente('acesso@mtd.management')).toThrowError(ErroEnvioEmail)
    expect(() => validarRemetente('Acesso\r\nBcc: x@envio.mtd.management')).toThrowError(ErroEnvioEmail)

    expect(validarRemetente('Acesso <acesso@envio.mtd.management>')).toBe(
      'Acesso <acesso@envio.mtd.management>',
    )
    expect(validarRemetente('acesso@envio.mtd.management')).toBe('acesso@envio.mtd.management')
  })

  it('recusa envio sem EMAIL_REMETENTE com código interno e sem chamar fetch', async () => {
    const fetchMock = vi.fn()
    await expect(
      enviarCodigoEmail({
        env: { RESEND_API_KEY: 're_teste_123', EMAIL_REMETENTE: undefined },
        email: 'dono-a@demo.example',
        codigo: '123456',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_REMETENTE_AUSENTE' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('recusa envio sem RESEND_API_KEY e sem chamar fetch', async () => {
    const fetchMock = vi.fn()
    await expect(
      enviarCodigoEmail({
        env: { RESEND_API_KEY: '', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>' },
        email: 'dono-a@demo.example',
        codigo: '123456',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'RESEND_CHAVE_AUSENTE' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('envia POST para a URL fixa do Resend com remetente, destinatário e código de 6 dígitos', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }))
    await enviarCodigoEmail({
      env: {
        RESEND_API_KEY: 're_teste_nao_real',
        EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      },
      email: 'dono-a@demo.example',
      codigo: '654321',
      fetchImpl: fetchMock,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(URL_RESEND_EMAILS)
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_teste_nao_real')
    const corpo = JSON.parse(String(init.body)) as { from: string; to: string[]; text: string; html: string }
    expect(corpo.from).toBe('Acesso <acesso@envio.mtd.management>')
    expect(corpo.to).toEqual(['dono-a@demo.example'])
    expect(corpo.text).toContain('654321')
    expect(corpo.html).toContain('654321')
  })

  it('traduz falha HTTP do Resend para ErroEnvioEmail sem vazar e-mail nem código', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('erro interno', { status: 502 }))
    let erroCapturado: unknown
    try {
      await enviarCodigoEmail({
        env: {
          RESEND_API_KEY: 're_teste_nao_real',
          EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
        },
        email: 'dono-a@demo.example',
        codigo: '987654',
        fetchImpl: fetchMock,
      })
    } catch (erro) {
      erroCapturado = erro
    }

    expect(erroCapturado).toBeInstanceOf(ErroEnvioEmail)
    expect((erroCapturado as ErroEnvioEmail).code).toBe('RESEND_ERRO')
    expect((erroCapturado as ErroEnvioEmail).status).toBe(502)
    expect((erroCapturado as ErroEnvioEmail).message).not.toContain('dono-a@demo.example')
    expect((erroCapturado as ErroEnvioEmail).message).not.toContain('987654')
  })

  it('envia alerta de consumo com Idempotency-Key, validação de destinatário e aviso de simulação (FUN.11)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'msg_alerta' }), { status: 200 }))

    await expect(
      enviarAlertaConsumoEmail({
        env: {
          RESEND_API_KEY: 're_teste_nao_real',
          EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
          EMAIL_ALERTAS_OPERACAO: '',
        },
        chaveIdempotencia: 'operacao:teste:1',
        diaUtc: '2026-11-22',
        percentual: 71,
        valorMedido: 71_000,
        limiteReferencia: 100_000,
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_ALERTAS_AUSENTE' })

    await enviarAlertaConsumoEmail({
      env: {
        RESEND_API_KEY: 're_teste_nao_real',
        EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
        EMAIL_ALERTAS_OPERACAO: 'operacao@demo.example',
      },
      chaveIdempotencia: 'operacao:cloudflare_workers_requisicoes_dia:conta:2026-11-22',
      diaUtc: '2026-11-22',
      percentual: 71,
      valorMedido: 71_000,
      limiteReferencia: 100_000,
      simulacao: true,
      fetchImpl: fetchMock,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(URL_RESEND_EMAILS)
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(
      'operacao:cloudflare_workers_requisicoes_dia:conta:2026-11-22',
    )
    const corpo = JSON.parse(String(init.body)) as { to: string[]; subject: string; text: string }
    expect(corpo.to).toEqual(['operacao@demo.example'])
    expect(corpo.subject).toContain('[SIMULAÇÃO DE TESTE]')
    expect(corpo.subject).toContain('71%')
    expect(corpo.text).toContain('simulação controlada')
  })
})
