import { and, asc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { idNivelDemo } from '../../../scripts/seed/niveis.ts'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { criarRotasFila } from '../../servidor/fila.ts'
import { prepararDia } from '../../servidor/preparo-dia.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { cobrancaItens, criarOferta, desfazerRecebimento, registrarRecebimento } from '../dinheiro/index.ts'
import { nivelAtual, niveis, progressoes, registrarProgressao } from '../niveis/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import { obterListaPresencaCompromisso } from '../presenca/index.ts'
import {
  cancelarInscricao,
  confirmarInscricao,
  criarEvento,
  criarRotasEventos,
  DESCRITOR_EVENTOS_EVENTOS,
  eventosEspaco,
  inscrever,
  inscricoes,
  listarEventos,
  listarPresencasDoDiaNoBanco,
  obterEvento,
  obterPresencaEvento,
  OUVINTE_COBRANCA_EVENTOS,
  TIPOS_EVENTO_EVENTOS,
  type EntradaCriarEvento,
} from './index.ts'

const { donoA, equipeA, donoB, membroAmbosAtivoA, membroAmbosAtivoB } = CENARIO_DEMO
const AGORA = new Date('2026-11-20T15:00:00.000Z')
const DIA = '2026-12-12'
const NO_DIA = new Date('2026-12-12T15:00:00.000Z')
const DEPOIS = new Date('2026-12-20T15:00:00.000Z')
// Índices da escala do pacote no espaço A: 0 a primeira, 2 a cinza da demonstração, 12 em diante as últimas.
const nivel = (indice: number) => idNivelDemo(1, indice)

let banco: BancoTeste

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}
function dadosDe<T>(resultado: { ok: true; dados: T } | { ok: false; message: string }): T {
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados
}

beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora: AGORA })
}, 120_000)
afterAll(async () => { await banco?.fechar() })

const novoEvento = async (mudancas: Partial<EntradaCriarEvento> = {}) =>
  dadosDe(await criarEvento(executar, donoA, { tipo: 'exame_faixa', nome: 'Exame', localId: DEMO_IDS.localA, data: DIA, prazoInscricao: '2026-12-05', ...mudancas }, AGORA))
const novoAtivo = async (nivelInicial?: number, nome = 'Participante') => {
  const pessoaId = (await banco.db.insert(pessoas).values({ espacoId: donoA.espacoId, nome, dataNascimento: '1990-05-10' }).returning())[0]!.id
  await banco.db.insert(vinculos).values({ espacoId: donoA.espacoId, pessoaId, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localA, inicioEm: '2026-02-01' })
  if (nivelInicial !== undefined) await graduar(pessoaId, nivelInicial, '2026-06-01', AGORA)
  return pessoaId
}
const graduar = async (pessoaId: string, indice: number, concedidaEm: string, agora: Date) =>
  dadosDe(await registrarProgressao(executar, donoA, { pessoaId, nivelId: nivel(indice), concedidaEm, origem: 'manual' }, { agora })).id
// Um inscrito já confirmado, com a graduação informada, num evento próprio ou no que for passado.
const confirmado = async (nivelInicial?: number, evento?: { id: string }, nome?: string) => {
  const eventoId = (evento ?? (await novoEvento())).id
  const pessoaId = await novoAtivo(nivelInicial, nome)
  const { id } = dadosDe(await inscrever(executar, donoA, eventoId, { pessoaId }, AGORA))
  dadosDe(await confirmarInscricao(executar, donoA, id))
  return { id, pessoaId, eventoId }
}

// Anota o texto de cada consulta feita dentro de transação.
function contarConsultas() {
  const consultas: string[] = []
  const original = banco.pglite.transaction.bind(banco.pglite)
  const espiao = vi.spyOn(banco.pglite, 'transaction').mockImplementation(((fn: (tx: object) => Promise<unknown>) =>
    original((tx) => fn(new Proxy(tx, {
      get(alvo, chave) {
        const valor = Reflect.get(alvo, chave) as unknown
        if (typeof valor !== 'function') return valor
        return (...args: unknown[]) => {
          if (chave === 'query') consultas.push(String(args[0]))
          return (valor as (...a: unknown[]) => unknown).apply(alvo, args)
        }
      },
    })))) as never)
  return { consultas, restaurar: () => espiao.mockRestore() }
}

type Escolha = 'aprovado' | 'nao_aprovado' | 'veio' | 'ausente'
const item = (inscricaoId: string, escolha: Escolha, marcadoEm: string, id = gerarId()) => ({
  id,
  criadoEm: marcadoEm,
  dados: {
    inscricaoId,
    situacao: escolha === 'ausente' ? 'ausente' : 'compareceu',
    resultado: escolha === 'aprovado' || escolha === 'nao_aprovado' ? escolha : null,
    marcadoEm,
  },
})
// Pela rota da fila, como o celular envia: valida o papel, abre o savepoint de cada item e traduz as recusas.
async function enviar(itens: ReturnType<typeof item>[], opcoes: { contexto?: ContextoSessao; agora?: Date } = {}) {
  const contexto = opcoes.contexto ?? donoA
  const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
  app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
  app.route('/', criarRotasFila({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => opcoes.agora ?? NO_DIA }))
  const resposta = await app.request('/evento-resultado', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ espacoId: contexto.espacoId, itens }),
  })
  const corpo = (await resposta.json()) as { resultados?: { situacao: string; codigo?: string; mensagem?: string }[] }
  return { status: resposta.status, resultados: corpo.resultados ?? [] }
}
const marcar = async (inscricaoId: string, escolha: Escolha, marcadoEm = '2026-12-12T14:00:00.000Z', agora = NO_DIA) =>
  (await enviar([item(inscricaoId, escolha, marcadoEm)], { agora })).resultados[0]!

