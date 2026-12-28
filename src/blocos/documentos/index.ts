export { consultarAceitesDoLink, registrarAceiteDoLink, type ResultadoAceiteLink } from './aceite-link.ts'
export {
  aceites,
  CANAIS_ACEITE,
  criarTabelaAceites,
  termos,
  termoVersoes,
  TIPOS_TERMO,
  type Aceite,
  type CanalAceite,
  type NovaTermoVersao,
  type NovoTermo,
  type Termo,
  type TermoVersao,
  type TipoTermo,
} from './esquema.ts'
export {
  aoCriarEspacoDocumentos,
  lerConfiguracaoDocumentosPacote,
  montarTermosDoPacote,
  PASSOS_IMPLANTACAO_DOCUMENTOS,
} from './config.ts'
export { ENCAIXES_DOCUMENTOS } from './encaixes.ts'
export { criarRotasDocumentos, type ExecutorTransacaoDocumentosComEnv } from './rotas.ts'
export {
  gerarLinkAceite,
  listarFamiliasPendentes,
  listarTermos,
  publicarVersao,
  situacaoAceites,
  situacaoAceitesComFuso,
  TIPO_EVENTO_VERSAO_PUBLICADA,
  type ExecutorTransacaoDocumentos,
  type ResultadoServicoDocumentos,
} from './servico.ts'
export {
  esquemaConfiguracaoDocumentosPacote,
  esquemaGerarLinkAceite,
  type ConfiguracaoDocumentosPacote,
  type EntradaGerarLinkAceite,
  type EntradaPublicarVersao,
} from './validacao.ts'

export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'

export { criarTermo, listarComAceiteVigenteNoBanco, temAceite } from './servico.ts'
export { ROTINAS_DOCUMENTOS, EXECUTORES_DOCUMENTOS } from './rotinas.ts'

export { temAceiteMensagensNoBanco } from './aceite-mensagens.ts'
