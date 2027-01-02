// Sanitização por lista permitida fechada (allowlist) para eventos do Sentry (FUN.11).
// Nenhum texto livre de exceção, breadcrumb, query string, cookie, header, corpo, nome ou telefone sai no evento.

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_EVENT_ID = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_GIT_SHA = /^[0-9a-f]{7,40}$/
const PADRAO_CONTA_CF = /^[0-9a-f]{32}$/
const PADRAO_DIA_UTC = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
const PADRAO_SEMVER = /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/
const PADRAO_SQLSTATE_PG = /^(?:08|22|23|25|28|40|42|53|54|57|58|XX)[0-9A-Z]{3}$/
const PADRAO_CLOUDFLARE_HTTP = /^CLOUDFLARE_API_HTTP_([1-5]\d{2})$/
const PADRAO_METODO_HTTP = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/
const PADRAO_CAMINHO_SRC = /^src\/[a-z0-9/_-]+\.(?:ts|tsx|js|mjs)$/
const PADRAO_CAMINHO_ASSET = /^assets\/[a-z0-9._-]+\.(?:js|mjs)$/

export const CODIGO_ERRO_SANITIZADO = 'ERRO_TECNICO_SANITIZADO'

export const CODIGOS_TECNICOS_PERMITIDOS = new Set([
  CODIGO_ERRO_SANITIZADO,
  'ERRO_PROVA_WEB',
  'ERRO_PROVA_HTTP',
  'ERRO_PROVA_AGENDADOR',
  'ERRO_RENDERIZACAO_WEB',
  'ERRO_NAO_TRATADO_WEB',
  'PROMESSA_REJEITADA_WEB',
  'FALHA_DISPARO',
  'ERRO_MONITORAMENTO_OPERACAO',
  'CLOUDFLARE_CONFIG_AUSENTE',
  'CLOUDFLARE_TIMEOUT',
  'CLOUDFLARE_REDE_ERRO',
  'CLOUDFLARE_JSON_INVALIDO',
  'CLOUDFLARE_GRAPHQL_ERRO',
  'CLOUDFLARE_CONTA_NAO_ENCONTRADA',
  'CLOUDFLARE_RESPOSTA_INVALIDA',
  'CLOUDFLARE_RESPOSTA_TRUNCADA',
  'EMAIL_REMETENTE_AUSENTE',
  'EMAIL_REMETENTE_INVALIDO',
  'EMAIL_ALERTAS_AUSENTE',
  'EMAIL_ALERTAS_INVALIDO',
  'RESEND_CHAVE_AUSENTE',
  'RESEND_ERRO',
  'AUTH_SEGREDO_AUSENTE',
  'AUTH_SEGREDO_CURTO',
  'AUTH_ERRO',
  'SEGUNDO_FATOR_NECESSARIO',
  'BANCO_INDISPONIVEL',
  'BANCO_SEM_CONFIG',
  'CONEXAO_BANCO_ERRO',
  'CONTEXTO_INVALIDO',
  'DADOS_TAREFA_INVALIDOS',
  'EXECUTOR_NAO_ENCONTRADO',
  'EXECUCAO_INTERROMPIDA',
  'ENVIO_INTERROMPIDO',
  'FUSO_INVALIDO',
  'AVISO_ID_INVALIDO',
  'AVISO_NAO_ENCONTRADO',
  'AVISO_CORPO_INVALIDO',
  'AVISO_VALOR_INVALIDO',
  'CONEXOES_CHAVE_AUSENTE',
  'CONEXOES_CHAVE_INVALIDA',
  'CONEXOES_CIFRA_INVALIDA',
  'CONEXOES_DECIFRAGEM_FALHOU',
  'INTERNAL',
  'SERVICO_INDISPONIVEL',
  'SERVICE_UNAVAILABLE',
  'ERRO_DESCONHECIDO',
  'RECEITA_DESCONHECIDA',
  'RESULTADO_INVALIDO',
  'PARAMETROS_RECEITA_INVALIDOS',
])

export const MENSAGENS_TECNICAS_PERMITIDAS = new Set([
  'Erro controlado de prova nas telas.',
  'Erro controlado de prova na API.',
  'Erro controlado de prova no agendador.',
])

export const TIPOS_EXCECAO_PERMITIDOS = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'DOMException',
  'AbortError',
  'TimeoutError',
  'DatabaseError',
  'ErroTarefaCodigo',
  'ErroEnvioEmail',
  'ErroAutenticacaoConfig',
  'ErroContextoTransacao',
  'ErroConsumoOperacao',
  'ErroCriptografiaConexao',
])

