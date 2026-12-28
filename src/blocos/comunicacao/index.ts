export {
  CANAIS_MENSAGEM,
  CATEGORIAS_META_MODELO,
  criarTabelaMensagens,
  janelasWhatsapp,
  mensagens,
  modelosMensagem,
  SITUACOES_MENSAGEM,
  type CanalMensagem,
  type CategoriaMetaModelo,
  type MensagemRegistro,
  type ModeloMensagemRegistro,
  type NovaMensagemRegistro,
  type NovoModeloMensagemRegistro,
  type SituacaoMensagem,
} from './esquema.ts'
export {
  criarRotasComunicacao,
  type ExecutorTransacaoComunicacaoComEnv,
} from './rotas.ts'
export { criarRotasDemoMensagens } from './rotas-mensagens.ts'
export { criarRotasDemoEnvioApi } from './rotas-envio-api.ts'
export {
  abrirJanelaWhatsapp,
  criarExecutoresEnvioApi,
  enviarPelaApiNoBanco,
  MENSAGEM_FORA_DA_JANELA,
  registrarSituacaoEnvioApi,
  TIPO_TAREFA_ENVIAR_API,
  type EntradaEnviarPelaApi,
  type ResultadoEnviarPelaApi,
} from './envio-api.ts'
export { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
export {
  atualizarTextoMensagem,
  contarMensagensPorOrigemModeloNoBanco,
  contarMensagensPorPrefixoNaDataNoBanco,
  descartarMensagensPreparadasPorOrigemNoBanco,
  desfazerEnvioMensagem,
  listarMensagens,
  marcarMensagemEnviada,
  prepararMensagem,
  prepararMensagemNoBanco,
  prepararMensagensTesteDemo,
  TIPO_EVENTO_MENSAGEM_DESCARTADA,
  TIPO_EVENTO_MENSAGEM_DESFEITA,
  TIPO_EVENTO_MENSAGEM_ENVIADA,
  TIPO_EVENTO_MENSAGEM_PREPARADA,
  type OpcoesServicoMensagens,
  type ResultadoPrepararDemoMensagens,
  type ResultadoPrepararMensagem,
  type ResultadoServicoMensagens,
} from './mensagens.ts'
export {
  listarModelosMensagem,
  obterModeloPersonalizadoNoBanco,
  obterTextoModeloNoBanco,
  restaurarModeloMensagem,
  salvarModeloMensagem,
  TIPO_EVENTO_MODELO_ATUALIZADO,
  TIPO_EVENTO_MODELO_RESTAURADO,
  type ExecutorTransacaoComunicacao,
  type ModeloPersonalizadoBanco,
  type ResultadoServicoComunicacao,
} from './servico.ts'
export {
  esquemaAtualizarTextoMensagem,
  esquemaChaveModelo,
  esquemaIdMensagem,
  esquemaListarMensagens,
  esquemaMarcarMensagemEnviada,
  esquemaPrepararDemoMensagens,
  esquemaPrepararMensagem,
  esquemaSalvarModelo,
  type EntradaAtualizarTextoMensagem,
  type EntradaMarcarMensagemEnviada,
  type EntradaPrepararDemoMensagens,
  type EntradaPrepararMensagem,
  type EntradaSalvarModelo,
  type FiltrosListarMensagens,
} from './validacao.ts'
export { listarMensagensDoRegistroNoBanco } from './registro-automacoes.ts'

export { lerConfiguracaoEspacoNoBanco as lerConfiguracaoMensagensNoBanco } from './servico.ts'

export { podeEnviar, type OpcoesPodeEnviar } from './regras-envio.ts'
