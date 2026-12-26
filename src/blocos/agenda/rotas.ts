import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { z } from 'zod'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import {
  cancelarCompromisso,
  criarCompromissoExtra,
  remarcarCompromisso,
  type ResultadoAcaoCompromisso,
} from './acoes-compromisso.ts'
import {
  apagarExcecaoLocal,
  criarExcecaoLocal,
  definirLocalizacao,
  ignorarFeriado,
  obterCalendario,
  respeitarFeriado,
} from './calendario.ts'
import { listarSemanaAgenda } from './compromissos.ts'
import {
  atualizarGrupo,
  atualizarLocal,
  criarGrupo,
  criarLocal,
  encerrarGrupo,
  listarGrupos,
  listarLocais,
  listarOrganizacoesParaLocais,
} from './servico.ts'
import {
  esquemaAtualizarLocal,
  esquemaCancelarCompromisso,
  esquemaConsultaCalendario,
  esquemaCriarCompromissoExtra,
  esquemaCriarExcecaoLocal,
  esquemaLocalizacaoEspaco,
  esquemaParametroDataFeriado,
  esquemaParametroIdExcecao,
  esquemaParametroIdCompromisso,
  esquemaRemarcarCompromisso,
  esquemaCriarGrupo,
  esquemaCriarLocal,
  esquemaListarGrupos,
  esquemaListarLocais,
  esquemaParametroIdGrupo,
  esquemaParametroIdLocal,
  esquemaPatchGrupo,
  esquemaSemanaAgenda,
  MENSAGEM_ESCOLHA_UM_DIA,
} from './validacao.ts'

