import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  criarGrupo,
  criarPessoas,
  esvaziarEspacoA,
  gravarRisco,
  lancarAula,
} from '../../../tests/fixtures/painel-clientes.ts'
import { INDICADORES_PRODUCAO } from '../../indicadores/index.ts'
import type { Indicador } from '../../indicadores/tipos.ts'
import type { RespostaResumoSemanaDto } from '../../lib/resumo-semana.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { contatosRecebidos } from '../atendimento/index.ts'
import { mensagens, type NovaMensagemRegistro } from '../comunicacao/index.ts'
import { cancelarCobranca, criarCobranca, registrarAcordo, registrarRecebimento } from '../dinheiro/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { marcarNaoInteressado, oportunidades, voltarInteressado } from '../vendas/index.ts'
import { atualizarMeta, metas, obterResumoSemana } from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
// Segunda, 16/11/2026, 7h em São Paulo. A semana anterior, S46, vai de 09/11 a 15/11.
const SEGUNDA = new Date('2026-11-16T10:00:00.000Z')
const SEMANA = '2026-S46'

describe('GES.6: página do resumo da semana', () => {
  let banco: BancoTeste
  let erros: string[]

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: SEGUNDA })
  }, 60_000)
  afterAll(() => banco?.fechar())
  beforeEach(async () => {
    erros = []
    vi.spyOn(console, 'error').mockImplementation((...partes) => void erros.push(partes.map(String).join(' ')))
    await esvaziarEspacoA(banco)
    await banco.db.delete(metas).where(eq(metas.espacoId, DEMO_IDS.espacoA))
    await banco.db.execute(sql`delete from public.contatos_recebidos where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await banco.db
      .update(mensagens)
      .set({ modeloChave: 'demo', origemBloco: 'demo' })
      .where(eq(mensagens.espacoId, DEMO_IDS.espacoA))
    await banco.db
      .update(espacos)
      .set({ blocosLigados: [...BLOCOS], criadoEm: new Date('2026-01-01T12:00:00Z'), fuso: 'America/Sao_Paulo' })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
  })
  afterEach(() => vi.restoreAllMocks())

  const gravar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const ler = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const pedir = (semana: string, agora: Date, indicadores: readonly Indicador[] = INDICADORES_PRODUCAO) =>
    obterResumoSemana(ler, DONO_A, semana, { indicadores, agora: () => agora })
  async function abrir(
    semana = SEMANA,
    agora = SEGUNDA,
    indicadores?: readonly Indicador[],
  ): Promise<RespostaResumoSemanaDto> {
    const resultado = await pedir(semana, agora, indicadores)
    if (!resultado.ok) throw new Error(resultado.message)
    return resultado.dados
  }
  const valores = (resumo: RespostaResumoSemanaDto) =>
    Object.fromEntries(resumo.numeros.map((n) => [n.indicadorId, n.estado === 'ok' ? n.valor : n.estado]))

  async function cobrar(vencimento: string, valorCentavos: number) {
    const criada = await criarCobranca(
      gravar,
      DONO_A,
      { pagadorId: DEMO_IDS.maeA, vencimento, itens: [{ descricao: 'Mensalidade', valorCentavos }] },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    if (!criada.ok) throw new Error(criada.message)
    // A criação grava a hora real; o cenário precisa que ela venha antes da semana.
    for (const tabela of ['cobrancas', 'cobranca_itens']) {
      await banco.db.execute(sql.raw(`alter table public.${tabela} disable trigger ${tabela}_atualizado_em`))
      await banco.db.execute(sql`
        update public.${sql.identifier(tabela)} set criado_em = '2026-10-01T15:00:00Z', atualizado_em = '2026-10-01T15:00:00Z'
        where ${sql.identifier(tabela === 'cobrancas' ? 'id' : 'cobranca_id')} = ${criada.dados.id}::uuid
      `)
      await banco.db.execute(sql.raw(`alter table public.${tabela} enable trigger ${tabela}_atualizado_em`))
    }
    return criada.dados.id
  }
  async function receber(cobrancaId: string, valorCentavos: number, recebidoEm: string) {
    const recebido = await registrarRecebimento(
      gravar,
      DONO_A,
      cobrancaId,
      { valorCentavos, forma: 'pix', recebidoEm },
      { agora: new Date(recebidoEm) },
    )
    if (!recebido.ok) throw new Error(recebido.message)
  }
  const mensagem = (dados: Partial<NovaMensagemRegistro>): NovaMensagemRegistro => ({
    id: gerarId(),
    espacoId: DEMO_IDS.espacoA,
    pessoaId: DEMO_IDS.maeA,
    telefone: '+5521999990020',
    modeloChave: 'lembrete_antes',
    textoFinal: 'Mensagem de teste.',
    origemBloco: 'dinheiro',
    chaveIdempotencia: gerarId(),
    situacao: 'enviada',
    enviadaEm: new Date('2026-11-11T15:00:00Z'),
    ...dados,
  })
  const meta = (dados: Partial<typeof metas.$inferInsert> = {}) => ({
    id: gerarId(),
    espacoId: DEMO_IDS.espacoA,
    indicadorId: 'pessoas.clientes_ativos',
    inicio: '2026-11-02',
    fim: '2026-12-31',
    valorInicial: 0,
    valorAlvo: 10,
    criadoPor: DEMO_IDS.donoA,
    criadoEm: new Date('2026-11-02T15:00:00Z'),
    ...dados,
  })

  it('CA2: mostra os números da semana de cada bloco e nada de fora dela', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Infantil' })
    const [ana, , , antiga] = await criarPessoas(banco, [
      { nome: 'Entrou na segunda', vinculos: [{ grupo, de: '2026-11-09' }] },
      { nome: 'Entrou no domingo', vinculos: [{ grupo, de: '2026-11-15' }] },
      { nome: 'Entrou na outra segunda', vinculos: [{ grupo, de: '2026-11-16' }] },
      { nome: 'Saiu na semana', vinculos: [{ grupo, de: '2026-03-02', ate: '2026-11-12' }] },
    ])
    await lancarAula(banco, grupo, '2026-11-10', [[ana!, 'presente'], [antiga!, 'falta']])
    await lancarAula(banco, grupo, '2026-11-08', [[antiga!, 'falta']])
    await gravarRisco(banco, ana!, { frequencia: 9, calculadoEm: '2026-11-16T09:00:00.000Z' })
    const paga = await cobrar('2026-11-05', 30_000)
    await receber(paga, 10_000, '2026-11-11T15:00:00.000Z')
    // Domingo, 23h em São Paulo, já é segunda em UTC.
    await receber(paga, 5_000, '2026-11-16T02:00:00.000Z')
    await cobrar('2026-11-16', 70_000)
    const contato = {
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp' as const,
      pessoaId: null,
      tipoReconhecido: 'desconhecido' as const,
      recebidoEm: new Date('2026-11-10T15:00:00Z'),
      ultimaMensagemEm: new Date('2026-11-10T15:00:00Z'),
    }
    await banco.db.insert(contatosRecebidos).values([
      { ...contato, id: gerarId(), telefone: '+5521988882001', situacao: 'respondido', respondidoHumanoEm: new Date('2026-11-10T16:00:00Z') },
      { ...contato, id: gerarId(), telefone: '+5521988882002', situacao: 'pendente' },
    ])

    const resumo = await abrir()
    expect(resumo).toMatchObject({
      semana: SEMANA,
      inicio: '2026-11-09',
      fim: '2026-11-15',
      referencia: '2026-11-15',
      emAndamento: false,
      anterior: '2026-S45',
      proxima: '2026-S47',
      espacoCriadoDepois: false,
    })
    expect(valores(resumo)).toEqual({
      'pessoas.entradas': 2,
      'pessoas.saidas': 1,
      'presenca.frequencia_media': 50,
      'dinheiro.recebido': 15_000,
      'dinheiro.em_atraso': 15_000,
      'atendimento.respostas_em_24h': 50,
      'retencao.em_risco': 1,
    })
    expect(resumo.numeros.find((n) => n.indicadorId === 'retencao.em_risco')!.calculadoEm).toBe('2026-11-16T09:00:00.000Z')
    expect(resumo.numeros[0]!.nome).toBe('Entradas de alunos')
    expect(erros).toEqual([])
  })

  it('pagamento feito depois da semana não muda o atraso nem o recebido dela', async () => {
    const id = await cobrar('2026-11-05', 30_000)
    const antes = valores(await abrir())
    expect(antes).toMatchObject({ 'dinheiro.recebido': 0, 'dinheiro.em_atraso': 30_000 })
    await receber(id, 30_000, '2026-11-17T15:00:00.000Z')
    expect(valores(await abrir(SEMANA, new Date('2026-11-18T15:00:00Z')))).toEqual(antes)
  })

  it('risco sem retrato daquela época aparece como sem histórico', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Infantil' })
    const [ana] = await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo, de: '2026-03-02' }] }])
    await gravarRisco(banco, ana!, { frequencia: 9, calculadoEm: '2026-11-16T09:00:00.000Z' })
    expect(valores(await abrir('2026-S45'))['retencao.em_risco']).toBe('sem_historico')
    expect(valores(await abrir('2026-S46'))['retencao.em_risco']).toBe(1)
  })

  it('bloco desligado some, e a frequência some também sem a agenda', async () => {
    await banco.db
      .update(espacos)
      .set({ blocosLigados: BLOCOS.filter((b) => b !== 'dinheiro' && b !== 'agenda') })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const ids = (await abrir()).numeros.map((n) => n.indicadorId)
    expect(ids).toContain('pessoas.entradas')
    expect(ids).not.toContain('dinheiro.recebido')
    expect(ids).not.toContain('dinheiro.em_atraso')
    expect(ids).not.toContain('presenca.frequencia_media')
  })

  it('sem metas e sem dados: seções vazias, sem erro e sem inventar porcentagem', async () => {
    const resumo = await abrir()
    expect(resumo.metas).toEqual({ estado: 'ok', itens: [] })
    expect(resumo.sistema).toEqual({ estado: 'ok', itens: [] })
    expect(valores(resumo)).toMatchObject({
      'pessoas.entradas': 0,
      'presenca.frequencia_media': 'sem_dados',
      'dinheiro.recebido': 0,
      'dinheiro.em_atraso': 0,
      'atendimento.respostas_em_24h': 'sem_dados',
    })
    expect(erros).toEqual([])
  })

  it('número que falha vira erro sem derrubar os outros, mesmo com erro de SQL na transação', async () => {
    await cobrar('2026-11-05', 30_000)
    const quebrados = INDICADORES_PRODUCAO.map((indicador) =>
      indicador.id === 'pessoas.entradas'
        ? { ...indicador, calcular: async ({ tx }: { tx: TransacaoNodePg }) => { await tx.execute(sql`select 1/0`); return 1 } }
        : indicador)
    const resumo = await abrir(SEMANA, SEGUNDA, quebrados)
    expect(valores(resumo)).toMatchObject({ 'pessoas.entradas': 'erro', 'dinheiro.em_atraso': 30_000 })
    expect(resumo.metas.estado).toBe('ok')
    expect(erros).toHaveLength(1)
    expect(JSON.parse(erros[0]!)).toMatchObject({ parte: 'pessoas.entradas', codigo: '22012' })
  })

  // Segunda 7h10, terça seguinte à semana e três semanas depois.
  const TERCA = new Date('2026-11-17T15:00:00Z')
  const DEZEMBRO = new Date('2026-12-05T15:00:00Z')
  const lerMeta = async (agora: Date) => {
    const { metas: secao } = await abrir(SEMANA, agora)
    if (secao.estado !== 'ok') throw new Error('metas com erro')
    return secao.itens[0]
  }

  it('meta "Pagos até o vencimento" fica sem histórico na semana passada, e cancelar ou fazer acordo depois não a muda', async () => {
    await banco.db.insert(metas).values(meta({ indicadorId: 'dinheiro.pagos_ate_vencimento', valorAlvo: 90 }))
    const paga = await cobrar('2026-11-10', 30_000)
    await receber(paga, 30_000, '2026-11-09T15:00:00.000Z')
    const cancelada = await cobrar('2026-11-11', 30_000)
    const comAcordo = await cobrar('2026-11-12', 30_000)

    const antes = await lerMeta(SEGUNDA)
    expect(antes).toMatchObject({ valorAtual: null, semHistorico: true })
    const quarta = new Date('2026-11-18T15:00:00Z')
    expect(await cancelarCobranca(gravar, DONO_A, cancelada, { motivo: 'duplicada' }, { agora: quarta })).toMatchObject({ ok: true })
    expect(
      await registrarAcordo(gravar, DONO_A, comAcordo, { tipo: 'nova_data', vencimentoNovo: '2026-11-28' }, { agora: quarta }),
    ).toMatchObject({ ok: true })
    expect(await lerMeta(quarta)).toEqual(antes)

    // Na semana em andamento, o valor é o de hoje.
    const { metas: atual } = await abrir('2026-S47', quarta)
    expect(atual).toMatchObject({ estado: 'ok', itens: [{ valorAtual: 100, semHistorico: false }] })
  })

  describe('contatos respondidos em 24 horas de uma semana fechada', () => {
    const ID = 'atendimento.respostas_em_24h'
    const contato = (telefone: string, dia: string, dados: Partial<typeof contatosRecebidos.$inferInsert> = {}) => ({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp' as const,
      telefone,
      pessoaId: null,
      tipoReconhecido: 'desconhecido' as const,
      recebidoEm: new Date(`${dia}T15:00:00Z`),
      ultimaMensagemEm: new Date(`${dia}T15:00:00Z`),
      situacao: 'pendente' as const,
      ...dados,
    })
    const resolver = (telefone: string, em: string) =>
      banco.db
        .update(contatosRecebidos)
        .set({ resolvidoPor: DEMO_IDS.donoA, resolvidoEm: new Date(em), resolvidoAte: sql`ultima_mensagem_em` })
        .where(eq(contatosRecebidos.telefone, telefone))
    const responder = (telefone: string, em: string) =>
      banco.db
        .update(contatosRecebidos)
        .set({ situacao: 'respondido', respondidoHumanoEm: new Date(em), primeiraRespostaHumanaEm: new Date(em) })
        .where(eq(contatosRecebidos.telefone, telefone))
    // O número da página e a meta, que vai do dia 1º ao domingo.
    const numeroEMeta = async (agora: Date) => [valores(await abrir(SEMANA, agora))[ID], (await lerMeta(agora))?.valorAtual]
    const noPainel = async (agora: Date) => {
      const indicador = INDICADORES_PRODUCAO.find((i) => i.id === ID)!
      return ler(DONO_A, (tx) =>
        indicador.calcular(
          {
            tx, espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.donoA, papel: 'dono', fuso: 'America/Sao_Paulo',
            agora, dataHoje: '2026-12-05', blocosLigados: [...BLOCOS], t: (chave) => chave,
          },
          { mes: '2026-11', inicio: '2026-11-01', fim: '2026-11-30', proximoMes: '2026-12-01', dataReferencia: '2026-11-30' },
        ))
    }
    const [RESPONDIDO, ESPERANDO] = ['+5521988880011', '+5521988880012']

    beforeEach(async () => {
      await banco.db.delete(oportunidades).where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
      await banco.db.insert(metas).values(meta({ indicadorId: ID, valorAlvo: 90 }))
      await banco.db.insert(contatosRecebidos).values([
        contato(RESPONDIDO, '2026-11-10', { situacao: 'respondido', respondidoHumanoEm: new Date('2026-11-10T16:00:00Z') }),
        contato(ESPERANDO, '2026-11-11'),
      ])
    })

    it('resolver depois não muda a semana nem a meta, e continua mudando o painel', async () => {
      expect(await numeroEMeta(TERCA)).toEqual([50, 50])
      expect(await noPainel(DEZEMBRO)).toBe(50)
      await resolver(ESPERANDO, '2026-12-05T12:00:00Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([50, 50])
      expect(await noPainel(DEZEMBRO)).toBe(100)
    })

    it('resolvido até domingo mais 24 horas sai da conta, e uma resposta meses depois não o traz de volta', async () => {
      await resolver(ESPERANDO, '2026-11-17T03:00:00Z')
      expect(await numeroEMeta(TERCA)).toEqual([100, 100])
      await responder(ESPERANDO, '2026-12-05T12:00:00Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([100, 100])
      await resolver(ESPERANDO, '2026-11-17T03:00:01Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([50, 50])
    })

    it('quem escreveu no domingo à noite tem 24 horas, no número e na meta', async () => {
      await banco.db.delete(contatosRecebidos).where(eq(contatosRecebidos.telefone, ESPERANDO))
      const domingo = new Date('2026-11-16T01:00:00Z')
      await banco.db.insert(contatosRecebidos).values(contato(ESPERANDO, '2026-11-15', { recebidoEm: domingo, ultimaMensagemEm: domingo }))
      expect(await numeroEMeta(SEGUNDA)).toEqual([100, 100])
      expect(await numeroEMeta(TERCA)).toEqual([50, 50])
      await responder(ESPERANDO, '2026-12-05T12:00:00Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([50, 50])
    })

    it('"não é interessado" marcado ou desfeito depois não muda a semana', async () => {
      const id = gerarId()
      await banco.db.insert(oportunidades).values({
        id, espacoId: DEMO_IDS.espacoA, telefone: ESPERANDO, origem: 'WhatsApp', criadoEm: new Date('2026-11-11T15:00:00Z'),
      })
      // O evento sai com a hora real do banco; o cenário precisa da hora em que a pessoa tocou.
      const datarUltimoEvento = (em: string) =>
        banco.pglite.exec(`
          set session_replication_role = replica;
          update public.eventos set ocorrido_em = '${em}'
          where id = (select id from public.eventos where alvo_id = '${id}' order by ocorrido_em desc, id desc limit 1);
          set session_replication_role = origin;
        `)

      // Marcado em dezembro: em novembro ainda contava.
      expect(await numeroEMeta(TERCA)).toEqual([50, 50])
      expect(await marcarNaoInteressado(gravar, DONO_A, id, new Date('2026-12-05T12:00:00Z'))).toMatchObject({ ok: true })
      await datarUltimoEvento('2026-12-05T12:00:00Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([50, 50])
      expect(await noPainel(DEZEMBRO)).toBe(100)

      // Marcado na própria semana e desfeito em dezembro: em novembro não contava.
      await banco.db.update(oportunidades).set({ naoInteressadoEm: new Date('2026-11-12T12:00:00Z') }).where(eq(oportunidades.id, id))
      await datarUltimoEvento('2026-11-12T12:00:00Z')
      expect(await numeroEMeta(TERCA)).toEqual([100, 100])
      expect(await voltarInteressado(gravar, DONO_A, id, new Date('2026-12-05T12:00:00Z'))).toMatchObject({ ok: true })
      await datarUltimoEvento('2026-12-05T12:00:00Z')
      expect(await numeroEMeta(DEZEMBRO)).toEqual([100, 100])
      expect(await noPainel(DEZEMBRO)).toBe(50)
    })
  })

  it('o serviço recusa a equipe antes de ler qualquer coisa', async () => {
    const executar = vi.fn()
    const equipe: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
    expect(await obterResumoSemana(executar, equipe, SEMANA, { indicadores: INDICADORES_PRODUCAO })).toMatchObject({ ok: false, status: 403 })
    expect(executar).not.toHaveBeenCalled()
  })

  it('CA2: traz o ritmo de cada meta como estava no domingo, mesmo editada, encerrada ou criada depois', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Infantil' })
    await criarPessoas(banco, [
      { nome: 'Antes', vinculos: [{ grupo, de: '2026-11-03' }] },
      { nome: 'Depois', vinculos: [{ grupo, de: '2026-11-17' }] },
    ])
    const editada = meta()
    const encerrada = meta({ indicadorId: 'pessoas.entradas', fim: '2026-11-30', valorAlvo: 4 })
    const atraso = meta({ indicadorId: 'dinheiro.em_atraso', valorInicial: 50_000, valorAlvo: 10_000 })
    const emDia = meta({ indicadorId: 'gestao.clientes_ativos_em_dia', valorAlvo: 90 })
    const criadaDepois = meta({
      indicadorId: 'presenca.frequencia_media', inicio: '2026-11-16', valorAlvo: 80, criadoEm: new Date('2026-11-16T15:00:00Z'),
    })
    const retroativa = meta({ indicadorId: 'dinheiro.recebido', criadoEm: new Date('2026-11-18T12:00:00Z') })
    await banco.db.insert(metas).values([editada, encerrada, atraso, emDia, criadaDepois, retroativa])
    await cobrar('2026-11-05', 30_000)

    const lerMetas = async () => {
      const { metas: secao } = await abrir(SEMANA, new Date('2026-11-18T15:00:00Z'))
      if (secao.estado !== 'ok') throw new Error('metas com erro')
      return secao.itens
    }
    const antes = await lerMetas()
    const porId = new Map(antes.map((m) => [m.metaId, m]))
    expect(antes).toHaveLength(4)
    expect(porId.get(editada.id)).toMatchObject({ valorAtual: 1, valorAlvo: 10, fim: '2026-12-31', situacao: 'abaixo_do_ritmo' })
    expect(porId.get(encerrada.id)).toMatchObject({ valorAtual: 1, valorAlvo: 4 })
    expect(porId.get(atraso.id)).toMatchObject({ valorAtual: 30_000, semHistorico: false })
    expect(porId.get(emDia.id)).toMatchObject({ valorAtual: null, semHistorico: true })

    const opcoes = { indicadores: INDICADORES_PRODUCAO, agora: () => new Date('2026-11-18T15:00:00Z') }
    expect(await atualizarMeta(gravar, DONO_A, editada.id, { valorAlvo: 2 }, opcoes)).toMatchObject({ ok: true })
    expect(await atualizarMeta(gravar, DONO_A, editada.id, { fim: '2027-02-28' }, opcoes)).toMatchObject({ ok: true })
    expect(await atualizarMeta(gravar, DONO_A, encerrada.id, { ativa: false }, opcoes)).toMatchObject({ ok: true })
    expect(await lerMetas()).toEqual(antes)
  })

  it('CA3: "o que o sistema fez" conta só o que saiu na semana, por tipo', async () => {
    const api = { canal: 'api' as const, tentativaEm: new Date('2026-11-11T15:00:00Z') }
    await banco.db.insert(mensagens).values([
      mensagem({}),
      mensagem({ modeloChave: 'lembrete_depois', enviadaEm: new Date('2026-11-09T03:00:00Z') }),
      mensagem({ ...api, situacao: 'lida', enviadaEm: new Date('2026-11-16T02:59:00Z') }),
      mensagem({ modeloChave: 'cuidado', origemBloco: 'automacoes' }),
      mensagem({ modeloChave: 'pesquisa_saida', origemBloco: 'retencao' }),
      mensagem({ modeloChave: 'campanha_avaliacao', origemBloco: 'reputacao' }),
      mensagem({ modeloChave: 'novo_modelo', origemBloco: 'automacoes' }),
      // Fora: não saiu.
      mensagem({ situacao: 'preparada', enviadaEm: null }),
      mensagem({ situacao: 'descartada', enviadaEm: null }),
      mensagem({ ...api, situacao: 'falhou', enviadaEm: null, falhaCodigo: 'RECUSADA' }),
      mensagem({ ...api, situacao: 'sem_confirmacao', enviadaEm: null }),
      // Fora: saiu, mas a Meta avisou depois que não entregou.
      mensagem({ ...api, situacao: 'falhou', falhaCodigo: 'NAO_ENTREGUE' }),
      // Fora: outra semana, por um minuto de cada lado.
      mensagem({ enviadaEm: new Date('2026-11-09T02:59:00Z') }),
      mensagem({ enviadaEm: new Date('2026-11-16T03:00:00Z') }),
      // Fora: escrita à mão ou de demonstração.
      mensagem({ origemBloco: 'comunicacao' }),
      mensagem({ origemBloco: 'demo' }),
    ])
    expect((await abrir()).sistema).toEqual({
      estado: 'ok',
      itens: [
        { tipo: 'lembretes', total: 3 },
        { tipo: 'cuidado', total: 1 },
        { tipo: 'pesquisa_saida', total: 1 },
        { tipo: 'avaliacao', total: 1 },
        { tipo: 'outras', total: 1 },
      ],
    })
  })

  it('conta a semana no fuso do espaço', async () => {
    await banco.db.update(espacos).set({ fuso: 'Pacific/Auckland' }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await banco.db.insert(mensagens).values([
      // Segunda, 09/11, 00h30 em Auckland. Em São Paulo ainda é domingo.
      mensagem({ enviadaEm: new Date('2026-11-08T11:30:00Z') }),
      mensagem({ enviadaEm: new Date('2026-11-15T11:30:00Z') }),
    ])
    // Domingo, 15h em UTC: em Auckland já é segunda, 16/11.
    const resumo = await abrir('ultima', new Date('2026-11-15T15:00:00Z'))
    expect(resumo).toMatchObject({ semana: SEMANA, emAndamento: false, fuso: 'Pacific/Auckland' })
    expect(resumo.sistema).toEqual({ estado: 'ok', itens: [{ tipo: 'lembretes', total: 1 }] })
  })

  it('semana em andamento conta até hoje; futura e inexistente são recusadas; a virada do ano usa o ano ISO', async () => {
    const quarta = new Date('2026-11-18T15:00:00Z')
    expect(await abrir('2026-S47', quarta)).toMatchObject({ emAndamento: true, referencia: '2026-11-18', proxima: null })
    expect(await abrir('ultima', quarta)).toMatchObject({ semana: SEMANA })
    expect(await pedir('2026-S48', quarta)).toMatchObject({ ok: false, status: 400, message: 'Essa semana ainda não começou.' })
    for (const invalida of ['2025-S53', '2026-S00', '2026-S54', '2026-47', 'abc', "2026-S46' or 1=1"]) {
      expect(await pedir(invalida, quarta), invalida).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
    }

    const janeiro = new Date('2027-01-04T10:00:00Z')
    expect(await abrir('ultima', janeiro)).toMatchObject({
      semana: '2026-S53', inicio: '2026-12-28', fim: '2027-01-03', anterior: '2026-S52', proxima: '2027-S01',
    })
  })

  it('avisa quando o espaço entrou no sistema depois da semana', async () => {
    await banco.db.update(espacos).set({ criadoEm: new Date('2026-11-16T12:00:00Z') }).where(eq(espacos.id, DEMO_IDS.espacoA))
    expect((await abrir()).espacoCriadoDepois).toBe(true)
    expect((await abrir('2026-S47')).espacoCriadoDepois).toBe(false)
  })

  it('HTTP: dono e Rahz abrem, equipe recebe 403, sem login 401, e a resposta não fica em cache', async () => {
    const { pedir: get, autenticar } = prepararAppHttp(banco)
    const url = `/api/resumo/semana/${SEMANA}`
    expect((await get(url)).status).toBe(401)
    for (const email of [DEMO_EMAILS.donoA, DEMO_EMAILS.membroAmbos]) {
      const resposta = await get(url, await autenticar(email))
      expect(resposta.status).toBe(200)
      expect(resposta.headers.get('Cache-Control')).toBe('no-store')
      expect(((await resposta.json()) as RespostaResumoSemanaDto).semana).toBe(SEMANA)
    }
    expect((await get(url, await autenticar(DEMO_EMAILS.equipeA))).status).toBe(403)

    const dono = await autenticar(DEMO_EMAILS.donoA)
    expect((await get('/api/resumo/semana/ultima', dono)).status).toBe(200)
    for (const semana of ['2026-S47', '2026-S99']) {
      const resposta = await get(`/api/resumo/semana/${semana}`, dono)
      expect(resposta.status, semana).toBe(semana === '2026-S47' ? 200 : 400)
    }
    expect((await get('/api/resumo/semana/2026-S48', dono)).status).toBe(400)
  })
})

function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_teste',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }
  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => SEGUNDA,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return new Response(JSON.stringify({ id: 'msg_ges6' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })
  const postar = async (caminho: string, corpo: unknown, cookie = '') =>
    app.request(
      `http://localhost${caminho}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(corpo) },
      env,
    )

  return {
    pedir: async (caminho: string, cookie = '') =>
      app.request(`http://localhost${caminho}`, { headers: { Cookie: cookie } }, env),
    async autenticar(email: string) {
      expect((await postar('/api/auth/pedir-codigo', { email })).status).toBe(200)
      await Promise.all(tarefas.splice(0))
      const verificar = await postar('/api/auth/verificar-codigo', { email, codigo: codigos.get(email) })
      expect(verificar.status).toBe(200)
      const cookie = await concluirSegundoFatorSeNecessarioHttp({ app, env, banco, email, respostaVerificarCodigo: verificar })
      const escolher = await postar('/api/espacos/ativo', { espacoId: DEMO_IDS.espacoA }, cookie)
      expect(escolher.status).toBe(200)
      return `${cookie}; ${escolher.headers.get('set-cookie')!.split(';')[0]}`
    },
  }
}
