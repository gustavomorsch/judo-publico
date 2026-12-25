export { DESCRITOR_EVENTOS_EQUIPE } from './descrever-eventos.ts'
export { lerConfiguracaoEquipePacote, PASSOS_IMPLANTACAO_EQUIPE } from './config.ts'
export {
  alocacoes,
  contratosEquipe,
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  type ContratoEquipe,
  type FormaContratoEquipe,
  type FuncaoContratoEquipe,
  type NovoContratoEquipe,
} from './esquema.ts'
export { TIPOS_EVENTO_EQUIPE, type TipoEventoEquipe } from './eventos.ts'
export { criarRotasEquipe, type ExecutorTransacaoEquipeComEnv } from './rotas.ts'
export {
  cadastrarPessoaEquipe,
  encerrarContratoEquipe,
  listarEquipe,
  type ExecutorTransacaoEquipe,
  type OpcoesServicoEquipe,
  type ResultadoErroEquipe,
  type ResultadoServicoEquipe,
} from './servico.ts'
export {
  esquemaCadastrarEquipe,
  esquemaConfiguracaoEquipePacote,
  esquemaEncerrarContratoEquipe,
  esquemaParametroIdContrato,
  type ConfiguracaoEquipePacote,
  type DadosCadastrarEquipe,
  type DadosEncerrarContratoEquipe,
} from './validacao.ts'

export {
  listarAlocacoes,
  listarAlocacoesPessoaNoPeriodoNoBanco,
  salvarAlocacao,
  type AlocacaoPeriodoGrupoBanco,
} from './alocacoes.ts'
export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
