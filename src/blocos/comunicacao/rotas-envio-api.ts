import { Hono } from 'hono'
import { explicarFalhaMensagem } from '../../lib/whatsapp.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel, type ExecutorTarefa } from '../nucleo/index.ts'
import {
  consultarEnvioApiNoBanco,
  criarExecutoresEnvioApi,
  enviarPelaApiNoBanco,
  type AbrirEnvioWhatsapp,
  type EntradaEnviarPelaApi,
} from './envio-api.ts'
import type { VariaveisRotasComunicacao } from './rotas.ts'

// Rota de demonstração (somente desenvolvimento e teste): nenhum fluxo de produção envia pela API antes do COM.6.
export function criarRotasDemoEnvioApi(dependencias: {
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
  abrirEnvio: (env: Bindings | undefined) => AbrirEnvioWhatsapp
  consumirLimite: (
    env: Bindings | undefined,
    usuarioId: string,
    agora: Date,
  ) => Promise<{ permitido: boolean; tentarEmSegundos: number }>
  agora: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasComunicacao }>()

  // Papel mínimo: dono. Envia na hora um modelo aprovado ou um texto livre para uma pessoa do espaço ativo.
  rotas.post('/enviar-api', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const { espacoId, usuarioId } = c.get('contexto')
    const corpo: unknown = await c.req.json().catch(() => null)
    if (corpo === null || typeof corpo !== 'object') {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const agora = dependencias.agora()

    try {
      const limite = await dependencias.consumirLimite(c.env, usuarioId, agora)
      if (!limite.permitido) {
        c.header('Retry-After', String(limite.tentarEmSegundos))
        return c.json(
          { error: { code: 'RATE_LIMITED', message: 'Muitos envios de teste. Tente de novo mais tarde.' } },
          429,
        )
      }
      const resultado = await dependencias.executarTransacaoSistema(c.env, espacoId, (tx) =>
        enviarPelaApiNoBanco(
          tx,
          c.get('contexto'),
          { ...corpo, origem: { bloco: 'comunicacao' } } as EntradaEnviarPelaApi,
          { agora },
        ),
      )
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      const { mensagemId, tarefaId } = resultado.dados
      if (tarefaId && resultado.dados.regra?.decisao !== 'agendar') {
        await dependencias.processarTarefaAgora(
          c.env,
          { id: tarefaId, espacoId },
          {
            agora,
            executores: criarExecutoresEnvioApi({ abrirEnvio: dependencias.abrirEnvio(c.env), agora: dependencias.agora }),
          },
        )
      }
      const mensagem = await dependencias.executarTransacaoSistema(c.env, espacoId, (tx) =>
        consultarEnvioApiNoBanco(tx, espacoId, mensagemId),
      )
      const explicacao = mensagem ? explicarFalhaMensagem(mensagem) : null
      const criada = tarefaId !== null || resultado.dados.regra !== undefined
      return c.json({ mensagem: { ...mensagem, explicacao }, criada }, criada ? 201 : 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/demo/mensagens/enviar-api',
          codigo: extrairCodigoErroBanco(erro),
          espacoId,
          usuarioId,
        }),
      )
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível enviar a mensagem de teste.' } }, 500)
    }
  })

  return rotas
}