const inscricaoDe = async (id: string) =>
  (await banco.db.select({ situacao: inscricoes.situacao, resultado: inscricoes.resultado }).from(inscricoes).where(eq(inscricoes.id, id)))[0]
const progressoesDe = (pessoaId: string) =>
  banco.db.select().from(progressoes).where(eq(progressoes.pessoaId, pessoaId)).orderBy(asc(progressoes.concedidaEm), asc(progressoes.criadoEm), asc(progressoes.id))
const doExame = async (pessoaId: string) => (await progressoesDe(pessoaId)).filter((p) => p.concedidaEm === DIA && p.origem === 'exame')
const nivelDe = async (pessoaId: string) => (await nivelAtual(executar, donoA, pessoaId, { agora: DEPOIS }))?.nivel.id ?? null
const historicoDe = (inscricaoId: string, tipo: string = TIPOS_EVENTO_EVENTOS.resultado) =>
  banco.db.select().from(eventos).where(and(eq(eventos.alvoId, inscricaoId), eq(eventos.tipo, tipo))).orderBy(asc(eventos.id))
const lista = async (eventoId: string, agora = NO_DIA) => dadosDe(await obterPresencaEvento(executar, donoA, eventoId, agora))
const nivelNaLista = async (alvo: { eventoId: string }) => (await lista(alvo.eventoId)).inscritos[0]!.nivel

async function confirmarLista(data: string, pessoaId: string, atual: number, proximo: number, incluido = true) {
  const listaId = gerarId()
  await banco.db.execute(sql`insert into public.listas_elegibilidade (id, espaco_id, data_avaliacao, confirmada_por) values (${listaId}::uuid, ${donoA.espacoId}::uuid, ${data}::date, ${donoA.usuarioId}::uuid)`)
  await banco.db.execute(sql`
    insert into public.listas_elegibilidade_itens (id, espaco_id, lista_id, pessoa_id, nivel_id, proximo_nivel_id, sugerido, incluido)
    values (${gerarId()}::uuid, ${donoA.espacoId}::uuid, ${listaId}::uuid, ${pessoaId}::uuid, ${nivel(atual)}::uuid, ${nivel(proximo)}::uuid, true, ${incluido})`)
}

