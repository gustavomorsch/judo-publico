import { describe, expect, it } from 'vitest'
import { PACOTE_ARTES_MARCIAIS } from '../pacotes/artes-marciais/index.ts'
import {
  contarSituacoesPresenca,
  formatarContadorPresenca,
  formatarDiaCurtoIso,
  obterPadraoPresencaPacote,
  proximaSituacaoPresenca,
  selecionarItensParaEnvioPresenca,
  situacaoInicialPessoa,
  type PessoaListaPresencaDto,
} from './presencas.ts'

describe('presencas helpers (PRE.2)', () => {
  it('cicla Presente -> Falta -> Falta justificada -> Presente', () => {
    expect(proximaSituacaoPresenca('presente')).toBe('falta')
    expect(proximaSituacaoPresenca('falta')).toBe('falta_justificada')
    expect(proximaSituacaoPresenca('falta_justificada')).toBe('presente')
    expect(proximaSituacaoPresenca('experimental')).toBe('presente')
  })

  it('formata o contador com singular e plural corretos, omitindo justificadas quando zero', () => {
    expect(
      formatarContadorPresenca(
        contarSituacoesPresenca(['presente', 'presente', 'falta', 'falta']),
      ),
    ).toBe('2 presentes · 2 faltas')

    expect(
      formatarContadorPresenca({ presentes: 23, faltas: 2, justificadas: 0 }),
    ).toBe('23 presentes · 2 faltas')

    expect(
      formatarContadorPresenca({ presentes: 22, faltas: 2, justificadas: 1 }),
    ).toBe('22 presentes · 2 faltas · 1 justificada')

    expect(
      formatarContadorPresenca({ presentes: 1, faltas: 1, justificadas: 2 }),
    ).toBe('1 presente · 1 falta · 2 justificadas')

    expect(
      formatarContadorPresenca({ presentes: 25, faltas: 0, justificadas: 0 }),
    ).toBe('25 presentes · 0 faltas')
  })

  it('lê presenca.padrao do pacote com padrão presente', () => {
    expect(obterPadraoPresencaPacote(PACOTE_ARTES_MARCIAIS)).toBe('presente')
    expect(obterPadraoPresencaPacote(undefined)).toBe('presente')
    expect(obterPadraoPresencaPacote({ configuracao: { presenca: { padrao: 'falta' } } })).toBe('falta')
    expect(obterPadraoPresencaPacote({ configuracao: { presenca: { padrao: 'invalido' } } })).toBe('presente')
  })

  it('seleciona todos na primeira gravação e apenas alterados ou sem marcação na reabertura', () => {
    const pessoas: PessoaListaPresencaDto[] = [
      { pessoaId: 'p1', nome: 'Ana', nivel: null, situacaoAtual: null, marcadoEm: null },
      { pessoaId: 'p2', nome: 'Bruno', nivel: null, situacaoAtual: null, marcadoEm: null },
    ]

    expect(
      selecionarItensParaEnvioPresenca({
        pessoas,
        escolhas: { p1: 'presente', p2: 'falta' },
        jaRegistrada: false,
        padraoSituacao: 'presente',
      }),
    ).toEqual([
      { pessoaId: 'p1', nome: 'Ana', situacao: 'presente' },
      { pessoaId: 'p2', nome: 'Bruno', situacao: 'falta' },
    ])

    const reaberta: PessoaListaPresencaDto[] = [
      { pessoaId: 'p1', nome: 'Ana', nivel: null, situacaoAtual: 'presente', marcadoEm: '2026-11-28T15:00:00.000Z' },
      { pessoaId: 'p2', nome: 'Bruno', nivel: null, situacaoAtual: 'falta', marcadoEm: '2026-11-28T15:00:00.000Z' },
      { pessoaId: 'p3', nome: 'Carla', nivel: null, situacaoAtual: null, marcadoEm: null },
    ]

    expect(
      selecionarItensParaEnvioPresenca({
        pessoas: reaberta,
        escolhas: { p1: 'presente', p2: 'falta_justificada', p3: 'presente' },
        jaRegistrada: true,
        padraoSituacao: 'presente',
      }),
    ).toEqual([
      { pessoaId: 'p2', nome: 'Bruno', situacao: 'falta_justificada' },
      { pessoaId: 'p3', nome: 'Carla', situacao: 'presente' },
    ])

    expect(
      selecionarItensParaEnvioPresenca({
        pessoas: reaberta.slice(0, 2),
        escolhas: { p1: 'presente', p2: 'falta' },
        jaRegistrada: true,
        padraoSituacao: 'presente',
      }),
    ).toEqual([])
  })

  it('PRE.4: conta e formata experimentais e visitantes no contador e formata dia curto DD/MM', () => {
    expect(
      formatarContadorPresenca(
        contarSituacoesPresenca(['presente', 'experimental', 'visitante']),
      ),
    ).toBe('1 presente · 0 faltas · 1 experimental · 1 visitante')

    expect(
      formatarContadorPresenca(
        contarSituacoesPresenca(['presente', 'experimental', 'experimental', 'visitante', 'visitante']),
      ),
    ).toBe('1 presente · 0 faltas · 2 experimentais · 2 visitantes')

    expect(formatarDiaCurtoIso('2026-11-19')).toBe('19/11')
  })

  it('PRE.4 revisão: preserva situação experimental ou visitante em pessoas já ligadas sem reenviar marcação duplicada ao fechar', () => {
    expect(situacaoInicialPessoa('experimental', 'presente')).toBe('experimental')
    expect(situacaoInicialPessoa('visitante', 'presente')).toBe('visitante')
    expect(situacaoInicialPessoa(null, 'presente')).toBe('presente')

    const pessoas: PessoaListaPresencaDto[] = [
      { pessoaId: 'p1', nome: 'Ana', nivel: null, situacaoAtual: 'presente', marcadoEm: '2026-12-02T15:00:00.000Z' },
      { pessoaId: 'p2', nome: 'Lucas', nivel: null, situacaoAtual: 'experimental', marcadoEm: '2026-12-02T15:00:00.000Z' },
    ]

    expect(
      selecionarItensParaEnvioPresenca({
        pessoas,
        escolhas: { p1: 'presente', p2: 'experimental' },
        jaRegistrada: true,
        padraoSituacao: 'presente',
      }),
    ).toEqual([])
  })
})
