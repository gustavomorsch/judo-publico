import type { FuncaoTradutorTermos } from './dicionario.ts'
import type { GeneroTermo } from '../pacotes/tipos.ts'

// Tipos e textos compartilhados da lista de quem pode prestar a avaliação (NIV.3).

export interface CriterioNivelDto {
  mesesMinimos: number
  frequenciaMinima: number
  periodoFrequenciaMeses: number
  idadeMinima: number | null
}

// inicial: valor que veio do pacote e ainda não foi conferido pelo dono neste espaço.
export interface CriterioDoNivelDto {
  nivelId: string
  criterio: CriterioNivelDto | null
  inicial: boolean
}

export interface NivelResumoDto {
  id: string
  nome: string
  cor: string | null
}

export interface RequisitosElegibilidadeDto {
  tempo: { atende: boolean; minimoMeses: number; meses: number; completaEm: string }
  frequencia: {
    atende: boolean
    minimo: number
    inicio: string
    fim: string
    presencas: number
    realizadas: number
  }
  idade: { atende: boolean; minima: number; anos: number | null } | null
}

export type SituacaoElegibilidade = 'apto' | 'quase_apto' | 'sem_avaliacao'
export type MotivoSemAvaliacao = 'sem_nivel' | 'ultimo_nivel' | 'sem_criterio'

export interface CandidatoElegibilidadeDto {
  pessoaId: string
  nome: string
  grupos: string[]
  situacao: SituacaoElegibilidade
  motivoSemAvaliacao: MotivoSemAvaliacao | null
  nivel: NivelResumoDto | null
  proximoNivel: NivelResumoDto | null
  requisitos: RequisitosElegibilidadeDto | null
}

export interface ConfirmacaoElegibilidadeDto {
  confirmadaEm: string
  decisoes: Array<{ pessoaId: string; incluido: boolean }>
}

export interface ListaElegibilidadeDto {
  dataAvaliacao: string
  fuso: string
  versao: string
  criteriosIniciais: boolean
  candidatos: CandidatoElegibilidadeDto[]
  ultimaConfirmacao: ConfirmacaoElegibilidadeDto | null
}

export interface EntradaConfirmarElegibilidade {
  dataAvaliacao: string
  versao: string
  incluidos: string[]
}

export interface ResultadoConfirmacaoDto {
  id: string
  confirmadaEm: string
  incluidos: number
  desmarcados: number
  acrescentados: number
}

// Só entra na lista quem tem nível atual e nível seguinte: é o que o item gravado precisa.
export function podeEntrarNaLista(candidato: Pick<CandidatoElegibilidadeDto, 'nivel' | 'proximoNivel'>): boolean {
  return candidato.nivel !== null && candidato.proximoNivel !== null
}

function partesIso(dataIso: string): [number, number, number] {
  const [ano, mes, dia] = dataIso.split('-').map(Number)
  return [ano!, mes!, dia!]
}

// Soma meses de calendário; quando o dia não existe no mês de destino, vale o último dia dele (como no Postgres).
export function somarMesesIso(dataIso: string, meses: number): string {
  const [ano, mes, dia] = partesIso(dataIso)
  const ultimoDia = new Date(Date.UTC(ano, mes + meses, 0)).getUTCDate()
  return new Date(Date.UTC(ano, mes - 1 + meses, Math.min(dia, ultimoDia))).toISOString().slice(0, 10)
}

export function mesesCompletosEntre(inicioIso: string, fimIso: string): number {
  const [anoInicio, mesInicio] = partesIso(inicioIso)
  const [anoFim, mesFim] = partesIso(fimIso)
  const meses = (anoFim - anoInicio) * 12 + mesFim - mesInicio
  return Math.max(0, somarMesesIso(inicioIso, meses) > fimIso ? meses - 1 : meses)
}

function diasEntre(inicioIso: string, fimIso: string): number {
  return Math.round((Date.parse(`${fimIso}T00:00:00Z`) - Date.parse(`${inicioIso}T00:00:00Z`)) / 86_400_000)
}

export function formatarDia(dataIso: string): string {
  const [ano, mes, dia] = dataIso.split('-')
  return `${dia}/${mes}/${ano}`
}

const plural = (quantidade: number, um: string, varios: string) => `${quantidade} ${quantidade === 1 ? um : varios}`

// Quem não alcança o mínimo nunca aparece com o percentual do mínimo: 69,6% não vira "70%, mínimo 70%".
export function formatarPercentualFrequencia(presencas: number, realizadas: number, minimo: number): string {
  const arredondado = Math.round((presencas / realizadas) * 100)
  if (presencas * 100 >= minimo * realizadas || arredondado < minimo) return `${arredondado}%`
  return `${(Math.floor((presencas * 1000) / realizadas) / 10).toLocaleString('pt-BR')}%`
}

