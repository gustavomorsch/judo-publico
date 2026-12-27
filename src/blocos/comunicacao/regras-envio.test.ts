import { and, eq, sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { registrarRecebimento } from '../dinheiro/index.ts'
import { aceites, termos, termoVersoes, temAceite } from '../documentos/index.ts'
import { espacos, eventos, gerarId, tarefas, type ExecutorTarefa } from '../nucleo/index.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, comTransacaoSistemaSemEspacoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarExecutoresEnvioApi, enviarPelaApiNoBanco, TIPO_TAREFA_ENVIAR_API } from './envio-api.ts'
import { janelasWhatsapp, mensagens } from './esquema.ts'
import { marcarMensagemEnviada } from './mensagens.ts'
import { podeEnviar } from './regras-envio.ts'
import { criarRotasComunicacao } from './rotas.ts'

const A = DEMO_IDS.espacoA
const P = DEMO_IDS.carlaA
const DONO = CENARIO_DEMO.donoA
const DIA = new Date('2026-12-23T15:00:00Z')
let banco: BancoTeste
const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>, espaco: string = A) =>
  comTransacaoSistemaNoBanco(banco.db, espaco, (tx) => fn(tx as unknown as TransacaoNodePg))
const usuario = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
async function aceitar() {
  const [t] = await banco.db.select().from(termos).where(and(eq(termos.espacoId, A), eq(termos.tipo, 'mensagens')))
  const [v] = await banco.db.select().from(termoVersoes).where(eq(termoVersoes.termoId, t!.id))
  await banco.db.insert(aceites).values({ espacoId: A, termoVersaoId: v!.id, aceitoPor: P, emNomeDe: DEMO_IDS.anaA, canal: 'link' })
  return t!.id
}
async function pedir(agora = DIA, chave = gerarId(), urgente = false) {
  return sistema((tx) => enviarPelaApiNoBanco(tx, DONO, { pessoaId: P, modelo: 'hello_world', origem: { bloco: 'dinheiro', id: DEMO_IDS.cobrancaParcialA }, chave },
    { agora, urgente, aprovadoPeloDono: urgente }))
}
async function registrarTres() {
  for (const origemBloco of ['dinheiro', 'retencao', 'reputacao']) await banco.db.insert(mensagens).values({
    espacoId: A, pessoaId: P, telefone: '+5521999990020', modeloChave: 'boas_vindas', textoFinal: 'Mensagem de teste.',
    origemBloco, chaveIdempotencia: gerarId(), situacao: 'enviada', enviadaEm: DIA,
  })
}
const enviar = vi.fn(async () => ({ desfecho: 'aceita' as const, resumoExterno: 'a'.repeat(64) }))
const executores = () => criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar }) })
async function processar(resultado: Awaited<ReturnType<typeof pedir>>, agora = DIA, exec: Readonly<Record<string, ExecutorTarefa>> = executores()) {
  expect(resultado.ok).toBe(true)
  if (!resultado.ok || !resultado.dados.tarefaId) throw new Error('Tarefa não criada')
  await processarTarefaAgoraNoBanco(banco.db, { espacoId: A, id: resultado.dados.tarefaId }, { agora, executores: exec })
}

beforeEach(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db); enviar.mockClear() })
afterEach(async () => { await banco.fechar() })

