import {
  obterRegraContatoPacote,
  TIPOS_RELACAO,
  type Pacote,
  type TipoRelacao,
} from '../../pacotes/index.ts'

export const MENSAGEM_CONTATO_OBRIGATORIO =
  'Informe um telefone ou um responsável com telefone'

export const MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO =
  'Informe um telefone ou um e-mail'

export const MENSAGEM_TELEFONE_DEPENDENTE =
  'Não é possível remover o telefone porque há dependente sem outro contato.'

const TIPOS_RELACAO_SET = new Set<string>(TIPOS_RELACAO)

export const DATA_NASCIMENTO_MINIMA = '1900-01-01'

export type DataCalendario = string

export interface PessoaParaValidarContato {
  telefone?: string | null
  email?: string | null
}

export interface RelacaoParaValidarContato {
  tipo?: TipoRelacao | 'responsavel' | string
  telefone?: string | null
}

export type ResultadoValidacaoContato =
  | { ok: true }
  | { ok: false; mensagem: string }

const PADRAO_DATA_CALENDARIO = /^(\d{4})-(\d{2})-(\d{2})$/

function temTextoUtil(valor?: string | null): boolean {
  return typeof valor === 'string' && valor.trim().length > 0
}

export function analisarDataCalendario(
  valor: string,
): { ano: number; mes: number; dia: number } | null {
  const match = PADRAO_DATA_CALENDARIO.exec(valor)
  if (!match) return null
  const ano = Number(match[1])
  const mes = Number(match[2])
  const dia = Number(match[3])
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  if (
    data.getUTCFullYear() !== ano ||
    data.getUTCMonth() !== mes - 1 ||
    data.getUTCDate() !== dia
  ) {
    return null
  }
  return { ano, mes, dia }
}

export function diaNoFuso(agora: Date, fuso: string): DataCalendario {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(agora)
  const ano = partes.find((p) => p.type === 'year')?.value ?? ''
  const mes = partes.find((p) => p.type === 'month')?.value ?? ''
  const dia = partes.find((p) => p.type === 'day')?.value ?? ''
  return `${ano}-${mes}-${dia}`
}

export function idade(
  pessoa: { dataNascimento?: DataCalendario | null },
  dia: DataCalendario,
): number | null {
  if (!pessoa.dataNascimento) return null
  const nasc = analisarDataCalendario(pessoa.dataNascimento)
  const ref = analisarDataCalendario(dia)
  if (!nasc || !ref) return null
  if (dia < pessoa.dataNascimento) return null

  let anos = ref.ano - nasc.ano
  // Para nascidos em 29/02, em anos não bissextos dia 28/02 fica com 28 < 29 (ainda não fez)
  // e 01/03 entra com ref.mes (3) > nasc.mes (2), completando a idade em 1º de março.
  const jaFezAniversario =
    ref.mes > nasc.mes || (ref.mes === nasc.mes && ref.dia >= nasc.dia)
  if (!jaFezAniversario) {
    anos -= 1
  }
  return anos
}

export function validarContato(
  pessoa: PessoaParaValidarContato,
  relacoes: ReadonlyArray<RelacaoParaValidarContato>,
  pacote?: Pick<Pacote, 'configuracao'>,
): ResultadoValidacaoContato {
  const regra = obterRegraContatoPacote(pacote)
  if (temTextoUtil(pessoa.telefone) || temTextoUtil(pessoa.email)) {
    return { ok: true }
  }

  if (regra === 'proprio') {
    return { ok: false, mensagem: MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO }
  }

  const temResponsavelComTelefone = relacoes.some(
    (relacao) =>
      (relacao.tipo === undefined ||
        relacao.tipo === 'responsavel' ||
        TIPOS_RELACAO_SET.has(relacao.tipo)) &&
      temTextoUtil(relacao.telefone),
  )
  if (temResponsavelComTelefone) {
    return { ok: true }
  }

  return { ok: false, mensagem: MENSAGEM_CONTATO_OBRIGATORIO }
}
