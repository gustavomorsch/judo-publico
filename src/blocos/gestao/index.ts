export { metas, type Meta, type NovaMeta } from './esquema.ts'
export { INDICADORES_GESTAO } from './indicadores.ts'
export {
  atualizarMeta,
  criarMeta,
  LIMITE_LISTA_METAS,
  listarMetas,
  obterRealizadoContraMetas,
  obterRealizadoContraMetasNoBanco,
  TIPOS_EVENTO_META,
  type OpcoesListarMetas,
  type OpcoesMutacaoMeta,
  type OpcoesRealizadoContraMetas,
  type RespostaRealizadoContraMetasDto,
} from './metas.ts'
export { obterPainelClientes } from './painel-clientes.ts'
export {
  criarRotasGestao,
  criarRotasMetas,
  criarRotasPainel,
  type ExecutorTransacaoGestaoComEnv,
  type VariaveisRotasGestao,
} from './rotas.ts'
export {
  calcularIndicadores,
  obterPainelFinanceiro,
  type ExecutorTransacaoGestao,
  type OpcoesCalcularIndicadores,
  type OpcoesObterPainelFinanceiro,
  type ResultadoServicoGestao,
} from './servico.ts'
export {
  esquemaAtualizarMeta,
  esquemaConsultaIndicadoresQuery,
  esquemaCriarMeta,
  esquemaParametroIdMeta,
  type DadosAtualizarMeta,
  type DadosConsultaIndicadoresQuery,
  type DadosCriarMeta,
} from './validacao.ts'
