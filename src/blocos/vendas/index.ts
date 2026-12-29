export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
export { ENCAIXES_VENDAS } from './encaixes.ts'
export { oportunidades, type Oportunidade } from './esquema.ts'
export { TIPOS_EVENTO_VENDAS } from './eventos.ts'
export { criarRotasVendas } from './rotas.ts'
export { encerrarExperimentaisNoBanco, EXECUTORES_VENDAS, ROTINAS_VENDAS, TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS } from './rotinas.ts'
export {
  apagarInteressado,
  atualizarInteressado,
  concluirPergunta,
  concluirResposta,
  criarInteressado,
  garantirInteressadoWhatsappNoBanco,
  ligarOportunidadeAoCadastroNaTransacao,
  listarInteressados,
  listarTelefonesNaoInteressadosAtivosNoBanco,
  marcarExperimental,
  marcarInteressadoRespondidoWhatsappNoBanco,
  marcarNaoInteressado,
  obterInteressado,
  perderInteressado,
  usarCadastroExistente,
  voltarInteressado,
  type ExecutorTransacaoVendas,
  type ResultadoServicoVendas,
} from './servico.ts'
export type { EntradaCriarInteressado } from './validacao.ts'
