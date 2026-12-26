export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
export { DESCRITOR_EVENTOS_EVENTOS } from './descrever-eventos.ts'
export { eventosEspaco, inscricoes, type EventoEspaco, type Inscricao } from './esquema.ts'
export { TIPOS_EVENTO_EVENTOS } from './eventos.ts'
export { criarRotasDemoEventos, criarRotasEventos, type ExecutorTransacaoEventosComEnv } from './rotas.ts'
export {
  confirmarInscricao,
  criarEvento,
  inscrever,
  obterEvento,
  type ExecutorTransacaoEventosEspaco,
  type ResultadoServicoEventos,
} from './servico.ts'
export type { EntradaCriarEvento, EntradaInscrever } from './validacao.ts'
