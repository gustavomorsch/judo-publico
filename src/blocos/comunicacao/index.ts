export {
  CANAIS_MENSAGEM,
  CANAIS_PREFERENCIA_ENVIO,
  CATEGORIAS_META_MODELO,
  criarTabelaMensagens,
  criarTabelaPreferenciasEnvio,
  janelasWhatsapp,
  mensagens,
  modelosMensagem,
  preferenciasEnvio,
  SITUACOES_MENSAGEM,
  TIPOS_PREFERENCIA_ENVIO,
  type CanalMensagem,
  type CanalPreferenciaEnvio,
  type CategoriaMetaModelo,
  type MensagemRegistro,
  type ModeloMensagemRegistro,
  type NovaMensagemRegistro,
  type NovaPreferenciaEnvioRegistro,
  type NovoModeloMensagemRegistro,
  type PreferenciaEnvioRegistro,
  type SituacaoMensagem,
  type TipoPreferenciaEnvio,
} from './esquema.ts'
export {
  criarRotasComunicacao,
  type ExecutorTransacaoComunicacaoComEnv,
} from './rotas.ts'
export { contarEnviosDoSistemaNoBanco } from './envios-do-sistema.ts'
export { criarRotasDemoMensagens } from './rotas-mensagens.ts'
export { criarRotasDemoEnvioApi } from './rotas-envio-api.ts'
export {
  abrirJanelaWhatsapp,
  criarExecutoresEnvioApi,
  enviarPelaApiNoBanco,
  MENSAGEM_FORA_DA_JANELA,
  registrarSituacaoEnvioApi,
  TIPO_TAREFA_ENVIAR_API,
  type AbrirEnvioWhatsapp,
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
  listarEnviosCuidadoRecentesNoBanco,
  listarMensagens,
  marcarMensagemEnviada,
  prepararMensagem,
  prepararMensagemNoBanco,
  prepararMensagensTesteDemo,
  TIPO_EVENTO_MENSAGEM_DESCARTADA,
  TIPO_EVENTO_MENSAGEM_DESFEITA,
  TIPO_EVENTO_MENSAGEM_ENVIADA,
  TIPO_EVENTO_MENSAGEM_PREPARADA,
  type EnvioCuidadoRecenteBanco,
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

export { podeEnviar, travarEnvioPessoa, type OpcoesPodeEnviar } from './regras-envio.ts'
export {
  atualizarPreferenciaEnvio,
  atualizarPreferenciaEnvioNoBanco,
  listarPreferenciasEnvio,
  listarPreferenciasEnvioNoBanco,
  registrarSaidaPorWhatsappNoBanco,
  TIPO_EVENTO_PREFERENCIA_ALTERADA,
  type EntradaSaidaWhatsapp,
  type ResultadoAtualizarPreferenciaEnvio,
  type ResultadoSaidaWhatsapp,
  type ResultadoServicoPreferencias,
} from './preferencias.ts'
export { consultarPaginaResponsavelDoLink, atualizarPreferenciaDoLink } from './pagina-responsavel.ts'
export { conferirMudancaEnvioNoBanco, retomarEnvioRecusado } from './envio-api.ts'
