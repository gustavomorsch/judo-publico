import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { esquemaDecisaoAprovacoes } from '../../lib/aprovacoes.ts'
import { parametrosPadraoReceita } from '../../lib/receitas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/index.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { comTransacaoLeituraNoBanco, comTransacaoNoBanco, comTransacaoSistemaNoBanco, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarCobrancaAvulsaNoBanco, registrarRecebimentoNoBanco } from '../dinheiro/index.ts'
import { mensagens, modelosMensagem } from '../comunicacao/index.ts'
import { ErroTarefaCodigo, eventos, gerarId, registrarEvento, tarefas } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import { decidirAprovacoes, listarAprovacoesNoBanco, resultadoAprovacoesNoBanco } from './aprovacoes.ts'
import { encaixeAprovacoes } from './encaixes.ts'
import { execucoes, receitas } from './esquema.ts'
import { ajustarReceitaPacoteNoBanco } from './receitas-pacote.ts'
import { criarExecutoresReceitas, definirReceitaNoBanco, executarReceitaNoBanco, TIPO_TAREFA_EXECUTAR_RECEITA, type DefinicaoReceita } from './receitas.ts'
import { listarRegistroNoBanco } from './registro.ts'

const contexto = CENARIO_DEMO.donoA
const espacoId = contexto.espacoId
const cuidado: DefinicaoReceita = { ...receitaTeste, chave: 'retencao.cuidado' }
const aniversario: DefinicaoReceita = { ...receitaTeste, chave: 'comunicacao.aniversario' }
const lembrete: DefinicaoReceita = { ...receitaTeste, chave: 'dinheiro.lembrete_antes' }

