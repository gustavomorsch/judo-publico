import { describe, expect, it, vi } from 'vitest'
import { analisarImportacao, esquemaLoteImportacao, prepararGravacaoImportacao, type LinhaImportacao } from './importacao'

export const linha = (id = '1', dados: Partial<LinhaImportacao> = {}): LinhaImportacao => ({
  id, nome: 'Ana Souza', dataNascimento: '15/03/2018', grupo: 'Infantil 1', nivel: '',
  responsavel: 'Carla Souza', relacao: 'mae', telefone: '(21) 99876-5432', email: '', veioDe: '', ...dados,
})
const referencias = { grupos: [{ id: 'g1', nome: 'Infantil 1' }], niveis: [], existentes: [] }

describe('prévia sem gravação', () => {
  it('bloqueia nascimento futuro conforme a restrição do cadastro, com relógio controlado', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    try {
      expect(analisarImportacao([linha('1', { dataNascimento: '30/11/2026' })], referencias)[0]?.problemas).toContain('data_invalida')
      expect(analisarImportacao([linha('1', { dataNascimento: '29/11/2026' })], referencias)[0]?.problemas).not.toContain('data_invalida')
    } finally { vi.useRealTimers() }
  })
  it('reconhece nomes portugueses sem distinguir caixa e exige ID para nomes ambíguos', () => {
    const opcoes = { grupos: [{ id: '1', nome: ' Iniciação ' }, { id: '2', nome: 'INICIAÇÃO' }], niveis: [], existentes: [] }
    const linhas = [linha('1', { grupo: 'iniciação' })]
    expect(analisarImportacao(linhas, opcoes)[0]?.problemas).toContain('grupo_nao_encontrado')
    expect(analisarImportacao(linhas, opcoes, { '1': { grupoId: '2' } })[0]?.problemas).not.toContain('grupo_nao_encontrado')
    expect(analisarImportacao(linhas, { ...opcoes, grupos: opcoes.grupos.slice(0, 1) })[0]?.problemas).not.toContain('grupo_nao_encontrado')
  })
  it('mantém 50 linhas com os problemas associados à linha de origem', () => {
    const resultado = analisarImportacao(Array.from({ length: 50 }, (_, i) => linha(String(i), { telefone: '' })), referencias)
    expect(resultado).toHaveLength(50)
    expect(resultado.every((item) => item.problemas.includes('sem_telefone') && item.bloqueada)).toBe(true)
    expect(resultado[49]?.linha.id).toBe('49')
  })
  it('valida os campos e as escolhas sem ligar cadastros automaticamente', () => {
    const refs = { ...referencias, existentes: [{ id: 'p1', nome: 'Carla Souza', telefone: '+5521998765432' }] }
    const [r] = analisarImportacao([linha()], refs)
    expect(r?.existentes[0]?.nome).toBe('Carla Souza')
    expect(r?.problemas).toContain('ja_cadastrado')
    expect(r?.bloqueada).toBe(true)
    for (const cadastro of ['novo', 'p1']) expect(analisarImportacao([linha()], refs, { '1': { cadastro } })[0]?.bloqueada).toBe(false)
    expect(analisarImportacao([linha()], refs, { '1': { cadastro: 'alheio' } })[0]?.bloqueada).toBe(true)
    const l = linha('1', { grupo: 'Infantil 3', dataNascimento: '31/02/2018', nivel: 'Desconhecido', email: 'inválido', nome: 'N'.repeat(201) })
    expect(analisarImportacao([l], referencias)[0]?.problemas).toEqual(expect.arrayContaining(['grupo_nao_encontrado', 'data_invalida', 'nivel_nao_encontrado', 'email_invalido', 'nome_invalido']))
    expect(analisarImportacao([linha('1', { grupo: 'Infantil 3' })], referencias, { '1': { grupoId: 'g1' } })[0]?.bloqueada).toBe(false)
    expect(analisarImportacao([l], referencias, { '1': { descartada: true } })[0]?.bloqueada).toBe(false)
    expect(analisarImportacao([linha('1', { dataNascimento: '29/02/2024' })], referencias)[0]?.bloqueada).toBe(false)
    expect(esquemaLoteImportacao.safeParse({ linhas: Array.from({ length: 10 }, (_, i) => linha(String(i))) }).success).toBe(true)
    expect(esquemaLoteImportacao.safeParse({ linhas: Array.from({ length: 11 }, (_, i) => linha(String(i))) }).success).toBe(false)
    expect(esquemaLoteImportacao.safeParse({ linhas: Array.from({ length: 51 }, () => linha()) }).success).toBe(false)
    expect(esquemaLoteImportacao.safeParse({ linhas: [linha('1', { nome: 'x'.repeat(1001) })] }).success).toBe(false)
    expect(esquemaLoteImportacao.safeParse({ linhas: [linha()], espacoId: 'alheio' }).success).toBe(false)
  })
  it('marca os dois possíveis irmãos e exige decisão explícita', () => {
    const linhas = [linha(), linha('2', { nome: 'Bruno Souza', telefone: '+5521998765432' })]
    const previa = analisarImportacao(linhas, referencias)
    expect(previa.every((r) => r.problemas.includes('mesmo_responsavel') && r.bloqueada)).toBe(true)
    expect(previa.every((r) => !r.decisao.mesmoResponsavel)).toBe(true)
    expect(analisarImportacao(linhas, referencias, { '1': { mesmoResponsavel: 'separado' }, '2': { mesmoResponsavel: '1' } }).every((r) => !r.bloqueada)).toBe(true)
  })
})

