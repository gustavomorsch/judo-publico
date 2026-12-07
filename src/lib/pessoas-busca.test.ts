import { describe, expect, it } from 'vitest'
import {
  analisarSearchClientes,
  construirQueryListaPessoas,
  escaparPadraoLike,
  montarPadroesBuscaPalavra,
  normalizarNomeBusca,
  temFiltroAtivoClientes,
} from './pessoas-busca.ts'

describe('pessoas-busca (PES.5)', () => {
  it('normaliza acentos, maiúsculas e espaços repetidos', () => {
    expect(normalizarNomeBusca('  João   Pedro  ')).toBe('joao pedro')
    expect(normalizarNomeBusca('ÁGATA Conceição-Ñ')).toBe('agata conceicao-n')
    expect(normalizarNomeBusca('   ')).toBe('')
  })

  it('escapa curingas e barra invertida do LIKE e monta padrões por início de palavra', () => {
    expect(escaparPadraoLike('100%_\\teste')).toBe('100\\%\\_\\\\teste')
    expect(montarPadroesBuscaPalavra('  João  ')).toEqual({
      prefixo: 'joao%',
      palavra: '% joao%',
    })
    expect(montarPadroesBuscaPalavra('Souza')).toEqual({
      prefixo: 'souza%',
      palavra: '% souza%',
    })
    expect(montarPadroesBuscaPalavra('   ')).toBeNull()
  })

  it('analisa e serializa filtros de URL mantendo valores válidos e descartando inválidos', () => {
    const grupoId = '019b0000-0000-7000-8000-000000000301'
    const localId = '019b0000-0000-7000-8000-000000000201'
    const nivelId = '019b0000-0000-7000-8000-000000010001'

    const analisado = analisarSearchClientes({
      busca: '  joao  ',
      grupo: grupoId.toUpperCase(),
      local: localId,
      nivel: nivelId,
      situacao: 'ativos',
      idadeMin: '6',
      idadeMax: 9,
      pagina: '2',
    })

    expect(analisado).toEqual({
      busca: 'joao',
      grupo: grupoId,
      local: localId,
      nivel: nivelId,
      situacao: 'ativos',
      idadeMin: 6,
      idadeMax: 9,
      pagina: 2,
    })

    const query = construirQueryListaPessoas(analisado)
    expect(query.get('busca')).toBe('joao')
    expect(query.get('grupo')).toBe(grupoId)
    expect(query.get('local')).toBe(localId)
    expect(query.get('nivel')).toBe(nivelId)
    expect(query.get('situacao')).toBe('ativos')
    expect(query.get('idadeMin')).toBe('6')
    expect(query.get('idadeMax')).toBe('9')
    expect(query.get('pagina')).toBe('2')
    expect(temFiltroAtivoClientes(analisado)).toBe(true)
  })

  it('descarta valores padrão (todos, página 1) e filtros inválidos ou invertidos', () => {
    const analisado = analisarSearchClientes({
      busca: '   ',
      grupo: 'nao-e-uuid',
      local: '123',
      nivel: 'invalido',
      situacao: 'todos',
      idadeMin: 12,
      idadeMax: 6,
      pagina: 1,
    })

    expect(analisado).toEqual({})
    expect(construirQueryListaPessoas(analisado).toString()).toBe('')
    expect(temFiltroAtivoClientes(analisado)).toBe(false)
    expect(temFiltroAtivoClientes({ pagina: 2 })).toBe(false)
    expect(temFiltroAtivoClientes({ situacao: 'inativos' })).toBe(true)
  })
})
