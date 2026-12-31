import type { FuncaoTradutorTermos } from './dicionario.ts'

export type FrequenciaRotinaDto = 'hora' | 'diaria' | 'segunda' | 'dia1'
export type SituacaoTarefaDto = 'pendente' | 'rodando' | 'feita' | 'falhou' | 'desistiu'

export interface RotinaEspacoDto {
  tipo: string
  nome: string
  frequencia: FrequenciaRotinaDto
  ultimaExecucaoEm: string | null
}

export interface RespostaRotinasEspacoDto {
  fuso: string
  referenciaEm: string
  rotinas: RotinaEspacoDto[]
}

export interface TarefaFalhaRahzDto {
  id: string
  situacao: 'desistiu' | 'falhou'
  tentativas: number
  ultimoErro: string | null
  chaveIdempotencia: string
  atualizadoEm: string
  concluidaEm: string | null
}

export interface RotinaOperadorDto {
  tipo: string
  nome: string
  frequencia: FrequenciaRotinaDto | null
  ultimaExecucaoEm: string | null
  ultimaSituacao: SituacaoTarefaDto | null
  falhasSemana: number
  tarefasParaTentarNovamente: TarefaFalhaRahzDto[]
}

export interface EspacoRotinasOperadorDto {
  id: string
  nome: string
  fuso: string
  pacoteId: string
  rotinas: RotinaOperadorDto[]
}

export interface RespostaRotinasOperadorDto {
  referenciaEm: string
  espacos: EspacoRotinasOperadorDto[]
}

export interface RespostaReenfileirarTarefaDto {
  tarefa: {
    id: string
    espacoId: string
    tipo: string
    chaveIdempotencia: string
    situacao: 'pendente'
    tentativas: number
    proximaTentativaEm: string
  }
}

export interface ResumoEnvioFalhasRotinasDto {
  diaReferencia: string
  tarefasDesistidas: number
  alertaCriado: boolean
  alertaEnviado: boolean
  alertaFalhou: boolean
  alertaDesistiu: boolean
  motivo?: 'SEM_FALHAS' | 'JA_ENVIADO_HOJE' | 'CONFIGURACAO_AUSENTE' | 'ERRO_ENVIO'
}

export const TIPO_EVENTO_TAREFA_REENFILEIRADA = 'automacoes.tarefa_reenfileirada'

export const ROTULOS_FREQUENCIA_ROTINA: Readonly<Record<FrequenciaRotinaDto, string>> = {
  hora: 'A cada hora',
  diaria: 'Diária',
  segunda: 'Toda segunda-feira',
  dia1: 'Dia 1 de cada mês',
}

export const ROTULOS_SITUACAO_TAREFA: Readonly<Record<SituacaoTarefaDto, string>> = {
  pendente: 'Pendente',
  rodando: 'Em execução',
  feita: 'Concluída',
  falhou: 'Falhou',
  desistiu: 'Desistiu',
}

// Resolve o nome exibido de cada rotina usando o dicionário do espaço para termos do nicho.
export function resolverNomeRotina(tipo: string, t: FuncaoTradutorTermos): string {
  switch (tipo) {
    case 'dinheiro.gerar_cobrancas':
      return `Gerar ${t('cobranca', { plural: true })}`
    case 'dinheiro.preparar_lembretes_pagamento':
      return 'Preparar lembretes de pagamento'
    case 'dinheiro.gerar_contas_pagar':
      return 'Gerar contas a pagar'
    case 'dinheiro.sincronizar_assinaturas_vinculos':
      return `Sincronizar ${t('oferta', { plural: true })} e ${t('vinculo', { plural: true })}`
    case 'dinheiro.inicializar_categorias':
      return 'Inicializar categorias financeiras'
    case 'agenda.gerar_compromissos':
      return `Gerar ${t('compromisso', { plural: true })}`
    case 'retencao.calcular_riscos':
      return 'Calcular sinais de afastamento'
    case 'retencao.preparar_pesquisas_saida':
      return 'Preparar pesquisas de saída'
    case 'reputacao.campanha_avaliacoes':
      return 'Preparar campanha de avaliações'
    case 'documentos.completar_termos_doc4':
      return 'Acrescentar termos iniciais'
    case 'nucleo.batimento':
      return 'Verificação do sistema'
    case 'automacoes.despachar_receitas':
      return 'Verificar automações'
    case 'automacoes.executar_receita':
      return 'Executar automação'
    case 'automacoes.expirar_aprovacao':
      return 'Cancelar aprovações vencidas'
    case 'gestao.resumo_semana':
      return 'Preparar o resumo da semana'
    case 'gestao.enviar_resumo_semana':
      return 'Avisar sobre o resumo da semana'
    case 'webhook.teste':
      return 'Processar aviso de teste'
    default:
      return tipo
  }
}