it('ordena decisões recíprocas entre lotes, conserva cadastro escolhido e exclui descartadas', () => {
  const existente = '019a0000-0000-7000-8000-000000000204'
  const resultado = prepararGravacaoImportacao([linha('51'), linha('1'), linha('2')], { '51': { mesmoResponsavel: '1', cadastro: existente }, '1': { mesmoResponsavel: '51' }, '2': { descartada: true } })
  expect(resultado.map((r) => r.linha.id)).toEqual(['1', '51'])
  expect(resultado.map((r) => r.decisao.mesmoResponsavel)).toEqual(['separado', '1'])
  expect(resultado.every((r) => r.decisao.cadastro === existente)).toBe(true)
})
it('bloqueia relação desconhecida na prévia antes de congelar a gravação', () => {
  expect(analisarImportacao([linha('1', { relacao: 'desconhecida' })], referencias)[0]?.problemas).toContain('relacao_invalida')
})

it.each([
  ['novo', '019a0000-0000-7000-8000-000000000204'],
  ['019a0000-0000-7000-8000-000000000204', '019a0000-0000-7000-8000-000000000205'],
])('bloqueia escolhas explícitas conflitantes %s e %s, sem sobrescrever a prévia', (primeira, segunda) => {
  const linhas = [linha('1'), linha('51', { nome: 'Bruno Souza' })]
  const refs = { ...referencias, existentes: [
    { id: '019a0000-0000-7000-8000-000000000204', nome: 'Carla Souza', telefone: '+5521998765432' },
    { id: '019a0000-0000-7000-8000-000000000205', nome: 'Outra responsável', telefone: '+5521998765432' },
  ] }
  const decisoes = { '1': { mesmoResponsavel: '51', cadastro: primeira }, '51': { mesmoResponsavel: '1', cadastro: segunda } }
  expect(analisarImportacao(linhas, refs, decisoes).every((r) => r.bloqueada && r.problemas.includes('cadastro_conflitante'))).toBe(true)
  expect(() => prepararGravacaoImportacao(linhas, decisoes)).toThrow(/conflitantes/)
  expect(decisoes['1'].cadastro).toBe(primeira)
  const corrigidas = { ...decisoes, '51': { ...decisoes['51'], cadastro: primeira } }
  expect(analisarImportacao(linhas, refs, corrigidas).every((r) => !r.bloqueada)).toBe(true)
  expect(prepararGravacaoImportacao(linhas, corrigidas).every((r) => r.decisao.cadastro === primeira)).toBe(true)
})
