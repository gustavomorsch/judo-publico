import { desfazerGraduacao, esquemaHistoricoGraduacao, esquemaIdGraduacao, esquemaLoteGraduacao, esquemaPreparacaoGraduacao, historicoGraduacao, prepararGraduacao, registrarGraduacaoLote } from './graduacao.ts'
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { listarCriterios, salvarCriterio } from './criterios.ts'
import { confirmarElegibilidade, montarElegibilidade } from './elegibilidade.ts'
import { atualizarNivel, listarNiveis, reordenarNiveis } from './servico.ts'
import {
  esquemaAtualizarNivel,
  esquemaConfirmarElegibilidade,
  esquemaCriterioNivel,
  esquemaListarNiveis,
  esquemaMontarElegibilidade,
  esquemaParametroIdNivel,
  esquemaReordenarNiveis,
} from './validacao.ts'

export type VariaveisRotasNiveis = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoNiveisComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

function formatarDetalhes(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string[]> {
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
    resultado: { success: boolean; error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> } },
    c: { json: (corpo: unknown, status: 400) => Response },
  ) => {
    if (!resultado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: mensagem,
            details: formatarDetalhes(resultado.error?.issues ?? []),
          },
        },
        400,
      )
    }
    return undefined
  }
}

function registrarErroSemDadoPessoal(rota: string, erro: unknown, contexto: ContextoSessao, registroId?: string): void {
  const registro: Record<string, string> = {
    rota,
    codigo: extrairCodigoErroBanco(erro),
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
  }
  if (registroId) registro.registroId = registroId
  console.error(JSON.stringify(registro))
}

export function criarRotasNiveis(dependencias: { executarTransacao: ExecutorTransacaoNiveisComEnv; agora?: () => Date }) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasNiveis }>()

  const executar = (c: { env: Bindings }) => <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => dependencias.executarTransacao(c.env, ctx, fn)
  const lerAgora = () => dependencias.agora?.() ?? new Date()
  rotas.get('/graduacoes', exigirPapel('equipe'), zValidator('query', esquemaPreparacaoGraduacao, respostaValidacao('Verifique os filtros.')), async (c) => {
    try {
      const resultado = await prepararGraduacao(executar(c), c.get('contexto'), c.req.valid('query'), lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/graduacoes', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar a graduação.' } }, 500)
    }
  })
  rotas.get('/pessoas/:id/progressoes', exigirPapel('equipe'), zValidator('param', esquemaIdGraduacao, respostaValidacao('Identificador inválido.')), zValidator('query', esquemaHistoricoGraduacao, respostaValidacao('Página inválida.')), async (c) => {
    try {
      const resultado = await historicoGraduacao(executar(c), c.get('contexto'), c.req.valid('param').id, c.req.valid('query').pagina, lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/pessoas/:id/progressoes', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar o histórico.' } }, 500)
    }
  })
  rotas.post('/graduacoes', exigirPapel('dono'), zValidator('json', esquemaLoteGraduacao, respostaValidacao('Verifique a seleção e a data.')), async (c) => {
    try {
      const resultado = await registrarGraduacaoLote(executar(c), c.get('contexto'), c.req.valid('json'), lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/graduacoes', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível registrar a graduação. Recarregue o histórico antes de tentar novamente.' } }, 500)
    }
  })
  rotas.post('/progressoes/:id/desfazer', exigirPapel('dono'), zValidator('param', esquemaIdGraduacao, respostaValidacao('Identificador inválido.')), async (c) => {
    try {
      const resultado = await desfazerGraduacao(executar(c), c.get('contexto'), c.req.valid('param').id, lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/progressoes/:id/desfazer', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível desfazer. Recarregue o histórico antes de tentar novamente.' } }, 500)
    }
  })

  // Lista de elegibilidade (NIV.3). Papel mínimo equipe; o banco limita a equipe aos grupos em que é titular.
  rotas.get('/elegibilidade', exigirPapel('equipe'), zValidator('query', esquemaMontarElegibilidade, respostaValidacao('Escolha uma data válida.')), async (c) => {
    try {
      const resultado = await montarElegibilidade(executar(c), c.get('contexto'), c.req.valid('query'), lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/elegibilidade', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível montar a lista.' } }, 500)
    }
  })
  rotas.post('/elegibilidade', exigirPapel('equipe'), zValidator('json', esquemaConfirmarElegibilidade, respostaValidacao('Confira a data e as pessoas marcadas.')), async (c) => {
    try {
      const resultado = await confirmarElegibilidade(executar(c), c.get('contexto'), c.req.valid('json'), lerAgora())
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json(resultado.dados, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/elegibilidade', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível confirmar a lista. Atualize a lista antes de tentar de novo.' } }, 500)
    }
  })
  rotas.get('/criterios', exigirPapel('dono'), async (c) => {
    try {
      const resultado = await listarCriterios(executar(c), c.get('contexto'))
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json({ criterios: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/criterios', erro, c.get('contexto'))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar os critérios.' } }, 500)
    }
  })
  rotas.put('/:id/criterio', exigirPapel('dono'), zValidator('param', esquemaParametroIdNivel, respostaValidacao('Identificador de nível inválido.')), zValidator('json', esquemaCriterioNivel, respostaValidacao('Confira os valores do critério.')), async (c) => {
    try {
      const resultado = await salvarCriterio(executar(c), c.get('contexto'), c.req.valid('param').id, c.req.valid('json'))
      if (!resultado.ok) return c.json({ error: resultado }, resultado.status)
      return c.json({ criterio: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/niveis/:id/criterio', erro, c.get('contexto'), c.req.valid('param').id)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar o critério.' } }, 500)
    }
  })

  // Papel mínimo: equipe. Lista os níveis do espaço ativo em ordem (só os ativos, salvo incluirInativos=true).
  rotas.get(
    '/',
    exigirPapel('equipe'),
    zValidator('query', esquemaListarNiveis, respostaValidacao('Verifique os filtros informados.')),
    async (c) => {
      const contexto = c.get('contexto')
      const { incluirInativos } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)
      try {
        const lista = await listarNiveis(executar, contexto, { incluirInativos })
        return c.json({ niveis: lista }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/niveis', erro, contexto)
        return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar os níveis no momento.' } }, 500)
      }
    },
  )

  // Papel mínimo: dono. Grava a nova ordem de uma escala inteira.
  rotas.put(
    '/ordem',
    exigirPapel('dono'),
    zValidator('json', esquemaReordenarNiveis, respostaValidacao('Verifique a ordem informada.')),
    async (c) => {
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)
      try {
        const resultado = await reordenarNiveis(executar, contexto, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ niveis: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/niveis/ordem', erro, contexto)
        return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar a ordem no momento.' } }, 500)
      }
    },
  )

  // Papel mínimo: dono. Desativa (ativo: false) ou reativa (ativo: true) um nível do espaço ativo.
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdNivel, respostaValidacao('Identificador de nível inválido.')),
    zValidator('json', esquemaAtualizarNivel, respostaValidacao('Verifique os dados informados.')),
    async (c) => {
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)
      try {
        const resultado = await atualizarNivel(executar, contexto, id, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ nivel: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/niveis/:id', erro, contexto, id)
        return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível atualizar o nível no momento.' } }, 500)
      }
    },
  )

  return rotas
}
