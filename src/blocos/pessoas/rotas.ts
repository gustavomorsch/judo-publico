import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel, type EspacoDoUsuario } from '../nucleo/index.ts'
import type { FiltroListaPessoas } from './filtros.ts'
import { criarRotasObservacoes } from './observacoes-rotas.ts'
import { listarPessoasFiltradas } from './lista.ts'
import { apagarSegmento, criarSegmento, listarSegmentos } from './segmentos.ts'
import { buscarResponsavelPorTelefone, cadastrarCliente } from './cadastro-rapido.ts'
import type { EntradaCadastroRapido } from './validacao.ts'
import {
  atualizarRelacao,
  criarRelacao,
  familia,
  vincularDemoFamilia,
} from './relacoes.ts'
import {
  atualizar,
  atualizarCamposExtras,
  atualizarOrganizacao,
  buscarPorTelefone,
  criar,
  criarContatoOrganizacao,
  criarOrganizacao,
  listar,
  listarOrganizacoes,
  obter,
  obterOrganizacao,
  type FuncaoLigarOportunidadeCadastro,
  type FuncaoVincularPresencaCadastro,
} from './servico.ts'
import {
  esquemaAbrirVinculo,
  esquemaAtualizarCamposExtras,
  esquemaAtualizarOrganizacao,
  esquemaAtualizarPessoa,
  esquemaAtualizarRelacao,
  esquemaBuscaPessoas,
  esquemaCriarContatoOrganizacao,
  esquemaCriarOrganizacao,
  esquemaCriarPessoa,
  esquemaCriarRelacao,
  esquemaDemoAbrirVinculo,
  esquemaDemoEncerrarVinculo,
  esquemaDemoTrocarVinculo,
  esquemaEncerrarVinculo,
  esquemaListarAtivos,
  esquemaParametroIdOrganizacao,
  esquemaParametroIdPessoa,
  esquemaParametroRelacao,
  esquemaParametroVinculo,
  esquemaTrocarGrupo,
  esquemaVincularDemoFamilia,
  MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO,
} from './validacao.ts'
import {
  abrirVinculo,
  consultarLinhaDoTempoVinculosDemo,
  encerrarVinculo,
  listarAtivos,
  listarVinculosPessoa,
  ondeComecou,
  reabrirVinculo,
  trocarGrupo,
} from './vinculos.ts'

export type VariaveisRotasPessoas = {
  contexto: ContextoSessao
  espacoAtivo?: EspacoDoUsuario
}

