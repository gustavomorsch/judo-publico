import { zValidator } from '@hono/zod-validator'
import { Hono, type Context } from 'hono'
import { obterPacote, obterTiposEventoPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarLocais } from '../agenda/index.ts'
import { listarOfertas } from '../dinheiro/index.ts'
import { listarTermos } from '../documentos/index.ts'
import { exigirPapel, type EspacoDoUsuario } from '../nucleo/index.ts'
import { diaNoFuso } from '../pessoas/index.ts'
import {
  cancelarInscricao,
  confirmarInscricao,
  convidarPublico,
  criarEvento,
  inscrever,
  isentarInscricao,
  listarEventos,
  listarOpcoesEvento,
  obterEvento,
  obterPresencaEvento,
  type ResultadoServicoEventos,
} from './servico.ts'
import { esquemaCriarEvento, esquemaDemoEvento, esquemaInscrever } from './validacao.ts'

type AmbienteRotasEventos = {
  Bindings: Bindings
  Variables: { contexto: ContextoSessao; espacoAtivo?: EspacoDoUsuario }
}

export type ExecutorTransacaoEventosComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

interface DependenciasRotasEventos {
  executarTransacao: ExecutorTransacaoEventosComEnv
  agora?: () => Date
}

function respostaValidacao(
  resultado: { success: boolean; error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> } },
  c: { json: (corpo: unknown, status: 400) => Response },
) {
  if (resultado.success) return undefined
  const issues = resultado.error?.issues ?? []
  const details: Record<string, string[]> = {}
  for (const issue of issues) (details[issue.path.map(String).join('.') || 'corpo'] ??= []).push(issue.message)
  return c.json(
    { error: { code: 'VALIDATION_FAILED', message: issues[0]?.message ?? 'Verifique os campos informados.', details } },
    400,
  )
}

// Executa o serviço e traduz o resultado. Em erro inesperado, o log leva só identificadores e o código do banco.
async function responder<T>(
  c: Context<AmbienteRotasEventos>,
  rota: string,
  dependencias: DependenciasRotasEventos,
  sucesso: 200 | 201,
  servico: (
    executar: <R>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<R>) => Promise<R>,
    contexto: ContextoSessao,
    agora: Date,
  ) => Promise<ResultadoServicoEventos<T>>,
): Promise<Response> {
  c.header('Cache-Control', 'no-store')
  const contexto = c.get('contexto')
  try {
    const resultado = await servico(
      (ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn),
      contexto,
      dependencias.agora?.() ?? new Date(),
    )
    if (resultado.ok) return c.json(resultado.dados as object, sucesso)
    const { status, code, message, details } = resultado
    return c.json({ error: { code, message, ...(details ? { details } : {}) } }, status)
  } catch (erro) {
    console.error(
      JSON.stringify({
        rota,
        codigo: extrairCodigoErroBanco(erro),
        espacoId: contexto.espacoId,
        usuarioId: contexto.usuarioId,
      }),
    )
    return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível concluir no momento. Tente de novo.' } }, 500)
  }
}

