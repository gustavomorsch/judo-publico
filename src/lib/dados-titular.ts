import { z } from 'zod'

export const esquemaConfirmarExclusao = z.object({ nome: z.string().min(1).max(200) }).strict()
export type ColecoesTitular = Record<string, Record<string, unknown>[]>
export interface PreviaTitular {
  nome: string
  contagens: Record<string, number>
  impedimento: string | null
}
export interface ExportacaoTitular {
  pedidoId: string
  exportadoEm: string
  blocos: Record<string, ColecoesTitular>
}

// Uma linha por campo permite ler coleções de formatos diferentes sem perder conteúdo.
export function gerarCsvTitular(dados: ExportacaoTitular): string {
  const celula = (valor: unknown) => {
    let texto = valor === null || valor === undefined ? '' : typeof valor === 'object' ? JSON.stringify(valor) : String(valor)
    if (/^[\s]*[=+@-]/u.test(texto)) texto = `'${texto}`
    return `"${texto.replaceAll('"', '""')}"`
  }
  const linhas: unknown[][] = [['Bloco', 'Tipo de registro', 'Registro', 'Campo', 'Valor']]
  for (const [bloco, colecoes] of Object.entries(dados.blocos)) {
    for (const [tipo, registros] of Object.entries(colecoes)) {
      registros.forEach((registro, indice) => {
        for (const [campo, valor] of Object.entries(registro)) linhas.push([bloco, tipo, indice + 1, campo, valor])
      })
    }
  }
  return '\ufeff' + linhas.map((linha) => linha.map(celula).join(';')).join('\r\n')
}

export interface PaginaPedidosTitular {
  pedidos: { id: string; tipo: 'exportacao' | 'exclusao'; feitoEm: string; feitoPor: string; autor: string; resumo: Record<string, number> }[]
  proximaPagina: number | null
  fuso: string
}
export const ROTULOS_CONTAGENS_TITULAR: Record<string, string> = {
  cadastro: 'Cadastro', relacoes: 'Relações familiares', vinculos: 'Períodos de vínculo',
  observacoes: 'Observações', leituras_saude: 'Leituras de saúde', presencas: 'Marcações de presença',
  progressoes: 'Progressões de nível', itens_elegibilidade: 'Decisões em listas de avaliação', aceites: 'Aceites', contratos_equipe: 'Contratos de equipe', alocacoes: 'Alocações em grupos',
  contas_pagar: 'Contas a pagar', pagamentos: 'Pagamentos',
  assinaturas: 'Assinaturas', pausas: 'Pausas de assinatura', cobrancas: 'Cobranças', cobranca_itens: 'Itens de cobrança', recebimentos: 'Recebimentos', acordos: 'Acordos',
  mensagens: 'Mensagens preparadas', janelas_whatsapp: 'Prazos de resposta no WhatsApp',
  preferencias_envio: 'Preferências de envio',
  contatos_recebidos: 'Contatos recebidos',
  riscos: 'Sinais de afastamento', riscos_financeiros: 'Sinais de atraso de pagamento',
  respostas_saida: 'Respostas de pesquisa de saída',
  pedidos_avaliacao: 'Pedidos de avaliação', avaliacoes: 'Avaliações',
  inscricoes: 'Inscrições em eventos', oportunidades: 'Registros de interessado',
  eventos: 'Eventos a anonimizar', links: 'Links pessoais', linhas_importacao: 'Linhas em prévias de importação',
}