export type VariaveisRotasAgenda = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoAgendaComEnv = <T>(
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

function extrairMensagemValidacaoGrupo(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  const erroDias = issues.find((issue) => issue.message === MENSAGEM_ESCOLHA_UM_DIA)
  if (erroDias) return MENSAGEM_ESCOLHA_UM_DIA
  return issues[0]?.message || 'Verifique os dados informados.'
}

function registrarErroSemDadoPessoal(
  rota: string,
  erro: unknown,
  contexto: ContextoSessao,
  registroId?: string,
): void {
  const registro: Record<string, string> = {
    rota,
    codigo: extrairCodigoErroBanco(erro),
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
  }
  if (registroId) {
    registro.registroId = registroId
  }
  console.error(JSON.stringify(registro))
}

export function criarRotasAgenda(dependencias: {
  executarTransacao: ExecutorTransacaoAgendaComEnv
  agora?: () => Date
}) {
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAgenda }>()

  // Papel mínimo: equipe. Lista locais do espaço ativo (apenas ativos por padrão) com gruposAtivos.
  rotas.get(
    '/',
    exigirPapel('equipe'),
    zValidator('query', esquemaListarLocais, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os filtros informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const { incluirInativos, organizacaoId } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const lista = await listarLocais(executar, contexto, {
          incluirInativos,
          organizacaoId,
          agora: obterAgora(),
        })
        return c.json({ locais: lista }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/locais', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar os locais no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Lista somente id e nome das organizações do espaço ativo para o formulário.
  rotas.get('/organizacoes', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const lista = await listarOrganizacoesParaLocais(executar, contexto)
      return c.json({ organizacoes: lista }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/locais/organizacoes', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as organizações no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Cria local no espaço ativo (espaco_id vem só do contexto).
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarLocal, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarLocal(executar, contexto, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ local: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/locais', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o local no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Edita dados, desativa (ativo: false) ou reativa (ativo: true) um local do espaço ativo.
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdLocal, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de local inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarLocal, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await atualizarLocal(executar, contexto, id, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ local: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/locais/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar o local no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasGrupos(dependencias: {
  executarTransacao: ExecutorTransacaoAgendaComEnv
  agora?: () => Date
}) {
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAgenda }>()

  // Papel mínimo: equipe. Lista grupos ativos por padrão (ou todos com incluirEncerrados=true).
  rotas.get(
    '/',
    exigirPapel('equipe'),
    zValidator('query', esquemaListarGrupos, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os filtros informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const { incluirEncerrados } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const lista = await listarGrupos(executar, contexto, {
          incluirEncerrados,
          agora: obterAgora(),
        })
        return c.json({ grupos: lista }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/grupos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar os registros no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria grupo no espaço ativo e grava evento agenda.grupo_criado.
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarGrupo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemValidacaoGrupo(resultado.error.issues),
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarGrupo(executar, contexto, dados, { agora: obterAgora() })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ grupo: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/grupos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o registro no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Edita grupo ativo ou encerra ({ encerrar: true, fimEm? }).
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdGrupo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de registro inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaPatchGrupo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemValidacaoGrupo(resultado.error.issues),
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = 'encerrar' in dados
          ? await encerrarGrupo(executar, contexto, id, { fimEm: dados.fimEm }, { agora: obterAgora() })
          : await atualizarGrupo(executar, contexto, id, dados, { agora: obterAgora() })

        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ grupo: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/grupos/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar o registro no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasSemanaAgenda(dependencias: {
  executarTransacao: ExecutorTransacaoAgendaComEnv
  agora?: () => Date
}) {
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAgenda }>()

  // Papel mínimo: equipe. Devolve os compromissos da semana (segunda a domingo no fuso do espaço) em uma consulta.
  rotas.get(
    '/semana',
    exigirPapel('equipe'),
    zValidator('query', esquemaSemanaAgenda, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os filtros informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      const contexto = c.get('contexto')
      const { inicio, grupoId } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resposta = await listarSemanaAgenda(executar, contexto, {
          inicio,
          grupoId,
          agora: obterAgora(),
        })
        if (!resposta) {
          return c.json(
            { error: { code: 'NOT_FOUND', message: 'Espaço não encontrado.' } },
            404,
          )
        }
        return c.json(resposta, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/agenda/semana', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar a agenda no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

// AGD.5 e EQP.2: dono/rahz ou titular vigente, revalidado no serviço e na RLS.
export function criarRotasCompromissos(dependencias: { executarTransacao: ExecutorTransacaoAgendaComEnv; agora?: () => Date }) {
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAgenda }>()

  function validarJson<T extends z.ZodTypeAny>(esquema: T) {
    return zValidator('json', esquema, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os dados informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    })
  }

  const validarParametroId = zValidator('param', esquemaParametroIdCompromisso, (resultado, c) => {
    if (!resultado.success) {
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Identificador de registro inválido.', details: formatarDetalhes(resultado.error.issues) } },
        400,
      )
    }
    return undefined
  })

  function responder<T>(
    c: { json: (corpo: unknown, status: 200 | 201 | 400 | 403 | 404 | 409) => Response },
    resultado: ResultadoAcaoCompromisso<T>,
    statusOk: 200 | 201,
  ): Response {
    if (!resultado.ok) {
      return c.json({ error: { code: resultado.code, message: resultado.message, details: resultado.details } }, resultado.status)
    }
    return c.json(resultado.dados, statusOk)
  }

  // Papel mínimo: equipe, com titular vigente validado no serviço. Cria uma aula extra de um grupo ativo.
  rotas.post('/', exigirPapel('equipe'), validarJson(esquemaCriarCompromissoExtra), async (c) => {
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      return responder(c, await criarCompromissoExtra(executar, contexto, c.req.valid('json'), { agora: obterAgora() }), 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/agenda/compromissos', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar no momento.' } }, 500)
    }
  })

  // Papel mínimo: equipe, com titular vigente validado no serviço. Cancela uma aula prevista com um motivo do pacote.
  rotas.post('/:id/cancelar', exigirPapel('equipe'), validarParametroId, validarJson(esquemaCancelarCompromisso), async (c) => {
    const contexto = c.get('contexto')
    const { id } = c.req.valid('param')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      return responder(c, await cancelarCompromisso(executar, contexto, id, c.req.valid('json'), { agora: obterAgora() }), 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/agenda/compromissos/:id/cancelar', erro, contexto, id)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível cancelar no momento.' } }, 500)
    }
  })

  // Papel mínimo: equipe, com titular vigente validado no serviço. Remarca: cancela a original ("remarcada") e cria a aula extra ligada a ela.
  rotas.post('/:id/remarcar', exigirPapel('equipe'), validarParametroId, validarJson(esquemaRemarcarCompromisso), async (c) => {
    const contexto = c.get('contexto')
    const { id } = c.req.valid('param')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      return responder(c, await remarcarCompromisso(executar, contexto, id, c.req.valid('json'), { agora: obterAgora() }), 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/agenda/compromissos/:id/remarcar', erro, contexto, id)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível remarcar no momento.' } }, 500)
    }
  })

  return rotas
}

export function criarRotasCalendario(dependencias: {
  executarTransacao: ExecutorTransacaoAgendaComEnv
  agora?: () => Date
}) {
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAgenda }>()

  const validar = <Alvo extends 'json' | 'param' | 'query', Esquema extends z.ZodType>(alvo: Alvo, esquema: Esquema) =>
    zValidator(alvo, esquema, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os dados informados.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    })

  // Papel mínimo: dono. Feriados e períodos do ano (padrão: o ano atual no fuso do espaço).
  rotas.get('/', exigirPapel('dono'), validar('query', esquemaConsultaCalendario), async (c) => {
    const contexto = c.get('contexto')
    try {
      const calendario = await obterCalendario(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        { ano: c.req.valid('query').ano, agora: obterAgora() },
      )
      return c.json({ calendario }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/calendario', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar o calendário no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. Estado e cidade do espaço, que definem quais feriados valem.
  rotas.put('/localizacao', exigirPapel('dono'), validar('json', esquemaLocalizacaoEspaco), async (c) => {
    const contexto = c.get('contexto')
    try {
      const localizacao = await definirLocalizacao(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        c.req.valid('json'),
        { agora: obterAgora() },
      )
      return c.json({ localizacao }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/calendario/localizacao', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. Cadastra férias, recesso ou horário especial. O "sem aula" cancela o que estava previsto.
  rotas.post('/excecoes', exigirPapel('dono'), validar('json', esquemaCriarExcecaoLocal), async (c) => {
    const contexto = c.get('contexto')
    try {
      const resultado = await criarExcecaoLocal(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        c.req.valid('json'),
      )
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/calendario/excecoes', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. Apaga o período e devolve à agenda o que ele cancelou.
  rotas.delete('/excecoes/:id', exigirPapel('dono'), validar('param', esquemaParametroIdExcecao), async (c) => {
    const contexto = c.get('contexto')
    const { id } = c.req.valid('param')
    try {
      const resultado = await apagarExcecaoLocal(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        id,
        { agora: obterAgora() },
      )
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/calendario/excecoes/:id', erro, contexto, id)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível apagar no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. "Temos aula neste feriado", por data e para o espaço inteiro.
  rotas.put(
    '/feriados-ignorados/:data',
    exigirPapel('dono'),
    validar('param', esquemaParametroDataFeriado),
    async (c) => {
      const contexto = c.get('contexto')
      try {
        const resultado = await ignorarFeriado(
          (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
          contexto,
          c.req.valid('param').data,
          { agora: obterAgora() },
        )
        if (!resultado.ok) {
          return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/calendario/feriados-ignorados/:data', erro, contexto)
        return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar no momento.' } }, 500)
      }
    },
  )

  // Papel mínimo: dono. Desfaz a marcação: o feriado volta a valer.
  rotas.delete(
    '/feriados-ignorados/:data',
    exigirPapel('dono'),
    validar('param', esquemaParametroDataFeriado),
    async (c) => {
      const contexto = c.get('contexto')
      try {
        const dados = await respeitarFeriado(
          (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
          contexto,
          c.req.valid('param').data,
          { agora: obterAgora() },
        )
        return c.json(dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/calendario/feriados-ignorados/:data', erro, contexto)
        return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar no momento.' } }, 500)
      }
    },
  )

  return rotas
}