describe('COM.6: regras únicas antes de sair', () => {
  it('CA1: sem aceite devolve só assistido e mantém idempotência, mesmo após enviar', async () => {
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: DIA, canal: 'api' }))).toMatchObject({ decisao: 'so_assistido' })
    const chave = gerarId()
    const resultado = await pedir(DIA, chave)
    expect(resultado).toMatchObject({ ok: true, dados: { tarefaId: null, regra: { decisao: 'so_assistido' } } })
    if (!resultado.ok) return
    const [m] = await banco.db.select().from(mensagens).where(eq(mensagens.id, resultado.dados.mensagemId))
    expect(m).toMatchObject({ situacao: 'preparada', canal: 'whatsapp_assistido', motivoRegra: 'Sem aceite para mensagens: só assistido.' })
    expect(await marcarMensagemEnviada(usuario, DONO, m!.id, {}, { agora: () => DIA })).toMatchObject({ ok: true })
    expect(await pedir(DIA, chave)).toMatchObject({ ok: true, dados: { mensagemId: m!.id, tarefaId: null } })
    expect(enviar).not.toHaveBeenCalled()
  })

  it('CA2: 22h agenda para 8h e a tarefa só envia quando chega a hora', async () => {
    await aceitar()
    const agora = new Date('2026-12-24T01:00:00Z')
    const resultado = await pedir(agora)
    expect(resultado).toMatchObject({ ok: true, dados: { regra: { decisao: 'agendar', para: '2026-12-24T11:00:00.000Z' } } })
    await processar(resultado, agora)
    expect(enviar).not.toHaveBeenCalled()
    await processar(resultado, new Date('2026-12-24T11:00:00Z'))
    expect(enviar).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['2026-12-24T02:59:59Z', '2026-12-24T11:00:00.000Z'],
    ['2026-12-24T03:00:00Z', '2026-12-24T11:00:00.000Z'],
    ['2026-12-24T10:59:59Z', '2026-12-24T11:00:00.000Z'],
  ])('silêncio atravessa meia-noite: %s', async (agora, para) => {
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: new Date(agora), canal: 'whatsapp_assistido' }))).toMatchObject({ decisao: 'agendar', para })
  })

  it('respeita outro fuso e silêncio diurno; os limites são inclusivo no início e exclusivo no fim', async () => {
    await banco.db.update(espacos).set({ fuso: 'Asia/Tokyo' }).where(eq(espacos.id, A))
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: new Date('2026-12-23T13:00:00Z'), canal: 'whatsapp_assistido' }))).toMatchObject({ decisao: 'agendar', para: '2026-12-23T23:00:00.000Z' })
    await banco.db.update(espacos).set({ silencioInicio: 12 * 60, silencioFim: 14 * 60 }).where(eq(espacos.id, A))
    for (const [hora, decisao] of [['02:59:59', 'pode'], ['03:00:00', 'agendar'], ['05:00:00', 'pode']]) {
      expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: new Date(`2026-12-23T${hora}Z`), canal: 'whatsapp_assistido' }))).toMatchObject({ decisao })
    }
  })

  it('CA3: soma todos os blocos e bloqueia a quarta; a semana vira na segunda local', async () => {
    await registrarTres()
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: DIA, canal: 'whatsapp_assistido' }))).toMatchObject({ decisao: 'bloqueado', motivo: expect.stringContaining('Limite semanal') })
    const proximaSegunda = new Date('2026-12-28T11:00:00Z')
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: proximaSegunda, canal: 'whatsapp_assistido' }))).toMatchObject({ decisao: 'pode' })
  })

  it('CA4: urgência aprovada pelo dono passa do limite e registra o histórico, nunca o silêncio', async () => {
    await aceitar(); await registrarTres()
    const resultado = await pedir(DIA, gerarId(), true)
    await processar(resultado)
    expect(enviar).toHaveBeenCalledTimes(1)
    expect(await banco.db.select().from(eventos).where(eq(eventos.tipo, 'comunicacao.limite_excedido_urgente'))).toMatchObject([{ dados: { urgenteAprovada: true, canal: 'api' } }])
    for (const ctx of [CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoA]) {
      expect(await sistema((tx) => podeEnviar(tx, ctx, P, 'aviso', { agora: DIA, canal: 'api', urgente: true, aprovadoPeloDono: true }))).toMatchObject({ decisao: 'bloqueado' })
    }
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: new Date('2026-12-24T01:00:00Z'), canal: 'api', urgente: true, aprovadoPeloDono: true }))).toMatchObject({ decisao: 'agendar' })
  })

  it('assistido exige aprovação explícita do dono e grava a exceção de urgência', async () => {
    await registrarTres()
    expect(await marcarMensagemEnviada(usuario, DONO, DEMO_IDS.mensagemPreparadaA1, {}, { agora: () => DIA })).toMatchObject({ ok: false, code: 'REGRA_ENVIO' })
    expect(await marcarMensagemEnviada(usuario, DONO, DEMO_IDS.mensagemPreparadaA1, { urgente: true }, { agora: () => DIA })).toMatchObject({ ok: true })
    expect(await banco.db.select().from(eventos).where(eq(eventos.tipo, 'comunicacao.limite_excedido_urgente'))).toMatchObject([{ dados: { urgenteAprovada: true, canal: 'whatsapp_assistido' } }])
  })

  it('reconfere o aceite vigente antes da chamada externa, mesmo com a janela aberta', async () => {
    const termoId = await aceitar()
    expect(await temAceite(usuario, DONO, P, 'mensagens')).toBe(true)
    const resultado = await pedir()
    await banco.db.insert(termoVersoes).values({ espacoId: A, termoId, versao: 20, texto: 'Nova autorização.' })
    await processar(resultado)
    expect(enviar).not.toHaveBeenCalled()
    if (!resultado.ok) return
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.id, resultado.dados.mensagemId))).toMatchObject([{ situacao: 'preparada', canal: 'whatsapp_assistido' }])
  })

  it('reconfere silêncio alterado enquanto esperava e não perde o envio adiado', async () => {
    await aceitar()
    const resultado = await pedir()
    await banco.db.update(espacos).set({ silencioInicio: 1200, silencioFim: 540 }).where(eq(espacos.id, A))
    await processar(resultado, DIA, criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar }), agora: () => new Date('2026-12-24T01:00:00Z') }))
    expect(enviar).not.toHaveBeenCalled()
    const [adiada] = await banco.db.select().from(tarefas).where(and(eq(tarefas.tipo, 'comunicacao.enviar_api'), eq(tarefas.situacao, 'pendente')))
    expect(adiada?.proximaTentativaEm.toISOString()).toBe('2026-12-24T12:00:00.000Z')
    await processarTarefaAgoraNoBanco(banco.db, { espacoId: A, id: adiada!.id }, { agora: new Date('2026-12-24T12:00:00Z'), executores: executores() })
    expect(enviar).toHaveBeenCalledTimes(1)
  })

  it('duas solicitações concorrentes, API e assistido, disputam a última vaga', async () => {
    await aceitar()
    await registrarTres()
    // Restam duas enviadas e uma vaga, além da mensagem assistida preparada pelo seed.
    await banco.db.delete(mensagens).where(and(eq(mensagens.origemBloco, 'reputacao'), eq(mensagens.pessoaId, P)))
    const api = await pedir()
    await Promise.all([
      processar(api),
      marcarMensagemEnviada(usuario, DONO, DEMO_IDS.mensagemPreparadaA1, {}, { agora: () => DIA }),
    ])
    const total = await banco.db.execute<{ n: number }>(sql`select count(*)::int n from public.mensagens where espaco_id=${A}::uuid and pessoa_id=${P}::uuid and enviada_em = ${DIA.toISOString()}::timestamptz`)
    expect(total.rows[0]?.n).toBe(3)
  })

  it('falha sem saída libera a cota; sem confirmação mantém a reserva', async () => {
    await aceitar(); await registrarTres()
    await banco.db.delete(mensagens).where(and(eq(mensagens.origemBloco, 'reputacao'), eq(mensagens.pessoaId, P)))
    const recusada = await pedir()
    await processar(recusada, DIA, criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar: async () => ({ desfecho: 'recusada', codigo: '131026' }) }) }))
    const incerta = await pedir()
    await processar(incerta, DIA, criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar: async () => ({ desfecho: 'incerta', codigo: 'SEM_RESPOSTA' }) }) }))
    expect(await pedir()).toMatchObject({ ok: false, code: 'REGRA_ENVIO' })
  })

  it('cobrança resolvida cancela API na fila e preserva idempotência e histórico', async () => {
    await aceitar()
    const resultado = await pedir()
    expect(await registrarRecebimento(usuario, DONO, DEMO_IDS.cobrancaParcialA, { valorCentavos: 6200, forma: 'pix' }, { agora: DIA })).toMatchObject({ ok: true, dados: { cobranca: { situacao: 'paga' } } })
    await processar(resultado)
    expect(enviar).not.toHaveBeenCalled()
    if (!resultado.ok) return
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.id, resultado.dados.mensagemId))).toMatchObject([{ situacao: 'falhou', falhaCodigo: 'ORIGEM_RESOLVIDA', tentativaEm: null }])
  })

  it('mais de 10 destinatários exige aprovação do dono, também em urgência', async () => {
    for (const [quantidadeDestinatarios, aprovadoPeloDono, decisao] of [[10, false, 'pode'], [11, false, 'bloqueado'], [11, true, 'pode']] as const) {
      expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: DIA, canal: 'whatsapp_assistido', quantidadeDestinatarios, aprovadoPeloDono }))).toMatchObject({ decisao })
    }
  })

  it('CA5: dono muda silêncio para 20h; equipe recebe 403; quatro usuários e espaço ativo isolados', async () => {
    function app(ctx: ContextoSessao) {
      const rotas = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      rotas.use('*', async (c, next) => { c.set('contexto', ctx); await next() })
      rotas.route('/', criarRotasComunicacao({ executarTransacao: (_env, contexto, fn) => usuario(contexto, fn) }))
      return rotas
    }
    const entrada = { silencioInicio: 1200, silencioFim: 480, limiteSemanalMensagens: 3 }
    const salvar = (ctx: ContextoSessao) => app(ctx).request('/regras-envio', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entrada) })
    expect((await salvar(CENARIO_DEMO.equipeA)).status).toBe(403)
    expect((await app(CENARIO_DEMO.equipeA).request('/regras-envio')).status).toBe(403)
    expect((await salvar(DONO)).status).toBe(200)
    for (const ctx of [CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
      const res = await app(ctx).request('/regras-envio')
      expect((await res.json()).regras.silencioInicio).toBe(1260)
    }
    expect(await sistema((tx) => podeEnviar(tx, DONO, P, 'aviso', { agora: new Date('2026-12-23T23:30:00Z'), canal: 'whatsapp_assistido' }))).toMatchObject({ decisao: 'agendar', para: '2026-12-24T11:00:00.000Z' })
    expect((await app(DONO).request('/regras-envio', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...entrada, silencioFim: 1200 }) })).status).toBe(400)
    await aceitar()
    expect(await sistema((tx) => tx.execute<{ tem: boolean }>(sql`select privado.tem_aceite_mensagens(${P}::uuid) tem`), DEMO_IDS.espacoB)).toMatchObject({ rows: [{ tem: false }] })
    expect(await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => tx.execute(sql`select privado.tem_aceite_mensagens(${P}::uuid) tem`))).toMatchObject({ rows: [{ tem: false }] })
    expect(await sistema((tx) => tx.execute(sql`select has_table_privilege('app_sistema','public.aceites','SELECT') permitido`))).toMatchObject({ rows: [{ permitido: false }] })
  })
})


