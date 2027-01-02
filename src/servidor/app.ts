import { obterResponsavelDemoNoBanco } from '../blocos/pessoas/index.ts'
import { atualizarPreferenciaDoLink, consultarPaginaResponsavelDoLink } from '../blocos/comunicacao/index.ts'
import { TIPOS_PREFERENCIA_ENVIO } from '../lib/preferencias-envio.ts'
import { criarRotasDadosTitular } from './rotas-dados-titular.ts'
import { sql } from 'drizzle-orm'
import { zValidator } from '@hono/zod-validator'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { routePath } from 'hono/route'
import { secureHeaders } from 'hono/secure-headers'
import { criarRotasImportacao } from '../importacao/rotas.ts'
import { z } from 'zod'
import {
  abrirAcessoSuporteComoOperador,
  calcularHashTokenLink,
  criarEspacoComoOperador,
  criarRotasNucleo,
  esquemaAbrirAcessoSuporte,
  esquemaCriarEspaco,
  gerarLink,
  lerResumoEspacoAtivoNoBanco,
  listarEspacosOperadorNoBanco,
  listarLinksRecentes,
  listarMeusEspacosNoBanco,
  montarCookieEspacoAtivo,
  montarCookieLimparEspacoAtivo,
  obterContexto,
  papelAtendeMinimo,
  resolverLinkNaTransacaoPublica,
  revogarLink,
  selecionarEspacoAtivo,
  type EspacoDoUsuario,
} from '../blocos/nucleo/index.ts'
import { criarRotasAgenda, criarRotasCalendario, criarRotasCompromissos, criarRotasGrupos, criarRotasSemanaAgenda } from '../blocos/agenda/index.ts'
import { criarRotasAtendimento } from '../blocos/atendimento/index.ts'
import {
  criarRotasAutomacoes,
  criarRotasReceitas,
  criarRotasAprovacoes,
  criarRotasRegistroAutomacoes,
  criarRotasDemoAutomacoes,
  criarRotasRahzRotinas,
  type ExecutorResumoFalhasRotinasComEnv,
} from '../blocos/automacoes/index.ts'
import { receitaTeste } from '../receitas/teste.ts'
import { criarRotasComunicacao, criarRotasDemoEnvioApi, criarRotasDemoMensagens } from '../blocos/comunicacao/index.ts'
import { criarRotasEquipe } from '../blocos/equipe/index.ts'
import { criarRotasDemoPainel, criarRotasGestao, criarRotasMetas, criarRotasPainel, criarRotasResumo } from '../blocos/gestao/index.ts'
import {
  abrirEnvioWhatsappNoBanco,
  criarRotasConexoesRahz,
  criarRotasRahzTesteIntegracoes,
  type BuscarGraph,
} from '../blocos/integracoes/index.ts'
import {
  criarRotasAssinaturas,
  criarRotasCobrancas,
  criarRotasDemoAssinaturas,
  criarRotasDemoCobrancas,
  criarRotasDescontos,
  criarRotasContasPagar,
  criarRotasDemoContasPagar,
  criarRotasCategorias,
  criarRotasLancamentos,
  criarRotasDinheiro,
  criarRotasPausas,
  criarRotasRegrasPeriodo,
} from '../blocos/dinheiro/index.ts'
import { consultarAceitesDoLink, criarRotasDocumentos, registrarAceiteDoLink } from '../blocos/documentos/index.ts'
import {
  consultarPesquisaSaidaDoLink,
  criarRotasDemoRetencao,
  criarRotasRetencao,
  registrarRespostaPesquisaSaidaDoLink,
} from '../blocos/retencao/index.ts'
import {
  consultarAvaliacaoDoLink,
  consultarAvaliacaoPorApelido,
  criarRotasReputacao,
  registrarAvaliacaoDoLink,
  registrarAvaliacaoPorApelido,
  registrarCliqueGooglePorToken,
} from '../blocos/reputacao/index.ts'
import { criarRotasVendas, ligarOportunidadeAoCadastroNaTransacao } from '../blocos/vendas/index.ts'
import { criarRotasDemoEventos, criarRotasEventos, listarPresencasDoDiaNoBanco, OUVINTE_COBRANCA_EVENTOS } from '../blocos/eventos/index.ts'
import { criarRotasNiveis, FILTROS_LISTA_PESSOAS_NIVEIS } from '../blocos/niveis/index.ts'
import {
  criarRotasPresenca,
  ligarPresencaVisitanteNaTransacao,
} from '../blocos/presenca/index.ts'
import {
  criarRotasDemoFamilia,
  criarRotasDemoVinculos,
  criarRotasOrganizacoes,
  criarRotasPessoas,
  listar as listarPessoas,
} from '../blocos/pessoas/index.ts'
import {
  DESCRITORES_EVENTOS_PRODUCAO,
  ENCAIXES_PRODUCAO,
  executarEncaixesHoje,
  montarFicha,
  type DescritorEventos,
  type Encaixe,
} from '../encaixes/index.ts'
import { obterEncaixesTeste } from '../encaixes/teste.ts'
import { GANCHOS_CRIACAO_ESPACO, type MapaGanchosCriacaoEspaco } from '../ganchos/index.ts'
import { INDICADORES_PRODUCAO, type Indicador } from '../indicadores/index.ts'
import {
  criarEncaixeHojePendentes,
  FONTES_PENDENTES_PRODUCAO,
  ID_ENCAIXE_HOJE_PENDENTES,
  type FontePendentes,
} from '../pendentes/index.ts'
import { criarRotasPendentes } from '../pendentes/rotas.ts'
import { criarRotasImplantacao } from '../implantacao/rotas.ts'
import { ROTINAS_PRODUCAO } from '../rotinas/index.ts'
import type { RotinaAgendada } from '../blocos/nucleo/index.ts'
import { MENSAGEM_LINK_INVALIDO, PRAZO_MAXIMO_LINK_DIAS } from '../lib/links.ts'
import { MENSAGEM_PESQUISA_JA_RESPONDIDA } from '../lib/pesquisa-saida.ts'
import {
  MENSAGEM_AVALIACAO_JA_REGISTRADA,
  MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA,
} from '../lib/reputacao.ts'
import {
  CODIGO_SEGUNDO_FATOR_NECESSARIO,
  esquemaConfirmarSegundoFator,
  esquemaGerenciarSegundoFator,
  esquemaVerificarSegundoFatorLogin,
  MENSAGEM_LIMITE_SEGUNDO_FATOR,
  MENSAGEM_SEGUNDO_FATOR_NECESSARIO,
} from '../lib/segundo-fator.ts'
import {
  esquemaPedirCodigo,
  esquemaVerificarCodigo,
  MENSAGEM_ENVIO_CODIGO,
  MENSAGEM_LIMITE_LOGIN,
} from '../lib/validacao-auth.ts'
import { esquemaSelecionarEspaco } from '../lib/validacao-espaco.ts'
import { obterCamposExtrasPessoaPacote, obterPacote } from '../pacotes/index.ts'
import {
  executarDisparoAgendado,
  processarTarefaAgora,
  type GatilhoAgendador,
  type ResumoRodadaAgendador,
} from './agendador.ts'
import {
  comBancoAuth,
  confirmarSegundoFatorNoBanco,
  desativarSegundoFatorNoBanco,
  ehCookieSeguro,
  encerrarSessaoNoBanco,
  ErroAutenticacaoConfig,
  exigirSegredoAuth,
  iniciarSegundoFatorNoBanco,
  obterEstadoSegundoFatorNoBanco,
  obterSessaoNoBanco,
  prepararCodigoParaMembro,
  regenerarCodigosRecuperacaoNoBanco,
  verificarCodigoNoBanco,
  verificarSegundoFatorLoginNoBanco,
  type ExecutorBancoAuth,
  type SessaoAutenticada,
} from './autenticacao.ts'
import { consultarHoraBanco, extrairCodigoErroBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import { enviarCodigoEmail, ErroEnvioEmail, type FetchEmail } from './email.ts'
import { criarRotasFila, obterAutorizacaoTipoFila } from './fila.ts'
import {
  criarAutorizarRota,
  declararMiddleware,
  ehRotaLiberadaSemSegundoFator,
  ehRotaOperadorRahz,
  ehRotaPublicaApi,
  ehRotaSemEspacoAtivo,
} from './autorizacao.ts'
import { limitarLinkPublico } from './limitar-link.ts'
import { limitarSaude } from './limitar-saude.ts'
import { resolverIpLogin, verificarLimiteEnvioDemo, verificarLimitesPedirCodigo } from './limites-login.ts'
import { capturarErroWorker, type ContextoErroWorker } from './sentry-worker.ts'
import { executarResumoFalhasRotinas } from './resumo-falhas-rotinas.ts'
import {
  comTransacao,
  comTransacaoLeitura,
  comTransacaoPublicaSemLink,
  comTransacaoSistema,
  comTransacaoUsuario,
  type ContextoSessao,
  type TransacaoNodePg,
} from './transacao.ts'
import {
  criarRotasWebhooks,
  type DefinicaoOrigemWebhook,
  type ExecutorTransacaoSistemaSemEspacoWebhook,
  type ExecutorTransacaoSistemaWebhook,
  type ProcessadorTarefaWebhookAgora,
} from './webhooks.ts'

export type ExecutorTransacaoUsuarioApp = <T>(
  env: Bindings | undefined,
  usuarioId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoApp = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoPublicaSemLinkApp = <T>(
  env: Bindings | undefined,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorAgendadorApp = (
  env: Bindings | undefined,
  opcoes: { gatilho: GatilhoAgendador; agora: Date },
) => Promise<ResumoRodadaAgendador>

export interface DependenciasApp {
  consultarHoraBanco?: (env: Bindings | undefined) => Promise<string>
  executarBancoAuth?: ExecutorBancoAuth
  executarTransacaoUsuario?: ExecutorTransacaoUsuarioApp
  executarTransacao?: ExecutorTransacaoApp
  executarTransacaoPublicaSemLink?: ExecutorTransacaoPublicaSemLinkApp
  executarTransacaoSistema?: ExecutorTransacaoSistemaWebhook
  executarTransacaoSistemaSemEspaco?: ExecutorTransacaoSistemaSemEspacoWebhook
  executarAgendador?: ExecutorAgendadorApp
  executarResumoFalhasRotinas?: ExecutorResumoFalhasRotinasComEnv
  rotinas?: ReadonlyArray<RotinaAgendada>
  processarTarefaAgora?: ProcessadorTarefaWebhookAgora
  origensWebhook?: ReadonlyMap<string, DefinicaoOrigemWebhook>
  ganchosCriacaoEspaco?: MapaGanchosCriacaoEspaco
  // Só para testes da ficha (PES.6): por padrão, ENCAIXES_PRODUCAO e DESCRITORES_EVENTOS_PRODUCAO.
  encaixesFicha?: readonly Encaixe[]
  descritoresEventos?: readonly DescritorEventos[]
  // Só para testes do catálogo de indicadores (GES.1): por padrão, INDICADORES_PRODUCAO.
  indicadores?: readonly Indicador[]
  // Só para testes de pendentes (ATD.4): por padrão, FONTES_PENDENTES_PRODUCAO.
  fontesPendentes?: readonly FontePendentes[]
  capturarErro?: (erro: unknown, contexto: ContextoErroWorker) => void
  fetchEmail?: FetchEmail
  // Só para testes (COM.3): por padrão, o fetch do Worker.
  buscarGraph?: BuscarGraph
  agora?: () => Date
  agendarSegundoPlano?: (promessa: Promise<unknown>) => void
}

const esquemaDisparoManualAgendador = z.object({
  gatilho: z.enum(['hora', 'diaria']).default('hora'),
})

const esquemaGerarLinkDemo = z.object({
  pessoaId: z.string().trim().uuid('Identificador de pessoa inválido.').optional(),
  // DOC.2: na demonstração, o link de aceite de termos de um responsável (o envio real vem no DOC.3).
  finalidade: z.enum(['teste', 'aceite', 'pagina_responsavel']).optional(),
  prazoDias: z.number().int().min(1).max(PRAZO_MAXIMO_LINK_DIAS).optional(),
})

// Rotas de diagnóstico e de disparo manual: só em desenvolvimento e teste, nunca sem AMBIENTE.
function ehAmbienteDesenvolvimentoOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export type VariaveisApp = {
  sessao: SessaoAutenticada
  contexto: ContextoSessao
  espacoAtivo: EspacoDoUsuario
}


function temCookieSessao(headers: Headers): boolean {
  const cookie = headers.get('cookie')
  if (!cookie) return false
  return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(cookie)
}

function formatarDetalhesValidacao(erro: {
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>
}): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of erro.issues) {
    const campo = problema.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(problema.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function aplicarCookiesResposta(
  c: Context<{ Bindings: Bindings; Variables: VariaveisApp }>,
  headers: Headers,
): void {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const cookies = typeof getSetCookie === 'function'
    ? getSetCookie.call(headers)
    : headers.get('set-cookie')
      ? [headers.get('set-cookie') as string]
      : []

  for (const cookie of cookies) {
    c.header('Set-Cookie', cookie, { append: true })
  }
}

function registrarWaitUntil(
  c: Context<{ Bindings: Bindings; Variables: VariaveisApp }>,
  promessa: Promise<unknown>,
  agendarPersonalizado?: (promessa: Promise<unknown>) => void,
): void {
  if (agendarPersonalizado) {
    agendarPersonalizado(promessa)
    return
  }
  try {
    c.executionCtx.waitUntil(promessa)
  } catch {
    void promessa
  }
}

function extrairCodigoErroSeguro(erro: unknown): string {
  if (erro instanceof ErroEnvioEmail || erro instanceof ErroAutenticacaoConfig) {
    return erro.code
  }
  return extrairCodigoErroBanco(erro)
}

export function criarApp(dependencias: DependenciasApp = {}) {
  const consultarHora = dependencias.consultarHoraBanco ?? consultarHoraBanco
  const executarBancoAuth = dependencias.executarBancoAuth ?? comBancoAuth
  const executarTransacaoUsuario = dependencias.executarTransacaoUsuario ?? comTransacaoUsuario
  const executarTransacao = dependencias.executarTransacao ?? comTransacao
  const executarTransacaoLeitura = dependencias.executarTransacao
    ? <T>(env: Bindings | undefined, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao!(env, contexto, async (tx) => {
          await tx.execute(sql`set local transaction_read_only = on`)
          return fn(tx)
        })
    : comTransacaoLeitura
  const executarTransacaoPublicaSemLink =
    dependencias.executarTransacaoPublicaSemLink ?? comTransacaoPublicaSemLink
  const executarTransacaoSistema = dependencias.executarTransacaoSistema ?? comTransacaoSistema
  const executarAgendador = dependencias.executarAgendador ?? executarDisparoAgendado
  const executarResumoFalhas =
    dependencias.executarResumoFalhasRotinas ??
    ((env, opcoes) =>
      executarResumoFalhasRotinas(env, {
        ...opcoes,
        fetchEmail: dependencias.fetchEmail,
      }))
  const rotinasAtivas = dependencias.rotinas ?? ROTINAS_PRODUCAO
  const capturarErro = dependencias.capturarErro ?? ((erro, contexto) => {
    capturarErroWorker(erro, contexto)
  })
  const agora = dependencias.agora ?? (() => new Date())
  const app = new Hono<{ Bindings: Bindings; Variables: VariaveisApp }>()

  app.use('*', declararMiddleware(secureHeaders()))
  // O curinga do Hono inclui a raiz /api/saude e subcaminhos como /api/saude/banco.
  app.use('/api/saude/*', declararMiddleware(limitarSaude))

  app.use('/api/teste/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (c.env?.AMBIENTE !== 'teste') {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/hoje', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/familia/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/vinculos/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/assinaturas/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/cobrancas/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/mensagens/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/automacoes/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/retencao/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/eventos', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/demo/painel/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  app.use('/api/rahz/teste/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  // Não revela sequer a existência de tipos técnicos fora dos ambientes aprovados.
  app.use('/api/fila/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    const tipo = c.req.path.split('/').at(-1) ?? ''
    const definicao = obterAutorizacaoTipoFila(tipo)
    if (definicao?.ambientes && !definicao.ambientes.includes(c.env?.AMBIENTE ?? '')) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }))

  // Middleware de sessão para toda a API fora da lista curta e explícita de rotas públicas.
  app.use('/api/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    if (ehRotaPublicaApi(c.req.method, c.req.path)) {
      return next()
    }

    c.header('Cache-Control', 'no-store')
    if (!temCookieSessao(c.req.raw.headers)) {
      return c.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' } },
        401,
      )
    }

    try {
      const env = c.env
      const segredo = exigirSegredoAuth(env)
      const baseURL = new URL(c.req.url).origin
      const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
      const sessao = await executarBancoAuth(env, (tx) =>
        obterSessaoNoBanco(tx, {
          segredo,
          baseURL,
          cookieSeguro,
          headers: c.req.raw.headers,
        }),
      )

      if (!sessao) {
        return c.json(
          { error: { code: 'UNAUTHENTICATED', message: 'Sessão inválida ou expirada.' } },
          401,
        )
      }

      c.set('sessao', sessao)
      return next()
    } catch (erro) {
      console.error(JSON.stringify({ rota: c.req.path, codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Serviço indisponível no momento.' } },
        503,
      )
    }
  }))

  // Exigência de segundo fator para operadores globais da Rahz em toda a sessão (NUC.15).
  app.use('/api/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    const caminhoRota = routePath(c, -1)
    if (
      ehRotaPublicaApi(c.req.method, c.req.path) ||
      ehRotaLiberadaSemSegundoFator(c.req.method, caminhoRota)
    ) {
      return next()
    }
    const sessao = c.get('sessao')
    if (sessao.ehOperadorRahz && !(sessao.segundoFatorAtivo && sessao.segundoFatorVerificado)) {
      c.header('Cache-Control', 'no-store')
      return c.json(
        {
          error: {
            code: CODIGO_SEGUNDO_FATOR_NECESSARIO,
            message: MENSAGEM_SEGUNDO_FATOR_NECESSARIO,
          },
        },
        403,
      )
    }
    return next()
  }))

  // Middleware de espaço ativo obrigatório por padrão em toda rota autenticada fora da lista explícita.
  app.use('/api/*', declararMiddleware<{ Bindings: Bindings; Variables: VariaveisApp }>(async (c, next) => {
    const caminhoRota = routePath(c, -1)
    if (
      ehRotaPublicaApi(c.req.method, c.req.path) ||
      ehRotaSemEspacoAtivo(c.req.method, c.req.path) ||
      ehRotaOperadorRahz(c.req.method, caminhoRota)
    ) {
      return next()
    }

    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    const env = c.env
    const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)

    try {
      const resultado = await obterContexto({
        usuarioId: sessao.usuario.id,
        headers: c.req.raw.headers,
        executarComoUsuario: (usuarioId, fn) => executarTransacaoUsuario(env, usuarioId, fn),
      })

      if (!resultado.ok) {
        if (resultado.limparCookie) {
          c.header('Set-Cookie', montarCookieLimparEspacoAtivo(cookieSeguro), { append: true })
        }
        if (resultado.tipo === 'ESPACO_NAO_SELECIONADO') {
          return c.json(
            { error: { code: 'ESPACO_NAO_SELECIONADO', message: 'Selecione um espaço para continuar.' } },
            409,
          )
        }
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' } },
          403,
        )
      }

      if (
        resultado.contexto.papel === 'rahz' &&
        !(sessao.segundoFatorAtivo && sessao.segundoFatorVerificado)
      ) {
        return c.json(
          {
            error: {
              code: CODIGO_SEGUNDO_FATOR_NECESSARIO,
              message: MENSAGEM_SEGUNDO_FATOR_NECESSARIO,
            },
          },
          403,
        )
      }

      if (resultado.definirCookie) {
        c.header('Set-Cookie', montarCookieEspacoAtivo(resultado.espaco.id, cookieSeguro), { append: true })
      }
      c.set('contexto', resultado.contexto)
      c.set('espacoAtivo', resultado.espaco)
      return next()
    } catch (erro) {
      console.error(JSON.stringify({ rota: c.req.path, codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Serviço indisponível no momento.' } },
        503,
      )
    }
  }))

  app.use('*', declararMiddleware(criarAutorizarRota(executarTransacaoUsuario)))

  // Rotas globais de operador da Rahz (NUC.5): conferidas por privado.e_operador_rahz(), sem exigir espaço ativo.
  app.get('/api/rahz/acesso', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ operador: true }, 200)
  })

  app.get('/api/rahz/espacos', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    try {
      const lista = await executarTransacaoUsuario(
        c.env,
        sessao.usuario.id,
        listarEspacosOperadorNoBanco,
      )
      return c.json({ espacos: lista }, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroSeguro(erro)
      if (codigo === '42501') {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Acesso restrito a operadores da Rahz.' } },
          403,
        )
      }
      console.error(JSON.stringify({ rota: '/api/rahz/espacos', codigo, usuarioId: sessao.usuario.id }))
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar os espaços no momento.' } },
        500,
      )
    }
  })

  app.post(
    '/api/rahz/espacos',
    zValidator('json', esquemaCriarEspaco, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os dados informados.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const sessao = c.get('sessao')
      const dados = c.req.valid('json')
      try {
        const resultado = await criarEspacoComoOperador(
          (usuarioId, fn) => executarTransacaoUsuario(c.env, usuarioId, fn),
          sessao.usuario.id,
          dados,
          { ganchos: dependencias.ganchosCriacaoEspaco ?? GANCHOS_CRIACAO_ESPACO },
        )
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        const codigo = extrairCodigoErroSeguro(erro)
        console.error(JSON.stringify({ rota: '/api/rahz/espacos', codigo, usuarioId: sessao.usuario.id }))
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível criar o espaço no momento.' } },
          500,
        )
      }
    },
  )

  app.post('/api/rahz/espacos/:id/suporte', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    const espacoId = c.req.param('id')
    const cookieSeguro = ehCookieSeguro(c.req.url, c.env?.AMBIENTE)
    const corpoBruto = await c.req.json().catch(() => ({}))
    const validado = esquemaAbrirAcessoSuporte.safeParse(corpoBruto)
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: validado.error.issues[0]?.message || 'Informe o motivo do acesso',
            details: formatarDetalhesValidacao(validado.error),
          },
        },
        400,
      )
    }
    try {
      const resultado = await abrirAcessoSuporteComoOperador(
        (usuarioId, fn) => executarTransacaoUsuario(c.env, usuarioId, fn),
        sessao.usuario.id,
        espacoId,
        validado.data,
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      c.header(
        'Set-Cookie',
        montarCookieEspacoAtivo(resultado.dados.acesso.espacoId, cookieSeguro),
        { append: true },
      )
      return c.json(resultado.dados, 201)
    } catch (erro) {
      const codigo = extrairCodigoErroSeguro(erro)
      // Nunca registra o motivo digitado, e-mail nem conexão.
      console.error(
        JSON.stringify({ rota: '/api/rahz/espacos/:id/suporte', codigo, usuarioId: sessao.usuario.id }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível abrir o acesso de suporte no momento.' } },
        500,
      )
    }
  })

  // Rotas técnicas de prova, sempre indisponíveis fora do ambiente de teste.
  app.get('/api/teste/papeis', (c) => c.json({ disponivel: true }))
  app.get('/api/teste/papeis/dono', (c) => c.json({ mensagem: 'Conteúdo de teste restrito ao dono' }))

  // Papel mínimo: público. Só informa disponibilidade e a versão, sem dados de espaço nem banco.
  app.get('/api/saude', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true, versao: __COMMIT__ })
  })

  // Papel mínimo: público (protegido por limitarSaude). Confere conectividade com o Postgres.
  // Só existe em desenvolvimento e teste: em produção acordaria a Neon a cada chamada (FUN.7).
  app.get('/api/saude/banco', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    try {
      const hora = await consultarHora(c.env)
      return c.json({ banco: 'ok', hora }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/saude/banco', codigo: extrairCodigoErroBanco(erro) }))
      return c.json(
        { error: { code: 'BANCO_INDISPONIVEL', message: 'Banco indisponível no momento.' } },
        503,
      )
    }
  })

  // Papel mínimo: público (protegido por limites por hora em auth.limites_login).
  app.post(
    '/api/auth/pedir-codigo',
    zValidator('json', esquemaPedirCodigo, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Não foi possível identificar a origem do pedido.',
            },
          },
          400,
        )
      }

      const { email } = c.req.valid('json')

      let segredo: string
      try {
        segredo = exigirSegredoAuth(env)
      } catch (erro) {
        console.error(JSON.stringify({ rota: '/api/auth/pedir-codigo', codigo: extrairCodigoErroSeguro(erro) }))
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Autenticação indisponível no momento.' } },
          503,
        )
      }

      try {
        const limite = await executarBancoAuth(env, (tx) =>
          verificarLimitesPedirCodigo(tx, {
            segredo,
            ip,
            email,
            agora: agora(),
          }),
        )

        if (!limite.permitido) {
          c.header('Retry-After', String(limite.tentarEmSegundos))
          return c.json(
            { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_LOGIN } },
            429,
          )
        }
      } catch (erro) {
        console.error(JSON.stringify({ rota: '/api/auth/pedir-codigo', codigo: extrairCodigoErroSeguro(erro) }))
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Autenticação indisponível no momento.' } },
          503,
        )
      }

      const baseURL = new URL(c.req.url).origin
      const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
      const headers = new Headers(c.req.raw.headers)

      const tarefaSegundoPlano = (async () => {
        try {
          // Transação fecha antes de qualquer chamada externa ao Resend.
          const codigoGerado = await executarBancoAuth(env, (tx) =>
            prepararCodigoParaMembro(tx, {
              segredo,
              baseURL,
              cookieSeguro,
              headers,
              email,
            }),
          )

          if (!codigoGerado) {
            return
          }

          await enviarCodigoEmail({
            env,
            email: codigoGerado.email,
            codigo: codigoGerado.codigo,
            fetchImpl: dependencias.fetchEmail,
          })
        } catch (erro) {
          const registro: Record<string, string | number> = {
            rota: '/api/auth/pedir-codigo',
            codigo: extrairCodigoErroSeguro(erro),
          }
          if (erro instanceof ErroEnvioEmail && erro.status !== undefined) {
            registro.status = erro.status
          }
          console.error(JSON.stringify(registro))
        }
      })()

      registrarWaitUntil(c, tarefaSegundoPlano, dependencias.agendarSegundoPlano)
      return c.json({ ok: true, mensagem: MENSAGEM_ENVIO_CODIGO }, 200)
    },
  )

  // Papel mínimo: público (protegido por limite próprio por IP e 5 tentativas por código).
  app.post(
    '/api/auth/verificar-codigo',
    zValidator('json', esquemaVerificarCodigo, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Não foi possível identificar a origem do pedido.',
            },
          },
          400,
        )
      }

      const { email, codigo } = c.req.valid('json')

      try {
        const segredo = exigirSegredoAuth(env)
        const baseURL = new URL(c.req.url).origin
        const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
        const resultado = await executarBancoAuth(env, (tx) =>
          verificarCodigoNoBanco(tx, {
            segredo,
            baseURL,
            cookieSeguro,
            headers: c.req.raw.headers,
            ip,
            email,
            codigo,
            agora: agora(),
          }),
        )

        if (!resultado.ok) {
          if (resultado.tipo === 'RATE_LIMITED') {
            c.header('Retry-After', String(resultado.tentarEmSegundos))
            return c.json(
              { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_LOGIN } },
              429,
            )
          }
          return c.json(
            { error: { code: 'CODIGO_INVALIDO', message: 'Código inválido ou expirado.' } },
            401,
          )
        }

        aplicarCookiesResposta(c, resultado.headers)
        if (resultado.segundoFatorPendente) {
          return c.json({ segundoFatorPendente: true }, 200)
        }
        return c.json({ usuario: resultado.usuario }, 200)
      } catch (erro) {
        console.error(JSON.stringify({ rota: '/api/auth/verificar-codigo', codigo: extrairCodigoErroSeguro(erro) }))
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Autenticação indisponível no momento.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: público (conclui login validando TOTP ou código de recuperação sobre o cookie assinado two_factor).
  app.post(
    '/api/auth/segundo-fator/verificar',
    zValidator('json', esquemaVerificarSegundoFatorLogin, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message ?? 'Verifique o código informado.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Não foi possível identificar a origem do pedido.',
            },
          },
          400,
        )
      }

      const { tipo, codigo } = c.req.valid('json')

      try {
        const segredo = exigirSegredoAuth(env)
        const baseURL = new URL(c.req.url).origin
        const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
        const resultado = await executarBancoAuth(env, (tx) =>
          verificarSegundoFatorLoginNoBanco(tx, {
            segredo,
            baseURL,
            cookieSeguro,
            headers: c.req.raw.headers,
            ip,
            tipo,
            codigo,
            agora: agora(),
          }),
        )

        if (!resultado.ok) {
          if (resultado.tipo === 'RATE_LIMITED') {
            c.header('Retry-After', String(resultado.tentarEmSegundos))
            return c.json(
              { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_SEGUNDO_FATOR } },
              429,
            )
          }
          if (resultado.tipo === 'CONTA_BLOQUEADA') {
            return c.json(
              {
                error: {
                  code: 'RATE_LIMITED',
                  message: 'Muitas tentativas seguidas. Aguarde 15 minutos antes de tentar novamente.',
                },
              },
              429,
            )
          }
          if (resultado.tipo === 'DESAFIO_EXPIRADO') {
            return c.json(
              {
                error: {
                  code: 'DESAFIO_EXPIRADO',
                  message: 'Verificação expirada. Peça um novo código por e-mail para entrar.',
                },
              },
              401,
            )
          }
          return c.json(
            {
              error: {
                code: 'CODIGO_INVALIDO',
                message:
                  tipo === 'recuperacao'
                    ? 'Código de recuperação inválido ou já utilizado.'
                    : 'Código do aplicativo inválido.',
              },
            },
            401,
          )
        }

        aplicarCookiesResposta(c, resultado.headers)
        return c.json({ usuario: resultado.usuario }, 200)
      } catch (erro) {
        console.error(
          JSON.stringify({ rota: '/api/auth/segundo-fator/verificar', codigo: extrairCodigoErroSeguro(erro) }),
        )
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Autenticação indisponível no momento.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: autenticado sem espaço ativo. Consulta estado do segundo fator sem expor segredos.
  app.get('/api/auth/segundo-fator/estado', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    try {
      const segredo = exigirSegredoAuth(c.env)
      const baseURL = new URL(c.req.url).origin
      const cookieSeguro = ehCookieSeguro(c.req.url, c.env?.AMBIENTE)
      const estado = await executarBancoAuth(c.env, (tx) =>
        obterEstadoSegundoFatorNoBanco(tx, { segredo, baseURL, cookieSeguro, sessao }),
      )
      return c.json(estado, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({ rota: '/api/auth/segundo-fator/estado', codigo: extrairCodigoErroSeguro(erro) }),
      )
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível consultar o segundo fator.' } },
        503,
      )
    }
  })

  // Papel mínimo: autenticado sem espaço ativo. Gera segredo TOTP e 10 códigos de recuperação (exibidos uma única vez).
  app.post('/api/auth/segundo-fator/iniciar', async (c) => {
    c.header('Cache-Control', 'no-store')
    const textoBruto = await c.req.text()
    if (textoBruto.trim().length > 0) {
      try {
        const objeto = JSON.parse(textoBruto) as Record<string, unknown>
        if (!objeto || typeof objeto !== 'object' || Array.isArray(objeto) || Object.keys(objeto).length > 0) {
          return c.json(
            { error: { code: 'VALIDATION_FAILED', message: 'Esta rota não aceita parâmetros extras.' } },
            400,
          )
        }
      } catch {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: 'Corpo JSON inválido.' } },
          400,
        )
      }
    }
    try {
      const segredo = exigirSegredoAuth(c.env)
      const baseURL = new URL(c.req.url).origin
      const cookieSeguro = ehCookieSeguro(c.req.url, c.env?.AMBIENTE)
      const resultado = await executarBancoAuth(c.env, (tx) =>
        iniciarSegundoFatorNoBanco(tx, {
          segredo,
          baseURL,
          cookieSeguro,
          headers: c.req.raw.headers,
        }),
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: 'SEGUNDO_FATOR_JA_ATIVO', message: 'O segundo fator já está ativo nesta conta.' } },
          409,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({ rota: '/api/auth/segundo-fator/iniciar', codigo: extrairCodigoErroSeguro(erro) }),
      )
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível iniciar o segundo fator.' } },
        503,
      )
    }
  })

  // Papel mínimo: autenticado sem espaço ativo. Confirma o primeiro código TOTP e carimba a sessão no servidor.
  app.post(
    '/api/auth/segundo-fator/confirmar',
    zValidator('json', esquemaConfirmarSegundoFator, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message ?? 'Informe o código de 6 dígitos do aplicativo.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const sessao = c.get('sessao')
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: 'Não foi possível identificar a origem do pedido.' } },
          400,
        )
      }
      const { codigo } = c.req.valid('json')

      try {
        const segredo = exigirSegredoAuth(env)
        const baseURL = new URL(c.req.url).origin
        const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
        const resultado = await executarBancoAuth(env, (tx) =>
          confirmarSegundoFatorNoBanco(tx, {
            segredo,
            baseURL,
            cookieSeguro,
            headers: c.req.raw.headers,
            ip,
            sessao,
            codigo,
            agora: agora(),
          }),
        )

        if (!resultado.ok) {
          if (resultado.tipo === 'RATE_LIMITED') {
            c.header('Retry-After', String(resultado.tentarEmSegundos))
            return c.json(
              { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_SEGUNDO_FATOR } },
              429,
            )
          }
          if (resultado.tipo === 'NAO_INICIADO') {
            return c.json(
              {
                error: {
                  code: 'SEGUNDO_FATOR_INATIVO',
                  message: 'Inicie a configuração do segundo fator antes de confirmar.',
                },
              },
              400,
            )
          }
          if (resultado.tipo === 'SESSAO_CONCORRENTE') {
            return c.json(
              {
                error: {
                  code: 'SESSAO_CONCORRENTE',
                  message: 'Houve outra entrada nesta conta durante a confirmação. Confirme o código novamente.',
                },
              },
              409,
            )
          }
          return c.json(
            { error: { code: 'CODIGO_INVALIDO', message: 'Código do aplicativo inválido.' } },
            401,
          )
        }

        aplicarCookiesResposta(c, resultado.headers)
        return c.json({ ok: true, usuario: resultado.usuario }, 200)
      } catch (erro) {
        console.error(
          JSON.stringify({ rota: '/api/auth/segundo-fator/confirmar', codigo: extrairCodigoErroSeguro(erro) }),
        )
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível confirmar o segundo fator.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: autenticado com 2FA ativo e verificado nesta sessão. Regenera os 10 códigos de recuperação.
  app.post(
    '/api/auth/segundo-fator/codigos-recuperacao',
    zValidator('json', esquemaGerenciarSegundoFator, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message ?? 'Informe o código de 6 dígitos do aplicativo.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const sessao = c.get('sessao')
      if (!sessao.segundoFatorAtivo || !sessao.segundoFatorVerificado) {
        return c.json(
          { error: { code: CODIGO_SEGUNDO_FATOR_NECESSARIO, message: MENSAGEM_SEGUNDO_FATOR_NECESSARIO } },
          403,
        )
      }
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: 'Não foi possível identificar a origem do pedido.' } },
          400,
        )
      }
      const { codigo } = c.req.valid('json')

      try {
        const segredo = exigirSegredoAuth(env)
        const baseURL = new URL(c.req.url).origin
        const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
        const resultado = await executarBancoAuth(env, (tx) =>
          regenerarCodigosRecuperacaoNoBanco(tx, {
            segredo,
            baseURL,
            cookieSeguro,
            headers: c.req.raw.headers,
            ip,
            sessao,
            codigo,
            agora: agora(),
          }),
        )

        if (!resultado.ok) {
          if (resultado.tipo === 'RATE_LIMITED') {
            c.header('Retry-After', String(resultado.tentarEmSegundos))
            return c.json(
              { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_SEGUNDO_FATOR } },
              429,
            )
          }
          if (resultado.tipo === 'NAO_ATIVO') {
            return c.json(
              { error: { code: 'SEGUNDO_FATOR_INATIVO', message: 'O segundo fator não está ativo.' } },
              400,
            )
          }
          return c.json(
            { error: { code: 'CODIGO_INVALIDO', message: 'Código do aplicativo inválido.' } },
            401,
          )
        }

        return c.json({ codigosRecuperacao: resultado.codigosRecuperacao }, 200)
      } catch (erro) {
        console.error(
          JSON.stringify({
            rota: '/api/auth/segundo-fator/codigos-recuperacao',
            codigo: extrairCodigoErroSeguro(erro),
          }),
        )
        return c.json(
          {
            error: {
              code: 'SERVICO_INDISPONIVEL',
              message: 'Não foi possível gerar novos códigos de recuperação.',
            },
          },
          503,
        )
      }
    },
  )

  // Papel mínimo: autenticado com 2FA ativo e verificado (recusado com 403 para operadores da Rahz).
  app.post(
    '/api/auth/segundo-fator/desativar',
    zValidator('json', esquemaGerenciarSegundoFator, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message ?? 'Informe o código de 6 dígitos do aplicativo.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const env = c.env
      const sessao = c.get('sessao')
      if (sessao.ehOperadorRahz) {
        return c.json(
          {
            error: {
              code: 'FORBIDDEN',
              message: 'Operadores da Rahz precisam manter o segundo fator ativo.',
            },
          },
          403,
        )
      }
      if (!sessao.segundoFatorAtivo || !sessao.segundoFatorVerificado) {
        return c.json(
          { error: { code: CODIGO_SEGUNDO_FATOR_NECESSARIO, message: MENSAGEM_SEGUNDO_FATOR_NECESSARIO } },
          403,
        )
      }
      const ip = resolverIpLogin(c.req.raw.headers, env?.AMBIENTE)
      if (!ip) {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: 'Não foi possível identificar a origem do pedido.' } },
          400,
        )
      }
      const { codigo } = c.req.valid('json')

      try {
        const segredo = exigirSegredoAuth(env)
        const baseURL = new URL(c.req.url).origin
        const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
        const resultado = await executarBancoAuth(env, (tx) =>
          desativarSegundoFatorNoBanco(tx, {
            segredo,
            baseURL,
            cookieSeguro,
            headers: c.req.raw.headers,
            ip,
            sessao,
            codigo,
            agora: agora(),
          }),
        )

        if (!resultado.ok) {
          if (resultado.tipo === 'OPERADOR_OBRIGATORIO') {
            return c.json(
              {
                error: {
                  code: 'FORBIDDEN',
                  message: 'Operadores da Rahz precisam manter o segundo fator ativo.',
                },
              },
              403,
            )
          }
          if (resultado.tipo === 'RATE_LIMITED') {
            c.header('Retry-After', String(resultado.tentarEmSegundos))
            return c.json(
              { error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_SEGUNDO_FATOR } },
              429,
            )
          }
          if (resultado.tipo === 'NAO_ATIVO') {
            return c.json(
              { error: { code: 'SEGUNDO_FATOR_INATIVO', message: 'O segundo fator não está ativo.' } },
              400,
            )
          }
          return c.json(
            { error: { code: 'CODIGO_INVALIDO', message: 'Código do aplicativo inválido.' } },
            401,
          )
        }

        aplicarCookiesResposta(c, resultado.headers)
        return c.json({ ok: true }, 200)
      } catch (erro) {
        console.error(
          JSON.stringify({ rota: '/api/auth/segundo-fator/desativar', codigo: extrairCodigoErroSeguro(erro) }),
        )
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível desativar o segundo fator.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: autenticado (sem espaço ativo obrigatório).
  app.get('/api/auth/sessao', (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    return c.json({ usuario: sessao.usuario }, 200)
  })

  // Papel mínimo: autenticado. Apaga a sessão no banco e limpa os cookies de sessão e espaço ativo.
  app.post('/api/auth/sair', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      const env = c.env
      const segredo = exigirSegredoAuth(env)
      const baseURL = new URL(c.req.url).origin
      const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
      const resultado = await executarBancoAuth(env, (tx) =>
        encerrarSessaoNoBanco(tx, {
          segredo,
          baseURL,
          cookieSeguro,
          headers: c.req.raw.headers,
        }),
      )

      aplicarCookiesResposta(c, resultado.headers)
      c.header('Set-Cookie', montarCookieLimparEspacoAtivo(cookieSeguro), { append: true })
      return c.json({ ok: true }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/auth/sair', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível encerrar a sessão.' } },
        503,
      )
    }
  })

  // Papel mínimo: autenticado (sem espaço ativo obrigatório). Lista apenas os espaços do usuário via privado.meus_espacos().
  app.get('/api/espacos', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    try {
      const lista = await executarTransacaoUsuario(c.env, sessao.usuario.id, listarMeusEspacosNoBanco)
      return c.json({ espacos: lista }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/espacos', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível carregar seus espaços.' } },
        503,
      )
    }
  })

  // Papel mínimo: autenticado (sem espaço ativo obrigatório). Valida vínculo no banco antes de gravar o cookie espaco_ativo.
  app.post(
    '/api/espacos/ativo',
    zValidator('json', esquemaSelecionarEspaco, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const sessao = c.get('sessao')
      const env = c.env
      const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)
      const { espacoId } = c.req.valid('json')

      try {
        const resultado = await selecionarEspacoAtivo({
          usuarioId: sessao.usuario.id,
          espacoId,
          executarComoUsuario: (usuarioId, fn) => executarTransacaoUsuario(env, usuarioId, fn),
        })

        if (!resultado.ok) {
          if (resultado.limparCookie) {
            c.header('Set-Cookie', montarCookieLimparEspacoAtivo(cookieSeguro), { append: true })
          }
          return c.json(
            { error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' } },
            403,
          )
        }

        c.header('Set-Cookie', montarCookieEspacoAtivo(resultado.espaco.id, cookieSeguro), { append: true })
        return c.json({ espaco: resultado.espaco }, 200)
      } catch (erro) {
        console.error(JSON.stringify({ rota: '/api/espacos/ativo', codigo: extrairCodigoErroSeguro(erro) }))
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível selecionar o espaço.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: equipe (qualquer membro do espaço ativo). Protegida por nucleo.obterContexto() e RLS via comTransacao.
  app.get('/api/espacos/ativo', async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const env = c.env
    const cookieSeguro = ehCookieSeguro(c.req.url, env?.AMBIENTE)

    try {
      const resumo = await executarTransacao(env, contexto, (tx) =>
        lerResumoEspacoAtivoNoBanco(tx, contexto.espacoId, contexto.usuarioId),
      )

      if (!resumo) {
        c.header('Set-Cookie', montarCookieLimparEspacoAtivo(cookieSeguro), { append: true })
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' } },
          403,
        )
      }

      return c.json(
        {
          espaco: {
            id: resumo.espaco.id,
            nome: resumo.espaco.nome,
            papel: contexto.papel,
            pacoteId: c.get('espacoAtivo').pacoteId,
            pacoteVersao: c.get('espacoAtivo').pacoteVersao,
            blocosLigados: c.get('espacoAtivo').blocosLigados,
            dicionario: c.get('espacoAtivo').dicionario ?? {},
            camposExtrasPessoa: obterCamposExtrasPessoaPacote(obterPacote(c.get('espacoAtivo').pacoteId)),
            ...(resumo.modoSuporte
              ? { modoSuporte: true, suporteFimEm: resumo.suporteFimEm }
              : {}),
          },
          membros: resumo.membros,
          demoBlocos: ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE),
        },
        200,
      )
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/espacos/ativo', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível carregar o espaço ativo.' } },
        503,
      )
    }
  })

  // Papel mínimo: público (protegido por LIMITE_LINK_PUBLICO antes do hash e do banco).
  // Token vai somente no corpo JSON; nunca em URL, log ou resposta.
  app.post('/api/publico/link', limitarLinkPublico, bodyLimit({ maxSize: 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as { token?: unknown } | null
    const token =
      corpoBruto && typeof corpoBruto === 'object' && typeof corpoBruto.token === 'string'
        ? corpoBruto.token.trim()
        : ''

    try {
      // Sem atalho antes do banco: token vazio, malformado, revogado ou vencido percorrem o mesmo caminho.
      const tokenHash = await calcularHashTokenLink(token || 'token-ausente-invalido')
      // Na finalidade aceite (DOC.2), pesquisa_saida (RET.3) e avaliacao (REP.1), a mesma transação já lê o contexto da página.
      const resolvido = await executarTransacaoPublicaSemLink(c.env, async (tx) => {
        const link = await resolverLinkNaTransacaoPublica(tx, tokenHash)
        if (!link) return null
        if (link.finalidade === 'pagina_responsavel') {
          return { link, paginaResponsavel: await consultarPaginaResponsavelDoLink(tx, agora()) }
        }
        if (link.finalidade === 'aceite') {
          return {
            link,
            aceite: (await consultarAceitesDoLink(tx)) ?? null,
            pesquisaSaida: undefined,
            avaliacao: undefined,
          }
        }
        if (link.finalidade === 'pesquisa_saida') {
          return {
            link,
            aceite: undefined,
            pesquisaSaida: (await consultarPesquisaSaidaDoLink(tx, link.alvoId)) ?? null,
            avaliacao: undefined,
          }
        }
        if (link.finalidade === 'avaliacao') {
          return {
            link,
            aceite: undefined,
            pesquisaSaida: undefined,
            avaliacao: (await consultarAvaliacaoDoLink(tx, link.alvoId)) ?? null,
          }
        }
        return { link, aceite: undefined, pesquisaSaida: undefined, avaliacao: undefined }
      })

      const permitirTeste = ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)
      if (
        !resolvido ||
        (resolvido.link.finalidade === 'teste' && !permitirTeste) ||
        resolvido.aceite === null ||
        resolvido.pesquisaSaida === null ||
        resolvido.avaliacao === null ||
        resolvido.paginaResponsavel === null
      ) {
        return c.json(
          { error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } },
          404,
        )
      }

      return c.json(
        {
          valido: true,
          ...(resolvido.paginaResponsavel ? { paginaResponsavel: resolvido.paginaResponsavel } : {}),
          finalidade: resolvido.link.finalidade,
          ...(resolvido.aceite ? { aceite: resolvido.aceite } : {}),
          ...(resolvido.pesquisaSaida ? { pesquisaSaida: resolvido.pesquisaSaida } : {}),
          ...(resolvido.avaliacao ? { avaliacao: resolvido.avaliacao } : {}),
        },
        200,
      )
    } catch (erro) {
      // Nunca registra token, hash nem corpo.
      console.error(JSON.stringify({ rota: '/api/publico/link', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Acesso por link indisponível no momento.' } },
        503,
      )
    }
  })

  // COM.10: canal e titular vêm do servidor, nunca do corpo. Limite antes do banco.
  app.post('/api/publico/responsavel/preferencias', limitarLinkPublico, bodyLimit({ maxSize: 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    const bruto: unknown = await c.req.json().catch(() => null)
    const entrada = z.object({ token: z.string().max(256), tipo: z.enum(TIPOS_PREFERENCIA_ENVIO), recebe: z.boolean() }).strict().safeParse(bruto)
    if (!entrada.success) {
      return c.json({ error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }, 404)
    }
    try {
      const hash = await calcularHashTokenLink(entrada.data.token.trim() || 'token-ausente-invalido')
      const preferencia = await executarTransacaoPublicaSemLink(c.env, async (tx) => {
        const link = await resolverLinkNaTransacaoPublica(tx, hash)
        if (!link || link.finalidade !== 'pagina_responsavel') return null
        return atualizarPreferenciaDoLink(tx, entrada.data.tipo, entrada.data.recebe)
      })
      if (!preferencia) return c.json({ error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }, 404)
      return c.json({ preferencia }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/publico/responsavel/preferencias', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json({ error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível salvar a preferência. Tente de novo.' } }, 503)
    }
  })

  // Papel mínimo: público, pelo mesmo limite do link. Registra o aceite do responsável do link em nome de uma das
  // crianças dele (DOC.2). Token só no corpo; resposta 404 igual à de link inválido quando o aceite não cabe.
  app.post('/api/publico/aceite', limitarLinkPublico, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as
      | { token?: unknown; criancaId?: unknown; termoVersaoId?: unknown }
      | null
    const corpo = corpoBruto && typeof corpoBruto === 'object' ? corpoBruto : {}
    const token = typeof corpo.token === 'string' ? corpo.token.trim() : ''

    try {
      const tokenHash = await calcularHashTokenLink(token || 'token-ausente-invalido')
      const resultado = await executarTransacaoPublicaSemLink(c.env, async (tx) => {
        const link = await resolverLinkNaTransacaoPublica(tx, tokenHash)
        if (!link || link.finalidade !== 'aceite') return null
        return registrarAceiteDoLink(tx, { criancaId: corpo.criancaId, termoVersaoId: corpo.termoVersaoId })
      })

      if (!resultado || (!resultado.ok && resultado.motivo === 'bloco_desligado')) {
        return c.json({ error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }, 404)
      }
      if (!resultado.ok) {
        return c.json(
          { error: { code: 'ACEITE_INDISPONIVEL', message: 'Este termo não está mais disponível. Recarregue a página.' } },
          409,
        )
      }
      return c.json({ aceitoEm: resultado.aceitoEm }, 200)
    } catch (erro) {
      // Nunca registra token, hash nem corpo.
      console.error(JSON.stringify({ rota: '/api/publico/aceite', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar o aceite no momento.' } },
        503,
      )
    }
  })

  // Papel mínimo: público, pelo mesmo limite do link. Grava a resposta única da pesquisa de saída (RET.3).
  // Token só no corpo; resposta 404 igual à de link inválido; 409 se já respondida; comentário nunca entra em log.
  app.post('/api/publico/pesquisa-saida', limitarLinkPublico, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as
      | { token?: unknown; motivo?: unknown; comentario?: unknown }
      | null
    const corpo = corpoBruto && typeof corpoBruto === 'object' ? corpoBruto : {}
    const token = typeof corpo.token === 'string' ? corpo.token.trim() : ''

    try {
      const tokenHash = await calcularHashTokenLink(token || 'token-ausente-invalido')
      const resultado = await executarTransacaoPublicaSemLink(c.env, async (tx) => {
        const link = await resolverLinkNaTransacaoPublica(tx, tokenHash)
        if (!link || link.finalidade !== 'pesquisa_saida') return null
        return registrarRespostaPesquisaSaidaDoLink(tx, link.alvoId, {
          motivo: corpo.motivo,
          comentario: corpo.comentario,
        })
      })

      if (!resultado || (!resultado.ok && resultado.motivo === 'link_invalido')) {
        return c.json({ error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }, 404)
      }
      if (!resultado.ok && resultado.motivo === 'validacao') {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: resultado.message, details: resultado.details } },
          400,
        )
      }
      if (!resultado.ok) {
        return c.json(
          { error: { code: 'JA_RESPONDIDA', message: MENSAGEM_PESQUISA_JA_RESPONDIDA } },
          409,
        )
      }
      return c.json({ ok: true, respondidoEm: resultado.respondidoEm }, 201)
    } catch (erro) {
      // Nunca registra token, hash nem comentário.
      console.error(JSON.stringify({ rota: '/api/publico/pesquisa-saida', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar sua resposta no momento.' } },
        503,
      )
    }
  })

  const criarLimiteCorpoAvaliacao = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => {
        c.header('Cache-Control', 'no-store')
        c.header('Referrer-Policy', 'no-referrer')
        return c.json(
          { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Envio acima do limite permitido.' } },
          413,
        )
      },
    })
  const limiteCorpoAvaliacaoEnvio = criarLimiteCorpoAvaliacao(4_096)
  const limiteCorpoAvaliacaoCurto = criarLimiteCorpoAvaliacao(1_024)

  // Papel mínimo: público, sob LIMITE_LINK_PUBLICO. Grava avaliação única pelo link pessoal (REP.1).
  // Token só no corpo; 404 igual ao de link inválido para link de outra finalidade; 409 se já respondida.
  app.post('/api/publico/avaliacao', limitarLinkPublico, limiteCorpoAvaliacaoEnvio, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as
      | { token?: unknown; nota?: unknown; comentario?: unknown }
      | null
    const corpo = corpoBruto && typeof corpoBruto === 'object' ? corpoBruto : {}
    const token = typeof corpo.token === 'string' ? corpo.token.trim() : ''

    try {
      const tokenHash = await calcularHashTokenLink(token || 'token-ausente-invalido')
      const resultado = await executarTransacaoPublicaSemLink(c.env, async (tx) => {
        const link = await resolverLinkNaTransacaoPublica(tx, tokenHash)
        if (!link || link.finalidade !== 'avaliacao') return null
        return registrarAvaliacaoDoLink(tx, link.alvoId, {
          nota: corpo.nota,
          comentario: corpo.comentario,
        })
      })

      if (!resultado || (!resultado.ok && resultado.motivo === 'link_invalido')) {
        return c.json({ error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }, 404)
      }
      if (!resultado.ok && resultado.motivo === 'validacao') {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: resultado.message, details: resultado.details } },
          400,
        )
      }
      if (!resultado.ok) {
        return c.json(
          { error: { code: 'JA_RESPONDIDA', message: MENSAGEM_AVALIACAO_JA_REGISTRADA } },
          409,
        )
      }
      return c.json(
        {
          ok: true,
          respondidoEm: resultado.respondidoEm,
          urlGoogle: resultado.urlGoogle,
          cliqueToken: resultado.cliqueToken,
        },
        201,
      )
    } catch (erro) {
      // Nunca registra token, hash nem comentário.
      console.error(JSON.stringify({ rota: '/api/publico/avaliacao', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar sua avaliação no momento.' } },
        503,
      )
    }
  })

  // Papel mínimo: público, sob LIMITE_LINK_PUBLICO antes do banco. Consulta nome e marca do espaço pelo apelido (/e/<apelido>/avaliar, REP.1).
  app.post('/api/publico/avaliacao/contexto', limitarLinkPublico, limiteCorpoAvaliacaoCurto, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as { apelido?: unknown } | null
    const apelido =
      corpoBruto && typeof corpoBruto === 'object' && typeof corpoBruto.apelido === 'string'
        ? corpoBruto.apelido
        : ''

    try {
      const conteudo = await executarTransacaoPublicaSemLink(c.env, (tx) =>
        consultarAvaliacaoPorApelido(tx, apelido),
      )
      if (!conteudo) {
        return c.json(
          { error: { code: 'NOT_FOUND', message: MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA } },
          404,
        )
      }
      return c.json({ avaliacao: conteudo }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/publico/avaliacao/contexto', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Página de avaliação indisponível no momento.' } },
        503,
      )
    }
  })

  // Papel mínimo: público, sob LIMITE_LINK_PUBLICO antes do banco. Grava avaliação sem pessoa pelo link geral (/e/<apelido>/avaliar, REP.1).
  app.post('/api/publico/avaliacao/geral', limitarLinkPublico, limiteCorpoAvaliacaoEnvio, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as
      | { apelido?: unknown; nota?: unknown; comentario?: unknown }
      | null
    const corpo = corpoBruto && typeof corpoBruto === 'object' ? corpoBruto : {}
    const apelido = typeof corpo.apelido === 'string' ? corpo.apelido : ''

    try {
      const resultado = await executarTransacaoPublicaSemLink(c.env, (tx) =>
        registrarAvaliacaoPorApelido(tx, apelido, {
          nota: corpo.nota,
          comentario: corpo.comentario,
        }),
      )

      if (!resultado.ok && resultado.motivo === 'nao_encontrado') {
        return c.json(
          { error: { code: 'NOT_FOUND', message: MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA } },
          404,
        )
      }
      if (!resultado.ok) {
        return c.json(
          { error: { code: 'VALIDATION_FAILED', message: resultado.message, details: resultado.details } },
          400,
        )
      }
      return c.json(
        {
          ok: true,
          respondidoEm: resultado.respondidoEm,
          urlGoogle: resultado.urlGoogle,
          cliqueToken: resultado.cliqueToken,
        },
        201,
      )
    } catch (erro) {
      // Nunca registra apelido, comentário nem cliqueToken.
      console.error(JSON.stringify({ rota: '/api/publico/avaliacao/geral', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar sua avaliação no momento.' } },
        503,
      )
    }
  })

  // Papel mínimo: público, sob LIMITE_LINK_PUBLICO. Registra clique no botão "Avaliar no Google" exclusivamente pelo cliqueToken da avaliação.
  app.post('/api/publico/avaliacao/clique-google', limitarLinkPublico, limiteCorpoAvaliacaoCurto, async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')

    const corpoBruto = (await c.req.json().catch(() => null)) as { cliqueToken?: unknown } | null
    const cliqueToken =
      corpoBruto && typeof corpoBruto === 'object' && typeof corpoBruto.cliqueToken === 'string'
        ? corpoBruto.cliqueToken
        : ''

    try {
      const registrado = await executarTransacaoPublicaSemLink(c.env, (tx) =>
        registrarCliqueGooglePorToken(tx, cliqueToken),
      )
      if (!registrado) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Avaliação não encontrada.' } }, 404)
      }
      return c.json({ ok: true }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/publico/avaliacao/clique-google', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar o clique no momento.' } },
        503,
      )
    }
  })

  async function responderHoje(
    c: Context<{ Bindings: Bindings; Variables: VariaveisApp }>,
    encaixes: readonly Encaixe[],
    rotaLog: '/api/hoje' | '/api/demo/hoje',
  ) {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')
    try {
      const resultado = await executarTransacaoLeitura(c.env, contexto, (tx) =>
        executarEncaixesHoje({
          ambiente: c.env?.AMBIENTE,
          tx,
          contexto,
          espaco: espacoAtivo,
          agora: agora(),
          encaixes,
          aoFalharEncaixe: (encaixe, erro) => {
            const codigo = extrairCodigoErroSeguro(erro)
            console.error(
              JSON.stringify({
                rota: rotaLog,
                encaixeId: encaixe.id,
                bloco: encaixe.bloco,
                codigo,
                espacoId: contexto.espacoId,
                usuarioId: contexto.usuarioId,
              }),
            )
            capturarErro(erro, {
              origem: 'http',
              codigo,
              rota: rotaLog,
              espacoId: contexto.espacoId,
              usuarioId: contexto.usuarioId,
            })
          },
        }),
      )
      return c.json(resultado, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroSeguro(erro)
      console.error(
        JSON.stringify({
          rota: rotaLog,
          codigo,
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      capturarErro(erro, {
        origem: 'http',
        codigo,
        rota: rotaLog,
        espacoId: contexto.espacoId,
        usuarioId: contexto.usuarioId,
      })
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível carregar o dia de hoje.' } },
        503,
      )
    }
  }

  // Papel mínimo: equipe. Ficha da pessoa (PES.6): cabeçalho, responsáveis, seções dos blocos (encaixes da tela ficha)
  // e linha do tempo numa transação de leitura. Pessoa fora do espaço ativo dá 404.
  app.get('/api/pessoas/:id/ficha', async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')
    const pessoaId = c.req.param('id')
    try {
      const ficha = await executarTransacaoLeitura(c.env, contexto, (tx) =>
        montarFicha({
          tx,
          contexto,
          espaco: espacoAtivo,
          pessoaId,
          agora: agora(),
          encaixes: dependencias.encaixesFicha ?? ENCAIXES_PRODUCAO,
          descritores: dependencias.descritoresEventos ?? DESCRITORES_EVENTOS_PRODUCAO,
          aoFalhar: (origem, erro) => {
            const codigo = extrairCodigoErroSeguro(erro)
            console.error(
              JSON.stringify({
                rota: '/api/pessoas/:id/ficha',
                parte: origem.tipo,
                parteId: origem.id,
                bloco: origem.bloco,
                codigo,
                espacoId: contexto.espacoId,
                usuarioId: contexto.usuarioId,
              }),
            )
            capturarErro(erro, {
              origem: 'http',
              codigo,
              rota: '/api/pessoas/:id/ficha',
              espacoId: contexto.espacoId,
              usuarioId: contexto.usuarioId,
            })
          },
        }),
      )
      if (!ficha) return c.json({ error: { code: 'NOT_FOUND', message: 'Pessoa não encontrada.' } }, 404)
      return c.json(ficha, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroSeguro(erro)
      console.error(JSON.stringify({ rota: '/api/pessoas/:id/ficha', codigo, espacoId: contexto.espacoId, usuarioId: contexto.usuarioId }))
      capturarErro(erro, {
        origem: 'http',
        codigo,
        rota: '/api/pessoas/:id/ficha',
        espacoId: contexto.espacoId,
        usuarioId: contexto.usuarioId,
      })
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar a ficha no momento.' } }, 500)
    }
  })

  // Papel mínimo: equipe. Tela Hoje real (NUC.6): executa exclusivamente ENCAIXES_PRODUCAO.
  const encaixesHoje = dependencias.fontesPendentes
    ? ENCAIXES_PRODUCAO.map((encaixe) =>
        encaixe.id === ID_ENCAIXE_HOJE_PENDENTES
          ? criarEncaixeHojePendentes(dependencias.fontesPendentes)
          : encaixe,
      )
    : ENCAIXES_PRODUCAO
  app.get('/api/hoje', (c) => responderHoje(c, encaixesHoje, '/api/hoje'))

  // Papel mínimo: equipe. Prova de encaixes (NUC.6): 404 antes do handler fora de desenvolvimento e teste.
  app.get('/api/demo/hoje', (c) => {
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const cenario = c.req.query('cenario')
    return responderHoje(c, obterEncaixesTeste(cenario), '/api/demo/hoje')
  })

  // Rotas de demonstração de links pessoais (NUC.10): somente desenvolvimento e teste; 404 em produção.
  app.get('/api/demo/links', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarTransacao(c.env, ctx, fn)

    try {
      const [links, pessoasLista, responsavelDemo] = await Promise.all([
        listarLinksRecentes(executar, contexto, 20),
        listarPessoas(executar, contexto, 1),
        executar(contexto, (tx) => obterResponsavelDemoNoBanco(tx, contexto.espacoId)),
      ])
      const pessoa = pessoasLista[0]
      return c.json(
        {
          responsavelDemo,
          pessoaDemo: pessoa ? { id: pessoa.id, nome: pessoa.nome } : null,
          links,
        },
        200,
      )
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/demo/links', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível carregar os links de demonstração.' } },
        503,
      )
    }
  })

  app.post('/api/demo/links', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const contexto = c.get('contexto')
    const corpoBruto = await c.req.json().catch(() => ({}))
    const validado = esquemaGerarLinkDemo.safeParse(corpoBruto ?? {})
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Verifique os dados informados.',
            details: formatarDetalhesValidacao(validado.error),
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarTransacao(c.env, ctx, fn)

    try {
      let pessoaId = validado.data.pessoaId
      if (!pessoaId && validado.data.finalidade === 'pagina_responsavel') {
        pessoaId = (await executar(contexto, (tx) => obterResponsavelDemoNoBanco(tx, contexto.espacoId)))?.id
      }
      if (!pessoaId && validado.data.finalidade !== 'pagina_responsavel') {
        const pessoasLista = await listarPessoas(executar, contexto, 1)
        pessoaId = pessoasLista[0]?.id
      }
      if (!pessoaId) {
        return c.json(
          { error: { code: 'NOT_FOUND', message: 'Nenhuma pessoa disponível neste espaço para gerar link.' } },
          404,
        )
      }

      const resultado = await gerarLink(
        executar,
        contexto,
        {
          pessoaId,
          finalidade: validado.data.finalidade ?? 'teste',
          prazoDias: validado.data.prazoDias,
        },
        { permitirTeste: true, agora: agora() },
      )

      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }

      return c.json(
        {
          id: resultado.dados.id,
          url: resultado.dados.url,
          finalidade: resultado.dados.finalidade,
          expiraEm: resultado.dados.expiraEm,
        },
        201,
      )
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/demo/links', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível gerar o link de demonstração.' } },
        503,
      )
    }
  })

  app.post('/api/demo/links/:id/revogar', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const contexto = c.get('contexto')
    const id = c.req.param('id')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await revogarLink(executar, contexto, id)
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ id: resultado.dados.id, revogadoEm: resultado.dados.revogadoEm }, 200)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/demo/links/:id/revogar', codigo: extrairCodigoErroSeguro(erro) }))
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível revogar o link.' } },
        503,
      )
    }
  })

  app.route(
    '/api/nucleo',
    criarRotasNucleo({ executarTransacao, executarTransacaoLeitura, extrairCodigoErroBanco }),
  )
  app.route('/api/importacoes', criarRotasImportacao({ executarTransacao: executarTransacaoLeitura }))
  app.route(
    '/api/nucleo/implantacao',
    criarRotasImplantacao({ executarTransacao, executarTransacaoLeitura, agora }),
  )
  app.route(
    '/api/pessoas',
    criarRotasPessoas({
      executarTransacao,
      executarTransacaoLeitura,
      filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
      aoVincularPresenca: ligarPresencaVisitanteNaTransacao,
      aoLigarOportunidade: ligarOportunidadeAoCadastroNaTransacao,
      agora,
    }),
  )
  app.route('/api/demo/familia', criarRotasDemoFamilia({ executarTransacao }))
  app.route('/api/demo/vinculos', criarRotasDemoVinculos({ executarTransacao, agora }))
  app.route('/api/organizacoes', criarRotasOrganizacoes({ executarTransacao, agora }))
  app.route('/api/locais', criarRotasAgenda({ executarTransacao, agora }))
  app.route('/api/calendario', criarRotasCalendario({ executarTransacao, agora }))
  app.route('/api/grupos', criarRotasGrupos({ executarTransacao, agora }))
  app.route('/api/niveis', criarRotasNiveis({ executarTransacao, agora }))
  app.route('/api/documentos', criarRotasDocumentos({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/comunicacao', criarRotasComunicacao({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/demo/mensagens', criarRotasDemoMensagens({ executarTransacao, agora }))
  app.route(
    '/api/demo/mensagens',
    criarRotasDemoEnvioApi({
      executarTransacaoSistema,
      processarTarefaAgora: dependencias.processarTarefaAgora ?? processarTarefaAgora,
      abrirEnvio: (env) => (tx, espacoId) =>
        abrirEnvioWhatsappNoBanco(tx, espacoId, {
          chaveCifra: env?.CONEXOES_CHAVE_CIFRA,
          buscar: dependencias.buscarGraph,
        }),
      consumirLimite: async (env, usuarioId, momento) => {
        const segredo = env?.BETTER_AUTH_SECRET
        if (!segredo) throw new Error('BETTER_AUTH_SECRET ausente')
        return executarBancoAuth(env, (tx) => verificarLimiteEnvioDemo(tx, { segredo, usuarioId, agora: momento }))
      },
      agora,
    }),
  )
  app.route('/api/demo/automacoes', criarRotasDemoAutomacoes({ executarTransacao, chaveReceita: receitaTeste.chave }))
  app.route('/api/equipe', criarRotasEquipe({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/ofertas', criarRotasDinheiro({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/categorias', criarRotasCategorias({ executarTransacao, agora }))
  app.route('/api/contas-pagar', criarRotasContasPagar({ executarTransacao, agora }))
  app.route('/api/demo/contas-pagar', criarRotasDemoContasPagar({ executarTransacao, executarTransacaoSistema, agora }))
  app.route('/api/lancamentos', criarRotasLancamentos({ executarTransacao }))
  app.route('/api/descontos', criarRotasDescontos({ executarTransacao, executarTransacaoLeitura }))
  app.route('/api/assinaturas', criarRotasAssinaturas({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/regras-periodo', criarRotasRegrasPeriodo({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/pausas', criarRotasPausas({ executarTransacao, executarTransacaoLeitura, agora }))
  app.route('/api/cobrancas', criarRotasCobrancas({ executarTransacao, executarTransacaoLeitura, agora, ouvinte: OUVINTE_COBRANCA_EVENTOS }))
  app.route(
    '/api/demo/assinaturas',
    criarRotasDemoAssinaturas({
      executarTransacao,
      executarTransacaoLeitura,
      executarTransacaoSistema,
      agora,
    }),
  )
  app.route(
    '/api/demo/cobrancas',
    criarRotasDemoCobrancas({
      executarTransacao,
      executarTransacaoLeitura,
      executarTransacaoSistema,
      agora,
      ouvinte: OUVINTE_COBRANCA_EVENTOS,
    }),
  )
  app.route('/api/agenda/compromissos', criarRotasCompromissos({ executarTransacao, agora }))
  app.route('/api/agenda', criarRotasSemanaAgenda({ executarTransacao: executarTransacaoLeitura, agora }))
  app.route('/api/dados-titular', criarRotasDadosTitular({ executarTransacao }))
  app.route('/api/presencas', criarRotasPresenca({ executarTransacaoLeitura, agora, listarEventosDoDia: listarPresencasDoDiaNoBanco }))
  app.route('/api/retencao', criarRotasRetencao({ executarTransacaoLeitura, agora }))
  app.route('/api/demo/retencao', criarRotasDemoRetencao({ executarTransacaoSistema, agora }))
  app.route(
    '/api/reputacao',
    criarRotasReputacao({ executarTransacao, executarTransacaoLeitura, agora }),
  )
  app.route('/api/eventos', criarRotasEventos({ executarTransacao, agora }))
  app.route('/api/atendimento', criarRotasAtendimento({ executarTransacaoLeitura, agora }))
  app.route(
    '/api/pendentes',
    criarRotasPendentes({
      executarTransacao,
      executarTransacaoLeitura,
      fontes: dependencias.fontesPendentes ?? FONTES_PENDENTES_PRODUCAO,
      agora,
      capturarErro,
    }),
  )
  app.route('/api/interessados', criarRotasVendas({ executarTransacao, agora }))
  app.route('/api/demo/eventos', criarRotasDemoEventos({ executarTransacao, agora }))
  app.route(
    '/api/indicadores',
    criarRotasGestao({
      executarTransacaoLeitura,
      indicadores: dependencias.indicadores ?? INDICADORES_PRODUCAO,
      agora,
    }),
  )
  app.route(
    '/api/painel',
    criarRotasPainel({
      executarTransacao,
      executarTransacaoLeitura,
      indicadores: dependencias.indicadores ?? INDICADORES_PRODUCAO,
      agora,
    }),
  )
  app.route(
    '/api/resumo',
    criarRotasResumo({
      executarTransacaoLeitura,
      indicadores: dependencias.indicadores ?? INDICADORES_PRODUCAO,
      agora,
    }),
  )
  app.route(
    '/api/demo/painel',
    criarRotasDemoPainel({ executarTransacaoLeitura }),
  )
  app.route(
    '/api/metas',
    criarRotasMetas({
      executarTransacao,
      executarTransacaoLeitura,
      indicadores: dependencias.indicadores ?? INDICADORES_PRODUCAO,
      agora,
    }),
  )
  app.route(
    '/api/automacoes',
    criarRotasAutomacoes({
      executarTransacaoLeitura,
      rotinas: rotinasAtivas,
      agora,
    }),
  )
  app.route('/api/automacoes', criarRotasAprovacoes({ executarTransacao, executarTransacaoLeitura }))
  app.route('/api/automacoes', criarRotasReceitas({ executarTransacao }))
  app.route('/api/automacoes', criarRotasRegistroAutomacoes({ executarTransacao: executarTransacaoLeitura, gravar: executarTransacao, agora }))
  app.route(
    '/api/rahz/rotinas',
    criarRotasRahzRotinas({
      executarTransacaoUsuario,
      executarResumoFalhasRotinas: executarResumoFalhas,
      rotinas: rotinasAtivas,
      agora,
    }),
  )
  app.route('/api/fila', criarRotasFila({ executarTransacao, agora }))
  // Rota pública fora do middleware de /api/*: autenticada por assinatura HMAC por origem e limitada por LIMITE_WEBHOOK.
  const rotasWebhooks = criarRotasWebhooks({
    origens: dependencias.origensWebhook,
    executarTransacaoSistema: dependencias.executarTransacaoSistema,
    executarTransacaoSistemaSemEspaco: dependencias.executarTransacaoSistemaSemEspaco,
    processarTarefaAgora: dependencias.processarTarefaAgora ?? processarTarefaAgora,
    abrirEnvioWhatsapp: (env) => (tx, espacoId) =>
      abrirEnvioWhatsappNoBanco(tx, espacoId, {
        chaveCifra: env?.CONEXOES_CHAVE_CIFRA,
        buscar: dependencias.buscarGraph,
      }),
    agora,
    agendarSegundoPlano: dependencias.agendarSegundoPlano,
  })
  app.route('/webhooks', rotasWebhooks)
  app.route(
    '/api/rahz/espacos',
    criarRotasConexoesRahz({
      executarTransacao,
      executarTransacaoSistema,
      processarTarefaAgora: dependencias.processarTarefaAgora ?? processarTarefaAgora,
      buscarGraph: dependencias.buscarGraph,
      agora,
    }),
  )
  app.route(
    '/api/rahz/teste',
    criarRotasRahzTesteIntegracoes({
      entregarWebhook: (requisicao, env, executionCtx) =>
        Promise.resolve(rotasWebhooks.fetch(requisicao, env, executionCtx)),
      agora,
    }),
  )

  // Papel mínimo: rahz. Existe apenas em desenvolvimento ou teste; em qualquer outro ambiente devolve 404.
  app.post(
    '/api/admin/agendador/disparar',
    async (c, next) => {
      c.header('Cache-Control', 'no-store')
      if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
      }
      const contexto = c.get('contexto')
      if (!contexto || !papelAtendeMinimo(contexto.papel, 'rahz')) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } },
          403,
        )
      }
      return next()
    },
    zValidator('json', esquemaDisparoManualAgendador, (resultado, c) => {
      if (!resultado.success) {
        c.header('Cache-Control', 'no-store')
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhesValidacao(resultado.error),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const { gatilho } = c.req.valid('json')
      try {
        const resumo = await executarAgendador(c.env, { gatilho, agora: agora() })
        return c.json({ resultado: resumo }, 200)
      } catch (erro) {
        console.error(JSON.stringify({ rota: '/api/admin/agendador/disparar', codigo: extrairCodigoErroSeguro(erro) }))
        return c.json(
          { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível disparar o agendador.' } },
          503,
        )
      }
    },
  )

  // Papel mínimo: rahz. Mecanismos de prova do Sentry (FUN.11): só em desenvolvimento e teste; 404 em produção.
  app.post('/api/admin/operacao/erro-teste', (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const contexto = c.get('contexto')
    if (!contexto || !papelAtendeMinimo(contexto.papel, 'rahz')) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } },
        403,
      )
    }
    throw new Error('Erro controlado de prova na API.')
  })

  // Papel mínimo: rahz. Prova de captura do agendador no Sentry (FUN.11): só em desenvolvimento e teste; 404 em produção.
  app.post('/api/admin/operacao/erro-agendador-teste', (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const contexto = c.get('contexto')
    if (!contexto || !papelAtendeMinimo(contexto.papel, 'rahz')) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } },
        403,
      )
    }
    const erroControlado = new Error('Erro controlado de prova no agendador.')
    capturarErro(erroControlado, {
      origem: 'agendador',
      codigo: 'ERRO_PROVA_AGENDADOR',
      rota: '/api/admin/operacao/erro-agendador-teste',
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
      gatilho: 'hora',
    })
    return c.json({ ok: true, codigo: 'ERRO_PROVA_AGENDADOR' }, 200)
  })

  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404))
  app.onError((erro, c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto') as ContextoSessao | undefined
    const sessao = c.get('sessao') as SessaoAutenticada | undefined
    const codigo = extrairCodigoErroSeguro(erro)
    capturarErro(erro, {
      origem: 'http',
      codigo,
      rota: c.req.path,
      espacoId: contexto?.espacoId,
      usuarioId: contexto?.usuarioId ?? sessao?.usuario.id,
    })
    console.error(JSON.stringify({ rota: c.req.path, codigo }))
    return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível concluir o pedido.' } }, 500)
  })

  return app
}

const app = criarApp()

export type AppType = typeof app
export default app
