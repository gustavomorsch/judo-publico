export { DESCRITOR_EVENTOS_PRESENCA } from './descrever-eventos.ts'
export { PASSOS_IMPLANTACAO_PRESENCA } from './config.ts'
export { ENCAIXES_PRESENCA } from './encaixes.ts'
export { INDICADORES_PRESENCA } from './indicadores.ts'
export {
  criarTabelaPresencas,
  criarTabelaPresencasLigacoes,
  presencas,
  presencasLigacoes,
  SITUACOES_PRESENCA,
  type NovaPresenca,
  type NovaPresencaLigacao,
  type Presenca,
  type PresencaLigacao,
  type SituacaoPresenca,
} from './esquema.ts'
export {
  criarRotasPresenca,
  type ExecutorTransacaoPresencaComEnv,
} from './rotas.ts'
export {
  esquemaDadosPresenca,
  gravarPresencaFila,
  listarPresencaAtual,
  obterListaPresencaCompromisso,
  type DadosPresenca,
  type ExecutorTransacaoPresenca,
  type ResultadoServicoPresenca,
} from './servico.ts'

export {
  ausenciasSeguidas,
  frequencia,
  frequenciaGrupo,
  listarFrequenciaGrupos,
  obterFrequenciaMediaEspacoNoBanco,
  obterFrequenciaPessoasNoBanco,
  obterResumoFrequenciaPessoa,
  type OpcoesFrequencia,
} from './frequencia.ts'
export {
  DIAS_JANELA_CORRECAO_EQUIPE,
  listarCompromissosSemPresenca,
  obterPercentualComPresencaNoBanco,
  // eslint-disable-next-line termos/sem-vocabulario-de-nicho -- Contrato público fixado pelo card PRE.6 (painel GES.1 e critério da V0).
  percentualComPresenca as percentualComChamada,
  type OpcoesConsultaPresencaPendente,
} from './pendentes.ts'
export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
export {
  ligarPresencasDaOportunidadeNaTransacao,
  ligarPresencaVisitanteNaTransacao,
  obterVisitantePresenca,
  type ResultadoLigacaoVisitante,
} from './visitantes.ts'

export { prepararDia } from '../../servidor/preparo-dia.ts'
