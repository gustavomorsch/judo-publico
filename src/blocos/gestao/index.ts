export {
  metas,
  toquesAcao,
  type Meta,
  type NovaMeta,
  type NovoToqueAcao,
  type ToqueAcao,
} from './esquema.ts'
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
  LIMITE_LISTA_TOQUES_DEMO,
  listarToquesAcaoDemo,
  obterCartoesIndicadores,
  registrarToqueAcao,
  type OpcoesObterCartoesIndicadores,
  type OpcoesRegistrarToqueAcao,
} from './cartoes-indicador.ts'
export {
  criarRotasDemoPainel,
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
  esquemaConsultaCartoesIndicadorQuery,
  esquemaConsultaIndicadoresQuery,
  esquemaCriarMeta,
  esquemaParametroIdMeta,
  esquemaRegistrarToqueAcao,
  type DadosAtualizarMeta,
  type DadosConsultaCartoesIndicadorQuery,
  type DadosConsultaIndicadoresQuery,
  type DadosCriarMeta,
  type DadosRegistrarToqueAcao,
} from './validacao.ts'
