import { describe, expect, it } from 'vitest'
import { criarTradutorDoEspaco } from './dicionario.ts'
import {
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  obterRotuloFormaContratoEquipe,
  obterRotuloFuncaoEquipe,
} from './equipe.ts'

describe('helpers de equipe (EQP.1)', () => {
  it('resolve rótulos de função usando t(pessoa_equipe) para principal e respeita trocas do dicionário', () => {
    const tPadrao = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })
    expect(obterRotuloFuncaoEquipe('principal', tPadrao)).toBe('Professor')
    expect(obterRotuloFuncaoEquipe('instrutor', tPadrao)).toBe('Instrutor')
    expect(obterRotuloFuncaoEquipe('auxiliar', tPadrao)).toBe('Auxiliar')

    const tPersonalizado = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: {
        pessoa_equipe: { singular: 'sensei', plural: 'senseis', genero: 'm' },
      },
    })
    expect(obterRotuloFuncaoEquipe('principal', tPersonalizado)).toBe('Sensei')
  })

  it('expõe todos os códigos técnicos de função e forma sem vocabulário de nicho e com rótulos válidos', () => {
    expect(FUNCOES_CONTRATO_EQUIPE).toEqual(['principal', 'instrutor', 'auxiliar'])
    expect(FORMAS_CONTRATO_EQUIPE).toEqual(['clt', 'mei', 'autonomo', 'voluntario'])
    expect(obterRotuloFormaContratoEquipe('clt')).toBe('CLT')
    expect(obterRotuloFormaContratoEquipe('mei')).toBe('MEI')
    expect(obterRotuloFormaContratoEquipe('autonomo')).toBe('Autônomo')
    expect(obterRotuloFormaContratoEquipe('voluntario')).toBe('Voluntário')
  })
})
