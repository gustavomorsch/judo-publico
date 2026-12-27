import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import {
  criarAssinatura,
  listarAssinaturasACobrar,
  listarAssinaturasVinculo,
  obterPlanoEPagamentoPessoa,
  sincronizarAssinaturasPorEventosVinculoNoBanco,
  trocarPlanoAssinatura,
} from './assinaturas.ts'
import {
  listarAtrasos,
  obterHistoricoAcordosCobranca,
  registrarAcordo,
} from './acordos.ts'
import { conferirPendenciaProvedor } from './aviso-provedor.ts'
import {
  cancelarCobranca,
  criarCobranca,
  criarCobrancaAvulsa,
  desfazerRecebimento,
  listarCobrancas,
  listarCobrancasMes,
  obterCobranca,
  obterTotalEmAberto,
  registrarRecebimento,
} from './cobrancas.ts'
import { gerarCobrancasDoEspacoNoBanco } from './geracao-cobrancas.ts'
import { prepararLembretesPagamentoDoEspacoNoBanco } from './lembretes-pagamento.ts'
import type { OuvinteCobranca } from './referencias.ts'
import {
  atualizarPausa,
  atualizarRegraPeriodo,
  criarPausa,
  criarRegraPeriodo,
  listarPausasAssinatura,
  listarPausasEspaco,
  listarRegrasPeriodo,
} from './ferias-pausas.ts'
import {
  atualizarDesconto,
  atualizarOferta,
  criarDesconto,
  criarOferta,
  listarDescontos,
  listarOfertas,
  obterOferta,
  registrarPrecoOferta,
} from './servico.ts'
import {
  esquemaAtualizarDesconto,
  esquemaAtualizarOferta,
  esquemaAtualizarPausa,
  esquemaAtualizarRegraPeriodo,
  esquemaCancelarCobranca,
  esquemaConferirPendencia,
  esquemaConsultaAssinaturasACobrarQuery,
  esquemaConsultaDataOfertaQuery,
  esquemaConsultaEmAbertoCobrancasQuery,
  esquemaCriarAssinatura,
  esquemaCriarCobranca,
  esquemaCriarCobrancaAvulsa,
  esquemaCriarDesconto,
  esquemaCriarOferta,
  esquemaCriarPausa,
  esquemaCriarRegraPeriodo,
  esquemaDemoGerarCobrancas,
  esquemaDemoPrepararLembretes,
  esquemaDemoTrocarPlanoAssinatura,
  esquemaListarAssinaturasPessoaQuery,
  esquemaListarCobrancasMesQuery,
  esquemaListarCobrancasQuery,
  esquemaListarDescontosQuery,
  esquemaListarOfertasQuery,
  esquemaListarPausasQuery,
  esquemaListarRegrasPeriodoQuery,
  esquemaParametroDesfazerRecebimento,
  esquemaParametroIdAssinatura,
  esquemaParametroIdCobranca,
  esquemaParametroIdDesconto,
  esquemaParametroIdOferta,
  esquemaParametroIdPausa,
  esquemaParametroIdRegraPeriodo,
  esquemaParametroIdVinculoAssinatura,
  esquemaRegistrarAcordo,
  esquemaRegistrarPrecoOferta,
  esquemaRegistrarRecebimento,
  esquemaTrocarPlanoAssinatura,
} from './validacao.ts'