interface PartesDataHoraLocal {
  ano: number
  mes: number
  dia: number
  hora: string
  minuto: string
  dataIso: string
  dataBr: string
}

function extrairPartesNoFuso(data: Date, fuso: string): PartesDataHoraLocal {
  let formatador: Intl.DateTimeFormat
  try {
    formatador = new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    formatador = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  }

  const partes = formatador.formatToParts(data)
  const mapa = new Map(partes.map((p) => [p.type, p.value]))
  const anoTexto = mapa.get('year') ?? '1970'
  const mesTexto = mapa.get('month') ?? '01'
  const diaTexto = mapa.get('day') ?? '01'
  const horaBruta = mapa.get('hour') ?? '00'
  const minuto = mapa.get('minute') ?? '00'
  const hora = horaBruta === '24' ? '00' : horaBruta

  return {
    ano: Number(anoTexto),
    mes: Number(mesTexto),
    dia: Number(diaTexto),
    hora,
    minuto,
    dataIso: `${anoTexto}-${mesTexto}-${diaTexto}`,
    dataBr: `${diaTexto}/${mesTexto}/${anoTexto}`,
  }
}

function subtrairUmDiaIso(dataIso: string): string {
  const [ano, mes, dia] = dataIso.split('-').map(Number)
  const dt = new Date(Date.UTC(ano ?? 1970, (mes ?? 1) - 1, (dia ?? 1) - 1))
  const a = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${d}`
}

export function formatarDiaLocalIso(data: Date, fuso: string): string {
  return extrairPartesNoFuso(data, fuso).dataIso
}

export function formatarDataHoraLocalBr(iso: string, fuso: string): string {
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return iso
  const partes = extrairPartesNoFuso(data, fuso)
  return `${partes.dataBr} ${partes.hora}:${partes.minuto}`
}

export function formatarUltimaExecucaoRotina(
  ultimaExecucaoEm: string | null,
  referenciaEm: string,
  fuso: string,
): string {
  if (!ultimaExecucaoEm) {
    return 'ainda não rodou'
  }
  const execucao = new Date(ultimaExecucaoEm)
  const referencia = new Date(referenciaEm)
  if (Number.isNaN(execucao.getTime()) || Number.isNaN(referencia.getTime())) {
    return 'ainda não rodou'
  }

  const partesExecucao = extrairPartesNoFuso(execucao, fuso)
  const partesRef = extrairPartesNoFuso(referencia, fuso)
  const horario = `${partesExecucao.hora}:${partesExecucao.minuto}`

  if (partesExecucao.dataIso === partesRef.dataIso) {
    return `rodou hoje às ${horario}`
  }

  if (partesExecucao.dataIso === subtrairUmDiaIso(partesRef.dataIso)) {
    return `rodou ontem às ${horario}`
  }

  return `rodou em ${partesExecucao.dataBr} às ${horario}`
}

export function formatarFalhasSemana(quantidade: number): string {
  const normalizada = Number.isFinite(quantidade) && quantidade > 0 ? Math.trunc(quantidade) : 0
  if (normalizada === 0) return 'Nenhuma falha em aberto na semana'
  if (normalizada === 1) return '1 falha em aberto na semana'
  return `${normalizada.toLocaleString('pt-BR')} falhas em aberto na semana`
}
