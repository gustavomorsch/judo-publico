import type { SituacaoCompromisso, TipoCompromisso } from './agenda.ts'

// Tipos e helpers compartilhados das presenças (PRE.1 e PRE.2).

export const SITUACOES_PRESENCA = ['presente', 'falta', 'falta_justificada', 'experimental', 'visitante'] as const
export type SituacaoPresenca = (typeof SITUACOES_PRESENCA)[number]

export const SITUACOES_CICLO_PRESENCA = ['presente', 'falta', 'falta_justificada'] as const
export type SituacaoCicloPresenca = (typeof SITUACOES_CICLO_PRESENCA)[number]

export const SITUACOES_VISITANTE_PRESENCA = ['experimental', 'visitante'] as const
export type SituacaoVisitantePresenca = (typeof SITUACOES_VISITANTE_PRESENCA)[number]

// Situações que exigem vínculo ativo da pessoa na data da aula.
export const SITUACOES_COM_VINCULO: readonly SituacaoPresenca[] = ['presente', 'falta', 'falta_justificada']
export const SITUACOES_AUSENCIA: readonly SituacaoPresenca[] = ['falta', 'falta_justificada']

export const ROTULOS_SITUACAO_PRESENCA: Readonly<Record<SituacaoPresenca, string>> = {
  presente: 'Presente',
  falta: 'Falta',
  falta_justificada: 'Falta justificada',
  experimental: 'Experimental',
  visitante: 'Visitante',
}

export const TIPO_FILA_PRESENCA = 'presenca'
// Nome fixado pelo card PRE.1 (usado pela retenção na V2); o índice único por aula está na migration 0052.
export const TIPO_EVENTO_REGISTRO_DA_AULA = 'presenca.chamada_registrada'
export const TIPO_EVENTO_AUSENCIA_REGISTRADA = 'presenca.ausencia_registrada'

// Presença da experimental de um interessado (VND.1). Alvo: a oportunidade, só com identificadores.
export const TIPO_EVENTO_EXPERIMENTAL_REGISTRADA = 'presenca.experimental_registrada'

export const MENSAGEM_PRAZO_ENCERRADO = 'Prazo de correção encerrado'
export const MENSAGEM_SEM_VINCULO = 'Sem vínculo ativo na data da aula'
export const MENSAGEM_AULA_CANCELADA = 'Cancelado na agenda'
export const MENSAGEM_AULA_FUTURA = 'Ainda não aconteceu'

export interface PresencaAtualDto {
  id: string
  compromissoId: string
  pessoaId: string | null
  nomeVisitante: string | null
  situacao: SituacaoPresenca
  marcadoEm: string
  marcadoPor: string | null
}

export interface NivelPresencaDto {
  id: string
  nome: string
  cor: string | null
}

export interface PessoaListaPresencaDto {
  temAlerta?: boolean
  pessoaId: string
  nome: string
  nivel: NivelPresencaDto | null
  situacaoAtual: SituacaoPresenca | null
  marcadoEm: string | null
}

export interface CompromissoPresencaDto {
  id: string
  grupoId: string | null
  grupoNome: string | null
  localId: string
  localNome: string
  dia: string
  horaInicio: string
  duracaoMin: number
  situacao: SituacaoCompromisso
  tipo: TipoCompromisso
  motivoCancelamento: string | null
}

export interface VisitanteListaPresencaDto {
  id: string
  nome: string
  situacao: SituacaoVisitantePresenca
  marcadoEm: string
  pessoaId: string | null
}

// Interessado com experimental marcada nesta aula (VND.1). Só o nome da criança: a equipe não vê o responsável.
export interface ExperimentalListaPresencaDto {
  oportunidadeId: string
  nome: string
  // Nulo enquanto ninguém marcou.
  veio: boolean | null
  marcadoEm: string | null
}

export interface DetalheVisitantePresencaDto {
  id: string
  nome: string
  situacao: SituacaoVisitantePresenca
  dia: string
  compromissoId: string
  grupoId: string | null
  grupoNome: string | null
  jaLigada: boolean
}

export interface ListaPresencaCompromissoDto {
  compromisso: CompromissoPresencaDto
  hojeLocal: string
  aulaFutura: boolean
  prazoEquipeEncerrado: boolean
  jaRegistrada: boolean
  padraoSituacao: SituacaoCicloPresenca
  pessoas: PessoaListaPresencaDto[]
  visitantes?: VisitanteListaPresencaDto[]
  experimentais?: ExperimentalListaPresencaDto[]
}

export interface ContagemPresenca {
  presentes: number
  faltas: number
  justificadas: number
  experimentais?: number
  visitantes?: number
}

export interface ItemEnvioPresenca {
  pessoaId: string
  nome: string
  situacao: SituacaoCicloPresenca
}

export interface CompromissoSemPresencaDto {
  id: string
  grupoId: string | null
  grupoNome: string | null
  localId: string
  localNome: string
  dia: string
  horaInicio: string
  duracaoMin: number
}