const TIPOS_MECANISMO_PERMITIDOS = new Set([
  'generic',
  'onerror',
  'onunhandledrejection',
  'instrument',
  'auto.function.cloudflare',
  'react.error_boundary',
  'middleware',
])

const AMBIENTES_PERMITIDOS = new Set(['desenvolvimento', 'teste', 'producao'])
const PLATAFORMAS_PERMITIDAS = new Set(['javascript', 'node'])
const ORIGENS_PERMITIDAS = new Set(['web', 'http', 'agendador', 'monitoramento', 'webhook'])
const GATILHOS_PERMITIDOS = new Set(['hora', 'diaria'])
const TIPOS_TAREFA_PERMITIDOS = new Set([
  'nucleo.batimento',
  'webhook.teste',
  'webhook.pagamento-falso',
  'webhook.whatsapp',
  'whatsapp.mensagem_teste',
  'agenda.gerar_compromissos',
  'dinheiro.sincronizar_assinaturas_vinculos',
  'dinheiro.gerar_cobrancas',
  'dinheiro.inicializar_categorias',
  'dinheiro.gerar_contas_pagar',
  'dinheiro.preparar_lembretes_pagamento',
  'retencao.calcular_riscos',
  'retencao.preparar_pesquisas_saida',
  'automacoes.despachar_receitas',
  'automacoes.executar_receita',
  'automacoes.expirar_aprovacao',
  'gestao.resumo_semana',
  'gestao.enviar_resumo_semana',
])
const MEDIDAS_PERMITIDAS = new Set([
  'cloudflare_workers_requisicoes_dia',
  'falhas_rotinas_dia',
])
const SDKS_PERMITIDOS = new Set([
  'sentry.javascript.react',
  'sentry.javascript.browser',
  'sentry.javascript.cloudflare',
])

const SEGMENTOS_ROTA_PERMITIDOS = new Set([
  'calendario', 'localizacao', 'excecoes', 'feriados-ignorados',
  'importar',
  'importacoes',
  'gravar',
  'referencias',
  'previa',
  'api', 'dados-titular', 'pedidos', 'exportar', 'apagar',
  'saude',
  'banco',
  'auth',
  'pedir-codigo',
  'verificar-codigo',
  'sessao',
  'sair',
  'espacos',
  'rahz',
  'automacoes',
  'aprovacoes',
  'aprovar',
  'resultado',
  'registro',
  'reprocessar',
  'rotinas',
  'receitas',
  'tarefas',
  'tentar-novamente',
  'resumo-diario',
  'novo',
  'acesso',
  'ativo',
  'pessoas',
  'campos-extras',
  'lista',
  'segmentos',
  'clientes',
  'cadastro-rapido',
  'responsavel-por-telefone',
  'ativos',
  'relacoes',
  'familia',
  'vinculos',
  'onde-comecou',
  'reabrir',
  'encerrar',
  'trocar-grupo',
  'abrir',
  'trocar',
  'linha-do-tempo',
  'membros',
  'locais',
  'grupos',
  'niveis', 'graduacoes', 'progressoes', 'desfazer',
  'elegibilidade', 'criterios', 'criterio', 'montar-exame',
  'documentos',
  'comunicacao',
  'modelos',
  'regras-envio',
  'preferencias',
  'mensagens',
  'enviar',
  'preparar',
  'ficha',
  'observacao',
  'observacoes',
  'termos',
  'versoes',
  'situacao',
  'pendentes',
  'resolver',
  'links-aceite',
  'equipe', 'alocacoes',
  'dinheiro', 'ofertas', 'precos', 'descontos', 'assinaturas', 'sincronizar', 'a-cobrar', 'vinculo',
  'cobrancas', 'recebimentos', 'conferir-pendencia', 'em-aberto', 'gerar', 'lembretes', 'atrasos', 'acordos', 'avulsas',
  'regras-periodo', 'pausas', 'ferias-e-pausas', 'categorias', 'lancamentos', 'contas', 'contas-pagar', 'pagamentos', 'recorrencia',
  'ordem',
  'agenda',
  'semana',
  'compromissos',
  'cancelar',
  'remarcar',
  'organizacoes',
  'contatos',
  'fila',
  'demo-marcacao',
  'admin',
  'agendador',
  'disparar',
  'operacao',
  'erro-teste',
  'erro-agendador-teste',
  'webhooks',
  'pagamento-falso',
  'integracoes',
  'conexoes',
  'whatsapp',
  'mensagem-teste',
  'pagar',
  'teste',
  'hoje',
  'indicadores',
  'painel',
  'cartoes',
  'toques',
  'financeiro',
  'metas',
  'resumo',
  'ultima',
  'entrar',
  'demo',
  'l',
  'publico',
  'responsavel',
  'aceite',
  'link',
  'links',
  'revogar',
  'nucleo',
  'blocos',
  'dicionario',
  'implantacao',
  'instalar',
  'concluir',
  'app-instalado',
  'suporte',
  'acessos-suporte',
  'acessos-rahz',
  'configuracoes',
  'nomes',
  'presenca',
  'presencas',
  'visitantes',
  'preparo-dia',
  'sem-registro',
  'chamada',
  'frequencia',
  'segundo-fator',
  'seguranca',
  'estado',
  'iniciar',
  'confirmar',
  'verificar',
  'codigos-recuperacao',
  'desativar',
  'two-factor',
  'enable',
  'disable',
  'verify-totp',
  'verify-backup-code',
  'generate-backup-codes',
  'get-totp-uri',
  'receita',
  'evento',
  'execucoes',
  'retencao',
  'pesquisa-saida',
  'respostas-saida',
  'e',
  'avaliar',
  'avaliacao',
  'avaliacoes',
  'contexto',
  'geral',
  'clique-google',
  'reputacao',
  'configuracao',
  'campanha',
  'eventos',
  'evento-resultado',
  'inscricoes',
  'opcoes',
  'convidar',
  'isentar',
  'atendimento',
  'interessados',
  'datas',
  'respondido',
  'pergunta-feita',
  'perder',
  'nao-interessado',
  'voltar',
  'usar-cadastro',
])

