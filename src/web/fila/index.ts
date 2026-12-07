export {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
  lerContextoLocal,
  lerUltimoEnvioLocal,
  limparContextoLocal,
  limparEspacoAtivoLocal,
  NOME_BANCO_LOCAL,
  pedirArmazenamentoPersistente,
  salvarEspacoAtivoLocal,
  salvarSessaoLocal,
  type ArmazenamentoFila,
  type ContextoLocalSalvo,
  type EspacoAtivoLocal,
  type ItemFilaLocal,
} from './banco'
export { ProvedorFila, useFila, type ValorContextoFila } from './contexto-fila'
export { formatarTextoPrincipalFila, IndicadorFilaRodape } from './indicador'
export {
  adicionarNaFila,
  calcularAtrasoBackoffMs,
  contarItensNaoEnviadosUsuario,
  descartarItensRecusadosEspaco,
  enviarFilaEspaco,
  LIMITE_ITEM_PARADO_MS,
  LIMITE_LOTE_ENVIO,
  resumirFilaLocal,
  type ResultadoEnvioFila,
  type ResumoFila,
} from './motor'
