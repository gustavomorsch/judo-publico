// Tipos compartilhados da ficha (PES.6), usados pelo servidor e pela tela.
import type { TipoRelacao } from '../pacotes/tipos.ts'
import type { CamposExtrasFichaDto } from './campos-extras.ts'
import type { Cartao } from './hoje.ts'

export interface ResponsavelFichaDto {
  pessoaId: string
  nome: string
  tipo: TipoRelacao
  telefone: string | null
  contatoPrincipal: boolean
}

export interface VinculoFichaDto {
  id: string
  grupoId: string
  grupoNome: string
  localNome: string
  inicioEm: string
}

// Situação: ativa desde o início do período contínuo de matrículas que chega até hoje; inativa com a última saída.
export type SituacaoFichaDto = { ativo: true; desde: string } | { ativo: false; saiuEm: string | null }

export interface ItemLinhaDoTempoDto {
  id: string
  ocorridoEm: string
  frase: string
  autor: string | null
}

export interface FichaDto {
  pessoa: { id: string; nome: string; idade: number | null; dataNascimento: string | null; telefone: string | null }
  situacao: SituacaoFichaDto
  vinculos: VinculoFichaDto[]
  // Grupo da matrícula encerrada mais recente: sugestão para "Reabrir matrícula" (PES.8).
  ultimoGrupoId: string | null
  responsaveis: ResponsavelFichaDto[]
  camposExtras?: CamposExtrasFichaDto
  secoes: Cartao[]
  linhaDoTempo: ItemLinhaDoTempoDto[]
}

function diaSeguinte(data: string): string {
  const [ano, mes, dia] = data.split('-').map(Number) as [number, number, number]
  const d = new Date(Date.UTC(ano, mes - 1, dia + 1))
  return d.toISOString().slice(0, 10)
}

// Junta os períodos de matrícula que se encostam (troca de turma no mesmo dia ou no dia seguinte) e devolve a situação
// no dia `hoje`. Como no PES.3, o período vale de inicioEm até a véspera de fimEm (fimEm > hoje é ativo); sem fim, aberto.
export function calcularSituacaoFicha(
  periodos: ReadonlyArray<{ inicioEm: string; fimEm: string | null }>,
  hoje: string,
): SituacaoFichaDto {
  const ordenados = [...periodos].filter((p) => p.inicioEm <= hoje).sort((a, b) => a.inicioEm.localeCompare(b.inicioEm))
  let inicio: string | null = null
  let fim: string | null = null // null = aberto
  let ultimaSaida: string | null = null

  for (const periodo of ordenados) {
    const encosta = inicio !== null && (fim === null || periodo.inicioEm <= diaSeguinte(fim))
    if (!encosta) {
      if (fim !== null) ultimaSaida = fim
      inicio = periodo.inicioEm
      fim = periodo.fimEm
      continue
    }
    if (fim !== null && (periodo.fimEm === null || periodo.fimEm > fim)) fim = periodo.fimEm
  }

  if (inicio !== null && (fim === null || fim > hoje)) return { ativo: true, desde: inicio }
  return { ativo: false, saiuEm: fim ?? ultimaSaida }
}