export interface FrameSentryGenerico {
  filename?: string
  function?: string
  lineno?: number
  colno?: number
  in_app?: boolean
  [chave: string]: unknown
}

export interface ExcecaoSentryGenerica {
  type?: string
  value?: string
  mechanism?: { type?: string; handled?: boolean; [chave: string]: unknown }
  stacktrace?: { frames?: FrameSentryGenerico[] }
  [chave: string]: unknown
}

export interface EventoSentryGenerico {
  event_id?: string
  timestamp?: number
  platform?: string
  level?: string
  release?: string
  environment?: string
  message?: string
  tags?: Record<string, unknown>
  user?: Record<string, unknown>
  request?: Record<string, unknown>
  exception?: { values?: ExcecaoSentryGenerica[] }
  breadcrumbs?: unknown
  extra?: unknown
  contexts?: unknown
  sdk?: unknown
  [chave: string]: unknown
}

export function ehCodigoTecnicoPermitido(valor: string): boolean {
  if (CODIGOS_TECNICOS_PERMITIDOS.has(valor)) return true
  if (PADRAO_SQLSTATE_PG.test(valor)) return true
  if (PADRAO_CLOUDFLARE_HTTP.test(valor)) return true
  return false
}

export function sanitizarTipoExcecao(tipoBruto: unknown): string {
  if (typeof tipoBruto !== 'string') return 'Error'
  const limpo = tipoBruto.trim()
  return TIPOS_EXCECAO_PERMITIDOS.has(limpo) ? limpo : 'Error'
}