export function criarRotasEventos(dependencias: DependenciasRotasEventos) {
  const rotas = new Hono<AmbienteRotasEventos>()

  // Papel mínimo: equipe. Conta só quem é dos próprios grupos e não recebe a taxa nem as devoluções.
  rotas.get('/', exigirPapel('equipe'), (c) => responder(c, '/api/eventos', dependencias, 200, listarEventos))

  // Papel mínimo: dono (dono e rahz). Antes de '/:id', que também casaria com este caminho.
  rotas.get('/opcoes', exigirPapel('dono'), (c) => responder(c, '/api/eventos/opcoes', dependencias, 200, listarOpcoesEvento))

  // Papel mínimo: dono (dono e rahz).
  rotas.post('/', exigirPapel('dono'), zValidator('json', esquemaCriarEvento, respostaValidacao), (c) =>
    responder(c, '/api/eventos', dependencias, 201, (executar, contexto, agora) =>
      criarEvento(executar, contexto, c.req.valid('json'), agora),
    ),
  )

  // Papel mínimo: equipe. Vê os inscritos dos próprios grupos, sem nenhum valor.
  rotas.get('/:id', exigirPapel('equipe'), (c) =>
    responder(c, '/api/eventos/:id', dependencias, 200, (executar, contexto, agora) =>
      obterEvento(executar, contexto, c.req.param('id'), agora),
    ),
  )

  // Papel mínimo: dono (dono e rahz). A gravação passa pela fila: POST /api/fila/evento-resultado (EVT.4).
  rotas.get('/:id/presenca', exigirPapel('dono'), (c) =>
    responder(c, '/api/eventos/:id/presenca', dependencias, 200, (executar, contexto, agora) =>
      obterPresencaEvento(executar, contexto, c.req.param('id'), agora),
    ),
  )

  // Papel mínimo: dono (dono e rahz). Só registra os convidados: não envia nada.
  rotas.post('/:id/convidar', exigirPapel('dono'), (c) =>
    responder(c, '/api/eventos/:id/convidar', dependencias, 200, (executar, contexto, agora) =>
      convidarPublico(executar, contexto, c.req.param('id'), agora),
    ),
  )

  // Papel mínimo: dono (dono e rahz).
  rotas.post('/:id/inscricoes', exigirPapel('dono'), zValidator('json', esquemaInscrever, respostaValidacao), (c) =>
    responder(c, '/api/eventos/:id/inscricoes', dependencias, 201, (executar, contexto, agora) =>
      inscrever(executar, contexto, c.req.param('id'), c.req.valid('json'), agora),
    ),
  )

  // Papel mínimo: dono (dono e rahz).
  rotas.post('/inscricoes/:id/confirmar', exigirPapel('dono'), (c) =>
    responder(c, '/api/eventos/inscricoes/:id/confirmar', dependencias, 200, (executar, contexto) =>
      confirmarInscricao(executar, contexto, c.req.param('id')),
    ),
  )

  // Papel mínimo: dono (dono e rahz).
  rotas.post('/inscricoes/:id/isentar', exigirPapel('dono'), (c) =>
    responder(c, '/api/eventos/inscricoes/:id/isentar', dependencias, 200, (executar, contexto, agora) =>
      isentarInscricao(executar, contexto, c.req.param('id'), agora),
    ),
  )

  // Papel mínimo: dono (dono e rahz). Só ele recebe o aviso da taxa paga.
  rotas.post('/inscricoes/:id/cancelar', exigirPapel('dono'), (c) =>
    responder(c, '/api/eventos/inscricoes/:id/cancelar', dependencias, 200, (executar, contexto, agora) =>
      cancelarInscricao(executar, contexto, c.req.param('id'), agora),
    ),
  )

  return rotas
}

// Só em desenvolvimento e teste (guarda de ambiente em app.ts e autorizacao.ts). Cria, para daqui a 30 dias, um evento do
// primeiro tipo do pacote com a primeira oferta avulsa e o termo de viagem do espaço, e inscreve a pessoa informada.
export function criarRotasDemoEventos(dependencias: DependenciasRotasEventos) {
  const rotas = new Hono<AmbienteRotasEventos>()

  // Papel mínimo: dono (dono e rahz).
  rotas.post('/', exigirPapel('dono'), zValidator('json', esquemaDemoEvento, respostaValidacao), (c) =>
    responder(c, '/api/demo/eventos', dependencias, 201, async (executar, contexto, agora) => {
      const tipo = obterTiposEventoPacote(obterPacote(c.get('espacoAtivo')?.pacoteId))[0]
      const ofertas = await listarOfertas(executar, contexto, { agora })
      const termos = await listarTermos(executar, contexto)
      const locais = await listarLocais(executar, contexto)
      const taxa = ofertas.ok ? ofertas.dados.find((oferta) => oferta.tipo === 'avulsa') : undefined
      const termo = termos.ok ? termos.dados.find((item) => item.tipo === 'viagem') : undefined
      if (!tipo || !taxa || !termo) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'A demonstração precisa de uma oferta avulsa ativa e do termo de viagem.',
        }
      }
      const dia = (dias: number) => diaNoFuso(new Date(agora.getTime() + dias * 86_400_000), 'America/Sao_Paulo')
      const evento = await criarEvento(
        executar,
        contexto,
        {
          tipo: tipo.chave,
          nome: `${tipo.rotulo} de demonstração`,
          data: dia(30),
          hora: '10:00',
          ...(locais[0] ? { localId: locais[0].id } : { localTexto: 'Local de demonstração' }),
          prazoInscricao: dia(20),
          ofertaTaxaId: taxa.id,
          termoExigidoId: termo.id,
        },
        agora,
      )
      if (!evento.ok) return evento
      const inscricao = await inscrever(executar, contexto, evento.dados.id, c.req.valid('json'), agora)
      if (!inscricao.ok) return inscricao
      return { ok: true, dados: { evento: evento.dados, inscricao: inscricao.dados } }
    }),
  )

  return rotas
}
