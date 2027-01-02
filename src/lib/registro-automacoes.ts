import { z } from 'zod'

const esquemaDiaRegistro = z.iso.date().refine((data) => !data.startsWith('0000-'), {
  message: 'Informe uma data a partir do ano 0001.',
})

export const esquemaPeriodoAutomacoes = z.object({
  inicio: esquemaDiaRegistro,
  fim: esquemaDiaRegistro,
}).strict().refine(({ inicio, fim }) => inicio <= fim &&
  (Date.parse(fim) - Date.parse(inicio)) / 86_400_000 < 366,
{ message: 'Escolha um período de até 366 dias, com o início antes do fim.' })

export type PeriodoAutomacoes = z.infer<typeof esquemaPeriodoAutomacoes>

export const esquemaFiltroRegistro = z.object({
  inicio: esquemaDiaRegistro.optional(),
  fim: esquemaDiaRegistro.optional(),
  receita: z.string().min(1).max(120).regex(/^[a-z][a-z0-9_.]*$/).optional(),
  pagina: z.coerce.number().int().min(0).max(10_000).default(0),
  falhas: z.literal('1').optional(),
  limite: z.coerce.number().int().min(1).max(50).default(20),
}).strict().refine(({ inicio, fim }) => (!inicio && !fim) ||
  esquemaPeriodoAutomacoes.safeParse({ inicio, fim }).success,
{ message: 'Informe as duas datas de um período de até 366 dias.' })

export type FiltroRegistroAutomacoes = z.infer<typeof esquemaFiltroRegistro>

export type SituacaoDestinatarioRegistro = 'informado' | 'nao_informado' | 'dados_removidos'

export interface RegistroAutomacoesDto {
  fuso: string
  periodo: PeriodoAutomacoes
  receitas: { chave: string; nome: string }[]
  execucoes: {
    id: string
    receita: string
    destinatario: string | null
    situacaoDestinatario: SituacaoDestinatarioRegistro
    data: string
    resultado: string
    versaoFalha?: string
    impedimento?: string
  }[]
  pagina: number
  proximaPagina: number | null
}

// As reservas são intencionais: códigos novos nunca viram texto cru na tela.
export function textoSituacaoExecucao(codigo: string): string {
  switch (codigo) {
    case 'aguardando_aprovacao': return 'Aguardando aprovação'
    case 'agendada': return 'Agendada'
    case 'executada': return 'Realizada'
    case 'ignorada': return 'Ignorada'
    case 'bloqueada': return 'Bloqueada'
    case 'falhou': return 'Não foi possível realizar'
    case 'cancelada': return 'Cancelada'
    default: return 'Situação não disponível'
  }
}

export function textoMotivoExecucao(codigo: string): string {
  switch (codigo) {
    case 'REPROCESSANDO': return 'Aguardando nova conferência'
    case 'SEM_ACEITE': return 'Falta o aceite para enviar mensagens'
    case 'LIMITE_SEMANAL': return 'A pessoa já atingiu o limite semanal de mensagens'
    case 'ENVIO_REGISTRADO': return 'O canal já registrou o envio'
    case 'SEM_APROVACAO': return 'Sem aprovação'
    case 'DESCARTADA': return 'Descartada pelo responsável pela aprovação'
    case 'APROVADA': return 'Aprovada, aguardando preparação'
    case 'PREVIA_ALTERADA': return 'Os dados mudaram. Confira a prévia novamente'
    case 'CONTATO_ALTERADO': return 'O contato mudou depois da tentativa. A mensagem não foi reenviada para o contato novo'
    case 'TEXTO_ALTERADO': return 'O texto mudou depois da tentativa. A mensagem não foi reenviada com o texto novo'
    case 'NAO_ELEGIVEL': return 'As condições da receita não foram atendidas'
    case 'FALTAS_INSUFICIENTES': return 'Ainda não atingiu o número de faltas configurado'
    case 'SEM_VINCULO_ATIVO': return 'Sem vínculo ativo hoje'
    case 'EM_PAUSA': return 'Com pausa ativa hoje'
    case 'APROVACAO_PENDENTE': return 'Já existe uma mensagem de cuidado aguardando aprovação'
    case 'INTERVALO_14_DIAS': return 'Já recebeu mensagem de cuidado nos últimos 14 dias'
    case 'DESCARTADA_RECENTEMENTE': return 'Uma mensagem anterior foi descartada nos últimos 14 dias'
    case 'SEM_CONTATO_PRINCIPAL': return 'Sem contato principal cadastrado'
    case 'SEM_TELEFONE': return 'Contato principal sem telefone válido'
    case 'PESSOA_SAIU': return 'Contato pediu para não receber mensagens de cuidado'
    case 'RECEITA_DESLIGADA': return 'A receita foi desligada'
    case 'DADOS_REMOVIDOS': return 'Dados removidos'
    case 'BLOCO_DESLIGADO': return 'Um recurso necessário está desligado'
    case 'PARAMETROS_RECEITA_INVALIDOS': return 'Os ajustes da receita precisam ser revistos'
    case 'RECEITA_DESCONHECIDA': return 'A receita não está mais disponível'
    case 'RESULTADO_INVALIDO': return 'Não foi possível registrar o resultado'
    case 'DADOS_TAREFA_INVALIDOS': return 'Não foi possível preparar a execução'
    case 'CONEXAO_BANCO_ERRO': return 'Houve um problema de conexão'
    default: return 'Motivo não disponível'
  }
}

export const esquemaReprocessamento = z.object({
  id: z.uuid(),
  versao: z.string().max(32).regex(/^[0-9]+(?:\.[0-9]+)?$/),
}).strict()

export function textoImpedimento(motivo: string): string {
  switch (motivo) {
    case 'ENVIO_INCERTO': return 'A mensagem pode ter chegado. Confira com a pessoa antes de fazer outro envio.'
    case 'ENVIO_REGISTRADO': return 'O canal já registrou o envio. Confira a entrega antes de continuar.'
    case 'RECEITA_DESLIGADA': return 'A receita foi desligada depois desta execução.'
    case 'DADOS_REMOVIDOS': return 'Os dados foram removidos a pedido da pessoa.'
    case 'CONTATO_ALTERADO': return 'O contato mudou depois da tentativa. A mensagem não é reenviada para o contato novo.'
    case 'TEXTO_ALTERADO': return 'O texto mudou depois da tentativa. A mensagem não é reenviada com o texto novo.'
    case 'PRAZO_VENCIDO': return 'O prazo da aprovação acabou. Prepare uma nova prévia se ainda for preciso enviar.'
    case 'SEM_TAREFA': return 'A tarefa original já não está disponível.'
    default: return 'A situação mudou. Consulte o registro atualizado.'
  }
}
