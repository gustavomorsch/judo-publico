import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { registrarRotasMensagens } from './rotas-mensagens.ts'
import {
  listarModelosMensagem,
  restaurarModeloMensagem,
  salvarModeloMensagem,
} from './servico.ts'
import { esquemaSalvarModelo, type EntradaSalvarModelo } from './validacao.ts'

export type VariaveisRotasComunicacao = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoComunicacaoComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

function registrarErroSemTexto(rota: string, erro: unknown, contexto: ContextoSessao): void {
  console.error(
    JSON.stringify({
      rota,
      codigo: extrairCodigoErroBanco(erro),
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
    }),
  )
}

export function criarRotasComunicacao(dependencias: {
  executarTransacao: ExecutorTransacaoComunicacaoComEnv
  executarTransacaoLeitura?: ExecutorTransacaoComunicacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasComunicacao }>()
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao

  // Papel mínimo: dono. Lista os modelos do pacote combinados com as personalizações do espaço ativo.
  rotas.get('/modelos', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await listarModelosMensagem(executar, contexto)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ modelos: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar os modelos no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Salva o texto personalizado de um modelo do pacote no espaço ativo.
  rotas.put('/modelos/:chave', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const chave = c.req.param('chave')
    let corpoBruto: unknown
    try {
      corpoBruto = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const corpoValidado = esquemaSalvarModelo.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Verifique os dados informados.',
          },
        },
        400,
      )
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await salvarModeloMensagem(
        executar,
        contexto,
        chave,
        corpoValidado.data as EntradaSalvarModelo,
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ modelo: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos/:chave', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível salvar o modelo no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Remove a personalização do espaço e restaura o texto do pacote.
  rotas.delete('/modelos/:chave', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const chave = c.req.param('chave')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await restaurarModeloMensagem(executar, contexto, chave)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ modelo: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos/:chave', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível restaurar o modelo no momento.' } },
        500,
      )
    }
  })

  registrarRotasMensagens(rotas, dependencias)

  return rotas
}
