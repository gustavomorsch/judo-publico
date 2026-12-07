import type { AcaoCartao, Cartao, ConteudoCartao, ItemCartao } from '../encaixes/tipos.ts'

export type { AcaoCartao, Cartao, ConteudoCartao, ItemCartao }

export const MENSAGEM_HOJE_VAZIO = 'Nada marcado para hoje'
export const MENSAGEM_ERRO_ENCAIXE = 'Não foi possível carregar esta parte'

export interface RespostaHoje {
  data: string
  fuso: string
  espacoNome: string
  cartoes: Cartao[]
  implantacaoConcluidaPendente?: boolean
}

const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/
const PADRAO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/

const formatadorDataExtenso = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
})

export function formatarDataPorExtenso(dataIso: string): string {
  const match = PADRAO_DATA_ISO.exec(dataIso.trim())
  if (!match) return dataIso
  const ano = Number(match[1])
  const mes = Number(match[2])
  const dia = Number(match[3])
  const data = new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0))
  if (
    data.getUTCFullYear() !== ano ||
    data.getUTCMonth() !== mes - 1 ||
    data.getUTCDate() !== dia
  ) {
    return dataIso
  }
  return formatadorDataExtenso.format(data)
}

function horarioNormalizado(cartao: Cartao): string | null {
  if (typeof cartao.horario !== 'string') return null
  const limpo = cartao.horario.trim()
  return PADRAO_HORA.test(limpo) ? limpo : null
}

// Primeiro cartões com horário (mais cedo para mais tarde), depois prioridade crescente e por fim id estável.
export function ordenarCartoes(cartoes: readonly Cartao[]): Cartao[] {
  return [...cartoes].sort((a, b) => {
    const horaA = horarioNormalizado(a)
    const horaB = horarioNormalizado(b)
    if (horaA !== null && horaB !== null && horaA !== horaB) {
      return horaA.localeCompare(horaB, 'en')
    }
    if (horaA !== null && horaB === null) return -1
    if (horaA === null && horaB !== null) return 1
    if (a.prioridade !== b.prioridade) return a.prioridade - b.prioridade
    return a.id.localeCompare(b.id, 'en')
  })
}