export function normalizarCaminhoRota(urlOuCaminho: string | undefined): string {
  if (!urlOuCaminho || typeof urlOuCaminho !== 'string') return '/'
  const bruto = urlOuCaminho.trim()
  if (!bruto) return '/'

  let pathname = bruto
  try {
    if (/^https?:\/\//i.test(bruto)) {
      pathname = new URL(bruto).pathname
    } else {
      pathname = new URL(bruto, 'https://app.invalido').pathname
    }
  } catch {
    pathname = bruto.split(/[?#]/, 1)[0] ?? '/'
  }

  const segmentos = pathname.split('/').filter(Boolean)
  if (segmentos.length === 0) return '/'

  const normalizados = segmentos.map((seg) => {
    const minusculo = seg.toLowerCase()
    return SEGMENTOS_ROTA_PERMITIDOS.has(minusculo) ? minusculo : ':param'
  })
  return `/${normalizados.join('/')}`
}

export function sanitizarValorExcecao(valorBruto: unknown): string {
  if (typeof valorBruto !== 'string') return CODIGO_ERRO_SANITIZADO
  const limpo = valorBruto.trim()
  if (!limpo) return CODIGO_ERRO_SANITIZADO
  if (MENSAGENS_TECNICAS_PERMITIDAS.has(limpo)) return limpo
  if (ehCodigoTecnicoPermitido(limpo)) return limpo
  return CODIGO_ERRO_SANITIZADO
}

function normalizarNomeArquivoFrame(arquivo: unknown): string {
  if (typeof arquivo !== 'string') return 'arquivo-app'
  const semQuery = arquivo.trim().split(/[?#]/, 1)[0] ?? ''
  if (!semQuery) return 'arquivo-app'

  let caminho = semQuery
  try {
    if (/^https?:\/\//i.test(semQuery)) {
      caminho = new URL(semQuery).pathname
    }
  } catch {
    caminho = semQuery
  }

  // Permite apenas caminhos relativos conhecidos do código/bundle do próprio app.
  const idxSrc = caminho.lastIndexOf('/src/')
  if (idxSrc >= 0) {
    const relativo = caminho.slice(idxSrc + 1)
    if (PADRAO_CAMINHO_SRC.test(relativo)) return relativo
  }
  if (PADRAO_CAMINHO_SRC.test(caminho)) return caminho

  const idxAssets = caminho.lastIndexOf('/assets/')
  if (idxAssets >= 0) {
    const relativo = caminho.slice(idxAssets + 1)
    if (PADRAO_CAMINHO_ASSET.test(relativo)) return relativo
  }
  if (PADRAO_CAMINHO_ASSET.test(caminho)) return caminho

  if (caminho === 'dist/worker/app.js' || caminho.endsWith('/dist/worker/app.js')) {
    return 'dist/worker/app.js'
  }

  return 'arquivo-app'
}

function sanitizarFrame(frame: FrameSentryGenerico): FrameSentryGenerico {
  // Não preserva function, vars, pre_context, context_line nem post_context para evitar vazamento de nomes/telefones.
  const limpo: FrameSentryGenerico = {
    filename: normalizarNomeArquivoFrame(frame.filename),
  }
  if (typeof frame.lineno === 'number' && Number.isFinite(frame.lineno) && frame.lineno >= 0) {
    limpo.lineno = Math.trunc(frame.lineno)
  }
  if (typeof frame.colno === 'number' && Number.isFinite(frame.colno) && frame.colno >= 0) {
    limpo.colno = Math.trunc(frame.colno)
  }
  if (typeof frame.in_app === 'boolean') {
    limpo.in_app = frame.in_app
  }
  return limpo
}

function sanitizarExcecoes(
  excecoes: ReadonlyArray<ExcecaoSentryGenerica> | undefined,
): ExcecaoSentryGenerica[] | undefined {
  if (!Array.isArray(excecoes) || excecoes.length === 0) return undefined

  return excecoes.map((exc) => {
    const saida: ExcecaoSentryGenerica = {
      type: sanitizarTipoExcecao(exc.type),
      value: sanitizarValorExcecao(exc.value),
    }

    if (exc.mechanism && typeof exc.mechanism === 'object') {
      const mecanismo: { type?: string; handled?: boolean } = {}
      if (typeof exc.mechanism.type === 'string') {
        const tipoMec = exc.mechanism.type.trim()
        mecanismo.type = TIPOS_MECANISMO_PERMITIDOS.has(tipoMec) ? tipoMec : 'generic'
      }
      if (typeof exc.mechanism.handled === 'boolean') {
        mecanismo.handled = exc.mechanism.handled
      }
      if (Object.keys(mecanismo).length > 0) {
        saida.mechanism = mecanismo
      }
    }

    if (exc.stacktrace && Array.isArray(exc.stacktrace.frames) && exc.stacktrace.frames.length > 0) {
      saida.stacktrace = {
        frames: exc.stacktrace.frames.slice(-30).map(sanitizarFrame),
      }
    }

    return saida
  })
}

function extrairStatusHttp(evento: EventoSentryGenerico): number | undefined {
  const tagStatus = evento.tags?.http_status ?? evento.tags?.status_code
  if (typeof tagStatus === 'number' && Number.isFinite(tagStatus)) return tagStatus
  if (typeof tagStatus === 'string' && /^\d{3}$/.test(tagStatus)) return Number(tagStatus)

  const contextos = evento.contexts
  if (contextos && typeof contextos === 'object' && 'response' in contextos) {
    const resposta = (contextos as { response?: { status_code?: unknown } }).response
    if (typeof resposta?.status_code === 'number') return resposta.status_code
  }
  return undefined
}

function sanitizarValorTagPorChave(chave: string, texto: string): string | undefined {
  switch (chave) {
    case 'rota':
      return normalizarCaminhoRota(texto)
    case 'origem':
      return ORIGENS_PERMITIDAS.has(texto) ? texto : undefined
    case 'ambiente':
      return AMBIENTES_PERMITIDOS.has(texto) ? texto : undefined
    case 'gatilho':
      return GATILHOS_PERMITIDOS.has(texto) ? texto : undefined
    case 'espaco_id':
    case 'usuario_id':
    case 'tarefa_id':
      return PADRAO_UUID.test(texto) ? texto.toLowerCase() : undefined
    case 'codigo':
      return ehCodigoTecnicoPermitido(texto) ? texto : undefined
    case 'tipo_tarefa':
      return TIPOS_TAREFA_PERMITIDOS.has(texto) ? texto : undefined
    case 'medida':
      return MEDIDAS_PERMITIDAS.has(texto) ? texto : undefined
    case 'conta_id':
      return PADRAO_CONTA_CF.test(texto) ? texto.toLowerCase() : undefined
    case 'dia_utc':
      return PADRAO_DIA_UTC.test(texto) ? texto : undefined
    default:
      return undefined
  }
}

function sanitizarTags(tags: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!tags || typeof tags !== 'object') return undefined
  const limpas: Record<string, string> = {}

  for (const [chave, valorBruto] of Object.entries(tags)) {
    if (typeof valorBruto !== 'string' && typeof valorBruto !== 'number') continue
    const texto = String(valorBruto).trim()
    if (!texto) continue
    const valorSeguro = sanitizarValorTagPorChave(chave, texto)
    if (valorSeguro !== undefined) {
      limpas[chave] = valorSeguro
    }
  }

  return Object.keys(limpas).length > 0 ? limpas : undefined
}

function sanitizarRequest(
  request: Record<string, unknown> | undefined,
): { method?: string; url?: string } | undefined {
  if (!request || typeof request !== 'object') return undefined
  const limpo: { method?: string; url?: string } = {}

  if (typeof request.method === 'string') {
    const metodo = request.method.trim().toUpperCase()
    if (PADRAO_METODO_HTTP.test(metodo)) {
      limpo.method = metodo
    }
  }

  if (typeof request.url === 'string' && request.url.trim()) {
    limpo.url = normalizarCaminhoRota(request.url)
  }

  return Object.keys(limpo).length > 0 ? limpo : undefined
}

function sanitizarUsuario(user: Record<string, unknown> | undefined): { id: string } | undefined {
  if (!user || typeof user !== 'object') return undefined
  if (typeof user.id === 'string' && PADRAO_UUID.test(user.id.trim())) {
    return { id: user.id.trim().toLowerCase() }
  }
  return undefined
}

export function sanitizarEventoSentry<T extends EventoSentryGenerico>(evento: T): T | null {
  const statusHttp = extrairStatusHttp(evento)
  if (statusHttp !== undefined && statusHttp >= 400 && statusHttp < 500) {
    return null
  }

  const limpo: EventoSentryGenerico = {}

  if (typeof evento.event_id === 'string' && PADRAO_EVENT_ID.test(evento.event_id)) {
    limpo.event_id = evento.event_id.toLowerCase()
  }
  if (typeof evento.timestamp === 'number' && Number.isFinite(evento.timestamp)) {
    limpo.timestamp = evento.timestamp
  }
  if (typeof evento.platform === 'string' && PLATAFORMAS_PERMITIDAS.has(evento.platform)) {
    limpo.platform = evento.platform
  }
  if (typeof evento.level === 'string' && /^(?:fatal|error|warning|log|info|debug)$/.test(evento.level)) {
    limpo.level = evento.level
  }
  if (typeof evento.release === 'string' && PADRAO_GIT_SHA.test(evento.release)) {
    limpo.release = evento.release
  }
  if (typeof evento.environment === 'string' && AMBIENTES_PERMITIDOS.has(evento.environment)) {
    limpo.environment = evento.environment
  }
  if (evento.sdk && typeof evento.sdk === 'object') {
    const sdkObj = evento.sdk as { name?: unknown; version?: unknown }
    if (
      typeof sdkObj.name === 'string' &&
      SDKS_PERMITIDOS.has(sdkObj.name) &&
      typeof sdkObj.version === 'string' &&
      PADRAO_SEMVER.test(sdkObj.version)
    ) {
      limpo.sdk = { name: sdkObj.name, version: sdkObj.version }
    }
  }

  const tags = sanitizarTags(evento.tags)
  if (tags) limpo.tags = tags

  const usuario = sanitizarUsuario(evento.user)
  if (usuario) limpo.user = usuario

  const request = sanitizarRequest(evento.request)
  if (request) limpo.request = request

  const excecoes = sanitizarExcecoes(evento.exception?.values)
  if (excecoes) {
    limpo.exception = { values: excecoes }
  }

  if (typeof evento.message === 'string' && evento.message.trim()) {
    limpo.message = sanitizarValorExcecao(evento.message)
  }

  // Breadcrumbs, extra, contexts, cookies, headers, query_string, body e frame.function são descartados.
  return limpo as T
}
