// Composição exclusiva do Drizzle Kit: blocos não importam esta camada.
import { compromissos, grupos, locais } from '../blocos/agenda/index.ts'
import {
  criarTabelaContasPagar,
  criarTabelaPagamentos,
  criarTabelaAcordos,
  criarTabelaAssinaturas,
  criarTabelaCobrancaItens,
  criarTabelaCobrancas,
  criarTabelaPausas,
  criarTabelaRecebimentos,
} from '../blocos/dinheiro/index.ts'
import { criarTabelaMensagens, criarTabelaPreferenciasEnvio } from '../blocos/comunicacao/index.ts'
import { criarTabelaAceites } from '../blocos/documentos/index.ts'
import { criarTabelaEventos, criarTabelaLinksAcesso } from '../blocos/nucleo/index.ts'
import { criarTabelaObservacoes, criarTabelaVinculos, organizacoes, pessoas, relacoes } from '../blocos/pessoas/index.ts'
import { criarTabelaPresencas, criarTabelaPresencasLigacoes } from '../blocos/presenca/index.ts'
import { oportunidades } from '../blocos/vendas/index.ts'
export {
  acessosSuporte, alertasOperacao, authAccounts, authLimitesLogin, authSessions, authTwoFactors, authUsers,
  authVerifications, avisosIgnorados, avisosRecebidos, demoMarcacoes, espacos, membros, importacoes,
  operadoresRahz, schemaAuth, schemaPrivado, tarefas,
} from '../blocos/nucleo/index.ts'
export { organizacoes, pessoas, relacoes } from '../blocos/pessoas/index.ts'
export { compromissos, grupos, locais } from '../blocos/agenda/index.ts'
export { criteriosNivel, listasElegibilidade, listasElegibilidadeItens, niveis, progressoes } from '../blocos/niveis/index.ts'
export { alocacoes, contratosEquipe } from '../blocos/equipe/index.ts'
export { termos, termoVersoes } from '../blocos/documentos/index.ts'
export { janelasWhatsapp, modelosMensagem } from '../blocos/comunicacao/index.ts'
export { categorias, lancamentos, descontos, ofertas, precosOferta, regrasPeriodo } from '../blocos/dinheiro/index.ts'

export const eventos = criarTabelaEventos(pessoas)
export const observacoes = criarTabelaObservacoes(compromissos)
export { leiturasSaude } from '../blocos/pessoas/index.ts'
export const linksAcesso = criarTabelaLinksAcesso(pessoas)
export const vinculos = criarTabelaVinculos({ grupo: grupos, local: locais })
export const assinaturas = criarTabelaAssinaturas({ vinculo: vinculos, pessoa: pessoas, organizacao: organizacoes })
export const cobrancas = criarTabelaCobrancas({ pessoa: pessoas })
export const cobrancaItens = criarTabelaCobrancaItens({ cobranca: cobrancas, assinatura: assinaturas })
export const recebimentos = criarTabelaRecebimentos({ cobranca: cobrancas })
export const acordos = criarTabelaAcordos({ cobranca: cobrancas, pessoa: pessoas })
export const pausas = criarTabelaPausas({ assinatura: assinaturas })
export const presencas = criarTabelaPresencas({ compromisso: compromissos, pessoa: pessoas, oportunidade: oportunidades })
export const presencasLigacoes = criarTabelaPresencasLigacoes({ presenca: presencas, pessoa: pessoas })
export const aceites = criarTabelaAceites({ relacao: relacoes })

export { pedidosTitular } from '../blocos/nucleo/index.ts'

export const contasPagar = criarTabelaContasPagar({ pessoa: pessoas, organizacao: organizacoes })
export const pagamentos = criarTabelaPagamentos(contasPagar)
export const mensagens = criarTabelaMensagens(pessoas)
export const preferenciasEnvio = criarTabelaPreferenciasEnvio(pessoas)
export { conexoes } from '../blocos/integracoes/index.ts'
export { riscos, riscosFinanceiros } from '../blocos/retencao/index.ts'
import { criarTabelaRespostasSaida } from '../blocos/retencao/index.ts'
export { execucoes, receitas } from '../blocos/automacoes/index.ts'
export { segmentos } from '../blocos/pessoas/index.ts'
export { excecoesLocal, feriados, feriadosIgnorados } from '../blocos/agenda/index.ts'
export { metas, toquesAcao } from '../blocos/gestao/index.ts'
export const respostasSaida = criarTabelaRespostasSaida(vinculos)
import { criarTabelaAvaliacoes, criarTabelaPedidosAvaliacao } from '../blocos/reputacao/index.ts'
export const pedidosAvaliacao = criarTabelaPedidosAvaliacao(linksAcesso)
export const avaliacoes = criarTabelaAvaliacoes(pedidosAvaliacao)
export { eventosEspaco, inscricoes } from '../blocos/eventos/index.ts'
export { contatosRecebidos } from '../blocos/atendimento/index.ts'
export { oportunidades } from '../blocos/vendas/index.ts'
