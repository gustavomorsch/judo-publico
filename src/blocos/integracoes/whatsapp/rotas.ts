import { sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { CODIGO_SUPORTE_NECESSARIO } from '../../../lib/whatsapp.ts'
import { extrairCodigoErroBanco } from '../../../servidor/banco.ts'
import type { Bindings } from '../../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../../servidor/transacao.ts'
import type { ExecutorTarefa } from '../../nucleo/index.ts'
import type { BuscarGraph } from './graph.ts'
import {
  conectarWhatsapp,
  consultarConexoesRahz,
  criarExecutoresWhatsapp,
  enfileirarMensagemTeste,
} from './servico.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type AmbienteRotas = {
  Bindings: Bindings
  Variables: { sessao: { usuario: { id: string } } }
}

export interface DependenciasRotasConexoesRahz {
  executarTransacao: <T>(
    env: Bindings | undefined,
    contexto: ContextoSessao,
    fn: (tx: TransacaoNodePg) => Promise<T>,
  ) => Promise<T>
  executarTransacaoSistema: <T>(
    env: Bindings | undefined,
    espacoId: string,
    fn: (tx: TransacaoNodePg) => Promise<T>,
  ) => Promise<T>
  processarTarefaAgora: (
    env: Bindings | undefined,
    alvo: { id: string; espacoId: string },
    opcoes: { agora: Date; executores: Readonly<Record<string, ExecutorTarefa>> },
  ) => Promise<unknown>
  buscarGraph?: BuscarGraph
  agora: () => Date
}

// Rotas de operador da Rahz. Ser operador não basta: a conexão guarda credencial da escola, então também é
// preciso ter papel no espaço (vínculo ou acesso de suporte registrado), conferido no banco a cada pedido.
export function criarRotasConexoesRahz(dependencias: DependenciasRotasConexoesRahz) {
  const rotas = new Hono<AmbienteRotas>()

  async function comEspaco(
    c: Context<AmbienteRotas>,
    fn: (
      contexto: ContextoSessao,
      executar: <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => Promise<T>,
    ) => Promise<Response>,
  ): Promise<Response> {
    c.header('Cache-Control', 'no-store')
    const espacoId = c.req.param('id') ?? ''
    if (!PADRAO_UUID.test(espacoId)) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Identificador de espaço inválido.' } }, 400)
    }
    const executar = <T>(contexto: ContextoSessao, f: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, contexto, f)
    try {
      const contexto: ContextoSessao = { usuarioId: c.get('sessao').usuario.id, espacoId, papel: 'rahz' }
      const papel = await executar(contexto, async (tx) => {
        const resultado = await tx.execute<{ papel: string | null }>(sql`select privado.papel_atual() as papel`)
        return resultado.rows[0]?.papel
      })
      if (papel !== 'rahz' && papel !== 'dono') {
        return c.json(
          {
            error: {
              code: CODIGO_SUPORTE_NECESSARIO,
              message: 'Entre em suporte neste espaço para ver e mudar as conexões.',
            },
          },
          403,
        )
      }
      return await fn({ ...contexto, papel }, executar)
    } catch (erro) {
      // Nunca registra corpo, token, número nem celular.
      console.error(
        JSON.stringify({ rota: '/api/rahz/espacos/:id/conexoes', codigo: extrairCodigoErroBanco(erro), espacoId }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível concluir o pedido no momento.' } },
        500,
      )
    }
  }

  const limiteCorpo = bodyLimit({
    maxSize: 8_192,
    onError: (c) => c.json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Dados acima do limite permitido.' } }, 413),
  })

  rotas.get('/:id/conexoes', (c) =>
    comEspaco(c, async (contexto, executar) => c.json(await consultarConexoesRahz(executar, contexto), 200)),
  )

  rotas.put('/:id/conexoes/whatsapp', limiteCorpo, (c) =>
    comEspaco(c, async (contexto, executar) => {
      const resultado = await conectarWhatsapp(executar, contexto, await c.req.json().catch(() => null), {
        chaveCifra: c.env?.CONEXOES_CHAVE_CIFRA,
        buscar: dependencias.buscarGraph,
      })
      if (!resultado.ok) {
        const { status, code, message, details } = resultado
        return c.json({ error: { code, message, details } }, status)
      }
      return c.json({ whatsapp: resultado.dados }, 200)
    }),
  )

  rotas.post('/:id/conexoes/whatsapp/mensagem-teste', limiteCorpo, (c) =>
    comEspaco(c, async (contexto, executar) => {
      const agora = dependencias.agora()
      const chaveCifra = c.env?.CONEXOES_CHAVE_CIFRA
      const resultado = await enfileirarMensagemTeste(
        {
          executar,
          executarSistema: (espacoId, fn) => dependencias.executarTransacaoSistema(c.env, espacoId, fn),
        },
        contexto,
        await c.req.json().catch(() => null),
        { chaveCifra, agora },
      )
      if (!resultado.ok) {
        const { status, code, message, details } = resultado
        return c.json({ error: { code, message, details } }, status)
      }
      if (resultado.dados.tarefaId) {
        await dependencias.processarTarefaAgora(
          c.env,
          { id: resultado.dados.tarefaId, espacoId: contexto.espacoId },
          { agora, executores: criarExecutoresWhatsapp({ chaveCifra, buscar: dependencias.buscarGraph }) },
        )
      }
      return c.json(await consultarConexoesRahz(executar, contexto), 200)
    }),
  )

  return rotas
}