describe('lista do dia do evento (EVT.4)', () => {
  it('CA1: mostra só confirmados, com o nível em avaliação, e libera a marcação no dia, no fuso do espaço', async () => {
    const evento = await novoEvento()
    const bia = await confirmado(2, evento, 'Bia Lista')
    const ana = await confirmado(undefined, evento, 'Ana Lista')
    const pendente = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId: await novoAtivo(2, 'Caio Inscrito') }, AGORA))
    const cancelado = await confirmado(2, evento, 'Davi Cancelado')
    dadosDe(await cancelarInscricao(executar, donoA, cancelado.id, AGORA))
    // Quem saiu da escola depois de confirmar continua na lista.
    await banco.db.update(vinculos).set({ fimEm: '2026-12-01', motivoSaida: 'outro' }).where(eq(vinculos.pessoaId, bia.pessoaId))

    const nomeDoNivel = async (indice: number) => (await banco.db.select({ nome: niveis.nome }).from(niveis).where(eq(niveis.id, nivel(indice))))[0]!.nome
    const presenca = await lista(evento.id)
    expect(presenca).toMatchObject({ nome: 'Exame', data: DIA, temResultado: true, chegouODia: true, cancelado: false, semConfirmacao: 1 })
    expect(presenca.inscritos).toEqual([
      { inscricaoId: ana.id, nome: 'Ana Lista', situacao: 'confirmado', resultado: null, marcadoEm: null, nivel: { situacao: 'novo', nome: await nomeDoNivel(0) } },
      { inscricaoId: bia.id, nome: 'Bia Lista', situacao: 'confirmado', resultado: null, marcadoEm: null, nivel: { situacao: 'novo', nome: await nomeDoNivel(3) } },
    ])
    expect(JSON.stringify(presenca)).not.toContain(pendente.pessoaId)

    // 23h59 do dia 11 e meia-noite do dia 12 em São Paulo.
    const vespera = new Date('2026-12-12T02:59:00.000Z')
    const virada = new Date('2026-12-12T03:00:00.000Z')
    expect((await lista(evento.id, vespera)).chegouODia).toBe(false)
    expect((await lista(evento.id, virada)).chegouODia).toBe(true)
    expect(await marcar(bia.id, 'aprovado', vespera.toISOString(), vespera)).toMatchObject({ situacao: 'recusado', codigo: 'FUTURO' })
    expect(await inscricaoDe(bia.id)).toEqual({ situacao: 'confirmado', resultado: null })
    expect(await marcar(bia.id, 'aprovado', virada.toISOString(), virada)).toMatchObject({ situacao: 'aceito' })
  })

  it('só o dono lê a lista e marca: equipe recebe 403 e outro espaço não encontra nada', async () => {
    const alvo = await confirmado(2)
    const rota = async (contexto: ContextoSessao) => {
      const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
      app.route('/', criarRotasEventos({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => NO_DIA }))
      return app.request(`/${alvo.eventoId}/presenca`)
    }
    expect((await rota(equipeA)).status).toBe(403)
    expect(await obterPresencaEvento(executar, equipeA, alvo.eventoId, NO_DIA)).toMatchObject({ ok: false, status: 403 })
    for (const contexto of [donoB, membroAmbosAtivoB]) expect((await rota(contexto)).status).toBe(404)
    for (const contexto of [donoA, membroAmbosAtivoA]) {
      const resposta = await rota(contexto)
      expect(resposta.status).toBe(200)
      expect(resposta.headers.get('cache-control')).toBe('no-store')
    }

    const marcacao = item(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    expect((await enviar([marcacao], { contexto: equipeA })).status).toBe(403)
    for (const contexto of [donoB, membroAmbosAtivoB]) {
      expect((await enviar([marcacao], { contexto })).resultados).toMatchObject([{ situacao: 'recusado', codigo: 'NAO_ENCONTRADA' }])
    }
    expect(await inscricaoDe(alvo.id)).toEqual({ situacao: 'confirmado', resultado: null })
    expect(await doExame(alvo.pessoaId)).toEqual([])
    // A RLS segura a equipe mesmo sem passar pelo serviço.
    expect(await executar(equipeA, (tx) => tx.update(inscricoes).set({ situacao: 'compareceu' }).where(eq(inscricoes.id, alvo.id)).returning())).toEqual([])
    await expect(
      executar(equipeA, (tx) => tx.insert(progressoes).values({ espacoId: donoA.espacoId, pessoaId: alvo.pessoaId, nivelId: nivel(3), concedidaEm: DIA, origem: 'exame' })),
    ).rejects.toThrow()

    expect((await enviar([marcacao], { contexto: membroAmbosAtivoA })).resultados).toMatchObject([{ situacao: 'aceito' }])
    expect(await inscricaoDe(alvo.id)).toEqual({ situacao: 'compareceu', resultado: 'aprovado' })
  })

  it('o celular do dono recebe só os eventos de hoje que não foram cancelados; a equipe, nenhum', async () => {
    const hoje = await novoEvento({ data: '2027-03-06', nome: 'De hoje' })
    const cancelado = await novoEvento({ data: '2027-03-06', nome: 'Cancelado' })
    await novoEvento({ data: '2027-03-07', nome: 'De amanhã' })
    await banco.db.update(eventosEspaco).set({ situacao: 'cancelado' }).where(eq(eventosEspaco.id, cancelado.id))
    await confirmado(2, hoje)
    const doDia = (contexto: ContextoSessao) =>
      executar(contexto, (tx) => listarPresencasDoDiaNoBanco(tx, contexto, '2027-03-06', new Date('2027-03-06T15:00:00Z')))
    const eventosDoDia = await doDia(donoA)
    expect(eventosDoDia.map((evento) => evento.nome)).toEqual(['De hoje'])
    expect(Object.keys(eventosDoDia[0]!.inscritos[0]!).sort()).toEqual(['inscricaoId', 'marcadoEm', 'nivel', 'nome', 'resultado', 'situacao'])
    expect(await doDia(equipeA)).toEqual([])
    expect(await doDia(donoB)).toEqual([])
  })
})