it('aceite vigente fica disponível ao dono e ao sistema, mas não à equipe', async () => {
  await aceitar()
  const ler = (tx: TransacaoNodePg) => tx.execute<{ tem: boolean }>(sql`select privado.tem_aceite_mensagens(${P}::uuid) tem`)
  expect((await usuario(DONO, ler)).rows).toEqual([{ tem: true }])
  expect((await sistema(ler)).rows).toEqual([{ tem: true }])
  expect((await usuario(CENARIO_DEMO.equipeA, ler)).rows).toEqual([{ tem: false }])
})

it.each(['pedido da API', 'tentativa da API', 'clique assistido'] as const)('pede a trava da pessoa antes de contar no %s', async (etapa) => {
  await aceitar()
  const consultas: string[] = []
  async function medir<T>(tx: TransacaoNodePg, fn: () => Promise<T>): Promise<T> {
    // O spy só observa a ordem. Todas as consultas continuam executando no PGlite real.
    const observadas = vi.spyOn(tx, 'execute')
    try { return await fn() } finally {
      consultas.push(...observadas.mock.calls.map(([q]) => typeof q === 'string' ? q : new PgDialect().sqlToQuery(q.getSQL()).sql))
      observadas.mockRestore()
    }
  }
  if (etapa === 'pedido da API') {
    await sistema((tx) => medir(tx, () => enviarPelaApiNoBanco(tx, DONO, {
      pessoaId: P, modelo: 'hello_world', origem: { bloco: 'comunicacao' }, chave: gerarId(),
    }, { agora: DIA })))
  } else if (etapa === 'tentativa da API') {
    const resultado = await pedir()
    const base = executores()[TIPO_TAREFA_ENVIAR_API]!
    const medido: ExecutorTarefa = async (ctx) => medir(ctx.tx, async () => base(ctx))
    await processar(resultado, DIA, { [TIPO_TAREFA_ENVIAR_API]: medido })
  } else {
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => usuario(ctx, (tx) => medir(tx, () => fn(tx)))
    expect(await marcarMensagemEnviada(executar, DONO, DEMO_IDS.mensagemPreparadaA1, {}, { agora: () => DIA })).toMatchObject({ ok: true })
  }
  const trava = consultas.findIndex((q) => q.includes('pg_advisory_xact_lock'))
  const contagem = consultas.findIndex((q) => q.includes('count(*)') && q.includes('from public.mensagens'))
  expect(trava).toBeGreaterThanOrEqual(0)
  expect(contagem).toBeGreaterThan(trava)
})

