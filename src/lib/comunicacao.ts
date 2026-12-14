// Tipos e funções puras dos modelos de mensagem (COM.1), compartilhados entre servidor, pacote e telas.
// A troca de variáveis é sempre texto simples, sem HTML e sem avaliação dinâmica.

import type { FuncaoTradutorTermos } from './dicionario.ts'

export const CATEGORIAS_META_MODELO = ['utilidade', 'marketing'] as const
export type CategoriaMetaModelo = (typeof CATEGORIAS_META_MODELO)[number]

export const ROTULOS_CATEGORIA_META: Readonly<Record<CategoriaMetaModelo, string>> = {
  utilidade: 'Utilidade',
  marketing: 'Marketing',
}

export const VARIAVEIS_MODELO_MENSAGEM = [
  'responsavel',
  'aluno',
  'valor',
  'vencimento',
  'link',
  'escola',
] as const
export type VariavelModeloMensagem = (typeof VARIAVEIS_MODELO_MENSAGEM)[number]

const CONJUNTO_VARIAVEIS_CONHECIDAS: ReadonlySet<string> = new Set(VARIAVEIS_MODELO_MENSAGEM)

export const LIMITE_TITULO_MODELO = 120
export const LIMITE_TEXTO_MODELO = 2_000
export const PADRAO_CHAVE_MODELO = /^[a-z][a-z0-9_]{1,59}$/

export interface DefinicaoModeloMensagemPacote {
  readonly chave: string
  readonly titulo: string
  readonly texto: string
  readonly categoriaMeta: CategoriaMetaModelo
  readonly variaveis: readonly VariavelModeloMensagem[]
  readonly obrigatorias?: readonly VariavelModeloMensagem[]
}

export interface VariavelModeloDto {
  chave: VariavelModeloMensagem
  rotulo: string
}

export interface ModeloMensagemDto {
  chave: string
  titulo: string
  texto: string
  textoPadrao: string
  previa: string
  categoriaMeta: CategoriaMetaModelo
  variaveis: VariavelModeloDto[]
  personalizado: boolean
  atualizadoEm: string | null
}

export type ValoresVariaveisModelo = Partial<Record<VariavelModeloMensagem, string>>

export interface EntradaVariaveisNeutras {
  contatoRelacionado?: string
  cliente?: string
  valor?: string
  vencimento?: string
  link?: string
  espaco?: string
}

// Mapeia termos neutros dos blocos para as chaves de variável aceitas nos textos dos modelos.
export function montarVariaveisModelo(entrada: EntradaVariaveisNeutras): ValoresVariaveisModelo {
  const valores: ValoresVariaveisModelo = {}
  if (entrada.contatoRelacionado !== undefined) valores.responsavel = entrada.contatoRelacionado
  if (entrada.cliente !== undefined) valores.aluno = entrada.cliente
  if (entrada.valor !== undefined) valores.valor = entrada.valor
  if (entrada.vencimento !== undefined) valores.vencimento = entrada.vencimento
  if (entrada.link !== undefined) valores.link = entrada.link
  if (entrada.espaco !== undefined) valores.escola = entrada.espaco
  return valores
}

export function descreverVariavelModelo(
  variavel: VariavelModeloMensagem,
  t: FuncaoTradutorTermos,
): string {
  switch (variavel) {
    case 'responsavel':
      return t('contato_relacionado', { maiuscula: true })
    case 'aluno':
      return t('cliente', { maiuscula: true })
    case 'valor':
      return 'Valor'
    case 'vencimento':
      return 'Vencimento'
    case 'link':
      return 'Link'
    case 'escola':
      return t('espaco', { maiuscula: true })
  }
}

// Dados fixos e fictícios para a prévia (CA2). Nunca usa dados reais do espaço.
export function obterValoresExemploModelo(
  t: FuncaoTradutorTermos,
): Record<VariavelModeloMensagem, string> {
  return {
    responsavel: 'Carla',
    aluno: 'Ana',
    valor: 'R$ 150,00',
    vencimento: '10/12',
    link: 'https://app.example/l/exemplo',
    escola: `${t('espaco', { maiuscula: true })} Exemplo`,
  }
}

export type ResultadoValidacaoTextoModelo =
  | { ok: true; variaveisEncontradas: VariavelModeloMensagem[] }
  | { ok: false; mensagem: string }

const PADRAO_IDENTIFICADOR_VARIAVEL = /^[a-z][a-z0-9_]*$/

// Valida variáveis no texto contra a lista permitida do modelo, exige obrigatórias e recusa chaves malformadas.
export function validarTextoModelo(
  texto: string,
  variaveisPermitidas: readonly VariavelModeloMensagem[],
  variaveisObrigatorias: readonly VariavelModeloMensagem[] = [],
): ResultadoValidacaoTextoModelo {
  const permitidas = new Set<string>(variaveisPermitidas)
  const encontradas: VariavelModeloMensagem[] = []

  let i = 0
  while (i < texto.length) {
    if (texto[i] === '{' && texto[i + 1] === '{') {
      const fim = texto.indexOf('}}', i + 2)
      if (fim === -1) {
        return { ok: false, mensagem: 'Variável malformada: feche as chaves com }}.' }
      }
      if (texto[fim + 2] === '}') {
        return { ok: false, mensagem: 'Variável malformada: use o formato {{variavel}}.' }
      }
      const conteudo = texto.slice(i + 2, fim)
      if (conteudo.includes('{') || conteudo.includes('}')) {
        return { ok: false, mensagem: 'Variável malformada: use o formato {{variavel}}.' }
      }
      if (!PADRAO_IDENTIFICADOR_VARIAVEL.test(conteudo)) {
        return {
          ok: false,
          mensagem: 'Variável malformada: use o formato {{variavel}} sem espaços.',
        }
      }
      if (!CONJUNTO_VARIAVEIS_CONHECIDAS.has(conteudo)) {
        return { ok: false, mensagem: `Variável desconhecida: ${conteudo}` }
      }
      if (!permitidas.has(conteudo)) {
        return { ok: false, mensagem: `Variável não permitida neste modelo: ${conteudo}` }
      }
      encontradas.push(conteudo as VariavelModeloMensagem)
      i = fim + 2
      continue
    }

    if (texto[i] === '}' && texto[i + 1] === '}') {
      return { ok: false, mensagem: 'Variável malformada: abra as chaves com {{.' }
    }

    i += 1
  }

  const encontradasSet = new Set<VariavelModeloMensagem>(encontradas)
  for (const obrigatoria of variaveisObrigatorias) {
    if (!encontradasSet.has(obrigatoria)) {
      return { ok: false, mensagem: `Este modelo precisa da variável {{${obrigatoria}}}.` }
    }
  }

  return { ok: true, variaveisEncontradas: encontradas }
}

const PADRAO_PLACEHOLDER = /\{\{([a-z][a-z0-9_]*)\}\}/g

// Substituição em passagem única e texto simples, sem reinterpretar valores preenchidos.
export function renderizarTextoModelo(
  texto: string,
  valores: ValoresVariaveisModelo,
): string {
  return texto.replace(PADRAO_PLACEHOLDER, (_match, chave: string) => {
    if (!Object.hasOwn(valores, chave)) return ''
    const valor = valores[chave as VariavelModeloMensagem]
    return typeof valor === 'string' ? valor : ''
  })
}

export function gerarPreviaModeloMensagem(texto: string, t: FuncaoTradutorTermos): string {
  return renderizarTextoModelo(texto, obterValoresExemploModelo(t))
}