export type ExecutorTransacaoComEnv = <T>(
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


function extrairMensagemErroVinculo(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  const erroMotivo = issues.find((issue) => issue.message === MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO)
  if (erroMotivo) return MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO
  return issues[0]?.message || 'Verifique os dados informados.'
}

function registrarErroSemDadoPessoal(
  rota: string,
  erro: unknown,
  contexto: ContextoSessao,
  pessoaId?: string,
): void {
  const registro: Record<string, string> = {
    rota,
    codigo: extrairCodigoErroBanco(erro),
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
  }
  if (pessoaId) {
    registro.pessoaId = pessoaId
  }
  console.error(JSON.stringify(registro))
}

export function criarRotasPessoas(dependencias: {
  executarTransacao: ExecutorTransacaoComEnv
  executarTransacaoLeitura?: ExecutorTransacaoComEnv
  filtrosExternos?: readonly FiltroListaPessoas[]
  aoVincularPresenca?: FuncaoVincularPresencaCadastro
  aoLigarOportunidade?: FuncaoLigarOportunidadeCadastro
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPessoas }>()

  // Papel mínimo: equipe. Lista pessoas do espaço ativo ou busca por telefone normalizado em E.164.
  rotas.route('/', criarRotasObservacoes(dependencias.executarTransacao))

  rotas.get(
    '/',
    exigirPapel('equipe'),
    zValidator('query', esquemaBuscaPessoas, (resultado, c) => {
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
      const { telefone, limite } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        if (telefone) {
          const resultado = await buscarPorTelefone(executar, contexto, telefone, limite)
          if (!resultado.ok) {
            return c.json(
              { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
              resultado.status,
            )
          }
          return c.json({ pessoas: resultado.dados }, 200)
        }

        const lista = await listar(executar, contexto, limite)
        return c.json({ pessoas: lista }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar pessoas no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Cria pessoa no espaço ativo (espaco_id vem só do contexto).
  rotas.post(
    '/',
    exigirPapel('equipe'),
    zValidator('json', esquemaCriarPessoa, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await criar(executar, contexto, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pessoa: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o cadastro no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Lista pessoas com vínculo ativo no fuso do espaço (com filtro opcional por grupoId).
  rotas.get(
    '/ativos',
    exigirPapel('equipe'),
    zValidator('query', esquemaListarAtivos, (resultado, c) => {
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
      const { grupoId } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await listarAtivos(executar, contexto, {
          grupoId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ ativos: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/ativos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar os ativos no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Cadastro rápido (PES.4): criança, responsável, relação e matrícula numa transação.
  rotas.post(
    '/cadastro-rapido',
    exigirPapel('equipe'),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      let corpo: unknown
      try {
        corpo = await c.req.json()
      } catch {
        return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
      }

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const blocoPresencaAtivo =
          !espacoAtivo?.blocosLigados || espacoAtivo.blocosLigados.includes('presenca')
        const resultado = await cadastrarCliente(executar, contexto, corpo as EntradaCadastroRapido, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
          aoVincularPresenca: blocoPresencaAtivo ? dependencias.aoVincularPresenca : undefined,
          aoLigarOportunidade: dependencias.aoLigarOportunidade,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/cadastro-rapido', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o cadastro no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Quem já tem o telefone no espaço e de quem é responsável (PES.4).
  rotas.get('/responsavel-por-telefone', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await buscarResponsavelPorTelefone(executar, contexto, c.req.query('telefone') ?? '')
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ responsaveis: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/pessoas/responsavel-por-telefone', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível consultar o telefone no momento.' } }, 500)
    }
  })

  // Papel mínimo: equipe. Lista pessoas do espaço ativo com busca e filtros combinados em 1 consulta SQL (PES.5).
  rotas.get(
    '/lista',
    exigirPapel('equipe'),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const espacoAtivo = c.get('espacoAtivo')
      const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarPessoasFiltradas(executar, contexto, c.req.query(), {
          blocosLigados: espacoAtivo?.blocosLigados ?? [],
          filtrosExternos: dependencias.filtrosExternos,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/lista', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar a lista de pessoas no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Listas salvas do espaço, com o que deixou de valer em cada uma (PES.10).
  rotas.get('/segmentos', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
    try {
      const resultado = await listarSegmentos((ctx, fn) => executarLeitura(c.env, ctx, fn), contexto, {
        blocosLigados: c.get('espacoAtivo')?.blocosLigados ?? [],
        filtrosExternos: dependencias.filtrosExternos,
        agora: dependencias.agora,
      })
      return c.json({ segmentos: resultado }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/pessoas/segmentos', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível consultar as listas salvas no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Salva os filtros como lista (PES.10).
  rotas.post('/segmentos', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    try {
      const resultado = await criarSegmento(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        corpo,
        {
          blocosLigados: c.get('espacoAtivo')?.blocosLigados ?? [],
          filtrosExternos: dependencias.filtrosExternos,
          agora: dependencias.agora,
        },
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ segmento: resultado.dados }, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/pessoas/segmentos', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível salvar a lista no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Apaga só a lista; nenhum cadastro muda (PES.10).
  rotas.delete('/segmentos/:id', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    try {
      const resultado = await apagarSegmento(
        (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
        contexto,
        c.req.param('id'),
      )
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ ok: true }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/pessoas/segmentos/:id', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível apagar a lista no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: equipe. Obtém pessoa do espaço ativo por ID (404 se fora do espaço).
  rotas.get(
    '/:id',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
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
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await obter(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pessoa: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar o cadastro no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Atualiza dados de pessoa do espaço ativo por ID.
  rotas.patch(
    '/:id',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarPessoa, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await atualizar(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pessoa: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar o cadastro no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Atualiza os campos adicionais declarados pelo pacote da pessoa no espaço ativo (NUC.11).
  rotas.patch(
    '/:id/campos-extras',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      let corpo: unknown
      try {
        corpo = await c.req.json()
      } catch {
        return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
      }

      const validado = esquemaAtualizarCamposExtras.safeParse(corpo)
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

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await atualizarCamposExtras(
          executar,
          contexto,
          id,
          validado.data.camposExtras,
          { pacoteId: espacoAtivo?.pacoteId },
        )
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/campos-extras', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar as informações adicionais no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Consulta responsáveis e irmãos da pessoa em uma única consulta SQL.
  rotas.get(
    '/:id/familia',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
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
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await familia(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ familia: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/familia', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar a família no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Cria vínculo de responsável para uma pessoa do espaço ativo.
  rotas.post(
    '/:id/relacoes',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaCriarRelacao, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await criarRelacao(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ relacao: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/relacoes', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar a relação no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Altera tipo ou marcações da relação, com troca atômica de contato principal e financeiro.
  rotas.patch(
    '/:id/relacoes/:relacaoId',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroRelacao, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarRelacao, (resultado, c) => {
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
      const { id, relacaoId } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await atualizarRelacao(executar, contexto, id, relacaoId, dados, {
          pacoteId: espacoAtivo?.pacoteId,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ relacao: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/relacoes/:relacaoId', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a relação no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Lista todos os vínculos da pessoa (abertos e encerrados).
  rotas.get(
    '/:id/vinculos',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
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
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await listarVinculosPessoa(executar, contexto, id, {
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ vinculos: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/vinculos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar os vínculos no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe. Informa o local do primeiro vínculo da pessoa.
  rotas.get(
    '/:id/onde-comecou',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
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
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await ondeComecou(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ ondeComecou: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/onde-comecou', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar o local inicial no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: equipe (decisão de 28/11, PES.4: a equipe também abre matrícula; encerrar, reabrir e trocar ficam com o dono).
  rotas.post(
    '/:id/vinculos',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAbrirVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await abrirVinculo(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/vinculos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível abrir o vínculo no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Reabre vínculo criando novo registro sem apagar o anterior.
  rotas.post(
    '/:id/vinculos/reabrir',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAbrirVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await reabrirVinculo(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/vinculos/reabrir', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível reabrir o vínculo no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Encerra vínculo exigindo motivo de saída.
  rotas.post(
    '/:id/vinculos/:vinculoId/encerrar',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaEncerrarVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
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
      const { id, vinculoId } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await encerrarVinculo(executar, contexto, id, vinculoId, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ vinculo: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/vinculos/:vinculoId/encerrar', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível encerrar o vínculo no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Troca vínculo de grupo na mesma data e transação.
  rotas.post(
    '/:id/vinculos/:vinculoId/trocar-grupo',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaTrocarGrupo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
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
      const { id, vinculoId } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await trocarGrupo(executar, contexto, id, vinculoId, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pessoas/:id/vinculos/:vinculoId/trocar-grupo', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível trocar o grupo no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasDemoVinculos(dependencias: {
  executarTransacao: ExecutorTransacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPessoas }>()

  // Papel mínimo: dono. Apenas desenvolvimento e teste (guarda de ambiente em app.ts e autorizacao.ts).
  rotas.post(
    '/abrir',
    exigirPapel('dono'),
    zValidator('json', esquemaDemoAbrirVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { pessoaId, grupoId, inicioEm } = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await abrirVinculo(
          executar,
          contexto,
          pessoaId,
          { grupoId, inicioEm },
          { pacoteId: espacoAtivo?.pacoteId, agora: dependencias.agora },
        )
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/vinculos/abrir', erro, contexto, pessoaId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível abrir o vínculo no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post(
    '/trocar',
    exigirPapel('dono'),
    zValidator('json', esquemaDemoTrocarVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { pessoaId, vinculoId, novoGrupoId, data, observacaoSaida } = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await trocarGrupo(
          executar,
          contexto,
          pessoaId,
          vinculoId,
          { novoGrupoId, data, observacaoSaida },
          { pacoteId: espacoAtivo?.pacoteId, agora: dependencias.agora },
        )
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/vinculos/trocar', erro, contexto, pessoaId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível trocar o grupo no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post(
    '/encerrar',
    exigirPapel('dono'),
    zValidator('json', esquemaDemoEncerrarVinculo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: extrairMensagemErroVinculo(resultado.error.issues),
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { pessoaId, vinculoId, motivoSaida, fimEm, observacaoSaida } = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await encerrarVinculo(
          executar,
          contexto,
          pessoaId,
          vinculoId,
          { motivoSaida, fimEm, observacaoSaida },
          { pacoteId: espacoAtivo?.pacoteId, agora: dependencias.agora },
        )
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ vinculo: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/vinculos/encerrar', erro, contexto, pessoaId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível encerrar o vínculo no momento.' } },
          500,
        )
      }
    },
  )

  rotas.get(
    '/:id/linha-do-tempo',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await consultarLinhaDoTempoVinculosDemo(executar, contexto, id, {
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/vinculos/:id/linha-do-tempo', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar a linha do tempo no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasDemoFamilia(dependencias: {
  executarTransacao: ExecutorTransacaoComEnv
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPessoas }>()

  // Papel mínimo: equipe. Apenas desenvolvimento e teste (guarda de ambiente em app.ts e autorizacao.ts).
  rotas.post(
    '/',
    exigirPapel('equipe'),
    zValidator('json', esquemaVincularDemoFamilia, (resultado, c) => {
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
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await vincularDemoFamilia(executar, contexto, dados, {
          pacoteId: espacoAtivo?.pacoteId,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/familia', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível vincular a família no momento.' } },
          500,
        )
      }
    },
  )

  rotas.get(
    '/:id',
    exigirPapel('equipe'),
    zValidator('param', esquemaParametroIdPessoa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pessoa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await familia(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ familia: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/familia/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar a família no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasOrganizacoes(dependencias: {
  executarTransacao: ExecutorTransacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPessoas }>()

  // Papel mínimo: dono. Lista organizações do espaço ativo com contagem de contatos.
  rotas.get('/', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const lista = await listarOrganizacoes(executar, contexto)
      return c.json({ organizacoes: lista }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/organizacoes', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as organizações no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Cria organização no espaço ativo (espaco_id vem só do contexto).
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarOrganizacao, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await criarOrganizacao(executar, contexto, dados, {
          pacoteId: espacoAtivo?.pacoteId,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ organizacao: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/organizacoes', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar a organização no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Obtém organização do espaço ativo com seus contatos.
  rotas.get(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOrganizacao, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de organização inválido.',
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
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await obterOrganizacao(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ organizacao: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/organizacoes/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar a organização no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Atualiza nome, tipo ou observação de organização do espaço ativo.
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOrganizacao, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de organização inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarOrganizacao, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await atualizarOrganizacao(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ organizacao: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/organizacoes/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a organização no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria contato vinculado à organização aplicando a regra de contato da PES.1.
  rotas.post(
    '/:id/contatos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOrganizacao, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de organização inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaCriarContatoOrganizacao, (resultado, c) => {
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
        const espacoAtivo = c.get('espacoAtivo')
        const resultado = await criarContatoOrganizacao(executar, contexto, id, dados, {
          pacoteId: espacoAtivo?.pacoteId,
          agora: dependencias.agora,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ contato: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/organizacoes/:id/contatos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o contato no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}
