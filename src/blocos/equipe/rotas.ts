import { zValidator } from '@hono/zod-validator'
import { esquemaAlocacao, esquemaFimAlocacao } from '../../lib/alocacoes.ts'
import { listarAlocacoes, salvarAlocacao } from './alocacoes.ts'
import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { cadastrarPessoaEquipe, encerrarContratoEquipe, listarEquipe } from './servico.ts'
import {
  esquemaCadastrarEquipe,
  esquemaEncerrarContratoEquipe,
  esquemaParametroIdContrato,
} from './validacao.ts'

export type VariaveisRotasEquipe = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoEquipeComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

function formatarDetalhes(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function respostaValidacao(mensagem: string) {
  return (
    resultado: {
      success: boolean
      error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }
    },
    c: { json: (corpo: unknown, status: 400) => Response },
  ) => {
    if (!resultado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: resultado.error?.issues[0]?.message || mensagem,
            details: formatarDetalhes(resultado.error?.issues ?? []),
          },
        },
        400,
      )
    }
    return undefined
  }
}

function registrarErroSemDadoPessoal(
  rota: string,
  erro: unknown,
  contexto: ContextoSessao,
  contratoId?: string,
): void {
  const registro: Record<string, string> = {
    rota,
    codigo: extrairCodigoErroBanco(erro),
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
  }
  if (contratoId) registro.contratoId = contratoId
  console.error(JSON.stringify(registro))
}

export function criarRotasEquipe(dependencias: {
  executarTransacao: ExecutorTransacaoEquipeComEnv
  executarTransacaoLeitura?: ExecutorTransacaoEquipeComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasEquipe }>()
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao

  // Papel mínimo: dono. Lista contratos de equipe do espaço ativo em 1 única consulta SQL.
  rotas.get('/', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const dados = await listarEquipe(executar, contexto, { agora: dependencias.agora })
      return c.json(dados, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/equipe', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a equipe no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Cadastra contrato de equipe, pessoa (nova ou reaproveitada) e acesso em 1 transação.
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCadastrarEquipe, respostaValidacao('Verifique os dados informados.')),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)
      try {
        const resultado = await cadastrarPessoaEquipe(executar, contexto, dados, {
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ contrato: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/equipe', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível cadastrar na equipe no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Encerra contrato e acesso de equipe na mesma transação (dono mantém acesso).
  rotas.post(
    '/:id/encerrar',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdContrato, respostaValidacao('Identificador de contrato inválido.')),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const textoCorpo = await c.req.text()
      let corpoBruto: unknown = {}
      if (textoCorpo.trim().length > 0) {
        try {
          corpoBruto = JSON.parse(textoCorpo)
        } catch {
          return c.json(
            { error: { code: 'VALIDATION_FAILED', message: 'Corpo JSON inválido.' } },
            400,
          )
        }
      }
      const validado = esquemaEncerrarContratoEquipe.safeParse(corpoBruto)
      if (!validado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
              details: formatarDetalhes(validado.error.issues),
            },
          },
          400,
        )
      }

      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)
      try {
        const resultado = await encerrarContratoEquipe(executar, contexto, id, validado.data, {
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ contrato: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/equipe/:id/encerrar', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível encerrar o contrato no momento.' } },
          500,
        )
      }
    },
  )

  rotas.get('/alocacoes', exigirPapel('equipe'), async c => {
    c.header('Cache-Control', 'no-store')
    const executar: import('./servico.ts').ExecutorTransacaoEquipe = (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn)
    return c.json(await listarAlocacoes(executar, c.get('contexto')))
  })
  rotas.post('/alocacoes', exigirPapel('dono'), zValidator('json', esquemaAlocacao, respostaValidacao('Verifique a alocação.')), async c => {
    c.header('Cache-Control', 'no-store')
    const resultado = await salvarAlocacao((ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn), c.get('contexto'), c.req.valid('json'))
    return resultado.ok ? c.json(resultado.dados, 201) : c.json({error:{code:resultado.code,message:resultado.message,details:resultado.details}}, resultado.status)
  })
  rotas.patch('/alocacoes/:id', exigirPapel('dono'), zValidator('param', esquemaParametroIdContrato, respostaValidacao('Identificador inválido.')), zValidator('json', esquemaFimAlocacao, respostaValidacao('Verifique o fim.')), async c => {
    c.header('Cache-Control', 'no-store')
    const resultado = await salvarAlocacao((ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn), c.get('contexto'), c.req.valid('json'), c.req.valid('param').id)
    return resultado.ok ? c.json(resultado.dados) : c.json({error:{code:resultado.code,message:resultado.message,details:resultado.details}}, resultado.status)
  })
  return rotas
}
