import type { TipoRelacao } from '../pacotes/tipos.ts'

export const SITUACOES_LISTA_PESSOAS = ['todos', 'ativos', 'inativos'] as const
export type SituacaoListaPessoas = (typeof SITUACOES_LISTA_PESSOAS)[number]

export const LIMITE_PAGINA_PESSOAS = 50
export const LIMITE_BUSCA_PESSOAS = 120
export const IDADE_MINIMA_FILTRO = 0
export const IDADE_MAXIMA_FILTRO = 120

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface FiltrosUrlClientes {
  busca?: string
  grupo?: string
  local?: string
  situacao?: SituacaoListaPessoas
  idadeMin?: number
  idadeMax?: number
  nivel?: string
  pagina?: number
}

export interface ItemVinculoAtivoListaDto {
  id: string
  grupoId: string
  grupoNome: string
  localId: string
  localNome: string
}

export interface ItemResponsavelListaDto {
  id: string
  nome: string
  tipo: TipoRelacao
  contatoPrincipal: boolean
}

export interface NivelResumoListaDto {
  id: string
  nome: string
  cor: string | null
}

export interface ItemListaPessoasDto {
  id: string
  nome: string
  dataNascimento: string | null
  idade: number | null
  telefone: string | null
  email: string | null
  ativo: boolean
  vinculosAtivos: ItemVinculoAtivoListaDto[]
  responsaveis: ItemResponsavelListaDto[]
  extras: {
    nivel?: NivelResumoListaDto | null
    [chave: string]: unknown
  }
}

export interface RespostaListaPessoasDto {
  itens: ItemListaPessoasDto[]
  total: number
  pagina: number
  limite: number
  totalPaginas: number
}

// Normaliza nome para busca sem diferença de acento, maiúscula ou espaços repetidos (PES.5).
export function normalizarNomeBusca(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function escaparPadraoLike(texto: string): string {
  return texto.replace(/[\\%_]/g, (caractere) => `\\${caractere}`)
}

// Casa o termo normalizado com o começo do nome (usa text_pattern_ops) ou começo de qualquer palavra seguinte.
export function montarPadroesBuscaPalavra(
  buscaBruta: string,
): { prefixo: string; palavra: string } | null {
  const normalizado = normalizarNomeBusca(buscaBruta)
  if (!normalizado) return null
  const escapado = escaparPadraoLike(normalizado)
  return {
    prefixo: `${escapado}%`,
    palavra: `% ${escapado}%`,
  }
}

function lerUuidOpcional(valor: unknown): string | undefined {
  if (typeof valor !== 'string') return undefined
  const limpo = valor.trim().toLowerCase()
  return PADRAO_UUID.test(limpo) ? limpo : undefined
}

function lerInteiroFaixa(valor: unknown, minimo: number, maximo: number): number | undefined {
  if (valor === undefined || valor === null || valor === '') return undefined
  const numero = typeof valor === 'number' ? valor : Number(String(valor).trim())
  if (!Number.isInteger(numero) || numero < minimo || numero > maximo) return undefined
  return numero
}

export function analisarSearchClientes(bruto: Record<string, unknown>): FiltrosUrlClientes {
  const saida: FiltrosUrlClientes = {}

  if (typeof bruto.busca === 'string') {
    const limpa = bruto.busca.trim().slice(0, LIMITE_BUSCA_PESSOAS)
    if (limpa) saida.busca = limpa
  }

  const grupo = lerUuidOpcional(bruto.grupo)
  if (grupo) saida.grupo = grupo

  const local = lerUuidOpcional(bruto.local)
  if (local) saida.local = local

  const nivel = lerUuidOpcional(bruto.nivel)
  if (nivel) saida.nivel = nivel

  if (
    typeof bruto.situacao === 'string' &&
    (SITUACOES_LISTA_PESSOAS as readonly string[]).includes(bruto.situacao) &&
    bruto.situacao !== 'todos'
  ) {
    saida.situacao = bruto.situacao as SituacaoListaPessoas
  }

  const idadeMin = lerInteiroFaixa(bruto.idadeMin, IDADE_MINIMA_FILTRO, IDADE_MAXIMA_FILTRO)
  const idadeMax = lerInteiroFaixa(bruto.idadeMax, IDADE_MINIMA_FILTRO, IDADE_MAXIMA_FILTRO)
  if (idadeMin !== undefined && idadeMax !== undefined && idadeMin > idadeMax) {
    // Descarta intervalo invertido na URL para não travar a tela ao recarregar.
  } else {
    if (idadeMin !== undefined) saida.idadeMin = idadeMin
    if (idadeMax !== undefined) saida.idadeMax = idadeMax
  }

  const pagina = lerInteiroFaixa(bruto.pagina, 1, 100_000)
  if (pagina !== undefined && pagina > 1) {
    saida.pagina = pagina
  }

  return saida
}

export function construirQueryListaPessoas(filtros: FiltrosUrlClientes): URLSearchParams {
  const params = new URLSearchParams()
  if (filtros.busca?.trim()) params.set('busca', filtros.busca.trim())
  if (filtros.grupo) params.set('grupo', filtros.grupo)
  if (filtros.local) params.set('local', filtros.local)
  if (filtros.situacao && filtros.situacao !== 'todos') params.set('situacao', filtros.situacao)
  if (filtros.idadeMin !== undefined) params.set('idadeMin', String(filtros.idadeMin))
  if (filtros.idadeMax !== undefined) params.set('idadeMax', String(filtros.idadeMax))
  if (filtros.nivel) params.set('nivel', filtros.nivel)
  if (filtros.pagina && filtros.pagina > 1) params.set('pagina', String(filtros.pagina))
  return params
}

export function temFiltroAtivoClientes(filtros: FiltrosUrlClientes): boolean {
  return Boolean(
    filtros.busca?.trim() ||
      filtros.grupo ||
      filtros.local ||
      (filtros.situacao && filtros.situacao !== 'todos') ||
      filtros.idadeMin !== undefined ||
      filtros.idadeMax !== undefined ||
      filtros.nivel,
  )
}
