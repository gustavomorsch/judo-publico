import { and, eq, like, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { ROTINAS_PRODUCAO } from '../../rotinas/index.ts'
import { executarRodadaAgendadorNoBanco, type GatilhoAgendador } from '../../servidor/agendador.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { authUsers, espacos, eventos, gerarId, membros, tarefas } from '../nucleo/index.ts'
import { ROTINAS_GESTAO, TIPO_TAREFA_ENVIAR_RESUMO_SEMANA, TIPO_TAREFA_RESUMO_SEMANA } from './index.ts'

const ENV: Bindings = {
  AMBIENTE: 'producao',
  APP_URL: 'https://app.exemplo',
  RESEND_API_KEY: 'chave-de-teste',
  EMAIL_REMETENTE: 'Rahz <avisos@envio.mtd.management>',
}
// Segunda, 04/01/2027: a semana anterior é a 53 de 2026. 10h UTC são 7h em São Paulo.
const SEGUNDA_7H = '2027-01-04T10:00:00.000Z'
const SEGUNDA_8H = '2027-01-04T11:00:00.000Z'
const LINK_A = `https://app.exemplo/resumo/semana/2026-S53?espaco=${DEMO_IDS.espacoA}`

interface EmailEntregue { to: string[]; subject: string; text: string }

// Imita o provedor: a mesma chave de idempotência nunca entrega duas vezes.
function criarProvedor() {
  const chaves = new Map<string, string>()
  const entregues: EmailEntregue[] = []
  const pedidos: string[] = []
  let antes: (email: EmailEntregue) => Response | undefined = () => undefined
  let depois: () => void = () => undefined
  return {
    entregues,
    pedidos,
    falharCom(fn: (email: EmailEntregue) => Response | undefined) { antes = fn },
    cairDepoisDeEntregar(fn: () => void) { depois = fn },
    normalizar() { antes = () => undefined; depois = () => undefined },
    fetch: async (_url: string, init?: RequestInit) => {
      const chave = new Headers(init?.headers).get('Idempotency-Key')!
      const corpo = String(init?.body)
      const email = JSON.parse(corpo) as EmailEntregue
      pedidos.push(chave)
      const falha = antes(email)
      if (falha) return falha
      const anterior = chaves.get(chave)
      if (anterior !== undefined && anterior !== corpo) {
        return Response.json({ name: 'invalid_idempotent_request' }, { status: 409 })
      }
      if (anterior === undefined) {
        chaves.set(chave, corpo)
        entregues.push(email)
      }
      depois()
      return Response.json({ id: 'email-1' })
    },
  }
}

describe('GES.6: aviso das segundas com o resumo da semana', () => {
  let banco: BancoTeste
  let provedor: ReturnType<typeof criarProvedor>
  let saidas: string[]

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 60_000)
  afterAll(() => banco?.fechar())
  beforeEach(async () => {
    provedor = criarProvedor()
    saidas = []
    for (const metodo of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, metodo).mockImplementation((...partes) => void saidas.push(partes.map(String).join(' ')))
    }
    await banco.db.delete(tarefas).where(like(tarefas.tipo, 'gestao.%'))
    await banco.db.update(espacos).set({ criadoEm: new Date('2026-01-01T12:00:00Z'), fuso: 'America/Sao_Paulo' })
    await banco.db.update(membros).set({ encerradoEm: null }).where(eq(membros.papel, 'dono'))
  })
  afterEach(() => vi.restoreAllMocks())

  const rodada = (agora: string, opcoes: { env?: Bindings; gatilho?: GatilhoAgendador } = {}) =>
    executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: opcoes.gatilho ?? 'hora',
      agora: new Date(agora),
      rotinas: ROTINAS_GESTAO,
      env: opcoes.env ?? ENV,
      fetchEmail: provedor.fetch,
    })
  const lerTarefas = (tipo: string, espacoId: string = DEMO_IDS.espacoA) =>
    banco.db.select().from(tarefas).where(and(eq(tarefas.tipo, tipo), eq(tarefas.espacoId, espacoId)))
  const paraDonoA = () => provedor.entregues.filter((e) => e.to[0] === DEMO_EMAILS.donoA)

  it('CA1: na segunda às 7h cada dono recebe um e-mail com o link da semana anterior, sem números nem nomes', async () => {
    expect(ROTINAS_PRODUCAO).toContain(ROTINAS_GESTAO[0])
    await rodada(SEGUNDA_7H)

    expect(provedor.entregues.map((e) => e.to)).toEqual(expect.arrayContaining([[DEMO_EMAILS.donoA], [DEMO_EMAILS.donoB]]))
    expect(provedor.entregues).toHaveLength(2)
    const [espaco] = await banco.db.select().from(espacos).where(eq(espacos.id, DEMO_IDS.espacoA))
    expect(paraDonoA()).toEqual([{
      from: ENV.EMAIL_REMETENTE,
      to: [DEMO_EMAILS.donoA],
      subject: `Resumo da semana: ${espaco!.nome}`,
      text: [
        `O resumo de ${espaco!.nome} na semana de 28/12/2026 a 03/01/2027 está pronto.`,
        '',
        'Abra para ver os números, as metas e o que o sistema fez por você:',
        LINK_A,
        '',
        'Por segurança, os números ficam só no aplicativo.',
      ].join('\n'),
    }])
  })

  it('só roda na segunda, entre 7h e 22h, no fuso do espaço', async () => {
    await rodada('2027-01-04T09:00:00.000Z', { gatilho: 'diaria' })
    await rodada('2027-01-03T10:00:00.000Z')
    await rodada('2027-01-05T10:00:00.000Z')
    expect(provedor.pedidos).toHaveLength(0)

    // Manaus está uma hora atrás: às 10h UTC ainda são 6h.
    await banco.db.update(espacos).set({ fuso: 'America/Manaus' }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await rodada(SEGUNDA_7H)
    expect(paraDonoA()).toHaveLength(0)
    await rodada(SEGUNDA_8H)
    expect(paraDonoA()).toHaveLength(1)
  })

  it('usa a segunda do espaço quando em UTC ainda é domingo', async () => {
    await banco.db.update(espacos).set({ fuso: 'Pacific/Auckland' }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await rodada('2027-01-03T18:00:00.000Z')
    expect(provedor.entregues).toHaveLength(1)
    expect(paraDonoA()[0]!.text).toContain(LINK_A)
  })

  it('CA4: rodar de novo na mesma segunda não envia outra vez', async () => {
    await rodada(SEGUNDA_7H)
    await rodada(SEGUNDA_7H)
    await rodada(SEGUNDA_8H)
    await rodada('2027-01-05T01:00:00.000Z')
    expect(provedor.pedidos).toHaveLength(2)
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([{ situacao: 'feita', tentativas: 0 }])

    // Na outra segunda é outro resumo.
    await rodada('2027-01-11T10:00:00.000Z')
    expect(paraDonoA()).toHaveLength(2)
    expect(paraDonoA()[1]!.text).toContain('/resumo/semana/2027-S01?')
  })

  it('se a rodada das 7h não aconteceu, sai numa hora seguinte da mesma segunda, uma vez só', async () => {
    await rodada('2027-01-04T13:00:00.000Z')
    await rodada('2027-01-04T14:00:00.000Z')
    expect(paraDonoA()).toHaveLength(1)
  })

  it('dois donos: cada um recebe um, e a falha de um não segura nem repete o do outro', async () => {
    const segundoDono = gerarId()
    await banco.db.insert(authUsers).values({ id: segundoDono, name: 'Segundo', email: 'segundo@demo.example', emailVerified: true })
    await banco.db.insert(membros).values({ espacoId: DEMO_IDS.espacoA, usuarioId: segundoDono, nome: 'Segundo', papel: 'dono' })

    provedor.falharCom((email) => email.to[0] === 'segundo@demo.example' ? new Response(null, { status: 500 }) : undefined)
    await rodada(SEGUNDA_7H)
    expect(paraDonoA()).toHaveLength(1)
    provedor.normalizar()
    await rodada(SEGUNDA_8H)
    expect(paraDonoA()).toHaveLength(1)
    expect(provedor.entregues.filter((e) => e.to[0] === 'segundo@demo.example')).toHaveLength(1)

    // Quem deixou de ser dono não recebe mais.
    await banco.db.update(membros).set({ encerradoEm: new Date() }).where(eq(membros.usuarioId, segundoDono))
    await rodada('2027-01-11T10:00:00.000Z')
    expect(provedor.entregues.filter((e) => e.to[0] === 'segundo@demo.example')).toHaveLength(1)
    await banco.db.delete(membros).where(eq(membros.usuarioId, segundoDono))
  })

  it('falha do e-mail: grava só o código e tenta de novo pelas regras da FUN.8', async () => {
    provedor.falharCom(() => { throw new Error(`fetch failed para ${DEMO_EMAILS.donoA}`) })
    const resumo = await rodada(SEGUNDA_7H)
    expect(resumo).toMatchObject({ falharam: 2 })
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([{
      situacao: 'falhou',
      tentativas: 1,
      ultimoErro: 'RESEND_ERRO',
      proximaTentativaEm: new Date('2027-01-04T10:05:00.000Z'),
    }])

    provedor.normalizar()
    await rodada(SEGUNDA_8H)
    expect(paraDonoA()).toHaveLength(1)
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([{ situacao: 'feita', ultimoErro: null }])

    // O endereço não fica em tarefa, evento nem log.
    const gravado = JSON.stringify([
      await banco.db.select().from(tarefas),
      await banco.db.select().from(eventos),
      saidas,
    ])
    expect(saidas.length).toBeGreaterThan(0)
    expect(gravado).not.toContain(DEMO_EMAILS.donoA)
  })

  it('falha depois de o e-mail sair não manda duas vezes', async () => {
    // A resposta se perde no caminho.
    provedor.cairDepoisDeEntregar(() => { throw new DOMException('tempo esgotado', 'TimeoutError') })
    await rodada(SEGUNDA_7H)
    provedor.normalizar()
    await rodada(SEGUNDA_8H)
    expect(provedor.pedidos.length).toBeGreaterThan(provedor.entregues.length)
    expect(paraDonoA()).toHaveLength(1)

    // O Worker cai antes de gravar que terminou: a tarefa fica rodando e volta mais tarde.
    await banco.db
      .update(tarefas)
      .set({ situacao: 'rodando', iniciadaEm: new Date(SEGUNDA_8H), concluidaEm: null })
      .where(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_RESUMO_SEMANA))
    // E o nome do espaço muda nesse meio-tempo: o provedor recusa a mesma chave com outro texto.
    await banco.db.update(espacos).set({ nome: 'Outro nome' }).where(eq(espacos.id, DEMO_IDS.espacoB))
    await rodada('2027-01-04T12:00:00.000Z')
    expect(provedor.entregues).toHaveLength(2)
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([{ situacao: 'feita' }])
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA, DEMO_IDS.espacoB)).toMatchObject([{ situacao: 'feita' }])
  })

  it('desiste depois de 4 tentativas e não envia mais quando o provedor já pode ter esquecido a chave', async () => {
    provedor.falharCom(() => new Response(null, { status: 503 }))
    for (const hora of [10, 11, 12, 14, 17, 18]) await rodada(`2027-01-04T${hora}:00:00.000Z`)
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([{ situacao: 'desistiu', tentativas: 4 }])

    provedor.normalizar()
    // "Tentar de novo" na terça, pela tela da Rahz.
    await banco.db
      .update(tarefas)
      .set({ situacao: 'pendente', tentativas: 0, concluidaEm: null, proximaTentativaEm: new Date('2027-01-05T10:00:00Z') })
      .where(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_RESUMO_SEMANA))
    await rodada('2027-01-05T10:00:00.000Z')
    expect(provedor.entregues).toHaveLength(0)
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toMatchObject([
      { situacao: 'feita', dados: { motivo: 'PRAZO_ENCERRADO' } },
    ])
  })

  it.each([
    ['chave', { RESEND_API_KEY: ' ' }],
    ['remetente', { EMAIL_REMETENTE: undefined }],
    ['remetente válido', { EMAIL_REMETENTE: 'avisos@outro.example' }],
    ['endereço do app', { APP_URL: undefined }],
  ])('sem %s configurado, termina com o motivo e sem falhar em série', async (_nome, falta) => {
    const env = { ...ENV, ...falta }
    expect(await rodada(SEGUNDA_7H, { env })).toMatchObject({ falharam: 0, desistiram: 0 })
    await rodada(SEGUNDA_8H, { env })
    expect(provedor.pedidos).toHaveLength(0)
    expect(await lerTarefas(TIPO_TAREFA_RESUMO_SEMANA)).toMatchObject([
      { situacao: 'feita', dados: { semana: '2026-S53', motivo: 'CANAL_NAO_CONFIGURADO' } },
    ])
    expect(await lerTarefas(TIPO_TAREFA_ENVIAR_RESUMO_SEMANA)).toHaveLength(0)
    expect(saidas.join()).toContain('CANAL_NAO_CONFIGURADO')
  })

  it('espaço sem dono ou criado depois da semana termina com o motivo', async () => {
    await banco.db
      .update(membros)
      .set({ encerradoEm: new Date('2026-12-30T12:00:00Z') })
      .where(and(eq(membros.espacoId, DEMO_IDS.espacoA), eq(membros.papel, 'dono')))
    // Segunda, 00h30 em São Paulo.
    await banco.db.update(espacos).set({ criadoEm: new Date('2027-01-04T03:30:00Z') }).where(eq(espacos.id, DEMO_IDS.espacoB))
    await rodada(SEGUNDA_7H)
    expect(provedor.pedidos).toHaveLength(0)
    expect(await lerTarefas(TIPO_TAREFA_RESUMO_SEMANA)).toMatchObject([{ situacao: 'feita', dados: { motivo: 'SEM_DONO' } }])
    expect(await lerTarefas(TIPO_TAREFA_RESUMO_SEMANA, DEMO_IDS.espacoB)).toMatchObject([
      { situacao: 'feita', dados: { motivo: 'ESPACO_RECEM_CRIADO' } },
    ])

    // Criado no domingo à noite: já teve um pedaço da semana.
    await banco.db.delete(tarefas).where(like(tarefas.tipo, 'gestao.%'))
    await banco.db.update(espacos).set({ criadoEm: new Date('2027-01-04T02:30:00Z') }).where(eq(espacos.id, DEMO_IDS.espacoB))
    await rodada(SEGUNDA_7H)
    expect(provedor.entregues.map((e) => e.to)).toEqual([[DEMO_EMAILS.donoB]])
  })

  it('soma uma tarefa por espaço e uma por dono, dentro do limite da rodada', async () => {
    const { rows } = await banco.db.execute<{ total: number }>(sql`select count(*)::int as total from public.espacos`)
    const resumo = await rodada(SEGUNDA_7H)
    expect(resumo.tarefasCriadas).toBe(rows[0]!.total)
    const envios = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_RESUMO_SEMANA))
    expect(envios).toHaveLength(2)
  })
})