describe('aprovado sai com o nível novo (EVT.4)', () => {
  it('CA2 e CA4: grava presença, resultado, progressão com origem exame e data do evento, e o histórico só com IDs', async () => {
    const alvo = await confirmado(2)
    const id = gerarId()
    expect((await enviar([item(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z', id)], { agora: DEPOIS })).resultados).toEqual([{ id, situacao: 'aceito' }])
    expect(await inscricaoDe(alvo.id)).toEqual({ situacao: 'compareceu', resultado: 'aprovado' })
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(3))
    const [progressao, ...outras] = await doExame(alvo.pessoaId)
    expect(outras).toEqual([])
    expect(progressao).toMatchObject({ nivelId: nivel(3), concedidaEm: DIA, origem: 'exame', concedidaPor: donoA.usuarioId })

    const historico = await historicoDe(alvo.id)
    expect(historico).toHaveLength(1)
    expect(historico[0]).toMatchObject({ pessoaId: alvo.pessoaId, alvoTipo: 'inscricao', atorId: donoA.usuarioId })
    expect(historico[0]!.dados).toEqual({
      eventoId: alvo.eventoId, marcacaoId: id, marcadoEm: '2026-12-12T14:00:00.000Z', situacao: 'compareceu', resultado: 'aprovado', progressaoId: progressao!.id,
    })
    expect((await lista(alvo.eventoId)).inscritos[0]).toMatchObject({ resultado: 'aprovado', nivel: { situacao: 'registrado' } })
  })

  it('CA4: a linha do tempo diz o resultado, sem mostrar a marcação repetida', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    await marcar(alvo.id, 'aprovado', '2026-12-12T14:01:00.000Z')
    await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:02:00.000Z')
    await marcar(alvo.id, 'veio', '2026-12-12T14:03:00.000Z')
    await marcar(alvo.id, 'ausente', '2026-12-12T14:04:00.000Z')
    const historico = [...(await historicoDe(alvo.id)), ...(await historicoDe(alvo.id, TIPOS_EVENTO_EVENTOS.resultadoRepetido))]
    const frases = await executar(donoA, (tx) =>
      DESCRITOR_EVENTOS_EVENTOS.descrever({ espacoId: donoA.espacoId, t: ((chave: string) => chave) as never, tx }, historico as never),
    )
    expect(historico.map((evento) => frases.get(evento.id))).toEqual([
      'Resultado aprovado em Exame', 'Resultado não aprovado em Exame', 'Presença em Exame', 'Ausência em Exame', null,
    ])
  })

  it('não aprovado, presença sem resultado e ausência não mexem no nível', async () => {
    for (const [escolha, esperado] of [
      ['nao_aprovado', { situacao: 'compareceu', resultado: 'nao_aprovado' }],
      ['veio', { situacao: 'compareceu', resultado: null }],
      ['ausente', { situacao: 'ausente', resultado: null }],
    ] as const) {
      const alvo = await confirmado(2)
      expect(await marcar(alvo.id, escolha)).toMatchObject({ situacao: 'aceito' })
      expect(await inscricaoDe(alvo.id)).toEqual(esperado)
      expect(await progressoesDe(alvo.pessoaId)).toHaveLength(1)
    }
  })

  it('o nível indicado na lista confirmada vale sobre o próximo da ordem', async () => {
    const evento = await novoEvento({ data: '2026-12-13' })
    const pulou = await confirmado(2, evento)
    await confirmarLista('2026-12-13', pulou.pessoaId, 2, 5)
    expect(await marcar(pulou.id, 'aprovado', '2026-12-13T14:00:00.000Z', DEPOIS)).toMatchObject({ situacao: 'aceito' })
    expect(await nivelDe(pulou.pessoaId)).toBe(nivel(5))

    // Quem ficou de fora da lista e entrou no evento por outro caminho segue a ordem.
    const outro = await novoEvento({ data: '2026-12-14' })
    const fora = await confirmado(2, outro)
    await confirmarLista('2026-12-14', fora.pessoaId, 2, 5, false)
    await marcar(fora.id, 'aprovado', '2026-12-14T14:00:00.000Z', DEPOIS)
    expect(await nivelDe(fora.pessoaId)).toBe(nivel(3))
  })

  it('evento chamado pela lista usa a data da lista, mesmo que o exame seja noutro dia', async () => {
    const pessoaId = await novoAtivo(2)
    await confirmarLista('2026-12-08', pessoaId, 2, 4)
    const evento = await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-08' } })
    const { id } = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId }, AGORA))
    dadosDe(await confirmarInscricao(executar, donoA, id))
    await marcar(id, 'aprovado')
    expect(await nivelDe(pessoaId)).toBe(nivel(4))
    expect(await doExame(pessoaId)).toHaveLength(1)
  })

  it('sem nível começa pelo primeiro; no último nível, grava só o resultado', async () => {
    const semNivel = await confirmado()
    await marcar(semNivel.id, 'aprovado')
    expect(await nivelDe(semNivel.pessoaId)).toBe(nivel(0))

    const [ultimo] = await banco.db.select({ id: niveis.id }).from(niveis).where(eq(niveis.espacoId, donoA.espacoId)).orderBy(sql`ordem desc`).limit(1)
    const noTopo = await confirmado()
    dadosDe(await registrarProgressao(executar, donoA, { pessoaId: noTopo.pessoaId, nivelId: ultimo!.id, concedidaEm: '2026-06-01', origem: 'manual' }, { agora: AGORA }))
    expect(await nivelNaLista(noTopo)).toEqual({ situacao: 'ultimo', nome: null })
    expect(await marcar(noTopo.id, 'aprovado')).toMatchObject({ situacao: 'aceito' })
    expect(await inscricaoDe(noTopo.id)).toEqual({ situacao: 'compareceu', resultado: 'aprovado' })
    expect(await progressoesDe(noTopo.pessoaId)).toHaveLength(1)
    expect((await historicoDe(noTopo.id))[0]!.dados).toMatchObject({ resultado: 'aprovado', progressaoId: null })
  })

  it('quem já recebeu o nível por outro caminho não sobe duas vezes', async () => {
    // Graduado no próprio dia, pela ficha, antes da marcação.
    const noDia = await confirmado(2)
    await graduar(noDia.pessoaId, 3, DIA, NO_DIA)
    expect(await nivelNaLista(noDia)).toMatchObject({ situacao: 'ja_tem' })
    await marcar(noDia.id, 'aprovado')
    expect(await nivelDe(noDia.pessoaId)).toBe(nivel(3))
    expect(await progressoesDe(noDia.pessoaId)).toHaveLength(2)

    // Graduado antes do evento para o nível que constava na lista.
    const evento = await novoEvento({ data: '2026-12-15' })
    const antes = await confirmado(2, evento)
    await confirmarLista('2026-12-15', antes.pessoaId, 2, 3)
    await graduar(antes.pessoaId, 3, '2026-12-10', NO_DIA)
    await marcar(antes.id, 'aprovado', '2026-12-15T14:00:00.000Z', DEPOIS)
    expect(await nivelDe(antes.pessoaId)).toBe(nivel(3))
    expect(await progressoesDe(antes.pessoaId)).toHaveLength(2)
  })

  it('com o bloco de níveis desligado, grava o resultado sem progressão', async () => {
    const alvo = await confirmado(2)
    await banco.db.execute(sql`update public.espacos set blocos_ligados = array_remove(blocos_ligados, 'niveis') where id = ${donoA.espacoId}::uuid`)
    try {
      expect(await nivelNaLista(alvo)).toBeNull()
      expect(await marcar(alvo.id, 'aprovado')).toMatchObject({ situacao: 'aceito' })
    } finally {
      await banco.db.execute(sql`update public.espacos set blocos_ligados = array_append(blocos_ligados, 'niveis') where id = ${donoA.espacoId}::uuid`)
    }
    expect(await inscricaoDe(alvo.id)).toMatchObject({ resultado: 'aprovado' })
    expect(await progressoesDe(alvo.pessoaId)).toHaveLength(1)
    expect(await nivelNaLista(alvo)).toEqual({ situacao: 'sem_registro', nome: null })
  })

  it('se o histórico falhar, nem o resultado nem a progressão ficam gravados, e o resto do lote segue', async () => {
    const [falha, segue] = [await confirmado(2), await confirmado(2)]
    await banco.db.execute(sql`
      create function public.recusar_resultado_teste() returns trigger language plpgsql as $$
      begin raise exception 'falha forçada' using errcode = '23514'; end; $$`)
    await banco.db.execute(sql.raw(`
      create trigger recusar_resultado_teste before insert on public.eventos for each row
      when (new.tipo = '${TIPOS_EVENTO_EVENTOS.resultado}' and new.alvo_id = '${falha.id}') execute function public.recusar_resultado_teste()`))
    try {
      const em = '2026-12-12T14:00:00.000Z'
      expect((await enviar([item(falha.id, 'aprovado', em), item(segue.id, 'aprovado', em)])).resultados.map((r) => r.situacao)).toEqual(['recusado', 'aceito'])
    } finally {
      await banco.db.execute(sql`drop trigger recusar_resultado_teste on public.eventos`)
      await banco.db.execute(sql`drop function public.recusar_resultado_teste()`)
    }
    expect(await inscricaoDe(falha.id)).toEqual({ situacao: 'confirmado', resultado: null })
    expect(await doExame(falha.pessoaId)).toEqual([])
    expect(await doExame(segue.pessoaId)).toHaveLength(1)
  })
})

