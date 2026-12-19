import { describe, expect, it } from 'vitest'
import { DEMO_IDS } from '../../../scripts/seed-demo.ts'
import { normalizarCaminhoRota, sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { gerarId } from '../nucleo/index.ts'
import {
  cifrarCredencialConexao,
  decifrarCredencialConexao,
  ErroCriptografiaConexao,
  gerarChaveCifraConexaoBase64,
  interpretarChavesCifraConexao,
  TAMANHO_IV_GCM_BYTES,
} from './criptografia.ts'

describe('criptografia AES-GCM de credenciais em conexoes (INT.1)', () => {
  it('cifra e decifra com chave gerada em tempo de teste, usando IV único de 12 bytes e versão no envelope', async () => {
    const chave = gerarChaveCifraConexaoBase64()
    const contexto = { espacoId: DEMO_IDS.espacoA, conexaoId: gerarId() }
    const credencial = ['credencial', 'sintetica', gerarId()].join(':')

    const c1 = await cifrarCredencialConexao(credencial, contexto, chave)
    const c2 = await cifrarCredencialConexao(credencial, contexto, chave)

    // IV aleatório por gravação: dois envelopes da mesma credencial nunca coincidem.
    expect(c1).not.toBe(c2)
    expect(c1).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/)
    expect(c1).not.toContain(credencial)
    expect(c1).not.toContain(btoa(credencial))

    const partes = c1.split(':')
    expect(partes[0]).toBe('v1')
    // 12 bytes em base64url sem padding = 16 caracteres.
    expect(partes[1]).toHaveLength(16)
    expect(TAMANHO_IV_GCM_BYTES).toBe(12)

    expect(await decifrarCredencialConexao(c1, contexto, chave)).toBe(credencial)
    expect(await decifrarCredencialConexao(c2, contexto, chave)).toBe(credencial)
  })

  it('recusa decifragem com outra chave, outro espaco_id, outro conexao_id ou ciphertext adulterado', async () => {
    const chave1 = gerarChaveCifraConexaoBase64()
    const chave2 = gerarChaveCifraConexaoBase64()
    const conexaoId = gerarId()
    const contextoA = { espacoId: DEMO_IDS.espacoA, conexaoId }
    const credencial = ['segredo', 'aad', gerarId()].join('_')

    const envelope = await cifrarCredencialConexao(credencial, contextoA, chave1)

    await expect(
      decifrarCredencialConexao(envelope, contextoA, chave2),
    ).rejects.toMatchObject({ name: 'ErroCriptografiaConexao', code: 'CONEXOES_DECIFRAGEM_FALHOU' })

    await expect(
      decifrarCredencialConexao(envelope, { espacoId: DEMO_IDS.espacoB, conexaoId }, chave1),
    ).rejects.toMatchObject({ name: 'ErroCriptografiaConexao', code: 'CONEXOES_DECIFRAGEM_FALHOU' })

    await expect(
      decifrarCredencialConexao(envelope, { espacoId: DEMO_IDS.espacoA, conexaoId: gerarId() }, chave1),
    ).rejects.toMatchObject({ name: 'ErroCriptografiaConexao', code: 'CONEXOES_DECIFRAGEM_FALHOU' })

    const [versao, iv, cifra] = envelope.split(':')
    const primeiroChar = cifra![0] === 'A' ? 'B' : 'A'
    const adulterado = `${versao}:${iv}:${primeiroChar}${cifra!.slice(1)}`
    await expect(
      decifrarCredencialConexao(adulterado, contextoA, chave1),
    ).rejects.toMatchObject({ name: 'ErroCriptografiaConexao', code: 'CONEXOES_DECIFRAGEM_FALHOU' })
  })

  it('suporta rotação de chave versionada (cifra com v2 e segue decifrando v1)', async () => {
    const chaveV1 = gerarChaveCifraConexaoBase64()
    const chaveV2 = gerarChaveCifraConexaoBase64()
    const contexto = { espacoId: DEMO_IDS.espacoA, conexaoId: gerarId() }
    const credencialAntiga = ['cred', 'v1', gerarId()].join('_')
    const credencialNova = ['cred', 'v2', gerarId()].join('_')

    const envelopeV1 = await cifrarCredencialConexao(credencialAntiga, contexto, chaveV1)
    expect(envelopeV1.startsWith('v1:')).toBe(true)

    const envRotacionada = `v2:${chaveV2},v1:${chaveV1}`
    expect(interpretarChavesCifraConexao(envRotacionada).versaoAtiva).toBe('v2')

    // Envelope antigo continua legível durante a rotação.
    expect(await decifrarCredencialConexao(envelopeV1, contexto, envRotacionada)).toBe(credencialAntiga)

    // Novas gravações usam automaticamente a versão v2.
    const envelopeV2 = await cifrarCredencialConexao(credencialNova, contexto, envRotacionada)
    expect(envelopeV2.startsWith('v2:')).toBe(true)
    expect(await decifrarCredencialConexao(envelopeV2, contexto, envRotacionada)).toBe(credencialNova)
  })

  it('falha fechado sem chave ou com chave inválida e não vaza segredo em mensagens de erro nem no Sentry', async () => {
    const contexto = { espacoId: DEMO_IDS.espacoA, conexaoId: gerarId() }
    const credencialSentinela = ['sentinela', 'cred', gerarId()].join('_')
    const chaveCurtaSentinela = btoa('chave-curta-invalida')

    let erroAusente: unknown
    try {
      await cifrarCredencialConexao(credencialSentinela, contexto, undefined)
    } catch (e) {
      erroAusente = e
    }
    expect(erroAusente).toBeInstanceOf(ErroCriptografiaConexao)
    expect((erroAusente as ErroCriptografiaConexao).code).toBe('CONEXOES_CHAVE_AUSENTE')
    expect((erroAusente as Error).message).not.toContain(credencialSentinela)

    let erroInvalida: unknown
    try {
      await cifrarCredencialConexao(credencialSentinela, contexto, chaveCurtaSentinela)
    } catch (e) {
      erroInvalida = e
    }
    expect(erroInvalida).toBeInstanceOf(ErroCriptografiaConexao)
    expect((erroInvalida as ErroCriptografiaConexao).code).toBe('CONEXOES_CHAVE_INVALIDA')
    expect((erroInvalida as Error).message).not.toContain(chaveCurtaSentinela)
    expect((erroInvalida as Error).message).not.toContain(credencialSentinela)

    // Sanitização do Sentry preserva código fechado e descarta qualquer texto livre/credencial.
    const eventoLimpo = sanitizarEventoSentry({
      platform: 'node',
      level: 'error',
      environment: 'teste',
      tags: {
        origem: 'http',
        codigo: 'CONEXOES_DECIFRAGEM_FALHOU',
        rota: `/api/rahz/teste/pagar/falso_cob_123`,
        tipo_tarefa: 'webhook.pagamento-falso',
      },
      extra: { credencial: credencialSentinela, chave: chaveCurtaSentinela },
      exception: {
        values: [
          {
            type: 'ErroCriptografiaConexao',
            value: `Falha com ${credencialSentinela}`,
          },
        ],
      },
    })

    const serializado = JSON.stringify(eventoLimpo)
    expect(serializado).not.toContain(credencialSentinela)
    expect(serializado).not.toContain(chaveCurtaSentinela)
    expect(eventoLimpo?.tags?.codigo).toBe('CONEXOES_DECIFRAGEM_FALHOU')
    expect(eventoLimpo?.tags?.tipo_tarefa).toBe('webhook.pagamento-falso')
    expect(eventoLimpo?.exception?.values?.[0]).toMatchObject({
      type: 'ErroCriptografiaConexao',
      value: 'ERRO_TECNICO_SANITIZADO',
    })
    expect(normalizarCaminhoRota('/api/rahz/teste/pagar/falso_cob_abc')).toBe('/api/rahz/teste/pagar/:param')
    expect(normalizarCaminhoRota('/webhooks/pagamento-falso')).toBe('/webhooks/pagamento-falso')
  })
})
