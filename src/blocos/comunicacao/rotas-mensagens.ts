import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import {
  atualizarTextoMensagem,
  desfazerEnvioMensagem,
  listarMensagens,
  marcarMensagemEnviada,
  prepararMensagensTesteDemo,
} from './mensagens.ts'
import type { ExecutorTransacaoComunicacaoComEnv, VariaveisRotasComunicacao } from './rotas.ts'
import {
  esquemaAtualizarTextoMensagem,
  esquemaListarMensagens,
  esquemaMarcarMensagemEnviada,
  esquemaPrepararDemoMensagens,
  type EntradaAtualizarTextoMensagem,
  type EntradaMarcarMensagemEnviada,
  type EntradaPrepararDemoMensagens,
} from './validacao.ts'

function registrarErroSemDadosPessoais(rota: string, erro: unknown, contexto: ContextoSessao): void {
  console.error(
    JSON.stringify({
      rota,
      codigo: extrairCodigoErroBanco(erro),
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
    }),
  )
}

export function registrarRotasMensagens(
  rotas: Hono<{ Bindings: Bindings; Variables: VariaveisRotasComunicacao }>,
  dependencias: {
    executarTransacao: ExecutorTransacaoComunicacaoComEnv
    executarTransacaoLeitura?: ExecutorTransacaoComunicacaoComEnv
    agora?: () => Date
  },
): void {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const agora = dependencias.agora

  // Papel mínimo: dono. Lista mensagens preparadas ou enviadas do espaço ativo (aceita filtro opcional por origem).
  rotas.get('/mensagens', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const queryBruta: Record<string, string> = {}
    const situacao = c.req.query('situacao')
    const origem = c.req.query('origem')
    const limite = c.req.query('limite')
    if (situacao !== undefined) queryBruta.situacao = situacao
    if (origem !== undefined) queryBruta.origem = origem
    if (limite !== undefined) queryBruta.limite = limite

    const queryValidada = esquemaListarMensagens.safeParse(queryBruta)
    if (!queryValidada.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: queryValidada.error.issues[0]?.message || 'Filtros inválidos.',
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)

    try {
      const resultado = await listarMensagens(executar, contexto, queryValidada.data)
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemDadosPessoais('/api/comunicacao/mensagens', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as mensagens no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Permite ajustar o texto final da mensagem antes do envio.
  rotas.patch('/mensagens/:id', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const id = c.req.param('id')

    let corpoBruto: unknown
    try {
      corpoBruto = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }

    const corpoValidado = esquemaAtualizarTextoMensagem.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Escreva o texto da mensagem.',
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await atualizarTextoMensagem(
        executar,
        contexto,
        id,
        corpoValidado.data as EntradaAtualizarTextoMensagem,
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ mensagem: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadosPessoais('/api/comunicacao/mensagens/:id', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível salvar o texto no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Marca a mensagem como enviada (opcionalmente salvando o texto ajustado no mesmo ato).
  rotas.post('/mensagens/:id/enviar', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const id = c.req.param('id')

    let corpoBruto: unknown = {}
    const textoCorpo = await c.req.text()
    if (textoCorpo.trim().length > 0) {
      try {
        corpoBruto = JSON.parse(textoCorpo)
      } catch {
        return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
      }
    }

    const corpoValidado = esquemaMarcarMensagemEnviada.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Verifique o texto da mensagem.',
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await marcarMensagemEnviada(
        executar,
        contexto,
        id,
        corpoValidado.data as EntradaMarcarMensagemEnviada,
        { agora },
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ mensagem: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadosPessoais('/api/comunicacao/mensagens/:id/enviar', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível marcar a mensagem como enviada.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Desfaz a marcação de enviada dentro da janela de 10 segundos.
  rotas.post('/mensagens/:id/desfazer', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const id = c.req.param('id')

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await desfazerEnvioMensagem(executar, contexto, id, { agora })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ mensagem: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadosPessoais('/api/comunicacao/mensagens/:id/desfazer', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível desfazer o envio no momento.' } },
        500,
      )
    }
  })
}

// Rota de demonstração (somente desenvolvimento e teste): prepara 5 mensagens de teste para o fluxo assistido.
export function criarRotasDemoMensagens(dependencias: {
  executarTransacao: ExecutorTransacaoComunicacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasComunicacao }>()

  rotas.post('/preparar', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')

    let corpoBruto: unknown = {}
    const textoCorpo = await c.req.text()
    if (textoCorpo.trim().length > 0) {
      try {
        corpoBruto = JSON.parse(textoCorpo)
      } catch {
        return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
      }
    }

    const corpoValidado = esquemaPrepararDemoMensagens.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Parâmetros de teste inválidos.',
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await prepararMensagensTesteDemo(
        executar,
        contexto,
        corpoValidado.data as EntradaPrepararDemoMensagens,
        { agora: dependencias.agora },
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 201)
    } catch (erro) {
      registrarErroSemDadosPessoais('/api/demo/mensagens/preparar', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível preparar as mensagens de teste.' } },
        500,
      )
    }
  })

  return rotas
}
