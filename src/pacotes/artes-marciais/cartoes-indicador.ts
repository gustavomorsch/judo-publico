import { flexaoGenero } from '../../lib/implantacao.ts'
import type { CartaoIndicadorPacote } from '../tipos.ts'

// Quatro cartões explicados do pacote de artes marciais (GES.5).
// Todos os termos do nicho passam pelo dicionário t() e as alavancas citam só o que o sistema já faz hoje.
export const CARTOES_INDICADOR_ARTES_MARCIAIS: readonly CartaoIndicadorPacote[] = [
  {
    indicadorId: 'dinheiro.recebido',
    painel: 'financeiro',
    oQueE: (t) =>
      `Soma ${flexaoGenero(t, 'cobranca', 'dos', 'das')} ${t('cobranca', { plural: true })} e taxas de ${t('cliente', { plural: true })} que já entraram no caixa neste mês até hoje, sem contar lançamentos avulsos de outras receitas.`,
    alavancas: [
      (t) =>
        `Manter ${flexaoGenero(t, 'cobranca', 'os', 'as')} ${t('cobranca', { plural: true })} do mês geradas para ${flexaoGenero(t, 'cliente', 'todos os', 'todas as')} ${t('cliente', { plural: true })} com ${t('vinculo')} ${flexaoGenero(t, 'vinculo', 'ativo', 'ativa')}.`,
      (t) =>
        `Dar baixa nos pagamentos assim que caírem e acompanhar quem ainda está em aberto na lista de ${t('cobranca', { plural: true })}.`,
      (t) =>
        `Enviar os lembretes de vencimento preparados para ${flexaoGenero(t, 'contato_relacionado', 'os', 'as')} ${t('contato_relacionado', { plural: true })} na tela de mensagens.`,
    ],
    proximaAcao: {
      rotulo: (t) => `Ver ${t('cobranca', { plural: true })} do mês`,
      destino: '/cobrancas',
    },
  },
  {
    indicadorId: 'dinheiro.em_atraso',
    painel: 'financeiro',
    titulo: () => 'Em atraso (total)',
    oQueE: (t) =>
      `Soma de tudo que já venceu e continua em aberto para ${flexaoGenero(t, 'cliente', 'os', 'as')} ${t('cliente', { plural: true })}, de qualquer mês. É diferente de "Em atraso no mês", que conta só ${flexaoGenero(t, 'cobranca', 'os', 'as')} ${t('cobranca', { plural: true })} com vencimento neste mês.`,
    alavancas: [
      () => 'Combinar nova data, desconto ou parcelamento na tela de atrasos e acordos.',
      (t) =>
        `Enviar os lembretes após o vencimento preparados para ${flexaoGenero(t, 'contato_relacionado', 'os', 'as')} ${t('contato_relacionado', { plural: true })} na tela de mensagens.`,
      (t) =>
        `Registrar pagamentos recebidos no dia para o saldo refletir só ${flexaoGenero(t, 'cobranca', 'os', 'as')} ${t('cobranca', { plural: true })} que ainda faltam entrar.`,
    ],
    proximaAcao: {
      rotulo: () => 'Ver atrasos e acordos',
      destino: '/cobrancas/atrasos',
    },
  },
  {
    indicadorId: 'presenca.frequencia_media',
    painel: 'clientes',
    oQueE: (t) =>
      `Percentual médio de presenças ${flexaoGenero(t, 'cliente', 'dos', 'das')} ${t('cliente', { plural: true })} ${flexaoGenero(t, 'compromisso', 'nos', 'nas')} ${t('compromisso', { plural: true })} já realizados neste mês até hoje.`,
    alavancas: [
      (t) =>
        `Fazer a ${t('presenca')} em ${flexaoGenero(t, 'compromisso', 'todos os', 'todas as')} ${t('compromisso', { plural: true })} para a média mostrar a frequência real.`,
      (t) =>
        `Acompanhar a lista de ${t('cliente', { plural: true })} em risco de afastamento neste painel e conversar com quem faltou seguido.`,
      (t) =>
        `Conferir quais ${t('grupo', { plural: true })} estão com frequência mais baixa para ajustar rotina ou horário.`,
    ],
    proximaAcao: {
      rotulo: (t) => `Ver frequência por ${t('grupo')}`,
      destino: '/grupos',
    },
  },
  {
    indicadorId: 'atendimento.respostas_em_24h',
    painel: 'clientes',
    oQueE: (t) =>
      `Percentual de contatos recebidos neste mês pelo WhatsApp (de ${t('contato_relacionado', { plural: true })}, ${t('cliente', { plural: true })} ou ${t('oportunidade', { plural: true })}) que tiveram a primeira resposta humana em até 24 horas.`,
    alavancas: [
      () => 'Abrir a lista de pendentes ao longo do dia e responder primeiro quem espera há mais tempo.',
      (t) =>
        `Marcar como "Não é ${t('oportunidade')}" mensagens que não são de ${t('cliente', { plural: true })} nem de ${t('oportunidade', { plural: true })}.`,
      () => 'Conferir o resumo de pendentes na tela Hoje para nenhuma conversa virar o dia sem retorno.',
    ],
    proximaAcao: {
      rotulo: () => 'Ver contatos pendentes',
      destino: '/pendentes',
    },
  },
]
