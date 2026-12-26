import { flexaoGenero } from '../../lib/implantacao.ts'
import type { CampoParametroReceita, ReceitaPacote } from '../../lib/receitas.ts'

const hora: CampoParametroReceita = { chave: 'hora', rotulo: 'Horário (hora local)', minimo: 0, maximo: 23, padrao: 9 }

export const RECEITAS_ARTES_MARCIAIS: readonly ReceitaPacote[] = [
  {
    chave: 'agenda.compromisso_cancelado',
    envioEmMassa: true,
    nome: (t) => `Cancelamento de ${t('compromisso')}`,
    descricao: (t) => `Prepara um aviso de cancelamento para ${flexaoGenero(t, 'contato_relacionado', 'os', 'as')} ${t('contato_relacionado', { plural: true })} ${flexaoGenero(t, 'grupo', 'do', 'da')} ${t('grupo')}, uma vez por família.`,
    disponivel: false, blocosNecessarios: ['agenda', 'pessoas'],
    campos: [{ chave: 'antecedenciaHoras', rotulo: 'Antecedência máxima (horas)', minimo: 1, maximo: 48, padrao: 48 }],
  },
  {
    chave: 'agenda.recesso', nome: () => 'Aviso de recesso',
    envioEmMassa: true,
    descricao: (t) => `Prepara um aviso com as datas de recesso para ${flexaoGenero(t, 'contato_relacionado', 'os', 'as')} ${t('contato_relacionado', { plural: true })} de cada ${t('local')}.`,
    disponivel: false, blocosNecessarios: ['agenda', 'pessoas'],
    campos: [{ chave: 'antecedenciaDias', rotulo: 'Antecedência (dias)', minimo: 1, maximo: 30, padrao: 7 }, hora],
  },
  {
    chave: 'retencao.cuidado', nome: () => 'Cuidado depois de faltas',
    descricao: (t) => `Prepara uma mensagem de cuidado ao contato principal após faltas seguidas sem justificativa ${flexaoGenero(t, 'cliente', 'do', 'da')} ${t('cliente')} com registro ativo, respeitando 14 dias entre mensagens.`,
    disponivel: false, blocosNecessarios: ['pessoas', 'presenca'],
    campos: [{ chave: 'faltasSeguidas', rotulo: 'Faltas seguidas', minimo: 2, maximo: 10, padrao: 2 }],
  },
  {
    chave: 'comunicacao.aniversario', nome: () => 'Aniversário',
    descricao: (t) => `Prepara uma mensagem ao contato principal no aniversário ${flexaoGenero(t, 'cliente', 'do', 'da')} ${t('cliente')}.`,
    disponivel: false, blocosNecessarios: ['pessoas'], campos: [hora],
  },
  {
    chave: 'comunicacao.aniversario_vinculo', nome: (t) => `1 ano de ${t('vinculo')}`,
    descricao: (t) => `Prepara uma mensagem no primeiro ano de ${t('vinculo')}, considerando o registro aberto mais antigo.`,
    disponivel: false, blocosNecessarios: ['pessoas'], campos: [hora],
  },
  {
    chave: 'dinheiro.lembrete_antes', nome: () => 'Lembrete antes do vencimento',
    descricao: () => 'Prepara um lembrete ao pagador antes do vencimento, se a cobrança continuar aberta. A rotina atual continua preparando lembretes. Este ajuste só valerá quando a receita estiver disponível.',
    disponivel: false, blocosNecessarios: ['dinheiro', 'pessoas'],
    campos: [{ chave: 'antecedenciaDias', rotulo: 'Antecedência (dias)', minimo: 1, maximo: 30, padrao: 3 }, hora],
  },
  {
    chave: 'dinheiro.lembrete_depois', nome: () => 'Lembrete depois do vencimento',
    descricao: () => 'Prepara um lembrete ao pagador depois do vencimento, se a cobrança continuar aberta e sem recebimento. A rotina atual continua preparando lembretes. Este ajuste só valerá quando a receita estiver disponível.',
    disponivel: false, blocosNecessarios: ['dinheiro', 'pessoas'],
    campos: [{ chave: 'diasAposVencimento', rotulo: 'Dias após o vencimento', minimo: 1, maximo: 30, padrao: 1 }, hora],
  },
  {
    chave: 'atendimento.contato_pendente', nome: () => 'Contato pendente',
    descricao: () => 'Lembra o dono de contatos sem resposta dentro do horário de trabalho e prepara o resumo do fim do dia.',
    disponivel: false, blocosNecessarios: ['nucleo'],
    campos: [
      { chave: 'horasPendencia', rotulo: 'Horas de trabalho sem resposta', minimo: 1, maximo: 24, padrao: 2 },
      { chave: 'horaResumo', rotulo: 'Horário do resumo (hora local)', minimo: 0, maximo: 23, padrao: 20 },
    ],
  },
]