describe('AUT.4: decisões, motor e fila reais com definições de teste', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 60_000)
  afterAll(() => banco.fechar())
  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.receitas, public.tarefas`)
    await banco.db.execute(sql`delete from public.mensagens where origem_bloco = 'automacoes'`)
    await banco.db.execute(sql`delete from public.eventos where tipo like 'automacoes.%'`)
    await banco.db.execute(sql`delete from public.modelos_mensagem where chave = 'boas_vindas'`)
  })
  const dono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const leitura = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))
  const lista = (definicoes: readonly DefinicaoReceita[] = [cuidado]) => leitura((tx) => listarAprovacoesNoBanco(tx, contexto, definicoes))
  const decidir = (itens: { id: string; revisao?: string }[], decisao: 'aprovar' | 'descartar' = 'aprovar') => decidirAprovacoes(dono, { itens, decisao }, contexto)
  const pendentes = async (definicoes?: readonly DefinicaoReceita[]) => (await lista(definicoes)).grupos.flatMap((grupo) => grupo.execucoes)
  const itens = async (definicoes?: readonly DefinicaoReceita[]) => (await pendentes(definicoes)).map((item) => ({ id: item.id, revisao: item.revisao! }))
  const ver = async (id: string) => (await banco.db.select().from(execucoes).where(eq(execucoes.id, id)))[0]!
  const preparadas = () => banco.db.select().from(mensagens).where(eq(mensagens.origemBloco, 'automacoes'))
  const rodar = (definicoes: readonly DefinicaoReceita[] = [cuidado], agora = new Date()) => executarRodadaAgendadorNoBanco(banco.db, {
    agora, gatilho: 'hora', rotinas: [], executores: criarExecutoresReceitas(definicoes),
  })
  async function nova(definicao = cuidado, modo: 'aprovacao' | 'automatico' = 'aprovacao') {
    const [existente] = await banco.db.select().from(receitas).where(eq(receitas.chave, definicao.chave))
    const receita = existente?.ligada && existente.modo === modo ? existente : await dono((tx) => definirReceitaNoBanco(tx, contexto, { chave: definicao.chave, ligada: true, modo }))
    const evento = await dono((tx) => registrarEvento(tx, contexto, { tipo: 'automacoes.evento_teste', alvoTipo: 'pessoa', alvoId: DEMO_IDS.maeA, dados: {} }))
    const [execucao] = await sistema((tx) => tx.insert(execucoes).values({
      espacoId, receitaId: receita.id, gatilhoTipo: 'automacoes.evento_teste', gatilhoId: evento.id,
      chaveIdempotencia: `evento:${evento.id}`, executarEm: new Date(), criadoEm: new Date(),
    }).returning())
    await sistema((tx) => executarReceitaNoBanco(tx, espacoId, execucao!.id, [definicao], new Date()))
    return execucao!.id
  }

  it('CA1 e CA2: cinco pendentes agrupadas, prévia sem gravação, três cuidados aprovados preparam uma vez e registram ator só com IDs', async () => {
    for (let i = 0; i < 3; i++) await nova()
    for (let i = 0; i < 2; i++) await nova(aniversario)
    const antes = await banco.db.select().from(tarefas)
    const snapshot = await lista([cuidado, aniversario])
    expect(snapshot.grupos.map((grupo) => [grupo.nome, grupo.execucoes.length])).toEqual([['Cuidado depois de faltas', 3], ['Aniversário', 2]])
    expect(snapshot.grupos[0]!.execucoes[0]!.previa).toEqual(expect.objectContaining({ destinatario: expect.any(String), texto: expect.stringContaining('Olá,') }))
    expect(JSON.stringify(snapshot)).not.toContain('telefone')
    expect(await preparadas()).toHaveLength(0)
    expect(await banco.db.select().from(tarefas)).toEqual(antes)
    const ids = await itens()
    const resultado = await decidir(ids)
    expect(resultado).toMatchObject({ aceitas: 3, falhas: 0 })
    expect(await preparadas()).toHaveLength(0)
    expect(await leitura((tx) => listarRegistroNoBanco(tx, contexto, {}, { ambiente: 'teste' }))).toMatchObject({
      ok: true, dados: { execucoes: expect.arrayContaining([expect.objectContaining({ resultado: 'Agendada. Aprovada, aguardando preparação' })]) },
    })
    expect(await leitura((tx) => resultadoAprovacoesNoBanco(tx, contexto, ids.map((item) => item.id)))).toMatchObject({ preparadas: 0, pendentes: 3 })
    await rodar([cuidado, aniversario])
    await rodar([cuidado, aniversario])
    expect(await preparadas()).toHaveLength(3)
    expect((await preparadas()).every((item) => item.situacao === 'preparada' && item.canal === 'whatsapp_assistido')).toBe(true)
    expect(await leitura((tx) => resultadoAprovacoesNoBanco(tx, contexto, ids.map((item) => item.id)))).toMatchObject({ preparadas: 3, falhas: 0, pendentes: 0 })
    const aprovadas = await banco.db.select().from(eventos).where(eq(eventos.tipo, 'automacoes.execucao_aprovada'))
    expect(aprovadas).toHaveLength(3)
    for (const evento of aprovadas) {
      expect(evento.atorId).toBe(contexto.usuarioId)
      expect(Object.keys(evento.dados).sort()).toEqual(['execucaoId', 'receitaId'])
      for (const valor of Object.values(evento.dados)) expect(valor).toMatch(/^[0-9a-f-]{36}$/)
    }
    const tarefasAprovadas = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_EXECUTAR_RECEITA))
    expect(tarefasAprovadas).toHaveLength(3)
    expect(tarefasAprovadas.every((tarefa) => Object.keys(tarefa.dados).join() === 'execucaoId')).toBe(true)
    const registro = await leitura((tx) => listarRegistroNoBanco(tx, contexto, {}, { ambiente: 'teste' }))
    expect(registro).toMatchObject({ ok: true, dados: { execucoes: expect.arrayContaining([expect.objectContaining({ resultado: 'Mensagem preparada' })]) } })
  })

  it('duplo clique e duas abas: somente uma decisão e uma tarefa; aprovar contra descartar tem um único vencedor', async () => {
    const id = await nova()
    const vistos = await itens()
    const resultados = await Promise.all([decidir(vistos), decidir(vistos), decidir([{ id }], 'descartar')])
    expect(resultados.reduce((total, item) => total + item.aceitas, 0)).toBe(1)
    expect((await banco.db.select().from(eventos).where(sql`${eventos.tipo} in ('automacoes.execucao_aprovada', 'automacoes.execucao_descartada')`))).toHaveLength(1)
    await rodar()
    expect(await preparadas()).toHaveLength(1)
  })

  it('descartar primeiro vence a aprovação de outra aba e aparece no registro com autoria', async () => {
    const id = await nova()
    const vistos = await itens()
    expect(await decidir([{ id }], 'descartar')).toMatchObject({ aceitas: 1 })
    expect(await decidir(vistos)).toMatchObject({ aceitas: 0, falhas: 1 })
    await rodar()
    expect(await preparadas()).toHaveLength(0)
    expect(await ver(id)).toMatchObject({ situacao: 'cancelada', resultado: { motivo: 'DESCARTADA' } })
    const [evento] = await banco.db.select().from(eventos).where(eq(eventos.tipo, 'automacoes.execucao_descartada'))
    expect(evento?.atorId).toBe(contexto.usuarioId)
    const registro = await leitura((tx) => listarRegistroNoBanco(tx, contexto, {}, { ambiente: 'teste' }))
    expect(registro).toMatchObject({ ok: true, dados: { execucoes: [expect.objectContaining({ resultado: 'Cancelada. Descartada pelo responsável pela aprovação' })] } })
  })

  it('CA3: automático prepara a próxima de aniversário, mantendo a anterior pendente', async () => {
    const anterior = await nova(aniversario)
    const catalogo = PACOTE_ARTES_MARCIAIS.receitas.find((item) => item.chave === aniversario.chave)!
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, contexto, catalogo.chave, { ligada: false, modo: 'automatico', parametros: parametrosPadraoReceita(catalogo.campos) }))).toMatchObject({ ok: true })
    // Definição de teste, sem ativar o catálogo de produção.
    await dono((tx) => definirReceitaNoBanco(tx, contexto, { chave: aniversario.chave, ligada: true, modo: 'automatico' }))
    // Desligar acima cancela a anterior. Outra pendente prova que só mudar o modo a preserva.
    const pendente = await nova(aniversario)
    await dono((tx) => definirReceitaNoBanco(tx, contexto, { chave: aniversario.chave, ligada: true, modo: 'automatico' }))
    await rodar([aniversario])
    expect((await ver(pendente)).situacao).toBe('aguardando_aprovacao')
    const proxima = await nova(aniversario, 'automatico')
    expect((await ver(proxima)).situacao).toBe('executada')
    expect((await ver(anterior)).situacao).toBe('cancelada')
    expect(await preparadas()).toHaveLength(1)
  })

  it('CA4: aprovação no limite das 48 horas perde para o vencimento, e a tarefa nunca prepara', async () => {
    const id = await nova()
    const vistos = await itens()
    await banco.db.update(execucoes).set({ aguardandoDesde: new Date(Date.now() - 48 * 3_600_000) }).where(eq(execucoes.id, id))
    expect(await decidir(vistos)).toMatchObject({ aceitas: 0, itens: [{ resultado: 'SEM_APROVACAO' }] })
    await rodar()
    expect(await ver(id)).toMatchObject({ situacao: 'cancelada', resultado: { motivo: 'SEM_APROVACAO' } })
    expect(await preparadas()).toHaveLength(0)
    const registro = await leitura((tx) => listarRegistroNoBanco(tx, contexto, {}, { ambiente: 'teste' }))
    expect(registro).toMatchObject({ ok: true, dados: { execucoes: [expect.objectContaining({ resultado: 'Cancelada. Sem aprovação' })] } })
  })

  it('a fila vence pendente sem abrir a tela e mede as 48 horas a partir da espera, preservando aprovação válida antes do prazo', async () => {
    const id = await nova()
    const desde = (await ver(id)).aguardandoDesde!
    await rodar([cuidado], new Date(desde.getTime() + 48 * 3_600_000))
    expect((await ver(id)).situacao).toBe('cancelada')
    const outro = await nova()
    const vistos = await itens()
    await banco.db.update(execucoes).set({ criadoEm: new Date(Date.now() - 72 * 3_600_000) }).where(eq(execucoes.id, outro))
    // ligada_em anterior à criação, como uma receita que aguardou a hora de agir.
    await banco.db.update(receitas).set({ ligadaEm: new Date(Date.now() - 80 * 3_600_000) }).where(eq(receitas.chave, cuidado.chave))
    expect(await decidir(vistos)).toMatchObject({ aceitas: 1 })
    await rodar()
    expect((await ver(outro)).situacao).toBe('executada')
  })

  it.each(['antes', 'depois'])('pagamento real %s de aprovar é conferido na tarefa e não recebe lembrete', async (momento) => {
    const criada = await dono((tx) => criarCobrancaAvulsaNoBanco(tx, contexto, { pagadorId: DEMO_IDS.maeA, descricao: 'Cobrança de teste',
      vencimento: new Date().toISOString().slice(0, 10), valorCentavos: 10000 }))
    if (!criada.ok) throw new Error('COBRANCA_TESTE_RECUSADA')
    const cobranca = criada.dados
    const definicao: DefinicaoReceita = { ...lembrete, condicao: async ({ tx }) => {
      const resultado = await tx.execute<{ recebeu: boolean }>(sql`select privado.cobranca_tem_recebimento(${cobranca!.id}::uuid) as recebeu`)
      return resultado.rows[0]!.recebeu ? 'NAO_ELEGIVEL' : null
    } }
    const id = await nova(definicao)
    const vistos = await itens([definicao])
    const pagar = async () => expect(await dono((tx) => registrarRecebimentoNoBanco(tx, contexto, cobranca!.id,
      { valorCentavos: 10000, taxaCentavos: 0, forma: 'pix' }))).toMatchObject({ ok: true })
    if (momento === 'antes') await pagar()
    await decidir(vistos)
    if (momento === 'depois') await pagar()
    await rodar([definicao])
    expect(await ver(id)).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'NAO_ELEGIVEL' } })
    expect(await preparadas()).toHaveLength(0)
  })

  it('desligar cancela pendente e aprovada, e religar não ressuscita nenhuma', async () => {
    const pendente = await nova()
    const aprovada = await nova()
    await decidir((await itens()).filter((item) => item.id === aprovada))
    await dono((tx) => definirReceitaNoBanco(tx, contexto, { chave: cuidado.chave, ligada: false, modo: 'aprovacao' }))
    await dono((tx) => definirReceitaNoBanco(tx, contexto, { chave: cuidado.chave, ligada: true, modo: 'aprovacao' }))
    await rodar()
    expect((await ver(pendente)).resultado).toEqual({ motivo: 'RECEITA_DESLIGADA' })
    expect((await ver(aprovada)).resultado).toEqual({ motivo: 'RECEITA_DESLIGADA' })
    expect(await preparadas()).toHaveLength(0)
  })

  it('texto e destino alterados pedem nova aprovação, preservam prazo e não guardam a prévia', async () => {
    const id = await nova()
    const desde = (await ver(id)).aguardandoDesde
    await decidir(await itens())
    const [modelo] = await banco.db.insert(modelosMensagem).values({ espacoId, chave: 'boas_vindas', titulo: 'Boas-vindas', texto: 'Outro texto {{responsavel}}', categoriaMeta: 'utilidade' }).returning()
    await rodar()
    expect(await ver(id)).toMatchObject({ situacao: 'aguardando_aprovacao', resultado: { motivo: 'PREVIA_ALTERADA' }, aguardandoDesde: desde, aprovacaoId: null })
    expect(await preparadas()).toHaveLength(0)
    expect(await leitura((tx) => resultadoAprovacoesNoBanco(tx, contexto, [id]))).toMatchObject({ pendentes: 0, aguardandoAprovacao: 1 })
    await decidir(await itens())
    await banco.db.update(pessoas).set({ telefone: '+5511998765432' }).where(and(eq(pessoas.espacoId, espacoId), eq(pessoas.id, DEMO_IDS.maeA)))
    await rodar()
    expect((await ver(id)).situacao).toBe('aguardando_aprovacao')
    expect(await leitura((tx) => resultadoAprovacoesNoBanco(tx, contexto, [id]))).toMatchObject({ pendentes: 0, aguardandoAprovacao: 1 })
    await decidir(await itens())
    await rodar()
    expect((await preparadas())[0]?.textoFinal).toContain('Outro texto')
    expect(await ver(id)).not.toHaveProperty('texto')
    await banco.db.delete(modelosMensagem).where(eq(modelosMensagem.id, modelo!.id))
  })

  it('a porta de preparação recusa conteúdo diferente do aprovado e desfaz a ação', async () => {
    const definicao: DefinicaoReceita = { ...cuidado, previa: async (ctx) => ({ ...await cuidado.previa!(ctx), texto: 'Prévia diferente do texto preparado' }) }
    const id = await nova(definicao)
    await decidir(await itens([definicao]))
    await rodar([definicao])
    expect(await ver(id)).toMatchObject({ situacao: 'aguardando_aprovacao', resultado: { motivo: 'PREVIA_ALTERADA' } })
    expect(await preparadas()).toHaveLength(0)
  })

  it('Aprovar todas usa só os IDs vistos, com limite de 20, e uma falha não impede as demais', async () => {
    for (let i = 0; i < 3; i++) await nova()
    const vistos = await itens()
    const chegouDepois = await nova()
    const falhar = vistos[1]!.id
    const definicao = { ...cuidado, acao: async (ctx: Parameters<DefinicaoReceita['acao']>[0]) => {
      if (ctx.execucaoId === falhar) throw new ErroTarefaCodigo('FALHA_SINTETICA')
      return cuidado.acao(ctx)
    } }
    expect(esquemaDecisaoAprovacoes.safeParse({ decisao: 'aprovar', itens: Array.from({ length: 21 }, () => ({ id: gerarId(), revisao: 'a'.repeat(64) })) }).success).toBe(false)
    expect(await decidir(vistos)).toMatchObject({ aceitas: 3 })
    for (let tentativa = 0; tentativa < 4; tentativa++) await rodar([definicao], new Date(Date.now() + tentativa * 24 * 3_600_000))
    expect(await preparadas()).toHaveLength(2)
    expect((await ver(falhar)).situacao).toBe('falhou')
    expect((await ver(chegouDepois)).situacao).toBe('cancelada') // Somente o vencimento, nunca a ação.
    expect(await leitura((tx) => resultadoAprovacoesNoBanco(tx, contexto, vistos.map((item) => item.id)))).toEqual({ preparadas: 2, falhas: 1, ignoradas: 0, canceladas: 0, pendentes: 0, aguardandoAprovacao: 0 })
  })

  it('lista no máximo 20 prévias e não aceita duplicatas ou revisão ausente', async () => {
    for (let i = 0; i < 21; i++) await nova()
    const snapshot = await lista()
    expect(snapshot.haMais).toBe(true)
    expect(snapshot.grupos[0]!.execucoes).toHaveLength(20)
    const vistos = await itens()
    expect(esquemaDecisaoAprovacoes.safeParse({ decisao: 'aprovar', itens: [vistos[0], vistos[0]] }).success).toBe(false)
    expect(esquemaDecisaoAprovacoes.safeParse({ decisao: 'aprovar', itens: [{ id: vistos[0]!.id }] }).success).toBe(false)
    await decidir(vistos)
    expect((await pendentes()).length).toBe(1)
  })

  it('registro mostra vencida antes da próxima rodada e a varredura recupera pendência sem tarefa', async () => {
    const id = await nova()
    await banco.db.update(execucoes).set({ aguardandoDesde: new Date(Date.now() - 49 * 3_600_000) }).where(eq(execucoes.id, id))
    await banco.db.execute(sql`truncate public.tarefas`)
    const registro = await leitura((tx) => listarRegistroNoBanco(tx, contexto, {}, { ambiente: 'teste' }))
    expect(registro).toMatchObject({ ok: true, dados: { execucoes: [expect.objectContaining({ resultado: 'Cancelada. Sem aprovação' })] } })
    const { despacharReceitasNoBanco } = await import('./receitas.ts')
    await sistema((tx) => despacharReceitasNoBanco(tx, espacoId, [], new Date()))
    expect((await ver(id)).situacao).toBe('cancelada')
  })

  it('uma falha ao registrar decisão deixa as demais prosseguirem', async () => {
    const primeiro = await nova()
    const segundo = await nova()
    const vistos = await itens()
    let chamada = 0
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const erro = Object.assign(new Error('conteudo_privado_sintetico'), { code: 'FALHA_SINTETICA' })
      const resultado = await decidirAprovacoes((fn) => { chamada++; return chamada === 1 ? Promise.reject(erro) : dono(fn) }, { decisao: 'aprovar', itens: vistos }, contexto)
      expect(resultado).toMatchObject({ aceitas: 1, falhas: 1 })
      expect(log.mock.calls).toEqual([[JSON.stringify({ codigo: 'FALHA_SINTETICA', espacoId })]])
    } finally { log.mockRestore() }
    expect([await ver(primeiro), await ver(segundo)].map((item) => item.situacao).sort()).toEqual(['agendada', 'aguardando_aprovacao'])
  })

  it('definição de prévia que tenta escrever falha sem gravar e sem ocultar as outras', async () => {
    await nova()
    await nova(aniversario)
    const malComportada: DefinicaoReceita = { ...cuidado, previa: async (ctx) => {
      await ctx.tx.update(receitas).set({ ligada: false }).where(eq(receitas.chave, cuidado.chave))
      return cuidado.previa!(ctx)
    } }
    const grupos = (await lista([malComportada, aniversario])).grupos
    expect(grupos[0]?.execucoes[0]?.previa).toBeNull()
    expect(grupos[1]?.execucoes[0]?.previa).not.toBeNull()
    expect((await banco.db.select().from(receitas)).every((item) => item.ligada)).toBe(true)
  })

  it('cartão do Hoje tem singular, plural, só conta não vencidas e exige dono', async () => {
    await nova()
    const ctx = { tx: null as unknown as TransacaoNodePg, espacoId } as Parameters<typeof encaixeAprovacoes.carregar>[0]
    const carregar = () => leitura((tx) => encaixeAprovacoes.carregar({ ...ctx, tx }, { agora: new Date() }))
    expect((await carregar())[0]?.titulo).toBe('1 mensagem para aprovar')
    for (let i = 0; i < 4; i++) await nova()
    expect((await carregar())[0]?.titulo).toBe('5 mensagens para aprovar')
    expect(encaixeAprovacoes.papelMinimo).toBe('dono')
  })
})
