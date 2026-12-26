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

const FALHAS_CONHECIDAS: Readonly<Record<string, string>> = {
  '10': 'O token não tem permissão para esta conta do WhatsApp. Confira os acessos do usuário do sistema na Meta.',
  '100': 'A Meta não encontrou os dados informados. Confira o ID da conta e o ID do número.',
  '190': 'O token é inválido ou venceu. Gere outro na Meta e troque aqui.',
  '200': 'O token não tem permissão para esta conta do WhatsApp. Confira os acessos do usuário do sistema na Meta.',
  '130497': 'A Meta bloqueou o envio deste número para o país do celular.',
  '131030': 'Este celular não está na lista de destinatários do número de teste. Cadastre-o no painel da Meta.',
  '131056': 'Muitas mensagens seguidas para o mesmo celular. Espere alguns minutos e tente de novo.',
  NUMERO_FORA_DA_CONTA: 'Este ID de número não pertence à conta informada.',
  SEM_RESPOSTA: 'A Meta não respondeu a tempo. Confira o celular antes de tentar de novo: a mensagem pode ter saído.',
  TESTE_EXPIRADO: 'O teste demorou demais para sair e foi cancelado. Tente de novo.',
  CREDENCIAL_ILEGIVEL:
    'O token guardado não pode mais ser lido, porque a chave de cifra do servidor mudou. Use "Trocar número ou token" e cole o token de novo.',
  CONEXAO_ALTERADA: 'A conexão mudou antes do envio. Tente de novo.',
}

export function descreverFalhaWhatsapp(codigo: string | null): string {
  const conhecida = codigo !== null && Object.hasOwn(FALHAS_CONHECIDAS, codigo) ? FALHAS_CONHECIDAS[codigo] : undefined
  return conhecida ?? 'A Meta recusou o pedido.'
}