describe('fila: reenvio e ordem trocada (EVT.4)', () => {
  it('CA3: reenviar a mesma marcação não duplica progressão nem histórico', async () => {
    const alvo = await confirmado(2)
    const marcacao = item(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    expect((await enviar([marcacao, marcacao])).resultados.map((r) => r.situacao)).toEqual(['aceito', 'repetido'])
    expect((await enviar([marcacao], { agora: DEPOIS })).resultados[0]!.situacao).toBe('repetido')
    expect(await doExame(alvo.pessoaId)).toHaveLength(1)
    expect(await historicoDe(alvo.id)).toHaveLength(1)
  })

  it('vale a marcação mais recente pelo horário, em qualquer ordem de chegada', async () => {
    const aprova = await confirmado(2)
    await marcar(aprova.id, 'aprovado', '2026-12-12T14:10:00.000Z')
    expect(await marcar(aprova.id, 'nao_aprovado', '2026-12-12T14:05:00.000Z')).toMatchObject({ situacao: 'repetido' })
    expect(await inscricaoDe(aprova.id)).toEqual({ situacao: 'compareceu', resultado: 'aprovado' })
    expect(await nivelDe(aprova.pessoaId)).toBe(nivel(3))

    // Duas marcações no mesmo lote, com a mais nova primeiro.
    const reprova = await confirmado(2)
    const [antiga, nova] = [item(reprova.id, 'aprovado', '2026-12-12T14:05:00.000Z'), item(reprova.id, 'nao_aprovado', '2026-12-12T14:10:00.000Z')]
    expect((await enviar([nova, antiga])).resultados.map((r) => r.situacao)).toEqual(['aceito', 'repetido'])
    expect(await inscricaoDe(reprova.id)).toMatchObject({ resultado: 'nao_aprovado' })
    expect(await doExame(reprova.pessoaId)).toEqual([])
  })

  it('confirmar a mesma escolha mais tarde conta para a ordem, sem repetir progressão nem linha do tempo', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    expect(await marcar(alvo.id, 'aprovado', '2026-12-12T14:20:00.000Z')).toMatchObject({ situacao: 'aceito' })
    // Feita entre as duas e entregue por último: perde para a segunda.
    expect(await marcar(alvo.id, 'ausente', '2026-12-12T14:10:00.000Z')).toMatchObject({ situacao: 'repetido' })
    expect(await inscricaoDe(alvo.id)).toMatchObject({ resultado: 'aprovado' })
    expect(await doExame(alvo.pessoaId)).toHaveLength(1)
    expect(await historicoDe(alvo.id)).toHaveLength(1)
    // A progressão continua ligada à marcação: a correção seguinte a encontra.
    await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:30:00.000Z')
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(2))
  })

  it('celular com o relógio adiantado não trava as correções seguintes', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado', '2027-01-01T00:00:00.000Z')
    expect((await historicoDe(alvo.id))[0]!.dados).toMatchObject({ marcadoEm: NO_DIA.toISOString() })
    expect(await marcar(alvo.id, 'nao_aprovado', DEPOIS.toISOString(), DEPOIS)).toMatchObject({ situacao: 'aceito' })
    expect(await inscricaoDe(alvo.id)).toMatchObject({ resultado: 'nao_aprovado' })
  })
})

