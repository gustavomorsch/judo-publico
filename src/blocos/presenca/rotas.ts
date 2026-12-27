import { Hono } from 'hono'
import { z } from 'zod'
import type { PresencaEventoDto } from '../../lib/eventos.ts'
import type { PeriodoFrequencia } from '../../lib/frequencia.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel, papelAtendeMinimo } from '../nucleo/index.ts'
import {
  frequenciaGrupo,
  listarFrequenciaGrupos,
  obterResumoFrequenciaPessoa,
} from './frequencia.ts'
import { prepararDia } from '../../servidor/preparo-dia.ts'
import { listarCompromissosSemPresenca } from './pendentes.ts'
import { obterListaPresencaCompromisso } from './servico.ts'
import { obterVisitantePresenca } from './visitantes.ts'

export type VariaveisRotasPresenca = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoPresencaComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

const esquemaPeriodoQuery = z
  .object({
    inicio: z.string().trim().min(1).optional(),
    fim: z.string().trim().min(1).optional(),
  })
  .strict()

function extrairPeriodoQuery(
  inicio: string | undefined,
  fim: string | undefined,
): { ok: true; periodo: PeriodoFrequencia | undefined } | { ok: false; message: string } {
  const validado = esquemaPeriodoQuery.safeParse({ inicio, fim })
  if (!validado.success) {
    return { ok: false, message: 'Verifique os filtros informados.' }
  }
  const { inicio: ini, fim: f } = validado.data
  if (ini === undefined && f === undefined) return { ok: true, periodo: undefined }
  if (ini === undefined || f === undefined) {
    return { ok: false, message: 'Informe início e fim juntos.' }
  }
  return { ok: true, periodo: { inicio: ini, fim: f } }
}

export function criarRotasPresenca(dependencias: {
  executarTransacaoLeitura: ExecutorTransacaoPresencaComEnv
  agora?: () => Date
  // Vem do bloco de eventos pelo app: importar aqui fecharia um ciclo entre os blocos (EVT.4).
  listarEventosDoDia?: (tx: TransacaoNodePg, contexto: ContextoSessao, dia: string, agora: Date) => Promise<PresencaEventoDto[]>
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPresenca }>()

  rotas.get('/preparo-dia', exigirPapel('equipe'), async c => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const agora = dependencias.agora?.() ?? new Date()
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacaoLeitura(c.env, ctx, fn)
      const preparo = await prepararDia(executar, contexto, agora)
      const { listarEventosDoDia } = dependencias
      if (!listarEventosDoDia || !papelAtendeMinimo(contexto.papel, 'dono')) return c.json(preparo)
      try {
        const eventos = await executar(contexto, (tx) => listarEventosDoDia(tx, contexto, preparo.dia, agora))
        return c.json({ ...preparo, eventos })
      } catch (erro) {
        // Falha nos eventos não pode tirar do dono as listas de presença.
        console.error(JSON.stringify({ rota: '/api/presencas/preparo-dia', parte: 'eventos', codigo: extrairCodigoErroBanco(erro), espacoId: contexto.espacoId, usuarioId: contexto.usuarioId }))
        return c.json({ ...preparo, eventosIndisponiveis: true })
      }
    } catch {
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível preparar o dia.' } }, 500)
    }
  })

  // Papel mínimo: equipe. Devolve dados do compromisso e pessoas com vínculo ativo na data em 1 consulta SQL (PRE.2).
  rotas.get('/compromissos/:id', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const compromissoId = c.req.param('id')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await obterListaPresencaCompromisso(executar, contexto, compromissoId, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/compromissos/:id',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          compromissoId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a lista de presença.' } },
        500,
      )
    }
  })

  // Papel mínimo: equipe. Frequência do mês, média dos 3 meses anteriores e ausências seguidas da pessoa (PRE.7).
  rotas.get('/pessoas/:id/frequencia', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const pessoaId = c.req.param('id')
    const filtro = extrairPeriodoQuery(c.req.query('inicio'), c.req.query('fim'))
    if (!filtro.ok) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: filtro.message } }, 400)
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await obterResumoFrequenciaPessoa(executar, contexto, pessoaId, filtro.periodo, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/pessoas/:id/frequencia',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          pessoaId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a frequência.' } },
        500,
      )
    }
  })

  // Papel mínimo: equipe. Frequência média do período de todos os grupos visíveis ao usuário (PRE.7).
  rotas.get('/grupos/frequencia', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const filtro = extrairPeriodoQuery(c.req.query('inicio'), c.req.query('fim'))
    if (!filtro.ok) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: filtro.message } }, 400)
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await listarFrequenciaGrupos(executar, contexto, filtro.periodo, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/grupos/frequencia',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a frequência.' } },
        500,
      )
    }
  })

  // Papel mínimo: equipe. Frequência média do período de um grupo específico, sem visitantes (PRE.7).
  rotas.get('/grupos/:id/frequencia', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const grupoId = c.req.param('id')
    const filtro = extrairPeriodoQuery(c.req.query('inicio'), c.req.query('fim'))
    if (!filtro.ok) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: filtro.message } }, 400)
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await frequenciaGrupo(executar, contexto, grupoId, filtro.periodo, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/grupos/:id/frequencia',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          grupoId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a frequência.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Detalhe do visitante/experimental para pré-preencher o cadastro rápido (PRE.4).
  rotas.get('/visitantes/:id', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const presencaId = c.req.param('id')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await obterVisitantePresenca(executar, contexto, presencaId)
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/visitantes/:id',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          presencaId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar o registro do visitante.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Compromissos após a janela de correção da equipe sem nenhuma marcação (PRE.6).
  rotas.get('/sem-registro', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await listarCompromissosSemPresenca(executar, contexto, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/presencas/sem-registro',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as pendências.' } },
        500,
      )
    }
  })

  return rotas
}
