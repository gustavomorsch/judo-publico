import { z } from 'zod'
import type {
  CampoExtraDefinicao,
  ValorCampoExtra,
  ValoresCamposExtras,
} from '../pacotes/tipos.ts'

export type { CampoExtraDefinicao, ValorCampoExtra, ValoresCamposExtras }

export interface CamposExtrasFichaDto {
  definicoes: readonly CampoExtraDefinicao[]
  valores: ValoresCamposExtras
}

export const MENSAGEM_CHAVE_DESCONHECIDA = 'Campo não permitido neste pacote.'
const TETO_TEXTO_PADRAO = 200
const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export function ehDataIsoValida(valor: string): boolean {
  const match = PADRAO_DATA_ISO.exec(valor)
  if (!match) return false
  const ano = Number(match[1])
  const mes = Number(match[2])
  const dia = Number(match[3])
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  )
}

export function ehObjetoPlano(valor: unknown): valor is Record<string, unknown> {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return false
  const proto = Object.getPrototypeOf(valor)
  return proto === Object.prototype || proto === null
}

function validarValorCampo(
  definicao: CampoExtraDefinicao,
  valorBruto: unknown,
): { ok: true; valor: ValorCampoExtra | undefined } | { ok: false; mensagem: string } {
  if (valorBruto === undefined || valorBruto === null) {
    return { ok: true, valor: undefined }
  }

  switch (definicao.tipo) {
    case 'texto': {
      if (typeof valorBruto !== 'string') {
        return { ok: false, mensagem: 'Informe um texto válido.' }
      }
      const limpo = valorBruto.trim()
      if (!limpo) return { ok: true, valor: undefined }
      const maximo = definicao.maximo ?? TETO_TEXTO_PADRAO
      if (limpo.length > maximo) {
        return { ok: false, mensagem: `Use até ${maximo} caracteres` }
      }
      return { ok: true, valor: limpo }
    }
    case 'numero': {
      if (typeof valorBruto === 'string') {
        if (valorBruto.trim() === '') return { ok: true, valor: undefined }
        return { ok: false, mensagem: 'Informe um número válido.' }
      }
      if (typeof valorBruto !== 'number' || !Number.isFinite(valorBruto)) {
        return { ok: false, mensagem: 'Informe um número válido.' }
      }
      if (definicao.inteiro && !Number.isInteger(valorBruto)) {
        return { ok: false, mensagem: 'Informe um número inteiro.' }
      }
      if (definicao.minimo !== undefined && valorBruto < definicao.minimo) {
        return { ok: false, mensagem: `Use um valor a partir de ${definicao.minimo}.` }
      }
      if (definicao.maximo !== undefined && valorBruto > definicao.maximo) {
        return { ok: false, mensagem: `Use um valor até ${definicao.maximo}.` }
      }
      return { ok: true, valor: valorBruto }
    }
    case 'data': {
      if (typeof valorBruto !== 'string') {
        return { ok: false, mensagem: 'Informe uma data válida (AAAA-MM-DD).' }
      }
      const limpo = valorBruto.trim()
      if (!limpo) return { ok: true, valor: undefined }
      if (!ehDataIsoValida(limpo)) {
        return { ok: false, mensagem: 'Informe uma data válida (AAAA-MM-DD).' }
      }
      return { ok: true, valor: limpo }
    }
    case 'lista': {
      if (typeof valorBruto !== 'string') {
        return { ok: false, mensagem: 'Selecione uma opção válida.' }
      }
      const limpo = valorBruto.trim()
      if (!limpo) return { ok: true, valor: undefined }
      if (!definicao.opcoes.includes(limpo)) {
        return { ok: false, mensagem: 'Selecione uma opção válida.' }
      }
      return { ok: true, valor: limpo }
    }
  }
}

export interface ResultadoCamposExtrasNormalizados {
  valores: ValoresCamposExtras
  chavesLimpas: string[]
}

// Gera esquema Zod estrito a partir da declaração de campos extras do pacote.
// Recusa chaves fora da declaração e normaliza strings vazias / null para limpeza da chave.
export function criarEsquemaCamposExtras(
  definicoes: readonly CampoExtraDefinicao[],
): z.ZodType<ResultadoCamposExtrasNormalizados, unknown> {
  const porChave = new Map(definicoes.map((def) => [def.chave, def]))

  return z.unknown().transform((entrada, ctx): ResultadoCamposExtrasNormalizados => {
    if (!ehObjetoPlano(entrada)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Os campos adicionais devem ser enviados como um objeto.',
      })
      return z.NEVER
    }

    const valores: ValoresCamposExtras = {}
    const chavesLimpas: string[] = []
    let teveErro = false

    for (const [chave, valorBruto] of Object.entries(entrada)) {
      const definicao = porChave.get(chave)
      if (!definicao) {
        ctx.addIssue({
          code: 'custom',
          path: [chave],
          message: MENSAGEM_CHAVE_DESCONHECIDA,
        })
        teveErro = true
        continue
      }

      const resultado = validarValorCampo(definicao, valorBruto)
      if (!resultado.ok) {
        ctx.addIssue({
          code: 'custom',
          path: [chave],
          message: resultado.mensagem,
        })
        teveErro = true
        continue
      }

      if (resultado.valor === undefined) {
        chavesLimpas.push(chave)
      } else {
        valores[chave] = resultado.valor
      }
    }

    if (teveErro) return z.NEVER
    return { valores, chavesLimpas }
  })
}

export function mesclarCamposExtras(
  atuais: ValoresCamposExtras | null | undefined,
  normalizados: ResultadoCamposExtrasNormalizados,
): { proximos: ValoresCamposExtras; chavesAlteradas: string[] } {
  const base: ValoresCamposExtras = ehObjetoPlano(atuais)
    ? Object.fromEntries(
        Object.entries(atuais).filter(
          (item): item is [string, ValorCampoExtra] =>
            typeof item[1] === 'string' || (typeof item[1] === 'number' && Number.isFinite(item[1])),
        ),
      )
    : {}
  const proximos: ValoresCamposExtras = { ...base }
  const alteradas = new Set<string>()

  for (const chave of normalizados.chavesLimpas) {
    if (Object.hasOwn(proximos, chave)) {
      delete proximos[chave]
      alteradas.add(chave)
    }
  }

  for (const [chave, valor] of Object.entries(normalizados.valores)) {
    if (proximos[chave] !== valor) {
      proximos[chave] = valor
      alteradas.add(chave)
    }
  }

  return { proximos, chavesAlteradas: [...alteradas].sort() }
}

export function formatarValorCampoExtra(
  definicao: CampoExtraDefinicao,
  valor: ValorCampoExtra | undefined,
): string {
  if (valor === undefined) return 'Não informado'
  if (definicao.tipo === 'data' && typeof valor === 'string') {
    const match = PADRAO_DATA_ISO.exec(valor)
    if (match) return `${match[3]}/${match[2]}/${match[1]}`
  }
  if (definicao.tipo === 'numero' && typeof valor === 'number') {
    return valor.toLocaleString('pt-BR')
  }
  return String(valor)
}