export type VariaveisRotasDinheiro = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoDinheiroComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoSistemaDinheiroComEnv = <T>(
  env: Bindings | undefined,
  espacoId: string,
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

export function criarRotasDinheiro(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  agora?: () => Date
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Lista ofertas do espaço ativo com preço vigente e próximo reajuste.
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarOfertasQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { incluirInativas, data } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarOfertas(executar, contexto, {
          incluirInativas,
          data,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ ofertas: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/ofertas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as ofertas no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Detalha uma oferta com histórico de preços e preço vigente na data.
  rotas.get(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOferta, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de oferta inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('query', esquemaConsultaDataOfertaQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { data } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await obterOferta(executar, contexto, id, {
          data,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ oferta: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/ofertas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar a oferta no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria oferta com preço inicial no espaço ativo.
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarOferta, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarOferta(executar, contexto, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ oferta: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/ofertas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar a oferta no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Edita nome, local, faixa etária ou desativa/reativa uma oferta.
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOferta, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de oferta inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarOferta, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await atualizarOferta(executar, contexto, id, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ oferta: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/ofertas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a oferta no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Registra um novo preço (reajuste com vigência a partir de valeDesde).
  rotas.post(
    '/:id/precos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdOferta, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de oferta inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaRegistrarPrecoOferta, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await registrarPrecoOferta(executar, contexto, id, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/ofertas/:id/precos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível registrar o preço no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasDescontos(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Lista descontos e bolsas do espaço ativo.
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarDescontosQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { incluirInativos } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarDescontos(executar, contexto, { incluirInativos })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ descontos: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/descontos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar os descontos no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria um desconto ou bolsa no espaço ativo.
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarDesconto, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarDesconto(executar, contexto, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ desconto: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/descontos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar o desconto no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Desativa ou reativa um desconto (somente o campo ativo).
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdDesconto, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de desconto inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarDesconto, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await atualizarDesconto(executar, contexto, id, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ desconto: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/descontos/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar o desconto no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasDemoAssinaturas(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  executarTransacaoSistema: ExecutorTransacaoSistemaDinheiroComEnv
  agora?: () => Date
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Apenas desenvolvimento e teste (guarda de ambiente em app.ts e autorizacao.ts).
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarAssinatura, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarAssinatura(executar, contexto, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ assinatura: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/assinaturas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível criar a assinatura no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post(
    '/trocar',
    exigirPapel('dono'),
    zValidator('json', esquemaDemoTrocarPlanoAssinatura, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { assinaturaId, ...entrada } = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await trocarPlanoAssinatura(executar, contexto, assinaturaId, entrada, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/assinaturas/trocar', erro, contexto, assinaturaId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível trocar a assinatura no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post('/sincronizar', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const resumo = await dependencias.executarTransacaoSistema(
        c.env,
        contexto.espacoId,
        (tx) =>
          sincronizarAssinaturasPorEventosVinculoNoBanco(tx, contexto.espacoId, {
            agora: obterAgora(),
          }),
      )
      return c.json({ sincronizacao: resumo }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/demo/assinaturas/sincronizar', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível sincronizar as assinaturas no momento.' } },
        500,
      )
    }
  })

  rotas.get(
    '/a-cobrar',
    exigirPapel('dono'),
    zValidator('query', esquemaConsultaAssinaturasACobrarQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { data } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarAssinaturasACobrar(executar, contexto, {
          dataReferencia: data,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/assinaturas/a-cobrar', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar as assinaturas a cobrar.' } },
          500,
        )
      }
    },
  )

  rotas.get(
    '/vinculo/:vinculoId',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdVinculoAssinatura, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de vínculo inválido.',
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
      const { vinculoId } = c.req.valid('param')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarAssinaturasVinculo(executar, contexto, vinculoId)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ assinaturas: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/assinaturas/vinculo/:vinculoId', erro, contexto, vinculoId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar as assinaturas do vínculo.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasDemoCobrancas(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  executarTransacaoSistema: ExecutorTransacaoSistemaDinheiroComEnv
  agora?: () => Date
  ouvinte?: OuvinteCobranca
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Apenas desenvolvimento e teste (guarda de ambiente em app.ts e autorizacao.ts).
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarCobrancasQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { pagadorId, situacao, somenteEmAtraso } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarCobrancas(executar, contexto, {
          pagadorId,
          situacao,
          somenteEmAtraso,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as cobranças no momento.' } },
          500,
        )
      }
    },
  )

  rotas.get(
    '/em-aberto',
    exigirPapel('dono'),
    zValidator('query', esquemaConsultaEmAbertoCobrancasQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { pagadorId } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await obterTotalEmAberto(executar, contexto, {
          pagadorId,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ resumoEmAberto: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas/em-aberto', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível consultar o total em aberto.' } },
          500,
        )
      }
    },
  )

  rotas.get(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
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
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await obterCobranca(executar, contexto, id, { agora: obterAgora() })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ cobranca: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar a cobrança no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post('/gerar', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const texto = await c.req.text()
    let corpoBruto: unknown = {}
    if (texto.trim().length > 0) {
      try {
        corpoBruto = JSON.parse(texto)
      } catch {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Corpo JSON inválido.',
            },
          },
          400,
        )
      }
    }

    const validado = esquemaDemoGerarCobrancas.safeParse(corpoBruto)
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
      const resumo = await dependencias.executarTransacaoSistema(
        c.env,
        contexto.espacoId,
        (tx) =>
          gerarCobrancasDoEspacoNoBanco(tx, contexto.espacoId, {
            agora: obterAgora(),
            dataReferencia: validado.data.data,
          }),
      )
      return c.json({ geracao: resumo }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/demo/cobrancas/gerar', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível gerar as cobranças no momento.' } },
        500,
      )
    }
  })

  // Rota de demonstração (somente desenvolvimento e teste, DIN.15): dispara a rotina de lembretes com data opcional.
  rotas.post('/lembretes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const texto = await c.req.text()
    let corpoBruto: unknown = {}
    if (texto.trim().length > 0) {
      try {
        corpoBruto = JSON.parse(texto)
      } catch {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Corpo JSON inválido.',
            },
          },
          400,
        )
      }
    }

    const validado = esquemaDemoPrepararLembretes.safeParse(corpoBruto)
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
      const resumo = await dependencias.executarTransacaoSistema(
        c.env,
        contexto.espacoId,
        (tx) =>
          prepararLembretesPagamentoDoEspacoNoBanco(tx, contexto.espacoId, {
            agora: obterAgora(),
            dataReferencia: validado.data.data,
          }),
      )
      return c.json({ lembretes: resumo }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/demo/cobrancas/lembretes', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível preparar os lembretes no momento.' } },
        500,
      )
    }
  })

  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarCobranca, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarCobranca(executar, contexto, dados, { agora: obterAgora() })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ cobranca: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível criar a cobrança no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post(
    '/:id/recebimentos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaRegistrarRecebimento, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await registrarRecebimento(executar, contexto, id, dados, {
          agora: obterAgora(),
          ouvinte: dependencias.ouvinte,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas/:id/recebimentos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível registrar o recebimento no momento.' } },
          500,
        )
      }
    },
  )

  rotas.post(
    '/:id/cancelar',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaCancelarCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Selecione um motivo de cancelamento válido.',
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
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await cancelarCobranca(executar, contexto, id, dados, { agora: obterAgora() })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ cobranca: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/demo/cobrancas/:id/cancelar', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível cancelar a cobrança no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasCobrancas(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  agora?: () => Date
  ouvinte?: OuvinteCobranca
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Lista cobranças do mês com resumo do topo e filtros em_aberto/pagos.
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarCobrancasMesQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { mes, filtro } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarCobrancasMes(executar, contexto, {
          mes,
          filtro,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as cobranças no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Lista responsáveis com cobranças em atraso, do maior atraso para o menor.
  // Registrada antes de qualquer rota com :id para nunca ser capturada como identificador.
  rotas.get(
    '/atrasos',
    exigirPapel('dono'),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarAtrasos(executar, contexto, { agora: obterAgora() })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/atrasos', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar os atrasos no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria cobrança avulsa com item único do tipo 'avulsa' no espaço ativo.
  // Registrada antes de qualquer rota com :id para nunca ser capturada como identificador.
  rotas.post(
    '/avulsas',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarCobrancaAvulsa, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarCobrancaAvulsa(executar, contexto, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ cobranca: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/avulsas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível criar a cobrança avulsa no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Consulta o histórico de acordos de uma cobrança do espaço ativo.
  rotas.get(
    '/:id/acordos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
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
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await obterHistoricoAcordosCobranca(executar, contexto, id, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/:id/acordos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar o histórico de acordos no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Registra um acordo (nova data, desconto ou parcelamento) numa cobrança.
  rotas.post(
    '/:id/acordos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaRegistrarAcordo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os dados informados para o acordo.',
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
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await registrarAcordo(executar, contexto, id, dados, {
          agora: obterAgora(),
          ouvinte: dependencias.ouvinte,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/:id/acordos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível registrar o acordo no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Registra recebimento manual (cheio ou parcial) em uma cobrança do espaço ativo.
  rotas.post(
    '/:id/recebimentos',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de cobrança inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaRegistrarRecebimento, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await registrarRecebimento(executar, contexto, id, dados, {
          agora: obterAgora(),
          ouvinte: dependencias.ouvinte,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/:id/recebimentos', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível registrar o recebimento no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Desfaz um recebimento manual registrado hoje no fuso do espaço.
  rotas.post(
    '/:id/recebimentos/:recebimentoId/desfazer',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroDesfazerRecebimento, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Identificador inválido.',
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
      const { id, recebimentoId } = c.req.valid('param')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await desfazerRecebimento(executar, contexto, id, recebimentoId, {
          agora: obterAgora(),
          ouvinte: dependencias.ouvinte,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/:id/recebimentos/:recebimentoId/desfazer', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível desfazer o recebimento no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Marca a pendência do provedor (ex.: estorno) como conferida pelo dono.
  rotas.post(
    '/:id/conferir-pendencia',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdCobranca, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Identificador de cobrança inválido.',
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
        const entrada = esquemaConferirPendencia.safeParse(await c.req.json().catch(() => ({})))
        if (!entrada.success) {
          return c.json(
            {
              error: {
                code: 'VALIDATION_FAILED',
                message: entrada.error.issues[0]?.message || 'Verifique os campos informados.',
                details: formatarDetalhes(entrada.error.issues),
              },
            },
            400,
          )
        }
        const resultado = await conferirPendenciaProvedor(executar, contexto, id, {
          agora: obterAgora(),
          desfecho: entrada.data.desfecho,
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ cobranca: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/cobrancas/:id/conferir-pendencia', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível conferir a pendência no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasAssinaturas(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  agora?: () => Date
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Consulta assinaturas (vigente e histórico), pagadores e situação do mês da pessoa.
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarAssinaturasPessoaQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { pessoaId } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await obterPlanoEPagamentoPessoa(executar, contexto, pessoaId, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/assinaturas', erro, contexto, pessoaId)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as assinaturas no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria assinatura vinculada a um vínculo ativo do espaço.
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarAssinatura, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarAssinatura(executar, contexto, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ assinatura: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/assinaturas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar a assinatura no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Encerra a assinatura aberta e abre outra na mesma transação.
  rotas.post(
    '/:id/trocar',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdAssinatura, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de assinatura inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaTrocarPlanoAssinatura, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await trocarPlanoAssinatura(executar, contexto, id, dados, {
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json(resultado.dados, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/assinaturas/:id/trocar', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível trocar a assinatura no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Lista as pausas de uma assinatura do espaço ativo (DIN.11).
  rotas.get(
    '/:id/pausas',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdAssinatura, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de assinatura inválido.',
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
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarPausasAssinatura(executar, contexto, id)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pausas: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/assinaturas/:id/pausas', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as pausas da assinatura.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria pausa individual para uma assinatura ativa recorrente (DIN.11).
  rotas.post(
    '/:id/pausas',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdAssinatura, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de assinatura inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaCriarPausa, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarPausa(executar, contexto, id, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pausa: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/assinaturas/:id/pausas', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível criar a pausa no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasRegrasPeriodo(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  agora?: () => Date
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Lista regras de período ativas e futuras (ou todas com incluirInativas=true).
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarRegrasPeriodoQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { incluirInativas } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarRegrasPeriodo(executar, contexto, {
          incluirInativas,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ regras: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/regras-periodo', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as regras de período.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Cria regra de período (geral ou ligada a um local).
  rotas.post(
    '/',
    exigirPapel('dono'),
    zValidator('json', esquemaCriarRegraPeriodo, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await criarRegraPeriodo(executar, contexto, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ regra: resultado.dados }, 201)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/regras-periodo', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível salvar a regra de período.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Edita ou encerra (ativa = false) uma regra de período.
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdRegraPeriodo, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de regra de período inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarRegraPeriodo, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await atualizarRegraPeriodo(executar, contexto, id, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ regra: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/regras-periodo/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a regra de período.' } },
          500,
        )
      }
    },
  )

  return rotas
}

export function criarRotasPausas(dependencias: {
  executarTransacao: ExecutorTransacaoDinheiroComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDinheiroComEnv
  agora?: () => Date
}) {
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()

  // Papel mínimo: dono. Lista pausas individuais ativas e futuras do espaço (ou todas com incluirEncerradas=true).
  rotas.get(
    '/',
    exigirPapel('dono'),
    zValidator('query', esquemaListarPausasQuery, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: resultado.error.issues[0]?.message || 'Verifique os filtros informados.',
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
      const { incluirEncerradas } = c.req.valid('query')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        executarLeitura(c.env, ctx, fn)

      try {
        const resultado = await listarPausasEspaco(executar, contexto, {
          incluirEncerradas,
          agora: obterAgora(),
        })
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pausas: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pausas', erro, contexto)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível carregar as pausas no momento.' } },
          500,
        )
      }
    },
  )

  // Papel mínimo: dono. Encerra antes ou ajusta a data final de uma pausa individual (DIN.11).
  rotas.patch(
    '/:id',
    exigirPapel('dono'),
    zValidator('param', esquemaParametroIdPausa, (resultado, c) => {
      if (!resultado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Identificador de pausa inválido.',
              details: formatarDetalhes(resultado.error.issues),
            },
          },
          400,
        )
      }
      return undefined
    }),
    zValidator('json', esquemaAtualizarPausa, (resultado, c) => {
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
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const contexto = c.get('contexto')
      const { id } = c.req.valid('param')
      const dados = c.req.valid('json')
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        dependencias.executarTransacao(c.env, ctx, fn)

      try {
        const resultado = await atualizarPausa(executar, contexto, id, dados)
        if (!resultado.ok) {
          return c.json(
            { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
            resultado.status,
          )
        }
        return c.json({ pausa: resultado.dados }, 200)
      } catch (erro) {
        registrarErroSemDadoPessoal('/api/pausas/:id', erro, contexto, id)
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a pausa no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}
