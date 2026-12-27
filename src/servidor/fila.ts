import { and, asc, eq, ne, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { BlocoId } from '../pacotes/tipos.ts'
import { esquemaDadosResultadoEvento, gravarResultadoFila, type DadosResultadoEvento } from '../blocos/eventos/index.ts'
import {
  demoMarcacoes,
  exigirPapel,
  papelAtendeMinimo,
  type PapelMembro,
} from '../blocos/nucleo/index.ts'
import {
  esquemaDadosFilaObservacao,
  gravarObservacaoFila,
} from '../blocos/pessoas/index.ts'
import { gravarPresencaFila, esquemaDadosPresenca } from '../blocos/presenca/index.ts'
import { TIPO_FILA_RESULTADO_EVENTO } from '../lib/eventos.ts'
import { RecusaItemFila } from '../lib/fila-recusa.ts'
import { TIPO_FILA_OBSERVACAO } from '../lib/observacoes.ts'
import { TIPO_FILA_PRESENCA } from '../lib/presencas.ts'
import { extrairCodigoErroBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from './transacao.ts'

export const LIMITE_ITENS_LOTE_FILA = 50
export const LIMITE_BYTES_CORPO_FILA = 64 * 1024
const LIMITE_LISTA_DEMO = 50

export type SituacaoItemFilaServidor = 'aceito' | 'repetido' | 'recusado'

export interface ResultadoItemFilaServidor {
  id: string
  situacao: SituacaoItemFilaServidor
  codigo?: string
  mensagem?: string
}

export type VariaveisRotasFila = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoFila = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

const esquemaItemBruto = z.object({
  id: z.string().uuid('Identificador do item inválido.'),
  criadoEm: z.string().datetime({ offset: true, message: 'Data de criação do item inválida.' }),
  dados: z.unknown(),
})

export const esquemaLoteFila = z.object({
  espacoId: z.string().uuid('Identificador do espaço inválido.'),
  itens: z
    .array(esquemaItemBruto)
    .min(1, 'Envie ao menos um item no lote.')
    .max(LIMITE_ITENS_LOTE_FILA, `O lote aceita no máximo ${LIMITE_ITENS_LOTE_FILA} itens.`),
})

export const esquemaDadosDemoMarcacao = z.object({
  itemCodigo: z.string().trim().regex(/^demo-(?:0[1-9]|10)$/, 'Código de item inválido.'),
  marcado: z.boolean().default(true),
  marcadoEm: z.string().datetime({ offset: true, message: 'Horário da marcação inválido.' }),
})

interface DefinicaoTipoFila<TDados = unknown> {
  bloco: BlocoId
  ambientes?: readonly string[]
  papelMinimo: PapelMembro
  esquemaDados: z.ZodType<TDados>
  gravar: (
    tx: TransacaoNodePg,
    contexto: ContextoSessao,
    item: { id: string; criadoEm: string },
    dados: TDados,
    agora: Date,
    // Memória do lote, para não repetir leituras iguais em cada item.
    lote: Map<string, unknown>,
  ) => Promise<'aceito' | 'repetido'>
}

const definicaoDemoMarcacao: DefinicaoTipoFila<z.infer<typeof esquemaDadosDemoMarcacao>> = {
  bloco: 'presenca',
  ambientes: ['desenvolvimento', 'teste'],
  papelMinimo: 'rahz',
  esquemaDados: esquemaDadosDemoMarcacao,
  gravar: async (tx, contexto, item, dados) => {
    // ON CONFLICT (espaco_id, id) absorve apenas reenvio no mesmo espaço (-> repetido).
    // Se o id existir em outro espaço, a PK (id) falha com 23505 e vira recusado sem vazar existência.
    const inseridas = await tx
      .insert(demoMarcacoes)
      .values({
        id: item.id,
        espacoId: contexto.espacoId,
        itemCodigo: dados.itemCodigo,
        marcado: dados.marcado,
        marcadoEm: new Date(dados.marcadoEm),
      })
      .onConflictDoNothing({
        target: [demoMarcacoes.espacoId, demoMarcacoes.id],
      })
      .returning({ id: demoMarcacoes.id })

    return inseridas.length > 0 ? 'aceito' : 'repetido'
  },
}

// PRE.1: a equipe grava presenças (exceção à escrita só de dono e rahz); a janela de correção fica no banco.
const definicaoPresenca: DefinicaoTipoFila<z.infer<typeof esquemaDadosPresenca>> = {
  bloco: 'presenca',
  papelMinimo: 'equipe',
  esquemaDados: esquemaDadosPresenca,
  gravar: (tx, contexto, item, dados) => gravarPresencaFila(tx, contexto, item, dados),
}

// PRE.5: observações durante a presença seguem as regras de PES.7 e EQP.2 no bloco pessoas.
const definicaoObservacao: DefinicaoTipoFila<z.infer<typeof esquemaDadosFilaObservacao>> = {
  bloco: 'pessoas',
  papelMinimo: 'equipe',
  esquemaDados: esquemaDadosFilaObservacao,
  gravar: (tx, contexto, item, dados) => gravarObservacaoFila(tx, contexto, item, dados),
}

// EVT.4: só o dono marca, porque aprovar grava a progressão, que a equipe não registra.
const definicaoResultadoEvento: DefinicaoTipoFila<DadosResultadoEvento> = {
  bloco: 'nucleo',
  papelMinimo: 'dono',
  esquemaDados: esquemaDadosResultadoEvento,
  gravar: gravarResultadoFila,
}

const TIPOS_FILA: ReadonlyMap<string, DefinicaoTipoFila<unknown>> = new Map([
  ['demo-marcacao', definicaoDemoMarcacao as DefinicaoTipoFila<unknown>],
  [TIPO_FILA_PRESENCA, definicaoPresenca as DefinicaoTipoFila<unknown>],
  [TIPO_FILA_OBSERVACAO, definicaoObservacao as DefinicaoTipoFila<unknown>],
  [TIPO_FILA_RESULTADO_EVENTO, definicaoResultadoEvento as DefinicaoTipoFila<unknown>],
])

const CODIGOS_RECUSA_BANCO = new Set(['23505', '23514', '23503', '22P02'])

function formatarDetalhesValidacao(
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

export function obterPapelMinimoTipoFila(tipo: string): PapelMembro | undefined {
  return TIPOS_FILA.get(tipo)?.papelMinimo
}

export function obterAutorizacaoTipoFila(tipo: string): { bloco: BlocoId; papelMinimo: PapelMembro; ambientes?: readonly string[] } | undefined {
  const definicao = TIPOS_FILA.get(tipo)
  return definicao ? { bloco: definicao.bloco, papelMinimo: definicao.papelMinimo, ambientes: definicao.ambientes } : undefined
}

export function criarRotasFila(dependencias: { executarTransacao: ExecutorTransacaoFila; agora?: () => Date }) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasFila }>()

  // Papel mínimo: rahz. Lista as marcações da demonstração gravadas no banco do espaço ativo.
  rotas.get('/demo-marcacao', exigirPapel('rahz'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const marcacoes = await dependencias.executarTransacao(c.env, contexto, async (tx) =>
        tx
          .select({
            id: demoMarcacoes.id,
            itemCodigo: demoMarcacoes.itemCodigo,
            marcado: demoMarcacoes.marcado,
            marcadoEm: demoMarcacoes.marcadoEm,
          })
          .from(demoMarcacoes)
          .where(
            and(
              eq(demoMarcacoes.espacoId, contexto.espacoId),
              ne(demoMarcacoes.itemCodigo, 'demo-seed'),
            ),
          )
          .orderBy(asc(demoMarcacoes.marcadoEm), asc(demoMarcacoes.id))
          .limit(LIMITE_LISTA_DEMO),
      )

      return c.json(
        {
          marcacoes: marcacoes.map((item) => ({
            id: item.id,
            itemCodigo: item.itemCodigo,
            marcado: item.marcado,
            marcadoEm: item.marcadoEm.toISOString(),
          })),
        },
        200,
      )
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/fila/demo-marcacao',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível consultar as marcações.' } },
        500,
      )
    }
  })

  // Papel mínimo definido por tipo registrado (demo-marcacao: rahz). Recebe lote idempotente.
  rotas.post(
    '/:tipo',
    async (c, next) => {
      c.header('Cache-Control', 'no-store')
      const tipo = c.req.param('tipo')
      const definicao = TIPOS_FILA.get(tipo)
      if (!definicao) {
        return c.json(
          { error: { code: 'NOT_FOUND', message: 'Tipo de fila não encontrado.' } },
          404,
        )
      }
      const contexto = c.get('contexto')
      if (!contexto || !papelAtendeMinimo(contexto.papel, definicao.papelMinimo)) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } },
          403,
        )
      }
      return next()
    },
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const tipo = c.req.param('tipo')
      const definicao = TIPOS_FILA.get(tipo)!
      const contexto = c.get('contexto')

      const textoBruto = await c.req.text()
      if (new TextEncoder().encode(textoBruto).byteLength > LIMITE_BYTES_CORPO_FILA) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'O lote excede o tamanho máximo permitido.',
            },
          },
          400,
        )
      }

      let jsonBruto: unknown
      try {
        jsonBruto = JSON.parse(textoBruto)
      } catch {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Formato JSON inválido.',
            },
          },
          400,
        )
      }

      const loteValidado = esquemaLoteFila.safeParse(jsonBruto)
      if (!loteValidado.success) {
        return c.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Verifique os itens enviados no lote.',
              details: formatarDetalhesValidacao(loteValidado.error.issues),
            },
          },
          400,
        )
      }

      if (loteValidado.data.espacoId !== contexto.espacoId) {
        return c.json(
          {
            error: {
              code: 'ESPACO_DIVERGENTE',
              message: 'O espaço ativo mudou. Troque de espaço para enviar estes itens.',
            },
          },
          409,
        )
      }

      const agora = dependencias.agora?.() ?? new Date()
      try {
        const resultados = await dependencias.executarTransacao(c.env, contexto, async (tx) => {
          const saida: ResultadoItemFilaServidor[] = []
          const lote = new Map<string, unknown>()

          for (const item of loteValidado.data.itens) {
            const dadosValidados = definicao.esquemaDados.safeParse(item.dados)
            if (!dadosValidados.success) {
              saida.push({
                id: item.id,
                situacao: 'recusado',
                codigo: 'VALIDATION_FAILED',
                mensagem: 'Dados do item inválidos.',
              })
              continue
            }

            await tx.execute(sql`savepoint item_fila`)
            try {
              const situacao = await definicao.gravar(tx, contexto, item, dadosValidados.data, agora, lote)
              await tx.execute(sql`release savepoint item_fila`)
              saida.push({ id: item.id, situacao })
            } catch (erro) {
              await tx.execute(sql`rollback to savepoint item_fila`)
              await tx.execute(sql`release savepoint item_fila`)

              if (erro instanceof RecusaItemFila) {
                saida.push({ id: item.id, situacao: 'recusado', codigo: erro.codigo, mensagem: erro.mensagem })
                continue
              }
              const codigo = extrairCodigoErroBanco(erro)
              if (CODIGOS_RECUSA_BANCO.has(codigo)) {
                saida.push({
                  id: item.id,
                  situacao: 'recusado',
                  codigo: 'ITEM_RECUSADO',
                  mensagem: 'Item não pôde ser registrado.',
                })
                continue
              }
              throw erro
            }
          }

          return saida
        })

        return c.json({ resultados }, 200)
      } catch (erro) {
        console.error(
          JSON.stringify({
            rota: '/api/fila/:tipo',
            tipo,
            codigo: extrairCodigoErroBanco(erro),
            espacoId: contexto.espacoId,
            usuarioId: contexto.usuarioId,
          }),
        )
        return c.json(
          { error: { code: 'INTERNAL', message: 'Não foi possível processar o lote no momento.' } },
          500,
        )
      }
    },
  )

  return rotas
}