it.each([
  ['2026-12-24T03:00:00Z', false],
  ['2026-12-24T11:00:00Z', false],
  ['2026-12-24T12:00:00Z', true],
] as const)('texto livre com janela até %s é conferido contra o fim do silêncio', async (fim, permitido) => {
  await aceitar()
  await banco.db.update(janelasWhatsapp).set({ abertaAte: new Date(fim) }).where(and(eq(janelasWhatsapp.espacoId, A), eq(janelasWhatsapp.telefone, '+5521999990020')))
  const chave = gerarId()
  const resultado = await sistema((tx) => enviarPelaApiNoBanco(tx, DONO, {
    pessoaId: P, texto: 'Aviso de teste.', origem: { bloco: 'comunicacao' }, chave,
  }, { agora: new Date('2026-12-24T01:00:00Z') }))
  expect(resultado.ok).toBe(permitido)
  if (permitido) {
    expect(resultado).toMatchObject({ dados: { regra: { decisao: 'agendar', para: '2026-12-24T11:00:00.000Z' } } })
  } else {
    expect(resultado).toMatchObject({ ok: false, code: 'FORA_DA_JANELA' })
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.chaveIdempotencia, chave))).toEqual([])
  }
})

it('falha antes da chamada limpa o agendamento e o motivo de silêncio antigos', async () => {
  await aceitar()
  const resultado = await pedir(new Date('2026-12-24T01:00:00Z'))
  await processar(resultado, new Date('2026-12-24T11:00:00Z'), criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: false, codigo: 'SEM_CONEXAO' }) }))
  if (!resultado.ok) throw new Error('Mensagem não criada')
  expect(await banco.db.select().from(mensagens).where(eq(mensagens.id, resultado.dados.mensagemId))).toMatchObject([
    { situacao: 'falhou', falhaCodigo: 'SEM_CONEXAO', agendadaPara: null, motivoRegra: null, tentativaEm: null },
  ])
  expect(enviar).not.toHaveBeenCalled()
})
