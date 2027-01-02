export const SITUACOES_TESTE_WHATSAPP = ['aceita', 'enviada', 'entregue', 'lida', 'falhou'] as const
export type SituacaoTesteWhatsapp = (typeof SITUACOES_TESTE_WHATSAPP)[number]

export const CODIGO_SUPORTE_NECESSARIO = 'SUPORTE_NECESSARIO'

export interface ConexaoWhatsappDto {
  contaId: string
  numeroId: string
  numeroExibicao: string
  teste: { situacao: SituacaoTesteWhatsapp; codigo: string | null; em: string } | null
}

export interface RespostaConexoesRahz {
  espaco: { id: string; nome: string; fuso: string }
  whatsapp: ConexaoWhatsappDto | null
}

// Contrato do envio (COM.4). Fica aqui porque comunicacao não pode importar integracoes: fecharia um ciclo entre blocos.
export type ConteudoEnvioMeta = { tipo: 'modelo'; nome: string; idioma: string } | { tipo: 'texto'; texto: string }

// O modelo que toda conta da Meta já tem aprovado.
export const MODELO_HELLO_WORLD = { tipo: 'modelo', nome: 'hello_world', idioma: 'en_US' } as const

// "incerta" é quando não dá para saber se a mensagem saiu. Quem chama não pode reenviar sozinho nesse caso.
export type DesfechoEnvioWhatsapp =
  | { desfecho: 'aceita'; resumoExterno: string }
  | { desfecho: 'recusada' | 'incerta'; codigo: string }

export type EnviarWhatsapp = (dados: {
  destinoE164: string
  conteudo: ConteudoEnvioMeta
  referencia: string
}) => Promise<DesfechoEnvioWhatsapp>

export type AberturaEnvioWhatsapp = { ok: true; enviar: EnviarWhatsapp } | { ok: false; codigo: string }

const FALHAS_CONHECIDAS: Readonly<Record<string, string>> = {
  '10': 'O token não tem permissão para esta conta do WhatsApp. Confira os acessos do usuário do sistema na Meta.',
  '100': 'A Meta não encontrou os dados informados. Confira o ID da conta e o ID do número.',
  '190': 'O token é inválido ou venceu. Gere outro na Meta e troque aqui.',
  '200': 'O token não tem permissão para esta conta do WhatsApp. Confira os acessos do usuário do sistema na Meta.',
  '130497': 'A Meta bloqueou o envio deste número para o país do celular.',
  '130429': 'A Meta limitou o ritmo de envio deste número. Espere alguns minutos antes de tentar de novo.',
  '131026': 'A Meta não conseguiu entregar. O celular pode não ter WhatsApp ou estar com o aplicativo desatualizado.',
  '131030': 'Este celular não está na lista de destinatários do número de teste. Cadastre-o no painel da Meta.',
  '131047': 'Passaram 24 horas da última mensagem desta pessoa. Use um modelo aprovado.',
  '131049': 'A Meta escolheu não entregar esta mensagem para não cansar quem recebe. Espere antes de tentar de novo.',
  '131056': 'Muitas mensagens seguidas para o mesmo celular. Espere alguns minutos e tente de novo.',
  '132000': 'O modelo foi enviado com um número errado de variáveis.',
  '132001': 'Este modelo não existe na Meta ou não está aprovado neste idioma.',
  NUMERO_FORA_DA_CONTA: 'Este ID de número não pertence à conta informada.',
  SEM_RESPOSTA: 'A Meta não respondeu a tempo. Confira o celular antes de tentar de novo: a mensagem pode ter saído.',
  TESTE_EXPIRADO: 'O teste demorou demais para sair e foi cancelado. Tente de novo.',
  CREDENCIAL_ILEGIVEL:
    'O token guardado não pode mais ser lido, porque a chave de cifra do servidor mudou. Use "Trocar número ou token" e cole o token de novo.',
  LIMITE_SEMANAL: 'A mensagem não foi enviada porque o limite semanal da pessoa foi atingido.',
  PESSOA_SAIU: 'A mensagem não foi enviada porque a pessoa pediu para não receber mensagens automáticas.',
  ORIGEM_RESOLVIDA: 'A mensagem foi cancelada porque a situação que motivou o envio já foi resolvida.',
  FORA_DA_JANELA: 'A janela de 24 horas fechou antes do envio. Use um modelo aprovado.',
  MODELO_NAO_APROVADO: 'Este modelo não está aprovado na Meta.',
  SEM_CONEXAO: 'O WhatsApp oficial não está ligado neste espaço.',
  CONTATO_ALTERADO: 'O contato mudou depois da tentativa. A mensagem não foi reenviada para o contato novo.',
  CONEXAO_ALTERADA: 'A conexão mudou antes do envio. Tente de novo.',
}

// Explicação para a lista de mensagens (COM.4). Sem confirmação não é recusa: a mensagem pode ter saído.
export function explicarFalhaMensagem(mensagem: { situacao: string; falhaCodigo: string | null }): string | null {
  const { situacao, falhaCodigo } = mensagem
  if (situacao !== 'falhou' && situacao !== 'sem_confirmacao') return null
  const explicacao =
    situacao === 'falhou'
      ? descreverFalhaWhatsapp(falhaCodigo)
      : 'Não deu para confirmar se a mensagem saiu. Confira com a pessoa antes de enviar de novo.'
  return falhaCodigo ? `${explicacao} Código ${falhaCodigo}.` : explicacao
}

export function descreverFalhaWhatsapp(codigo: string | null): string {
  const conhecida = codigo !== null && Object.hasOwn(FALHAS_CONHECIDAS, codigo) ? FALHAS_CONHECIDAS[codigo] : undefined
  return conhecida ?? 'A Meta recusou o pedido.'
}