function quantoFalta(dataAvaliacao: string, completaEm: string): string {
  const dias = diasEntre(dataAvaliacao, completaEm)
  if (dias < 7) return `${dias === 1 ? 'Falta' : 'Faltam'} ${plural(dias, 'dia', 'dias')}`
  if (dias <= 56) {
    const semanas = Math.ceil(dias / 7)
    return `${semanas === 1 ? 'Falta' : 'Faltam'} ${plural(semanas, 'semana', 'semanas')}`
  }
  const completos = mesesCompletosEntre(dataAvaliacao, completaEm)
  const meses = somarMesesIso(dataAvaliacao, completos) < completaEm ? completos + 1 : completos
  return `Faltam ${plural(meses, 'mês', 'meses')}`
}

export interface MotivoElegibilidade {
  chave: 'tempo' | 'frequencia' | 'idade'
  atende: boolean
  texto: string
}

export function descreverRequisitos(
  requisitos: RequisitosElegibilidadeDto,
  dataAvaliacao: string,
  t: FuncaoTradutorTermos,
  generoCompromisso: GeneroTermo,
): MotivoElegibilidade[] {
  const { tempo, frequencia, idade } = requisitos
  const motivos: MotivoElegibilidade[] = [
    {
      chave: 'tempo',
      atende: tempo.atende,
      texto: tempo.atende
        ? `${plural(tempo.meses, 'mês', 'meses')} de ${t('nivel')} (mínimo ${tempo.minimoMeses})`
        : `${quantoFalta(dataAvaliacao, tempo.completaEm)} de ${t('nivel')} (completa em ${formatarDia(tempo.completaEm)})`,
    },
  ]
  if (frequencia.realizadas === 0) {
    const nenhum = generoCompromisso === 'f' ? 'Nenhuma' : 'Nenhum'
    motivos.push({
      chave: 'frequencia',
      atende: frequencia.atende,
      texto: `${nenhum} ${t('compromisso')} com ${t('presenca')} de ${formatarDia(frequencia.inicio)} a ${formatarDia(frequencia.fim)}`,
    })
  } else {
    const percentual = formatarPercentualFrequencia(frequencia.presencas, frequencia.realizadas, frequencia.minimo)
    const contagem = `${frequencia.presencas} de ${frequencia.realizadas} ${t('compromisso', { plural: frequencia.realizadas !== 1 })}`
    motivos.push({
      chave: 'frequencia',
      atende: frequencia.atende,
      texto: frequencia.atende
        ? `Frequência de ${percentual} (mínimo ${frequencia.minimo}%), ${contagem}`
        : `Frequência de ${percentual}, mínimo ${frequencia.minimo}% (${contagem})`,
    })
  }
  if (idade) {
    motivos.push({
      chave: 'idade',
      atende: idade.atende,
      texto:
        idade.anos === null
          ? `Data de nascimento não informada, mínimo ${plural(idade.minima, 'ano', 'anos')}`
          : idade.atende
            ? `${plural(idade.anos, 'ano', 'anos')} na data (mínimo ${idade.minima})`
            : `${plural(idade.anos, 'ano', 'anos')} na data, mínimo ${idade.minima}`,
    })
  }
  return motivos
}

export function descreverSemAvaliacao(motivo: MotivoSemAvaliacao, t: FuncaoTradutorTermos, generoNivel: GeneroTermo): string {
  const nivel = t('nivel')
  if (motivo === 'sem_nivel') {
    return `Sem ${nivel} ${generoNivel === 'f' ? 'registrada' : 'registrado'}. Registre a graduação antes de avaliar.`
  }
  if (motivo === 'ultimo_nivel') return `Já está ${generoNivel === 'f' ? 'na última' : 'no último'} ${nivel}.`
  return `Sem critério para ${generoNivel === 'f' ? 'esta' : 'este'} ${nivel}. O dono define em Configurações.`
}

export function resumirCriterio(criterio: CriterioNivelDto, t: FuncaoTradutorTermos): string {
  const partes = [
    `${plural(criterio.mesesMinimos, 'mês', 'meses')} de ${t('nivel')}`,
    `frequência de ${criterio.frequenciaMinima}% em ${plural(criterio.periodoFrequenciaMeses, 'mês', 'meses')}`,
    criterio.idadeMinima === null ? 'sem idade mínima' : `idade mínima de ${plural(criterio.idadeMinima, 'ano', 'anos')}`,
  ]
  return partes.join(', ')
}
