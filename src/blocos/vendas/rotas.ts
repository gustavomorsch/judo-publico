import { zValidator } from '@hono/zod-validator'
import { Hono, type Context } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel, type EspacoDoUsuario } from '../nucleo/index.ts'
import {
  apagarInteressado,
  atualizarInteressado,
  concluirPergunta,
  concluirResposta,
  criarInteressado,
  listarAulasParaExperimental,
  listarInteressados,
  marcarExperimental,
  marcarNaoInteressado,
  obterInteressado,
  perderInteressado,
  usarCadastroExistente,
  voltarInteressado,
  type ExecutorTransacaoVendas,
  type ResultadoServicoVendas,
} from './servico.ts'
import {
  esquemaAtualizarInteressado,
  esquemaCadastrarInteressado,
  esquemaLigarCadastro,
  esquemaListarInteressados,
  esquemaMarcarExperimental,
} from './validacao.ts'

type AmbienteRotasVendas = {
  Bindings: Bindings
  Variables: { contexto: ContextoSessao; espacoAtivo?: EspacoDoUsuario }
}

interface DependenciasRotasVendas {
  executarTransacao: <T>(
    env: Bindings | undefined,
    contexto: ContextoSessao,
    fn: (tx: TransacaoNodePg) => Promise<T>,
  ) => Promise<T>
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

// Só o dono (e a Rahz em suporte) usa estas rotas: elas trazem nome e telefone de quem ainda não é cadastro.
export function criarRotasVendas(dependencias: DependenciasRotasVendas) {
  const rotas = new Hono<AmbienteRotasVendas>()

  // Em erro inesperado, o log leva só identificadores e o código do banco.
  async function responder<T>(
    c: Context<AmbienteRotasVendas>,
    rota: string,
    sucesso: 200 | 201,
    servico: (executar: ExecutorTransacaoVendas, contexto: ContextoSessao, agora: Date) => Promise<ResultadoServicoVendas<T>>,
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
      return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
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

  // Papel mínimo de todas: dono.
  rotas.get('/', exigirPapel('dono'), zValidator('query', esquemaListarInteressados, respostaValidacao), (c) =>
    responder(c, '/api/interessados', 200, (executar, contexto, agora) =>
      listarInteressados(executar, contexto, c.req.valid('query').situacao, agora),
    ),
  )
  rotas.post('/', exigirPapel('dono'), zValidator('json', esquemaCadastrarInteressado, respostaValidacao), (c) =>
    responder(c, '/api/interessados', 201, (executar, contexto, agora) =>
      criarInteressado(executar, contexto, c.req.valid('json'), agora),
    ),
  )
  rotas.get('/datas', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/datas', 200, (executar, contexto, agora) =>
      listarAulasParaExperimental(executar, contexto, agora),
    ),
  )
  rotas.get('/:id', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id', 200, (executar, contexto, agora) =>
      obterInteressado(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.patch('/:id', exigirPapel('dono'), zValidator('json', esquemaAtualizarInteressado, respostaValidacao), (c) =>
    responder(c, '/api/interessados/:id', 200, (executar, contexto, agora) =>
      atualizarInteressado(executar, contexto, c.req.param('id'), c.req.valid('json'), agora),
    ),
  )
  rotas.post('/:id/experimental', exigirPapel('dono'), zValidator('json', esquemaMarcarExperimental, respostaValidacao), (c) =>
    responder(c, '/api/interessados/:id/experimental', 200, (executar, contexto, agora) => {
      const dados = c.req.valid('json')
      return marcarExperimental(executar, contexto, c.req.param('id'), dados.compromissoId, agora, {
        criancaNome: dados.criancaNome,
      })
    }),
  )
  rotas.post('/:id/respondido', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/respondido', 200, (executar, contexto, agora) =>
      concluirResposta(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.post('/:id/pergunta-feita', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/pergunta-feita', 200, (executar, contexto, agora) =>
      concluirPergunta(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.post('/:id/perder', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/perder', 200, (executar, contexto, agora) =>
      perderInteressado(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.post('/:id/nao-interessado', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/nao-interessado', 200, (executar, contexto, agora) =>
      marcarNaoInteressado(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.post('/:id/voltar', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/voltar', 200, (executar, contexto, agora) =>
      voltarInteressado(executar, contexto, c.req.param('id'), agora),
    ),
  )
  rotas.post('/:id/usar-cadastro', exigirPapel('dono'), zValidator('json', esquemaLigarCadastro, respostaValidacao), (c) =>
    responder(c, '/api/interessados/:id/usar-cadastro', 200, (executar, contexto, agora) =>
      usarCadastroExistente(executar, contexto, c.req.param('id'), c.req.valid('json').pessoaId, agora),
    ),
  )
  rotas.post('/:id/apagar', exigirPapel('dono'), (c) =>
    responder(c, '/api/interessados/:id/apagar', 200, (executar, contexto) =>
      apagarInteressado(executar, contexto, c.req.param('id')),
    ),
  )

  return rotas
}
