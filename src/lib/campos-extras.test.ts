import { describe, expect, it } from 'vitest'
import type { CampoExtraDefinicao } from '../pacotes/tipos.ts'
import {
  criarEsquemaCamposExtras,
  formatarValorCampoExtra,
  MENSAGEM_CHAVE_DESCONHECIDA,
  mesclarCamposExtras,
} from './campos-extras.ts'

const DEFINICOES_COMPLETAS: readonly CampoExtraDefinicao[] = [
  { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
  { chave: 'peso_kg', rotulo: 'Peso (kg)', tipo: 'numero', minimo: 10, maximo: 200 },
  { chave: 'numero_camisa', rotulo: 'Número', tipo: 'numero', inteiro: true, minimo: 1, maximo: 99 },
  { chave: 'data_filiacao', rotulo: 'Data de filiação', tipo: 'data' },
  { chave: 'categoria', rotulo: 'Categoria', tipo: 'lista', opcoes: ['Sub-11', 'Sub-13', 'Sub-15'] },
]

describe('campos-extras (NUC.11)', () => {
  it('aceita valores válidos dos quatro tipos (texto, número, data e lista) e normaliza espaços', () => {
    const esquema = criarEsquemaCamposExtras(DEFINICOES_COMPLETAS)
    const resultado = esquema.safeParse({
      registro_federacao: '  RJ-12345  ',
      peso_kg: 32.5,
      numero_camisa: 10,
      data_filiacao: '2026-03-15',
      categoria: 'Sub-11',
    })
    expect(resultado.success).toBe(true)
    if (!resultado.success) return
    expect(resultado.data).toEqual({
      valores: {
        registro_federacao: 'RJ-12345',
        peso_kg: 32.5,
        numero_camisa: 10,
        data_filiacao: '2026-03-15',
        categoria: 'Sub-11',
      },
      chavesLimpas: [],
    })
  })

  it('CA2: recusa texto acima do máximo com "Use até 30 caracteres" e aceita exatamente 30', () => {
    const esquema = criarEsquemaCamposExtras(DEFINICOES_COMPLETAS)

    const limite = esquema.safeParse({ registro_federacao: 'A'.repeat(30) })
    expect(limite.success).toBe(true)

    const acima = esquema.safeParse({ registro_federacao: 'A'.repeat(31) })
    expect(acima.success).toBe(false)
    if (!acima.success) {
      expect(acima.error.issues[0]).toMatchObject({
        path: ['registro_federacao'],
        message: 'Use até 30 caracteres',
      })
    }

    const quarenta = esquema.safeParse({ registro_federacao: 'X'.repeat(40) })
    expect(quarenta.success).toBe(false)
    if (!quarenta.success) {
      expect(quarenta.error.issues[0]?.message).toBe('Use até 30 caracteres')
    }
  })

  it('CA3: recusa chave não declarada pelo pacote, inclusive em pacote sem campos extras', () => {
    const esquema = criarEsquemaCamposExtras(DEFINICOES_COMPLETAS)
    const desconhecida = esquema.safeParse({ campo_inventado: 'abc' })
    expect(desconhecida.success).toBe(false)
    if (!desconhecida.success) {
      expect(desconhecida.error.issues[0]).toMatchObject({
        path: ['campo_inventado'],
        message: MENSAGEM_CHAVE_DESCONHECIDA,
      })
    }

    const esquemaVazio = criarEsquemaCamposExtras([])
    const emPacoteSemCampos = esquemaVazio.safeParse({ registro_federacao: 'RJ-12345' })
    expect(emPacoteSemCampos.success).toBe(false)
    if (!emPacoteSemCampos.success) {
      expect(emPacoteSemCampos.error.issues[0]).toMatchObject({
        path: ['registro_federacao'],
        message: MENSAGEM_CHAVE_DESCONHECIDA,
      })
    }

    expect(esquemaVazio.safeParse({}).success).toBe(true)
  })

  it('valida regras de número, data e lista e recusa formatos inválidos', () => {
    const esquema = criarEsquemaCamposExtras(DEFINICOES_COMPLETAS)

    expect(esquema.safeParse({ peso_kg: '32' }).success).toBe(false)
    expect(esquema.safeParse({ peso_kg: Number.NaN }).success).toBe(false)
    expect(esquema.safeParse({ peso_kg: 5 }).success).toBe(false)
    expect(esquema.safeParse({ peso_kg: 250 }).success).toBe(false)
    expect(esquema.safeParse({ numero_camisa: 10.5 }).success).toBe(false)
    expect(esquema.safeParse({ data_filiacao: '2026-02-30' }).success).toBe(false)
    expect(esquema.safeParse({ data_filiacao: '15/03/2026' }).success).toBe(false)
    expect(esquema.safeParse({ categoria: 'Adulto' }).success).toBe(false)
    expect(esquema.safeParse(['nao', 'objeto']).success).toBe(false)
    expect(esquema.safeParse(null).success).toBe(false)
  })

  it('limpa chaves enviadas como string vazia ou null e calcula chaves alteradas na mesclagem', () => {
    const esquema = criarEsquemaCamposExtras(DEFINICOES_COMPLETAS)
    const normalizados = esquema.parse({
      registro_federacao: '   ',
      categoria: null,
      peso_kg: 40,
    })
    expect(normalizados).toEqual({
      valores: { peso_kg: 40 },
      chavesLimpas: ['registro_federacao', 'categoria'],
    })

    const mesclado = mesclarCamposExtras(
      { registro_federacao: 'RJ-12345', data_filiacao: '2026-01-10' },
      normalizados,
    )
    expect(mesclado).toEqual({
      proximos: { data_filiacao: '2026-01-10', peso_kg: 40 },
      chavesAlteradas: ['peso_kg', 'registro_federacao'],
    })
  })

  it('formata valores dos quatro tipos para exibição em português', () => {
    expect(formatarValorCampoExtra(DEFINICOES_COMPLETAS[0]!, 'RJ-12345')).toBe('RJ-12345')
    expect(formatarValorCampoExtra(DEFINICOES_COMPLETAS[0]!, undefined)).toBe('Não informado')
    expect(formatarValorCampoExtra(DEFINICOES_COMPLETAS[1]!, 32.5)).toBe('32,5')
    expect(formatarValorCampoExtra(DEFINICOES_COMPLETAS[3]!, '2026-03-15')).toBe('15/03/2026')
    expect(formatarValorCampoExtra(DEFINICOES_COMPLETAS[4]!, 'Sub-13')).toBe('Sub-13')
  })
})
