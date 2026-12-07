import { Hono } from 'hono'
import { exigirPapel, type EspacoDoUsuario } from '../blocos/nucleo/index.ts'
import type { Bindings } from '../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'
import { avaliarImplantacao, registrarConclusaoImplantacao } from './index.ts'

export function criarRotasImplantacao(dependencias: {
  executarTransacao: <T>(
    env: Bindings | undefined,
    contexto: ContextoSessao,
    fn: (tx: TransacaoNodePg) => Promise<T>,
  ) => Promise<T>
  executarTransacaoLeitura: <T>(
    env: Bindings | undefined,
    contexto: ContextoSessao,
    fn: (tx: TransacaoNodePg) => Promise<T>,
  ) => Promise<T>
  agora: () => Date
}) {
  const rotas = new Hono<{
    Bindings: Bindings
    Variables: { contexto: ContextoSessao; espacoAtivo: EspacoDoUsuario }
  }>()

  // Bloco: núcleo. Papel mínimo: dono (dono e rahz). Consulta única em transação somente leitura.
  rotas.get('/', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')
    const resultado = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
      avaliarImplantacao(tx, {
        espacoId: contexto.espacoId,
        blocosLigados: espacoAtivo.blocosLigados ?? [],
        agora: dependencias.agora(),
      }),
    )
    return c.json(resultado, 200)
  })

  // Bloco: núcleo. Papel mínimo: dono (dono e rahz). Reconferencia no servidor antes de gravar evento único.
  rotas.post('/concluir', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')
    const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) =>
      registrarConclusaoImplantacao(tx, {
        espacoId: contexto.espacoId,
        blocosLigados: espacoAtivo.blocosLigados ?? [],
        agora: dependencias.agora(),
      }),
    )
    return c.json(resultado, 200)
  })

  return rotas
}
