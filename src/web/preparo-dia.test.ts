import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PreparoDia } from '@/lib/preparo-dia'
import { AVISO_BAIXAR_DIA } from '@/lib/preparo-dia'
import { criarArmazenamentoFilaEmMemoriaParaTeste, definirArmazenamentoFilaParaTeste, lerDiaLocal, limparContextoLocal, limparEspacoAtivoLocal, obterArmazenamentoFila, salvarDiaLocal, salvarEspacoAtivoLocal } from './fila/banco'
import { adicionarNaFila } from './fila/motor'
import { baixarDia, listaLocal } from './preparo-dia'

const dia: PreparoDia = { usuarioId: 'u', espacoId: 'e', dia: '2026-12-01', fuso: 'America/Sao_Paulo', listas: [{
  compromisso: { id: 'c', grupoId: 'g', grupoNome: 'Grupo', localId: 'l', localNome: 'Local', dia: '2026-12-01', horaInicio: '09:00', duracaoMin: 60, situacao: 'prevista', tipo: 'extra', motivoCancelamento: null },
  padraoSituacao: 'presente', registros: [], pessoas: [{ pessoaId: 'p', nome: 'Maria Aparecida dos Santos Albuquerque de Oliveira', nivel: null, temAlerta: true }],
}] }
beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-02T02:59:00Z'))
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador' }, { id: 'e', nome: 'Espaço', papel: 'equipe' })
  await salvarDiaLocal('e', 'u', structuredClone(dia))
})
afterEach(() => { definirArmazenamentoFilaParaTeste(null); vi.useRealTimers(); vi.restoreAllMocks() })
it('usa a data do espaço, apaga ontem na virada e preserva marcações pendentes', async () => {
  await adicionarNaFila({ usuarioId: 'u', espacoId: 'e', tipo: 'presenca', dados: { compromissoId: 'c', pessoaId: 'p', situacao: 'falta', marcadoEm: new Date().toISOString() } })
  expect((await listaLocal('e', 'c')).pessoas[0]).toMatchObject({ situacaoAtual: 'falta', temAlerta: true })
  vi.setSystemTime(new Date('2026-12-02T03:00:00Z'))
  expect(await lerDiaLocal('e')).toBeNull()
  expect(await obterArmazenamentoFila().listarTodosItens()).toHaveLength(1)
  await expect(listaLocal('e', 'c')).rejects.toThrow(AVISO_BAIXAR_DIA)
})
it.each(['sessao', 'espaco', 'outroUsuario', 'outroEspaco'])('apaga listas ao limpar ou trocar contexto: %s', async tipo => {
  await adicionarNaFila({ usuarioId: 'u', espacoId: 'e', tipo: 'presenca', dados: {} })
  if (tipo === 'sessao') await limparContextoLocal()
  if (tipo === 'espaco') await limparEspacoAtivoLocal()
  if (tipo === 'outroUsuario') await salvarEspacoAtivoLocal({ id: 'outro', nome: 'Outro' }, { id: 'e', nome: 'Espaço', papel: 'dono' })
  if (tipo === 'outroEspaco') await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador' }, { id: 'outro', nome: 'Outro', papel: 'dono' })
  expect(await obterArmazenamentoFila().lerDia('u', 'e')).toBeNull()
  expect(await obterArmazenamentoFila().listarTodosItens()).toHaveLength(1)
})
it('resposta atrasada depois de sair não repõe listas e 401 limpa as listas sem apagar fila', async () => {
  let resolver!: (r: Response) => void
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(r => { resolver = r }))
  const baixando = baixarDia('e')
  await Promise.resolve(); await Promise.resolve()
  await limparContextoLocal()
  resolver(new Response(JSON.stringify(dia)))
  await baixando
  expect(await obterArmazenamentoFila().lerDia('u', 'e')).toBeNull()
  await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador' }, { id: 'e', nome: 'Espaço', papel: 'equipe' })
  await salvarDiaLocal('e', 'u', dia)
  vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 401 }))
  await expect(baixarDia('e')).rejects.toThrow('Não foi possível')
  expect(await obterArmazenamentoFila().lerDia('u', 'e')).toBeNull()
})

it('não salva resposta autorizada para outro usuário ou espaço durante uma troca concorrente', async () => {
  await obterArmazenamentoFila().limparDias()
  const rede = vi.spyOn(globalThis, 'fetch')
  for (const escopo of [{ usuarioId: 'outro', espacoId: 'e' }, { usuarioId: 'u', espacoId: 'outro' }]) {
    rede.mockResolvedValue(new Response(JSON.stringify({ ...dia, ...escopo })))
    await expect(baixarDia('e')).rejects.toThrow('O contexto mudou')
    expect(await obterArmazenamentoFila().lerDia('u', 'e')).toBeNull()
  }
})

it('PRE.4: listaLocal mescla visitantes e experimentais enfileirados sem sinal preservando ordem e situação', async () => {
  const marcadoEm = new Date().toISOString()
  await adicionarNaFila({
    usuarioId: 'u',
    espacoId: 'e',
    tipo: 'presenca',
    dados: {
      compromissoId: 'c',
      pessoaId: null,
      nomeVisitante: 'Lucas',
      situacao: 'experimental',
      marcadoEm,
    },
  })
  const lista = await listaLocal('e', 'c')
  expect(lista.jaRegistrada).toBe(true)
  expect(lista.visitantes).toHaveLength(1)
  expect(lista.visitantes?.[0]).toMatchObject({
    nome: 'Lucas',
    situacao: 'experimental',
    pessoaId: null,
  })
})

it('VND.1: sem sinal, a experimental mostra a marcação mais recente da fila e não vira visitante', async () => {
  const comExperimental = structuredClone(dia)
  comExperimental.listas[0]!.experimentais = [{ oportunidadeId: 'o1', nome: 'Lucas', veio: null, marcadoEm: null }]
  await salvarDiaLocal('e', 'u', comExperimental)
  expect((await listaLocal('e', 'c')).experimentais).toEqual(comExperimental.listas[0]!.experimentais)
  for (const [situacao, marcadoEm] of [['experimental', '2026-12-02T01:00:00.000Z'], ['falta', '2026-12-02T01:01:00.000Z']]) {
    await adicionarNaFila({
      usuarioId: 'u', espacoId: 'e', tipo: 'presenca',
      dados: { compromissoId: 'c', oportunidadeId: 'o1', pessoaId: null, nomeVisitante: 'Lucas', situacao, marcadoEm },
    })
  }
  const lista = await listaLocal('e', 'c')
  expect(lista.experimentais).toEqual([{ oportunidadeId: 'o1', nome: 'Lucas', veio: false, marcadoEm: '2026-12-02T01:01:00.000Z' }])
  expect(lista.visitantes ?? []).toEqual([])
  expect(lista.jaRegistrada).toBe(true)
})

it('EVT.4: quando só os eventos não vieram, guarda as listas novas e mantém os eventos que o celular já tinha', async () => {
  const eventos = [{ eventoId: 'ev' }] as unknown as PreparoDia['eventos']
  await salvarDiaLocal('e', 'u', { ...dia, listas: [], eventos })
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ...dia, eventosIndisponiveis: true })))
  await baixarDia('e')
  expect(await lerDiaLocal('e')).toMatchObject({ listas: [{ compromisso: { id: 'c' } }], eventos, eventosIndisponiveis: true })
})