describe('leituras do lote (EVT.4)', () => {
  it('lê o catálogo de níveis e a lista confirmada uma vez, não uma por pessoa', async () => {
    const evento = await novoEvento()
    const alvos = [await confirmado(2, evento), await confirmado(4, evento), await confirmado(undefined, evento)]
    const { consultas, restaurar } = contarConsultas()
    try {
      const { resultados } = await enviar(alvos.map((alvo) => item(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')))
      expect(resultados.map((r) => r.situacao)).toEqual(['aceito', 'aceito', 'aceito'])
    } finally { restaurar() }
    expect(consultas.filter((texto) => texto.includes('public.listas_elegibilidade'))).toHaveLength(1)
    expect(consultas.filter((texto) => /from "niveis" where .* order by/.test(texto))).toHaveLength(1)
    expect(await Promise.all(alvos.map((alvo) => nivelDe(alvo.pessoaId)))).toEqual([nivel(3), nivel(5), nivel(0)])
  })
})

describe('correção depois de aprovar (EVT.4)', () => {
  it.each(['nao_aprovado', 'ausente', 'veio'] as const)('aprovado que vira %s volta ao nível anterior, com a correção no histórico', async (escolha) => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado')
    const [aprovada] = await doExame(alvo.pessoaId)
    // Dias depois: o dono não tem prazo para corrigir.
    expect(await marcar(alvo.id, escolha, '2026-12-19T14:00:00.000Z', DEPOIS)).toMatchObject({ situacao: 'aceito' })
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(2))
    const todas = await progressoesDe(alvo.pessoaId)
    expect(todas.map((p) => p.origem)).toEqual(['manual', 'exame', 'correcao'])
    expect(todas[2]).toMatchObject({ corrigeId: aprovada!.id, nivelId: nivel(2), concedidaEm: DIA, concedidaPor: donoA.usuarioId })
    expect((await historicoDe(alvo.id)).at(-1)!.dados).toMatchObject({ progressaoId: null, correcaoId: todas[2]!.id })
  })

  it('aprovar de novo registra outra progressão, e só ela vale', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    await marcar(alvo.id, 'ausente', '2026-12-12T14:01:00.000Z')
    await marcar(alvo.id, 'aprovado', '2026-12-12T14:02:00.000Z')
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(3))
    expect(await doExame(alvo.pessoaId)).toHaveLength(2)
    await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:03:00.000Z')
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(2))
  })

  it('uma progressão posterior, feita por outro caminho, fica como está', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado')
    const posterior = await graduar(alvo.pessoaId, 5, '2026-12-18', DEPOIS)
    await marcar(alvo.id, 'nao_aprovado', '2026-12-19T14:00:00.000Z', DEPOIS)
    expect(await nivelDe(alvo.pessoaId)).toBe(nivel(5))
    const correcoes = (await progressoesDe(alvo.pessoaId)).filter((p) => p.origem === 'correcao')
    expect(correcoes).toHaveLength(1)
    expect(correcoes[0]!.corrigeId).not.toBe(posterior)
  })

  it('progressão já desfeita na ficha não é corrigida de novo', async () => {
    const alvo = await confirmado(2)
    await marcar(alvo.id, 'aprovado')
    const [aprovada] = await doExame(alvo.pessoaId)
    await banco.db.insert(progressoes).values({ espacoId: donoA.espacoId, pessoaId: alvo.pessoaId, nivelId: nivel(2), concedidaEm: DIA, origem: 'correcao', corrigeId: aprovada!.id })
    expect((await lista(alvo.eventoId)).inscritos[0]!.nivel).toEqual({ situacao: 'sem_registro', nome: null })
    expect(await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:30:00.000Z')).toMatchObject({ situacao: 'aceito' })
    expect((await progressoesDe(alvo.pessoaId)).filter((p) => p.origem === 'correcao')).toHaveLength(1)
  })

  it('quem não tinha nível volta a ficar sem, também na chamada e no preparo do dia', async () => {
    const alvo = await confirmado()
    await marcar(alvo.id, 'aprovado')
    const naChamada = async () =>
      (await prepararDia(executar, donoA, NO_DIA)).listas.flatMap((l) => l.pessoas).filter((p) => p.pessoaId === alvo.pessoaId).map((p) => p.nivel?.id ?? null)
    const compromissoId = gerarId()
    const naLista = async () => {
      const chamada = dadosDe(await obterListaPresencaCompromisso(executar, donoA, compromissoId, { agora: () => NO_DIA }))
      return chamada.pessoas.find((p) => p.pessoaId === alvo.pessoaId)!.nivel?.id ?? null
    }
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
      values (${compromissoId}::uuid, ${donoA.espacoId}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localA}::uuid, ${DIA}::date, '06:15', 30, 'extra', 'prevista')`)
    expect(new Set(await naChamada())).toEqual(new Set([nivel(0)]))
    expect(await naLista()).toBe(nivel(0))
    await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:30:00.000Z')
    expect(await nivelDe(alvo.pessoaId)).toBeNull()
    expect(new Set(await naChamada())).toEqual(new Set([null]))
    expect(await naLista()).toBeNull()
  })
})

describe('o que a marcação recusa (EVT.4)', () => {
  it('evento cancelado, inscrição cancelada depois de baixar a lista e inscrição sem confirmação', async () => {
    const cancelado = await confirmado(2)
    await banco.db.update(eventosEspaco).set({ situacao: 'cancelado' }).where(eq(eventosEspaco.id, cancelado.eventoId))
    expect(await marcar(cancelado.id, 'aprovado')).toMatchObject({ situacao: 'recusado', codigo: 'CANCELADO', mensagem: 'Este evento foi cancelado.' })
    expect((await lista(cancelado.eventoId)).cancelado).toBe(true)

    const saiu = await confirmado(2)
    dadosDe(await cancelarInscricao(executar, donoA, saiu.id, AGORA))
    expect(await marcar(saiu.id, 'aprovado')).toMatchObject({ situacao: 'recusado', codigo: 'INSCRICAO_CANCELADA' })
    expect(await inscricaoDe(saiu.id)).toMatchObject({ situacao: 'cancelado' })

    const evento = await novoEvento()
    const { id, pessoaId } = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId: await novoAtivo(2) }, AGORA))
    expect(await marcar(id, 'aprovado')).toMatchObject({ situacao: 'recusado', codigo: 'NAO_CONFIRMADA' })
    expect(await marcar(gerarId(), 'aprovado')).toMatchObject({ situacao: 'recusado', codigo: 'NAO_ENCONTRADA' })
    for (const pessoa of [cancelado.pessoaId, saiu.pessoaId, pessoaId]) expect(await doExame(pessoa)).toEqual([])
  })

  it('evento que não aceita mais inscrições ainda recebe a presença', async () => {
    const alvo = await confirmado(2)
    await banco.db.update(eventosEspaco).set({ situacao: 'encerrado' }).where(eq(eventosEspaco.id, alvo.eventoId))
    expect(await marcar(alvo.id, 'aprovado')).toMatchObject({ situacao: 'aceito' })
  })

  it('evento que não é exame tem só presença', async () => {
    for (const tipo of ['festa', 'aula_aberta', 'campeonato']) {
      const alvo = await confirmado(2, await novoEvento({ tipo, nome: 'Outro' }))
      expect(await lista(alvo.eventoId)).toMatchObject({ temResultado: false, inscritos: [{ nivel: null }] })
      expect(await marcar(alvo.id, 'aprovado')).toMatchObject({ situacao: 'recusado', codigo: 'SEM_RESULTADO' })
      expect(await marcar(alvo.id, 'veio', '2026-12-12T14:01:00.000Z')).toMatchObject({ situacao: 'aceito' })
      expect(await inscricaoDe(alvo.id)).toEqual({ situacao: 'compareceu', resultado: null })
      expect(await progressoesDe(alvo.pessoaId)).toHaveLength(1)
    }
  })

  it('dados fora do formato: ausente com resultado, situação livre e identificador fora do padrão', async () => {
    const alvo = await confirmado(2)
    const base = item(alvo.id, 'aprovado', '2026-12-12T14:00:00.000Z')
    const invalidos = [
      { ...base, id: gerarId(), dados: { ...base.dados, situacao: 'ausente' } },
      { ...base, id: gerarId(), dados: { ...base.dados, situacao: 'confirmado', resultado: null } },
      { ...base, id: gerarId(), dados: { ...base.dados, resultado: 'campeao' } },
      { ...base, id: gerarId(), dados: { ...base.dados, observacao: 'texto livre' } },
      { ...base, id: 'c56a4180-65aa-42ec-a945-5fd21dec0538' },
    ]
    expect((await enviar(invalidos as never)).resultados.map((r) => r.codigo)).toEqual([
      'VALIDATION_FAILED', 'VALIDATION_FAILED', 'VALIDATION_FAILED', 'VALIDATION_FAILED', 'ID_INVALIDO',
    ])
    expect(await inscricaoDe(alvo.id)).toEqual({ situacao: 'confirmado', resultado: null })
  })
})

describe('painel, taxa e dados pessoais depois do evento (EVT.4)', () => {
  it('quem veio ou faltou continua no funil, sem pendência, e não pode mais cancelar', async () => {
    const evento = await novoEvento()
    const [veio, faltou] = [await confirmado(2, evento), await confirmado(2, evento)]
    await confirmado(2, evento)
    await marcar(veio.id, 'aprovado')
    await marcar(faltou.id, 'ausente')
    const painel = { convidados: 3, inscritos: 3, confirmados: 3 }
    const aberto = dadosDe(await obterEvento(executar, donoA, evento.id, NO_DIA))
    expect(aberto).toMatchObject({ painel, podeMarcarPresenca: true })
    expect(aberto.inscricoes.every((inscricao) => inscricao.pendencias.length === 0)).toBe(true)
    expect(dadosDe(await listarEventos(executar, donoA, NO_DIA)).proximos.find((e) => e.id === evento.id)).toMatchObject({ painel })
    expect(dadosDe(await obterEvento(executar, donoA, evento.id, AGORA)).podeMarcarPresenca).toBe(false)
    expect(dadosDe(await obterEvento(executar, equipeA, evento.id, NO_DIA))).not.toHaveProperty('podeMarcarPresenca')
    for (const { id } of [veio, faltou]) expect(await cancelarInscricao(executar, donoA, id, NO_DIA)).toMatchObject({ ok: false, status: 409 })
  })

  it('desfazer o recebimento depois da presença reabre a taxa e não apaga presença, resultado nem nível', async () => {
    const taxa = dadosDe(await criarOferta(executar, donoA, { nome: 'Taxa do dia', tipo: 'avulsa', valorCentavos: 9_000, valeDesde: '2026-11-01' }, { agora: AGORA }))
    const evento = await novoEvento({ ofertaTaxaId: taxa.id })
    const pessoaId = await novoAtivo(2)
    const { id } = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId }, AGORA))
    const [cobranca] = await banco.db.select({ id: cobrancaItens.cobrancaId }).from(cobrancaItens).where(eq(cobrancaItens.referenciaId, id))
    const opcoes = { agora: AGORA, ouvinte: OUVINTE_COBRANCA_EVENTOS }
    dadosDe(await registrarRecebimento(executar, donoA, cobranca!.id, { valorCentavos: 9_000, forma: 'dinheiro' }, opcoes))
    if ((await inscricaoDe(id))!.situacao === 'inscrito') dadosDe(await confirmarInscricao(executar, donoA, id))
    expect(await marcar(id, 'aprovado')).toMatchObject({ situacao: 'aceito' })
    expect(dadosDe(await obterEvento(executar, donoA, evento.id, NO_DIA)).painel).toMatchObject({ confirmados: 1, semPagamento: 0, recebidoCentavos: 9_000 })

    const [recebimento] = (await banco.db.execute<{ id: string; criado_em: string }>(sql`select id::text as id, criado_em from public.recebimentos where cobranca_id = ${cobranca!.id}::uuid`)).rows
    dadosDe(await desfazerRecebimento(executar, donoA, cobranca!.id, recebimento!.id, { ...opcoes, agora: new Date(recebimento!.criado_em) }))
    expect(await inscricaoDe(id)).toEqual({ situacao: 'compareceu', resultado: 'aprovado' })
    expect(await nivelDe(pessoaId)).toBe(nivel(3))
    expect(dadosDe(await obterEvento(executar, donoA, evento.id, NO_DIA)).painel).toMatchObject({ confirmados: 1, recebidoCentavos: 0 })
  })

  it('exporta e apaga os dados de quem foi aprovado e corrigido', async () => {
    const alvo = await confirmado(2, undefined, 'Titular Sintético')
    await marcar(alvo.id, 'aprovado')
    await marcar(alvo.id, 'nao_aprovado', '2026-12-12T14:30:00.000Z')
    const exportado = JSON.stringify(await executar(donoA, (tx) => exportarTitular(tx, donoA, alvo.pessoaId, ['nucleo', 'pessoas', 'niveis'])))
    for (const trecho of ['"nao_aprovado"', '"correcao"', TIPOS_EVENTO_EVENTOS.resultado]) expect(exportado).toContain(trecho)
    expect(await executar(donoA, (tx) => previaTitular(tx, donoA, alvo.pessoaId))).toBeTruthy()

    await executar(donoA, (tx) => apagarTitular(tx, donoA, alvo.pessoaId, 'Titular Sintético'))
    expect(await inscricaoDe(alvo.id)).toBeUndefined()
    expect(await progressoesDe(alvo.pessoaId)).toEqual([])
    expect(await historicoDe(alvo.id)).toEqual([])
    const restos = await banco.db.execute(sql`select 1 from public.eventos where dados::text like ${`%${alvo.pessoaId}%`} or dados::text like '%marcacaoId%' and pessoa_id is null`)
    expect(restos.rows).toEqual([])
  })
})
