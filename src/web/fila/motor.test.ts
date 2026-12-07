import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
  lerContextoLocal,
  obterArmazenamentoFila,
  salvarEspacoAtivoLocal,
} from './banco'
import {
  adicionarNaFila,
  calcularAtrasoBackoffMs,
  descartarItensRecusadosEspaco,
  enviarFilaEspaco,
  LIMITE_ITEM_PARADO_MS,
  resumirFilaLocal,
} from './motor'

describe('motor da fila sem sinal (FUN.10)', () => {
  afterEach(async () => {
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('separa itens por usuarioId e espacoId, detecta item parado há mais de 24h e respeita backoff exponencial', async () => {
    definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
    const t0 = Date.parse('2026-11-20T12:00:00.000Z')

    const itemA = await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-a',
      usuarioId: 'user-1',
      dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: new Date(t0).toISOString() },
      agora: t0,
    })
    await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-b',
      usuarioId: 'user-1',
      dados: { itemCodigo: 'demo-02', marcado: true, marcadoEm: new Date(t0).toISOString() },
      agora: t0,
    })
    // Item de outro usuário não entra na contagem nem no envio do user-1.
    await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-a',
      usuarioId: 'user-2',
      dados: { itemCodigo: 'demo-03', marcado: true, marcadoEm: new Date(t0).toISOString() },
      agora: t0,
    })

    const resumo23h = await resumirFilaLocal({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      agora: t0 + LIMITE_ITEM_PARADO_MS - 1_000,
    })
    expect(resumo23h.resumo.pendentesEspaco).toBe(1)
    expect(resumo23h.resumo.pendentesOutroEspaco).toBe(1)
    expect(resumo23h.resumo.totalNaoEnviadosUsuario).toBe(2)
    expect(resumo23h.resumo.temItemMaisDe24h).toBe(false)

    const resumo25h = await resumirFilaLocal({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      agora: t0 + LIMITE_ITEM_PARADO_MS + 60_000,
    })
    expect(resumo25h.resumo.temItemMaisDe24h).toBe(true)

    // Falha de rede aplica espera crescente (5s, 10s, 20s, ... até 5 min).
    expect(calcularAtrasoBackoffMs(1)).toBe(5_000)
    expect(calcularAtrasoBackoffMs(2)).toBe(10_000)
    expect(calcularAtrasoBackoffMs(3)).toBe(20_000)
    expect(calcularAtrasoBackoffMs(10)).toBe(300_000)

    const fetchFalha = vi.fn().mockRejectedValue(new TypeError('offline'))
    const rFalha = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      agora: t0,
      fetchImpl: fetchFalha,
    })
    expect(rFalha.erroRede).toBe(true)
    expect(fetchFalha).toHaveBeenCalledTimes(1)

    // Antes dos 5s, sem forcarAgora, não dispara novo pedido.
    const rCedo = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      agora: t0 + 2_000,
      fetchImpl: fetchFalha,
    })
    expect(rCedo.erroRede).toBe(false)
    expect(fetchFalha).toHaveBeenCalledTimes(1)

    // Com forcarAgora (botão "Enviar agora" ou evento online), envia imediatamente.
    const fetchOk = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ resultados: [{ id: itemA.id, situacao: 'aceito' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    const rOk = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      forcarAgora: true,
      agora: t0 + 2_000,
      fetchImpl: fetchOk,
    })
    expect(rOk.aceitos).toBe(1)
    expect(fetchOk).toHaveBeenCalledTimes(1)

    // Item do espaco-b continua preservado porque o espaço ativo era espaco-a.
    const depois = await resumirFilaLocal({ usuarioId: 'user-1', espacoId: 'espaco-a', agora: t0 + 2_000 })
    expect(depois.resumo.pendentesEspaco).toBe(0)
    expect(depois.resumo.pendentesOutroEspaco).toBe(1)
  })

  it('preserva itens recusados sem sumir, preserva fila em 401/409 e bloqueia envio concorrente', async () => {
    definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
    const t0 = Date.parse('2026-11-21T15:00:00.000Z')

    await salvarEspacoAtivoLocal(
      { id: 'user-1', nome: 'Operador' },
      { id: 'espaco-a', nome: 'Judô Exemplo', papel: 'rahz' },
    )

    const item1 = await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-a',
      usuarioId: 'user-1',
      dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: new Date(t0).toISOString() },
      agora: t0,
    })

    // 401 limpa apenas contexto_local e preserva o item na fila.
    const fetch401 = vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 401 }))
    const r401 = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      agora: t0,
      fetchImpl: fetch401,
    })
    expect(r401.sessaoInvalida).toBe(true)
    expect(await lerContextoLocal()).toBeNull()
    expect((await resumirFilaLocal({ usuarioId: 'user-1', espacoId: 'espaco-a', agora: t0 })).resumo.pendentesEspaco).toBe(1)

    // 409 mantém o item na fila sem apagar.
    const fetch409 = vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 409 }))
    const r409 = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      forcarAgora: true,
      agora: t0,
      fetchImpl: fetch409,
    })
    expect(r409.espacoDivergente).toBe(true)
    expect((await resumirFilaLocal({ usuarioId: 'user-1', espacoId: 'espaco-a', agora: t0 })).resumo.pendentesEspaco).toBe(1)

    // Envio concorrente: segunda chamada é barrada pela trava exclusiva (sem mandar 2x).
    let resolverFetch!: (resp: Response) => void
    const fetchLento = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolver) => {
          resolverFetch = resolver
        }),
    )
    const promessa1 = enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      forcarAgora: true,
      agora: t0,
      fetchImpl: fetchLento,
    })
    const resultado2 = await enviarFilaEspaco({
      usuarioId: 'user-1',
      espacoId: 'espaco-a',
      forcarAgora: true,
      agora: t0,
      fetchImpl: fetchLento,
    })
    expect(resultado2.puladoPorTrava).toBe(true)
    expect(fetchLento).toHaveBeenCalledTimes(1)

    // Servidor devolve recusado: item permanece salvo como recusado até descarte explícito.
    resolverFetch(
      new Response(
        JSON.stringify({
          resultados: [
            {
              id: item1.id,
              situacao: 'recusado',
              codigo: 'ITEM_RECUSADO',
              mensagem: 'Item não pôde ser registrado.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    const resultado1 = await promessa1
    expect(resultado1.recusados).toBe(1)

    const estadoRecusado = await resumirFilaLocal({ usuarioId: 'user-1', espacoId: 'espaco-a', agora: t0 })
    expect(estadoRecusado.resumo.pendentesEspaco).toBe(0)
    expect(estadoRecusado.resumo.recusadosEspaco).toBe(1)
    expect(estadoRecusado.itensEspaco[0]?.mensagemRecusa).toBe('Item não pôde ser registrado.')

    const descartados = await descartarItensRecusadosEspaco('user-1', 'espaco-a')
    expect(descartados).toBe(1)
    expect((await resumirFilaLocal({ usuarioId: 'user-1', espacoId: 'espaco-a', agora: t0 })).resumo.recusadosEspaco).toBe(0)
  })
})

it('PRE.3: envio forçado aguarda o envio automático e retoma itens em backoff sem perder o gatilho online', async () => {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  const primeiro = await adicionarNaFila({ usuarioId: 'u', espacoId: 'e', tipo: 'presenca', dados: {} })
  const emEspera = await adicionarNaFila({ usuarioId: 'u', espacoId: 'e', tipo: 'presenca', dados: {} })
  await obterArmazenamentoFila().atualizarItem(emEspera.id, { proximaTentativaEm: Date.now() + 60_000 })
  let liberar!: (r: Response) => void
  let iniciou!: () => void
  const iniciado = new Promise<void>(r => { iniciou = r })
  const rede = vi.fn().mockImplementation(async () => {
    if (rede.mock.calls.length === 1) { iniciou(); return new Promise<Response>(r => { liberar = r }) }
    return new Response(JSON.stringify({ resultados: [{ id: emEspera.id, situacao: 'aceito' }] }))
  })
  const automatico = enviarFilaEspaco({ usuarioId: 'u', espacoId: 'e', fetchImpl: rede })
  await iniciado
  const forcar = enviarFilaEspaco({ usuarioId: 'u', espacoId: 'e', forcarAgora: true, aguardarTrava: true, fetchImpl: rede })
  liberar(new Response(JSON.stringify({ resultados: [{ id: primeiro.id, situacao: 'aceito' }] })))
  await automatico
  expect((await forcar).aceitos).toBe(1)
  expect(rede).toHaveBeenCalledTimes(2)
  expect(await obterArmazenamentoFila().listarTodosItens()).toEqual([])
})

it('PRE.5 (CA4): apaga texto da observação do armazenamento local após aceito, repetido e recusado', async () => {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  const t0 = Date.parse('2026-11-19T20:00:00.000Z')
  const textoAceito = 'Texto sigiloso aceito pela API.'
  const textoRepetido = 'Texto sigiloso repetido pela API.'
  const textoRecusado = 'Texto sigiloso recusado pela API.'

  const itemAceito = await adicionarNaFila({
    tipo: 'observacao',
    espacoId: 'espaco-a',
    usuarioId: 'user-1',
    dados: { pessoaId: 'p1', compromissoId: 'c1', texto: textoAceito, saude: true },
    agora: t0,
  })
  const itemRepetido = await adicionarNaFila({
    tipo: 'observacao',
    espacoId: 'espaco-a',
    usuarioId: 'user-1',
    dados: { pessoaId: 'p2', compromissoId: 'c1', texto: textoRepetido, saude: false },
    agora: t0 + 1,
  })
  const itemRecusado = await adicionarNaFila({
    tipo: 'observacao',
    espacoId: 'espaco-a',
    usuarioId: 'user-1',
    dados: { pessoaId: 'p3', compromissoId: 'c1', texto: textoRecusado, saude: true },
    agora: t0 + 2,
  })

  // Enquanto offline, os itens ficam guardados para envio posterior.
  const fetchOffline = vi.fn().mockRejectedValue(new TypeError('offline'))
  const rOffline = await enviarFilaEspaco({
    usuarioId: 'user-1',
    espacoId: 'espaco-a',
    agora: t0,
    fetchImpl: fetchOffline,
  })
  expect(rOffline.erroRede).toBe(true)
  expect(await obterArmazenamentoFila().listarTodosItens()).toHaveLength(3)

  // Quando a rede volta, o servidor responde aceito, repetido e recusado.
  const fetchOnline = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        resultados: [
          { id: itemAceito.id, situacao: 'aceito' },
          { id: itemRepetido.id, situacao: 'repetido' },
          {
            id: itemRecusado.id,
            situacao: 'recusado',
            codigo: 'ITEM_RECUSADO',
            mensagem: 'Item não pôde ser registrado.',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  )

  const rOnline = await enviarFilaEspaco({
    usuarioId: 'user-1',
    espacoId: 'espaco-a',
    forcarAgora: true,
    agora: t0 + 10_000,
    fetchImpl: fetchOnline,
  })
  expect(rOnline).toMatchObject({ aceitos: 1, repetidos: 1, recusados: 1 })

  // Aceito e repetido foram apagados; recusado mantém apenas aviso sem texto nem marcação de saúde.
  const restantes = await obterArmazenamentoFila().listarTodosItens()
  expect(restantes).toHaveLength(1)
  expect(restantes[0]).toMatchObject({
    id: itemRecusado.id,
    situacao: 'recusado',
    dados: { pessoaId: 'p3', compromissoId: 'c1' },
    mensagemRecusa: 'Item não pôde ser registrado.',
  })
  const serializado = JSON.stringify(restantes)
  expect(serializado).not.toContain(textoAceito)
  expect(serializado).not.toContain(textoRepetido)
  expect(serializado).not.toContain(textoRecusado)
  expect(serializado).not.toContain('"saude"')
})