export interface RespostaCompromissosSemPresencaDto {
  hojeLocal: string
  total: number
  itens: CompromissoSemPresencaDto[]
}

export interface PercentualComPresencaDto {
  periodo: {
    inicio: string
    fim: string
  }
  comPresenca: number
  realizadas: number
  percentual: number | null
}

export function calcularPercentualComPresenca(comPresenca: number, realizadas: number): number | null {
  if (realizadas <= 0) return null
  return Math.round((comPresenca / realizadas) * 100)
}

export function ehSituacaoCicloPresenca(valor: unknown): valor is SituacaoCicloPresenca {
  return typeof valor === 'string' && (SITUACOES_CICLO_PRESENCA as readonly string[]).includes(valor)
}

export function ehSituacaoVisitantePresenca(valor: unknown): valor is SituacaoVisitantePresenca {
  return typeof valor === 'string' && (SITUACOES_VISITANTE_PRESENCA as readonly string[]).includes(valor)
}

export function formatarDiaCurtoIso(diaIso: string): string {
  const [, mes, dia] = diaIso.split('-')
  return mes && dia ? `${dia}/${mes}` : diaIso
}

export function obterPadraoPresencaPacote(
  pacote?: { configuracao?: { presenca?: Readonly<Record<string, unknown>> } },
): SituacaoCicloPresenca {
  const bruto = pacote?.configuracao?.presenca?.padrao
  return ehSituacaoCicloPresenca(bruto) ? bruto : 'presente'
}

export function proximaSituacaoPresenca(atual: SituacaoPresenca): SituacaoCicloPresenca {
  if (atual === 'presente') return 'falta'
  if (atual === 'falta') return 'falta_justificada'
  return 'presente'
}

export function situacaoInicialPessoa(
  situacaoAtual: SituacaoPresenca | null,
  padraoSituacao: SituacaoCicloPresenca,
): SituacaoPresenca {
  return situacaoAtual ?? padraoSituacao
}

export function contarSituacoesPresenca(situacoes: Iterable<SituacaoPresenca>): ContagemPresenca {
  let presentes = 0
  let faltas = 0
  let justificadas = 0
  let experimentais = 0
  let visitantes = 0
  for (const situacao of situacoes) {
    if (situacao === 'presente') presentes += 1
    else if (situacao === 'falta') faltas += 1
    else if (situacao === 'falta_justificada') justificadas += 1
    else if (situacao === 'experimental') experimentais += 1
    else if (situacao === 'visitante') visitantes += 1
  }
  return {
    presentes,
    faltas,
    justificadas,
    ...(experimentais > 0 ? { experimentais } : {}),
    ...(visitantes > 0 ? { visitantes } : {}),
  }
}

export function formatarContadorPresenca(contagem: ContagemPresenca): string {
  const partes = [
    contagem.presentes === 1 ? '1 presente' : `${contagem.presentes} presentes`,
    contagem.faltas === 1 ? '1 falta' : `${contagem.faltas} faltas`,
  ]
  if (contagem.justificadas > 0) {
    partes.push(
      contagem.justificadas === 1 ? '1 justificada' : `${contagem.justificadas} justificadas`,
    )
  }
  const experimentais = contagem.experimentais ?? 0
  if (experimentais > 0) {
    partes.push(experimentais === 1 ? '1 experimental' : `${experimentais} experimentais`)
  }
  const visitantes = contagem.visitantes ?? 0
  if (visitantes > 0) {
    partes.push(visitantes === 1 ? '1 visitante' : `${visitantes} visitantes`)
  }
  return partes.join(' · ')
}

// Na primeira gravação, envia todas as pessoas; na reabertura, envia apenas quem mudou ou não tinha marcação.
// Pessoas que já possuem situação não regular (experimental ou visitante ligada no mesmo dia) não são reenviadas
// enquanto o usuário não tocar nelas para mudar, preservando a situação e a frequência.
export function selecionarItensParaEnvioPresenca(parametros: {
  pessoas: readonly PessoaListaPresencaDto[]
  escolhas: Readonly<Record<string, SituacaoPresenca>>
  jaRegistrada: boolean
  padraoSituacao: SituacaoCicloPresenca
}): ItemEnvioPresenca[] {
  const saida: ItemEnvioPresenca[] = []
  for (const pessoa of parametros.pessoas) {
    const escolhida =
      parametros.escolhas[pessoa.pessoaId] ??
      situacaoInicialPessoa(pessoa.situacaoAtual, parametros.padraoSituacao)
    if (!ehSituacaoCicloPresenca(escolhida)) continue
    if (!parametros.jaRegistrada || pessoa.situacaoAtual === null || escolhida !== pessoa.situacaoAtual) {
      saida.push({
        pessoaId: pessoa.pessoaId,
        nome: pessoa.nome,
        situacao: escolhida,
      })
    }
  }
  return saida
}
