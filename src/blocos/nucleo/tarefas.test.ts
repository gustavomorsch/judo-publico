import { describe, expect, it } from 'vitest'
import { ErroTarefaCodigo, esquemaNovaTarefa, sanitizarCodigoErroTarefa } from './tarefas.ts'

describe('validação e sanitização de tarefas (FUN.8)', () => {
  it('aceita payload técnico e recusa chaves de dado pessoal ou segredo em dados', () => {
    const valida = esquemaNovaTarefa.safeParse({
      tipo: 'nucleo.batimento',
      chaveIdempotencia: 'nucleo.batimento:2026-11-20T10',
      dados: { origem: 'cron', horaLocal: '2026-11-20T10', fuso: 'America/Sao_Paulo' },
    })
    expect(valida.success).toBe(true)

    for (const chave of ['nome', 'email', 'telefone', 'cpf', 'observacao', 'token', 'senha']) {
      const invalida = esquemaNovaTarefa.safeParse({
        tipo: 'nucleo.batimento',
        chaveIdempotencia: 'chave-1',
        dados: { [chave]: 'valor' },
      })
      expect(invalida.success).toBe(false)
    }

    const aninhada = esquemaNovaTarefa.safeParse({
      tipo: 'nucleo.batimento',
      chaveIdempotencia: 'chave-2',
      dados: { detalhe: { telefone: '+5521999990000' } },
    })
    expect(aninhada.success).toBe(false)
  })

  it('extrai apenas código técnico de erro e nunca vaza mensagem livre', () => {
    expect(sanitizarCodigoErroTarefa(new ErroTarefaCodigo('PROVEDOR_INDISPONIVEL'))).toBe('PROVEDOR_INDISPONIVEL')
    expect(sanitizarCodigoErroTarefa({ cause: { code: '57P01' } })).toBe('57P01')
    expect(sanitizarCodigoErroTarefa(new Error('Erro com nome Fulano e email a@b.com'))).toBe('ERRO_DESCONHECIDO')
    expect(sanitizarCodigoErroTarefa({ code: 'codigo com espaco e texto livre' })).toBe('ERRO_DESCONHECIDO')
    expect(sanitizarCodigoErroTarefa(null)).toBe('ERRO_DESCONHECIDO')
  })
})
