import { and, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../tests/isolamento/motor.ts'
import { compromissos } from '../blocos/agenda/index.ts'
import {
  contatosRecebidos,
  INDICADORES_ATENDIMENTO,
  registrarEcoRespostaWhatsapp,
  registrarMensagemRecebidaWhatsapp,
} from '../blocos/atendimento/index.ts'
import {
  ajustarReceitaPacoteNoBanco,
  criarRotasAprovacoes,
  criarRotasReceitas,
  criarRotasRegistroAutomacoes,
  decidirAprovacoes,
  despacharReceitasNoBanco,
  execucoes,
  executarReceitaNoBanco,
  listarAprovacoesNoBanco,
  listarRegistroNoBanco,
  receitas,
} from '../blocos/automacoes/index.ts'
import {
  atualizarPreferenciaEnvioNoBanco,
  marcarMensagemEnviada,
  mensagens,
} from '../blocos/comunicacao/index.ts'
import { assinaturas, pausas } from '../blocos/dinheiro/index.ts'
import { espacos, eventos, gerarId, registrarEvento } from '../blocos/nucleo/index.ts'
import { diaNoFuso, pessoas, relacoes, vinculos } from '../blocos/pessoas/index.ts'
import { presencas } from '../blocos/presenca/index.ts'
import { marcarNaoInteressado, oportunidades } from '../blocos/vendas/index.ts'
import { somarDiasIso } from '../lib/dinheiro.ts'
import { MAPA_MODELO_TIPO_PREFERENCIA } from '../lib/preferencias-envio.ts'
import { TIPO_EVENTO_AUSENCIA_REGISTRADA } from '../lib/presencas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../pacotes/index.ts'
import {
  contarPendentesAgregados,
  criarEncaixeHojePendentes,
  listarPendentesAgregados,
  resolverPendenteAgregado,
} from '../pendentes/index.ts'
import { criarRotasPendentes } from '../pendentes/rotas.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../servidor/dados-titular.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../servidor/transacao.ts'
import { CHAVE_RECEITA_CUIDADO, receitaCuidado } from './cuidado.ts'
import { RECEITAS_PRODUCAO } from './index.ts'

const ESPACO_A_INFO = {
  id: DEMO_IDS.espacoA,
  blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos],
}

const HORA_MS = 60 * 60 * 1000
const DIA_MS = 24 * HORA_MS

describe('RET.1: Mensagem de cuidado (retencao.cuidado) e resposta em Pendentes', () => {
  let banco: BancoTeste
  // Calculado a partir do relógio real para ser coerente com clock_timestamp() em listarAprovacoesNoBanco.
  const AGORA_REAL = new Date()
  const HOJE_SP = diaNoFuso(AGORA_REAL, 'America/Sao_Paulo')
  const aulasCriadas: string[] = []
  const pessoasCriadas: string[] = []

  const deslocar = (ms: number, base = AGORA_REAL) => new Date(base.getTime() + ms)
  // Garante 14h UTC no dia local informado (11h em São Paulo, sempre fora do horário de silêncio 21h-8h).
  const horarioDiurnoDia = (diaIso: string, horaUtc = 14) =>
    new Date(`${diaIso}T${String(horaUtc).padStart(2, '0')}:00:00.000Z`)

  function dataNascimentoComAnos(hojeIso: string, anos: number): string {
    const [anoStr, mesStr, diaStr] = hojeIso.split('-')
    const anoAlvo = Number(anoStr) - anos
    if (mesStr === '02' && diaStr === '29') {
      const bissexto = (anoAlvo % 4 === 0 && anoAlvo % 100 !== 0) || anoAlvo % 400 === 0
      if (!bissexto) return `${anoAlvo}-02-28`
    }
    return `${anoAlvo}-${mesStr}-${diaStr}`
  }

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_REAL })
  }, 60_000)

  afterAll(async () => {
    await banco.fechar()
  })

  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.receitas, public.preferencias_envio`)
    await banco.db.execute(sql`delete from public.mensagens where origem_bloco = 'automacoes' or modelo_chave = 'cuidado'`)
    await banco.db.execute(sql`delete from public.eventos where tipo in (${TIPO_EVENTO_AUSENCIA_REGISTRADA}, 'comunicacao.mensagem_preparada', 'comunicacao.mensagem_enviada', 'automacoes.execucao_aprovada', 'automacoes.execucao_descartada', 'atendimento.contato_recebido', 'atendimento.contato_respondido', 'atendimento.contato_resolvido')`)
    await banco.db.execute(sql`delete from public.contatos_recebidos where espaco_id = ${DEMO_IDS.espacoA}::uuid and id not in (${DEMO_IDS.contatoRecebidoResponsavelA}::uuid, ${DEMO_IDS.contatoRecebidoPendenteHorasA}::uuid, ${DEMO_IDS.contatoRecebidoDesconhecidoA}::uuid, ${DEMO_IDS.contatoRecebidoResolvidoA}::uuid, ${DEMO_IDS.contatoRecebidoExClienteA}::uuid, ${DEMO_IDS.contatoRecebidoClienteA}::uuid, ${DEMO_IDS.contatoRecebidoCadastroA}::uuid)`)
    if (aulasCriadas.length > 0) {
      await banco.db.delete(presencas).where(inArray(presencas.compromissoId, aulasCriadas))
      await banco.db.delete(compromissos).where(inArray(compromissos.id, aulasCriadas))
      aulasCriadas.length = 0
    }
    if (pessoasCriadas.length > 0) {
      const listaPessoas = `{${pessoasCriadas.join(',')}}`
      await banco.db.execute(sql`delete from public.eventos where espaco_id = ${DEMO_IDS.espacoA}::uuid and (pessoa_id = any(${listaPessoas}::uuid[]) or alvo_id = any(${listaPessoas}::uuid[]))`)
      await banco.db.execute(sql`delete from public.pausas where espaco_id = ${DEMO_IDS.espacoA}::uuid and assinatura_id in (select a.id from public.assinaturas a join public.vinculos v on v.id = a.vinculo_id where v.pessoa_id = any(${listaPessoas}::uuid[]))`)
      await banco.db.execute(sql`delete from public.assinaturas where espaco_id = ${DEMO_IDS.espacoA}::uuid and vinculo_id in (select id from public.vinculos where pessoa_id = any(${listaPessoas}::uuid[]))`)
      await banco.db.delete(vinculos).where(inArray(vinculos.pessoaId, pessoasCriadas))
      await banco.db.delete(relacoes).where(inArray(relacoes.pessoaId, pessoasCriadas))
      await banco.db.delete(pessoas).where(inArray(pessoas.id, pessoasCriadas))
      pessoasCriadas.length = 0
    }
    await banco.db.execute(sql`delete from public.oportunidades where espaco_id = ${DEMO_IDS.espacoA}::uuid and telefone like '+552198888%'`)
    await banco.db
      .update(espacos)
      .set({ blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
  })

  const comoDono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))

  const comoDonoLeitura = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      fn(tx as unknown as TransacaoNodePg),
    )

  const comoSistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      fn(tx as unknown as TransacaoNodePg),
    )

  async function ligarReceitaCuidado(opcoes: {
    faltasSeguidas?: number
    modo?: 'aprovacao' | 'automatico'
    ligadaEm?: Date
  } = {}) {
    const res = await comoDono((tx) =>
      ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CHAVE_RECEITA_CUIDADO, {
        ligada: true,
        modo: opcoes.modo ?? 'aprovacao',
        parametros: { faltasSeguidas: opcoes.faltasSeguidas ?? 2 },
      }),
    )
    expect(res).toMatchObject({ ok: true })
    if (opcoes.ligadaEm) {
      await banco.db
        .update(receitas)
        .set({ ligadaEm: opcoes.ligadaEm, cursorEm: null })
        .where(and(eq(receitas.espacoId, DEMO_IDS.espacoA), eq(receitas.chave, CHAVE_RECEITA_CUIDADO)))
    }
  }

  async function criarResponsavelTeste(nome: string, telefone: string | null) {
    const id = gerarId()
    await banco.db.insert(pessoas).values({
      id,
      espacoId: DEMO_IDS.espacoA,
      nome,
      telefone,
      email: telefone ? null : `resp-${id.slice(0, 8)}@example.invalid`,
      origem: 'indicacao',
      camposExtras: {},
    })
    pessoasCriadas.push(id)
    return id
  }

  async function criarPessoaTeste(dados: {
    nome: string
    telefone?: string | null
    dataNascimento?: string | null
    responsavel?: { id: string; contatoPrincipal: boolean; tipo?: 'mae' | 'pai' }
    grupoId?: string
    inicioEm?: string
    fimEm?: string | null
  }) {
    const pessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaId,
      espacoId: DEMO_IDS.espacoA,
      nome: dados.nome,
      telefone: dados.telefone ?? null,
      dataNascimento: dados.dataNascimento ?? null,
      email: dados.telefone ? null : `teste-${pessoaId.slice(0, 8)}@example.invalid`,
      origem: 'indicacao',
      camposExtras: {},
    })
    pessoasCriadas.push(pessoaId)
    if (dados.responsavel) {
      await banco.db.insert(relacoes).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId,
        relacionadaId: dados.responsavel.id,
        tipo: dados.responsavel.tipo ?? 'mae',
        contatoPrincipal: dados.responsavel.contatoPrincipal,
        financeiro: false,
        podeBuscar: true,
      })
    }
    const vinculoId = gerarId()
    await banco.db.insert(vinculos).values({
      id: vinculoId,
      espacoId: DEMO_IDS.espacoA,
      pessoaId,
      grupoId: dados.grupoId ?? DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localA,
      inicioEm: dados.inicioEm ?? somarDiasIso(HOJE_SP, -120),
      fimEm: dados.fimEm ?? null,
      motivoSaida: dados.fimEm ? 'outro' : null,
    })
    return { pessoaId, vinculoId }
  }

  async function criarAula(opcoes: {
    grupoId?: string
    dia: string
    horaInicio?: string
    situacao?: 'realizada' | 'cancelada'
  }) {
    const id = gerarId()
    await banco.db.insert(compromissos).values({
      id,
      espacoId: DEMO_IDS.espacoA,
      grupoId: opcoes.grupoId ?? DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localA,
      dia: opcoes.dia,
      horaInicio: opcoes.horaInicio ?? '10:00',
      duracaoMin: 60,
      tipo: 'extra',
      situacao: opcoes.situacao ?? 'realizada',
      motivoCancelamento: opcoes.situacao === 'cancelada' ? 'feriado' : null,
    })
    aulasCriadas.push(id)
    return id
  }

  async function marcarPresencaEEvento(opcoes: {
    compromissoId: string
    pessoaId: string
    situacao: 'presente' | 'falta' | 'falta_justificada'
    ocorridoEm: Date
  }) {
    const presencaId = gerarId()
    await banco.db.insert(presencas).values({
      id: presencaId,
      espacoId: DEMO_IDS.espacoA,
      compromissoId: opcoes.compromissoId,
      pessoaId: opcoes.pessoaId,
      situacao: opcoes.situacao,
      marcadoEm: opcoes.ocorridoEm,
    })
    if (opcoes.situacao === 'falta' || opcoes.situacao === 'falta_justificada') {
      const ev = await comoDono((tx) =>
        registrarEvento(tx, CENARIO_DEMO.donoA, {
          tipo: TIPO_EVENTO_AUSENCIA_REGISTRADA,
          pessoaId: opcoes.pessoaId,
          alvoTipo: 'presenca',
          alvoId: presencaId,
          dados: { compromissoId: opcoes.compromissoId, situacao: opcoes.situacao },
        }),
      )
      await banco.db
        .update(eventos)
        .set({ ocorridoEm: opcoes.ocorridoEm.toISOString() })
        .where(eq(eventos.id, ev.id))
      return { presencaId, eventoId: ev.id }
    }
    return { presencaId, eventoId: null }
  }

  async function despacharEExecutar(agora = new Date()) {
    await comoSistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, agora))
    const pendentes = await banco.db
      .select({ id: execucoes.id })
      .from(execucoes)
      .where(and(eq(execucoes.espacoId, DEMO_IDS.espacoA), eq(execucoes.situacao, 'agendada')))
    for (const item of pendentes) {
      await comoSistema((tx) =>
        executarReceitaNoBanco(tx, DEMO_IDS.espacoA, item.id, RECEITAS_PRODUCAO, agora),
      )
    }
  }

  it('registra somente retencao.cuidado em RECEITAS_PRODUCAO e mapeia modelo cuidado no tipo cuidado', () => {
    expect(RECEITAS_PRODUCAO.map((r) => r.chave)).toEqual([CHAVE_RECEITA_CUIDADO])
    expect(MAPA_MODELO_TIPO_PREFERENCIA.cuidado).toBe('cuidado')
    const modelo = PACOTE_ARTES_MARCIAIS.configuracao.comunicacao?.modelos?.find(
      (m) => m.chave === 'cuidado',
    )
    expect(modelo).toMatchObject({
      chave: 'cuidado',
      categoriaMeta: 'utilidade',
      texto: 'Oi, {{responsavel}}! Senti falta de {{aluno}} nas últimas aulas. Está tudo bem?',
    })
  })

  it('CA1: depois da segunda falta seguida sem justificativa, vai para Aprovar e prepara mensagem para o contato principal', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-10 * DIA_MS, agora) })
    const { pessoaId: criancaId } = await criarPessoaTeste({
      nome: 'Ana Carolina Souza',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })

    const aula1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    const aula2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })

    // 1ª falta: ainda insuficiente.
    await marcarPresencaEEvento({
      compromissoId: aula1,
      pessoaId: criancaId,
      situacao: 'falta',
      ocorridoEm: deslocar(-4 * DIA_MS, agora),
    })
    await despacharEExecutar(deslocar(-4 * DIA_MS + HORA_MS, agora))

    let listaExec = await banco.db
      .select()
      .from(execucoes)
      .where(eq(execucoes.espacoId, DEMO_IDS.espacoA))
    expect(listaExec).toMatchObject([
      { situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } },
    ])

    // 2ª falta seguida: vai para "Aprovar" com prévia pronta (só primeiro nome, sem saúde/faltas/dinheiro).
    await marcarPresencaEEvento({
      compromissoId: aula2,
      pessoaId: criancaId,
      situacao: 'falta',
      ocorridoEm: deslocar(-2 * HORA_MS, agora),
    })
    await despacharEExecutar(agora)

    const aprovacoes = await comoDonoLeitura((tx) =>
      listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO),
    )
    expect(aprovacoes.grupos).toHaveLength(1)
    expect(aprovacoes.grupos[0]).toMatchObject({
      chave: CHAVE_RECEITA_CUIDADO,
      nome: 'Cuidado depois de faltas',
    })
    const itemAprovacao = aprovacoes.grupos[0]!.execucoes[0]!
    expect(itemAprovacao.previa).toEqual({
      destinatario: 'Carla Souza',
      texto: 'Oi, Carla! Senti falta de Ana nas últimas aulas. Está tudo bem?',
    })
    expect(itemAprovacao.revisao).toMatch(/^[0-9a-f]{64}$/)

    // Aprovar pelo dono e rodar fila: prepara mensagem assistida com origem automacoes e chave própria.
    const decisao = await decidirAprovacoes(
      (fn) => comoDono(fn),
      { decisao: 'aprovar', itens: [{ id: itemAprovacao.id, revisao: itemAprovacao.revisao! }] },
      CENARIO_DEMO.donoA,
    )
    expect(decisao.aceitas).toBe(1)

    await comoSistema((tx) =>
      executarReceitaNoBanco(tx, DEMO_IDS.espacoA, itemAprovacao.id, RECEITAS_PRODUCAO, agora),
    )

    const msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.origemId, itemAprovacao.id)))
    expect(msgs).toHaveLength(1)
    expect(msgs[0]).toMatchObject({
      pessoaId: DEMO_IDS.carlaA,
      modeloChave: 'cuidado',
      canal: 'whatsapp_assistido',
      situacao: 'preparada',
      origemBloco: 'automacoes',
      origemId: itemAprovacao.id,
      chaveIdempotencia: `automacoes:retencao.cuidado:${itemAprovacao.id}`,
      textoFinal: 'Oi, Carla! Senti falta de Ana nas últimas aulas. Está tudo bem?',
    })

    // Confere registro do AUT.5 e ausência de dados pessoais em resultado.
    listaExec = await banco.db
      .select()
      .from(execucoes)
      .where(eq(execucoes.id, itemAprovacao.id))
    expect(listaExec[0]?.situacao).toBe('executada')
    expect(JSON.stringify(listaExec[0]?.resultado)).not.toContain('Carla')
    expect(JSON.stringify(listaExec[0]?.resultado)).not.toContain('Ana')
    expect(JSON.stringify(listaExec[0]?.resultado)).not.toContain('99999')

    const registro = await comoDonoLeitura((tx) =>
      listarRegistroNoBanco(
        tx,
        CENARIO_DEMO.donoA,
        { receita: CHAVE_RECEITA_CUIDADO },
        { agora },
      ),
    )
    expect(registro.ok).toBe(true)
    if (registro.ok) {
      expect(registro.dados.execucoes[0]).toMatchObject({
        receita: 'Cuidado depois de faltas',
        destinatario: 'Carla Souza',
        resultado: 'Mensagem preparada',
      })
    }
  })

  it('CA2: falta justificada e aula sem marcação interrompem a sequência; aula cancelada é ignorada', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-15 * DIA_MS, agora), modo: 'automatico' })
    const { pessoaId } = await criarPessoaTeste({
      nome: 'Lucas Mendes',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })

    // Falta justificada seguida de falta -> não chega a 2.
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -8) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -7) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId, situacao: 'falta_justificada', ocorridoEm: deslocar(-8 * DIA_MS, agora) })
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-7 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-7 * DIA_MS + HORA_MS, agora))
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.modeloChave, 'cuidado'))).toHaveLength(0)

    // Aula sem marcação entre duas faltas interrompe a sequência.
    await criarAula({ dia: somarDiasIso(HOJE_SP, -6) }) // sem marcação
    const a4 = await criarAula({ dia: somarDiasIso(HOJE_SP, -5) })
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-5 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-5 * DIA_MS + HORA_MS, agora))
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.modeloChave, 'cuidado'))).toHaveLength(0)

    // Aula cancelada entre duas faltas é ignorada e NÃO interrompe a sequência -> prepara mensagem!
    await criarAula({ dia: somarDiasIso(HOJE_SP, -3), situacao: 'cancelada' })
    const a5 = await criarAula({ dia: somarDiasIso(HOJE_SP, -2) })
    await marcarPresencaEEvento({ compromissoId: a5, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-2 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-2 * DIA_MS + HORA_MS, agora))

    const msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(1)
    // Mesmo em modo automático vai para "Mensagens a enviar" (whatsapp_assistido), sem API da Meta.
    expect(msgs[0]).toMatchObject({ canal: 'whatsapp_assistido', situacao: 'preparada' })
  })

  it('CA3 e limites de 14 dias: bloqueia em 14 dias - 1s, libera em 14 dias exatos; irmãos contam separado', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-30 * DIA_MS, agora), modo: 'automatico' })
    const { pessoaId: irmao1 } = await criarPessoaTeste({
      nome: 'Sofia Lima',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })
    const { pessoaId: irmao2 } = await criarPessoaTeste({
      nome: 'Pedro Lima',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })

    const diaEnvio1 = horarioDiurnoDia(somarDiasIso(HOJE_SP, -15), 15)
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -17) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -15) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: irmao1, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -17), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -17), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: irmao1, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -15), 14) })
    await despacharEExecutar(diaEnvio1)

    // Irmão 2 (mesma mãe Carla) falta no dia seguinte -> conta separado e recebe normalmente!
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: irmao2, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -14), 12) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -14), 13))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: irmao2, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -14), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -14), 15))

    let msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(2)

    // Irmão 1 falta de novo em 14 dias - 1 segundo após a preparação -> bloqueado com INTERVALO_14_DIAS.
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    const quase14Dias = new Date(diaEnvio1.getTime() + 14 * DIA_MS - 1_000)
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId: irmao1, situacao: 'falta', ocorridoEm: new Date(quase14Dias.getTime() - 1_000) })
    await despacharEExecutar(quase14Dias)

    const execBloqueada = await banco.db
      .select()
      .from(execucoes)
      .where(and(eq(execucoes.espacoId, DEMO_IDS.espacoA), sql`${execucoes.resultado} ->> 'motivo' = 'INTERVALO_14_DIAS'`))
    expect(execBloqueada).toHaveLength(1)

    // Irmão 1 falta em exatamente 14 dias após a preparação -> liberado!
    const a4 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1), horaInicio: '14:00' })
    const exatos14Dias = new Date(diaEnvio1.getTime() + 14 * DIA_MS)
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId: irmao1, situacao: 'falta', ocorridoEm: exatos14Dias })
    await despacharEExecutar(exatos14Dias)

    msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(3)
  })

  it('CA4, 72 horas exatas, telefone sem nono dígito, irmãos, item único, pendente anterior, Resolvido, eco, ATD.8 e indicador 24h', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-20 * DIA_MS, agora), modo: 'automatico' })

    const respId = await criarResponsavelTeste('Carla Ferreira', '+5521988881111')
    const { pessoaId: anaId } = await criarPessoaTeste({
      nome: 'Ana Clara Ferreira',
      responsavel: { id: respId, contatoPrincipal: true },
    })
    const { pessoaId: bentoId } = await criarPessoaTeste({
      nome: 'Bento Ferreira',
      responsavel: { id: respId, contatoPrincipal: true },
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -10) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -8) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: anaId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -10), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -10), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: anaId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -8), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -8), 15))

    const [msgAna] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgAna?.situacao).toBe('preparada')

    // 1) Mensagem apenas preparada (sem enviada_em) NÃO transforma resposta em "Resposta ao cuidado".
    const msgAntesEnvio = horarioDiurnoDia(somarDiasIso(HOJE_SP, -7), 12)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '552188881111', // sem nono dígito
        enviadaEm: msgAntesEnvio,
        recebidaEm: msgAntesEnvio,
      }),
    )

    const totalBase = await comoDonoLeitura((tx) =>
      contarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: msgAntesEnvio }),
    )
    let lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: msgAntesEnvio, pagina: 0, limite: 20 }),
    )
    expect(lista.total).toBe(totalBase.total)
    expect(lista.itens.find((i) => i.linkConversa?.includes('988881111'))?.titulo).toBe('Carla Ferreira')

    // 2) Dono marca mensagem de cuidado como enviada DEPOIS do contato já pendente:
    // contato que já estava pendente antes NÃO vira "Resposta ao cuidado", mesmo com outro telefone esperando depois!
    const enviadaAnaEm = horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 14)
    const envioRes = await marcarMensagemEnviada(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      msgAna!.id,
      {},
      { agora: () => enviadaAnaEm },
    )
    expect(envioRes.ok).toBe(true)

    // Outro telefone recebe mensagem depois de enviadaAnaEm para garantir que a consulta de envios retorna msgAna.
    const outroContatoEm = new Date(enviadaAnaEm.getTime() + 15 * 60 * 1000)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521988887777',
        enviadaEm: outroContatoEm,
        recebidaEm: outroContatoEm,
      }),
    )

    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 15), pagina: 0, limite: 20 }),
    )
    expect(lista.itens.find((i) => i.linkConversa?.includes('988881111'))).toMatchObject({
      titulo: 'Carla Ferreira',
    })
    expect(lista.itens.find((i) => i.linkConversa?.includes('988881111'))?.tipo).not.toBe('Resposta ao cuidado')

    // Eco do celular resolve o contato antigo antes da resposta real.
    await comoSistema((tx) =>
      registrarEcoRespostaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521988881111',
        enviadaEm: new Date(enviadaAnaEm.getTime() + 30 * 60 * 1000),
        recebidaEm: new Date(enviadaAnaEm.getTime() + 30 * 60 * 1000),
      }),
    )

    // 3) Mãe responde exatamente 72 horas depois de enviada_em (sem nono dígito): CONTA como "Resposta ao cuidado: Carla (Ana)"!
    const exatas72h = new Date(enviadaAnaEm.getTime() + 72 * HORA_MS)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '552188881111', // sem nono dígito -> forma canônica casa com +5521988881111
        enviadaEm: exatas72h,
        recebidaEm: exatas72h,
      }),
    )

    const contagemHoje = await comoDonoLeitura((tx) =>
      criarEncaixeHojePendentes().carregar(
        {
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.donoA,
          papel: 'dono',
          fuso: 'America/Sao_Paulo',
          dataHoje: somarDiasIso(HOJE_SP, -3),
          blocosLigados: ESPACO_A_INFO.blocosLigados,
          t: (chave) => chave,
          tx,
        },
        { agora: exatas72h },
      ),
    )
    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: exatas72h, pagina: 0, limite: 20 }),
    )
    // Item único na lista e na contagem do Hoje (não duplica!).
    const itensCarla = lista.itens.filter((i) => i.linkConversa?.includes('988881111'))
    expect(itensCarla).toHaveLength(1)
    expect(itensCarla[0]).toMatchObject({
      fonte: 'atendimento',
      titulo: 'Resposta ao cuidado: Carla (Ana)',
      tipo: 'Resposta ao cuidado',
    })
    expect(contagemHoje[0]?.titulo).toBe(`${lista.total} pendentes`)

    // 4) Segundo irmão (Bento) também recebe cuidado no período -> mostra os dois nomes num item só!
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: bentoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: bentoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 16) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 17))
    const [msgBento] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado'), sql`${mensagens.id} <> ${msgAna!.id}::uuid`))
    const enviadaBentoEm = horarioDiurnoDia(somarDiasIso(HOJE_SP, -4), 14)
    const envioBentoRes = await marcarMensagemEnviada(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      msgBento!.id,
      {},
      { agora: () => enviadaBentoEm },
    )
    expect(envioBentoRes.ok).toBe(true)

    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: exatas72h, pagina: 0, limite: 20 }),
    )
    const itemIrmaos = lista.itens.filter((i) => i.linkConversa?.includes('988881111'))
    expect(itemIrmaos).toHaveLength(1)
    expect(itemIrmaos[0]).toMatchObject({
      titulo: 'Resposta ao cuidado: Carla (Ana e Bento)',
      tipo: 'Resposta ao cuidado',
    })

    // 5) "Resolvido" funciona normalmente no item enriquecido e reabertura volta ao chegar nova mensagem.
    const resolvido = await comoDono((tx) =>
      resolverPendenteAgregado({
        tx,
        contexto: CENARIO_DEMO.donoA,
        espaco: ESPACO_A_INFO,
        agora: new Date(exatas72h.getTime() + 60_000),
        fonteId: itemIrmaos[0]!.fonte,
        itemId: itemIrmaos[0]!.id,
        vistoAte: new Date(itemIrmaos[0]!.vistoAte),
      }),
    )
    expect(resolvido).toEqual({ ok: true, jaResolvido: false })

    // 6) Resposta 72 horas + 1 segundo depois do envio de Bento: NÃO é mais resposta ao cuidado!
    const apos72hMais1s = new Date(enviadaBentoEm.getTime() + 72 * HORA_MS + 1_000)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521988881111',
        enviadaEm: apos72hMais1s,
        recebidaEm: apos72hMais1s,
      }),
    )
    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: apos72hMais1s, pagina: 0, limite: 20 }),
    )
    expect(lista.itens.find((i) => i.linkConversa?.includes('988881111'))?.titulo).toBe('Carla Ferreira')

    // 7) ATD.8 ("Não é interessado") e indicador respostas_em_24h continuam funcionando intactos.
    const telDesconhecido = '+5521988889999'
    const opId = gerarId()
    await banco.db.insert(oportunidades).values({
      id: opId,
      espacoId: DEMO_IDS.espacoA,
      responsavelNome: 'Curioso',
      telefone: telDesconhecido,
      origem: 'WhatsApp',
      etapa: 'novo',
    })
    const resNaoInt = await marcarNaoInteressado(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      opId,
    )
    expect(resNaoInt.ok).toBe(true)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: telDesconhecido,
        enviadaEm: apos72hMais1s,
        recebidaEm: apos72hMais1s,
      }),
    )
    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: apos72hMais1s, pagina: 0, limite: 20 }),
    )
    expect(lista.itens.some((i) => i.linkConversa?.includes('988889999'))).toBe(false)

    const ind24h = INDICADORES_ATENDIMENTO.find((i) => i.id === 'atendimento.respostas_em_24h')!
    const valorInd = await comoDonoLeitura((tx) =>
      ind24h.calcular(
        {
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.donoA,
          papel: 'dono',
          fuso: 'America/Sao_Paulo',
          dataHoje: HOJE_SP,
          agora,
          blocosLigados: ESPACO_A_INFO.blocosLigados,
          t: (chave) => chave,
          tx,
        },
        {
          mes: HOJE_SP.slice(0, 7),
          inicio: somarDiasIso(HOJE_SP, -25),
          fim: HOJE_SP,
          proximoMes: somarDiasIso(HOJE_SP, 1),
          dataReferencia: HOJE_SP,
        },
      ),
    )
    expect(valorInd).toBeTypeOf('number')
  })

  it('CA5 e pausa ativa: matrícula encerrada e pausa ativa impedem a mensagem com motivos próprios', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-15 * DIA_MS, agora), modo: 'automatico' })

    // Matrícula encerrada ontem.
    const { pessoaId: encerradaId } = await criarPessoaTeste({
      nome: 'Marina Encerrada',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
      fimEm: somarDiasIso(HOJE_SP, -1),
    })

    // Matrícula ativa mas com pausa ativa hoje.
    const { pessoaId: pausadaId, vinculoId: vinculoPausadoId } = await criarPessoaTeste({
      nome: 'Rafael Pausado',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })
    const assinaturaId = gerarId()
    await banco.db.insert(assinaturas).values({
      id: assinaturaId,
      espacoId: DEMO_IDS.espacoA,
      vinculoId: vinculoPausadoId,
      ofertaId: DEMO_IDS.ofertaMensalSedeA,
      pagadorId: DEMO_IDS.carlaA,
      valorCombinadoCentavos: 15000,
      diaVencimento: 10,
      inicioEm: somarDiasIso(HOJE_SP, -120),
    })
    await banco.db.insert(pausas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      assinaturaId,
      inicio: somarDiasIso(HOJE_SP, -1),
      fim: somarDiasIso(HOJE_SP, 5),
      motivo: 'viagem',
      ativa: true,
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -5) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -3) })
    for (const id of [encerradaId, pausadaId]) {
      await marcarPresencaEEvento({ compromissoId: a1, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-5 * DIA_MS, agora) })
      await marcarPresencaEEvento({ compromissoId: a2, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-3 * DIA_MS, agora) })
    }
    await despacharEExecutar(agora)

    const resultados = await banco.db
      .select({ situacao: execucoes.situacao, resultado: execucoes.resultado })
      .from(execucoes)
      .where(eq(execucoes.espacoId, DEMO_IDS.espacoA))
    const motivos = resultados.map((r) => r.resultado.motivo)
    expect(motivos).toContain('SEM_VINCULO_ATIVO')
    expect(motivos).toContain('EM_PAUSA')
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.modeloChave, 'cuidado'))).toHaveLength(0)
  })

  it('receita desligada e histórico anterior à ativação não disparam; bloco desligado impede preparo', async () => {
    const agora = new Date()
    const { pessoaId } = await criarPessoaTeste({
      nome: 'Thiago Histórico',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -6) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })

    // 1) Receita desligada: nada é criado.
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-6 * DIA_MS, agora) })
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-4 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-4 * DIA_MS + HORA_MS, agora))
    expect(await banco.db.select().from(execucoes)).toHaveLength(0)

    // 2) Ligar receita DEPOIS das faltas: histórico anterior não dispara.
    await ligarReceitaCuidado({ ligadaEm: deslocar(-2 * DIA_MS, agora), modo: 'automatico' })
    await despacharEExecutar(deslocar(-2 * DIA_MS + HORA_MS, agora))
    expect(await banco.db.select().from(execucoes)).toHaveLength(0)

    // 3) Bloco pessoas desligado: novo evento não gera execução.
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-1 * DIA_MS, agora) })
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'presenca'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    await despacharEExecutar(agora)
    expect(await banco.db.select().from(execucoes)).toHaveLength(0)

    // 4) Bloco presenca desligado depois do despacho: execução é ignorada com BLOCO_DESLIGADO.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    await comoSistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, agora))
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const [execAgendada] = await banco.db.select().from(execucoes)
    await comoSistema((tx) =>
      executarReceitaNoBanco(tx, DEMO_IDS.espacoA, execAgendada!.id, RECEITAS_PRODUCAO, agora),
    )
    const [execApos] = await banco.db.select().from(execucoes).where(eq(execucoes.id, execAgendada!.id))
    expect(execApos).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'BLOCO_DESLIGADO' } })
  })

  it('três faltas com aprovação pendente não criam segundo pedido; dois eventos juntos acionam trava e resultam em uma só mensagem', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-10 * DIA_MS, agora), modo: 'aprovacao' })
    const { pessoaId } = await criarPessoaTeste({
      nome: 'Helena Silva',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -5) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -2) })

    await marcarPresencaEEvento({ compromissoId: a1, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-5 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-5 * DIA_MS + HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-6 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-5 * HORA_MS, agora))

    // 3ª falta enquanto a 2ª ainda está em "Aprovar": não cria outro pedido!
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })

    let chamouAdvisoryLock = false
    await comoSistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, agora))
    const agendadas = await banco.db
      .select()
      .from(execucoes)
      .where(and(eq(execucoes.espacoId, DEMO_IDS.espacoA), eq(execucoes.situacao, 'agendada')))
    expect(agendadas).toHaveLength(1)

    await comoSistema(async (tx) => {
      const originalExecute = tx.execute.bind(tx)
      const spyTx = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === 'execute') {
            return (query: Parameters<typeof originalExecute>[0]) => {
              const texto = JSON.stringify(query)
              if (texto.includes('pg_advisory_xact_lock')) chamouAdvisoryLock = true
              return originalExecute(query)
            }
          }
          return Reflect.get(target, prop, receiver)
        },
      })
      await executarReceitaNoBanco(spyTx, DEMO_IDS.espacoA, agendadas[0]!.id, RECEITAS_PRODUCAO, agora)
    })
    expect(chamouAdvisoryLock).toBe(true)

    const [exec3] = await banco.db.select().from(execucoes).where(eq(execucoes.id, agendadas[0]!.id))
    expect(exec3).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'APROVACAO_PENDENTE' } })

    const aprovacoes = await comoDonoLeitura((tx) =>
      listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO),
    )
    expect(aprovacoes.grupos[0]?.execucoes).toHaveLength(1)

    // Dois eventos processados no mesmo lote em modo automático -> apenas 1 mensagem criada!
    await banco.db.execute(sql`truncate public.execucoes`)
    await ligarReceitaCuidado({ ligadaEm: deslocar(-3 * HORA_MS, agora), modo: 'automatico' })
    const a4 = await criarAula({ dia: HOJE_SP, horaInicio: '08:00' })
    const a5 = await criarAula({ dia: HOJE_SP, horaInicio: '10:00' })
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })
    await marcarPresencaEEvento({ compromissoId: a5, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-1 * HORA_MS, agora) })
    await despacharEExecutar(agora)

    const msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(1)
  })

  it('chamada corrigida para presença antes e depois da aprovação impede a mensagem', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-10 * DIA_MS, agora), modo: 'aprovacao' })
    const { pessoaId } = await criarPessoaTeste({
      nome: 'Gustavo Corrigido',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -6) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-6 * DIA_MS, agora) })
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-4 * DIA_MS, agora) })

    // 1) Corrigida ANTES de rodar a execução -> ignorada.
    await comoSistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, deslocar(-4 * DIA_MS + HORA_MS, agora)))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'presente', ocorridoEm: deslocar(-4 * DIA_MS + 2 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-4 * DIA_MS + 3 * HORA_MS, agora))
    expect((await comoDonoLeitura((tx) => listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO))).grupos).toEqual([])

    // 2) Volta a ter 2 faltas -> vai para "Aprovar" -> dono aprova -> chamada é corrigida DEPOIS da aprovação -> tarefa ignora!
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -2) })
    const a4 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-2 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-2 * DIA_MS + HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-3 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-2 * HORA_MS, agora))

    const aprovacoes = await comoDonoLeitura((tx) => listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO))
    const item = aprovacoes.grupos[0]!.execucoes[0]!
    await decidirAprovacoes(
      (fn) => comoDono(fn),
      { decisao: 'aprovar', itens: [{ id: item.id, revisao: item.revisao! }] },
      CENARIO_DEMO.donoA,
    )

    // Corrigida DEPOIS da aprovação e antes da tarefa rodar.
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId, situacao: 'presente', ocorridoEm: deslocar(-30 * 60 * 1000, agora) })
    await comoSistema((tx) =>
      executarReceitaNoBanco(tx, DEMO_IDS.espacoA, item.id, RECEITAS_PRODUCAO, agora),
    )

    const [execFinal] = await banco.db.select().from(execucoes).where(eq(execucoes.id, item.id))
    expect(execFinal).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } })
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.modeloChave, 'cuidado'))).toHaveLength(0)
  })

  it('aluno adulto usa "você" no texto e resposta em Pendentes mostra apenas o nome dele; sem contato principal e sem telefone são ignorados', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-15 * DIA_MS, agora), modo: 'automatico' })

    // 1) Aluno adulto (próprio contato, maior de 18 anos).
    const { pessoaId: adultoId } = await criarPessoaTeste({
      nome: 'João Pedro Almeida',
      telefone: '+5521988882222',
      dataNascimento: dataNascimentoComAnos(HOJE_SP, 25),
    })

    // 2) Criança com responsável mas contatoPrincipal: false -> SEM_CONTATO_PRINCIPAL.
    const { pessoaId: semPrincipalId } = await criarPessoaTeste({
      nome: 'Caio Sem Principal',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: false },
    })

    // 3) Criança com contato principal sem telefone -> SEM_TELEFONE.
    const respSemTelId = await criarResponsavelTeste('Marcos Sem Telefone', null)
    const { pessoaId: semTelId } = await criarPessoaTeste({
      nome: 'Lia Sem Telefone',
      responsavel: { id: respSemTelId, contatoPrincipal: true },
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -6) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    for (const id of [adultoId, semPrincipalId, semTelId]) {
      await marcarPresencaEEvento({ compromissoId: a1, pessoaId: id, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 14) })
      await marcarPresencaEEvento({ compromissoId: a2, pessoaId: id, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -4), 14) })
    }
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -4), 15))

    const msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(1)
    expect(msgs[0]).toMatchObject({
      pessoaId: adultoId,
      textoFinal: 'Oi, João! Senti falta de você nas últimas aulas. Está tudo bem?',
    })
    expect(msgs[0]!.textoFinal).not.toContain('Senti falta de João')

    const motivos = (await banco.db.select({ r: execucoes.resultado }).from(execucoes)).map((x) => x.r.motivo)
    expect(motivos).toContain('SEM_CONTATO_PRINCIPAL')
    expect(motivos).toContain('SEM_TELEFONE')

    // Resposta do adulto em Pendentes aparece como "Resposta ao cuidado: João" (sem "(João)").
    const enviadaEm = horarioDiurnoDia(somarDiasIso(HOJE_SP, -3), 14)
    const envioAdulto = await marcarMensagemEnviada(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      msgs[0]!.id,
      {},
      { agora: () => enviadaEm },
    )
    expect(envioAdulto.ok).toBe(true)

    const respostaEm = new Date(enviadaEm.getTime() + HORA_MS)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521988882222',
        enviadaEm: respostaEm,
        recebidaEm: respostaEm,
      }),
    )
    const lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: respostaEm, pagina: 0, limite: 20 }),
    )
    expect(lista.itens.find((i) => i.linkConversa?.includes('988882222'))).toMatchObject({
      titulo: 'Resposta ao cuidado: João',
      tipo: 'Resposta ao cuidado',
    })
  })

  it('menor sem responsável ou sem data de nascimento termina com SEM_CONTATO_PRINCIPAL; dia dos 18 anos usa a própria pessoa e prévia bate entre app_usuario e app_sistema', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-15 * DIA_MS, agora), modo: 'aprovacao' })

    const nascimento18Hoje = dataNascimentoComAnos(HOJE_SP, 18)
    const nascimentoVespera18 = somarDiasIso(nascimento18Hoje, 1)

    const { pessoaId: crianca8Id } = await criarPessoaTeste({
      nome: 'Bia Oito Anos',
      telefone: '+5521988880101',
      dataNascimento: dataNascimentoComAnos(HOJE_SP, 8),
    })
    const { pessoaId: vespera18Id } = await criarPessoaTeste({
      nome: 'Caio Véspera',
      telefone: '+5521988880102',
      dataNascimento: nascimentoVespera18,
    })
    const { pessoaId: semNascimentoId } = await criarPessoaTeste({
      nome: 'Davi Sem Data',
      telefone: '+5521988880103',
      dataNascimento: null,
    })
    const { pessoaId: dezoitoHojeId } = await criarPessoaTeste({
      nome: 'Ester Dezoito Anos',
      telefone: '+5521988880104',
      dataNascimento: nascimento18Hoje,
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    for (const id of [crianca8Id, vespera18Id, semNascimentoId, dezoitoHojeId]) {
      await marcarPresencaEEvento({ compromissoId: a1, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-4 * DIA_MS, agora) })
    }
    await despacharEExecutar(deslocar(-4 * DIA_MS + HORA_MS, agora))

    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    for (const id of [crianca8Id, vespera18Id, semNascimentoId, dezoitoHojeId]) {
      await marcarPresencaEEvento({ compromissoId: a2, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })
    }
    await despacharEExecutar(agora)

    // Confere no banco o motivo de cada execução ligada ao segundo evento.
    const execs = await banco.db
      .select({
        id: execucoes.id,
        situacao: execucoes.situacao,
        resultado: execucoes.resultado,
        pessoaId: eventos.pessoaId,
        gatilhoId: execucoes.gatilhoId,
      })
      .from(execucoes)
      .innerJoin(eventos, eq(eventos.id, execucoes.gatilhoId))
      .where(and(eq(execucoes.espacoId, DEMO_IDS.espacoA), sql`${eventos.dados} ->> 'compromissoId' = ${a2}`))

    const porPessoa = new Map(execs.map((e) => [e.pessoaId, e]))
    expect(porPessoa.get(crianca8Id)).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'SEM_CONTATO_PRINCIPAL' } })
    expect(porPessoa.get(vespera18Id)).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'SEM_CONTATO_PRINCIPAL' } })
    expect(porPessoa.get(semNascimentoId)).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'SEM_CONTATO_PRINCIPAL' } })
    expect(porPessoa.get(dezoitoHojeId)).toMatchObject({ situacao: 'aguardando_aprovacao' })

    // Prévia sob app_usuario (listarAprovacoesNoBanco) e app_sistema batem para quem fez 18 anos hoje.
    const aprovacoes = await comoDonoLeitura((tx) =>
      listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO),
    )
    expect(aprovacoes.grupos).toHaveLength(1)
    expect(aprovacoes.grupos[0]!.execucoes).toHaveLength(1)
    const item = aprovacoes.grupos[0]!.execucoes[0]!
    expect(item.previa).toEqual({
      destinatario: 'Ester Dezoito Anos',
      texto: 'Oi, Ester! Senti falta de você nas últimas aulas. Está tudo bem?',
    })

    const execDezoito = porPessoa.get(dezoitoHojeId)!
    const [eventoDezoito] = await banco.db.select().from(eventos).where(eq(eventos.id, execDezoito.gatilhoId))
    const previaSistema = await comoSistema((tx) =>
      receitaCuidado.previa!({
        tx,
        espacoId: DEMO_IDS.espacoA,
        fuso: 'America/Sao_Paulo',
        agora,
        parametros: { faltasSeguidas: 2 },
        execucaoId: execDezoito.id,
        gatilhoId: execDezoito.gatilhoId,
        evento: {
          id: eventoDezoito!.id,
          espacoId: eventoDezoito!.espacoId,
          tipo: eventoDezoito!.tipo,
          atorId: eventoDezoito!.atorId,
          pessoaId: eventoDezoito!.pessoaId,
          alvoTipo: eventoDezoito!.alvoTipo,
          alvoId: eventoDezoito!.alvoId,
          dados: eventoDezoito!.dados,
          ocorridoEm: String(eventoDezoito!.ocorridoEm),
        },
        sistema: true,
      }),
    )
    expect(previaSistema.destinatario).toBe(item.previa!.destinatario)
    expect(previaSistema.texto).toBe(item.previa!.texto)
    expect(previaSistema.destinatarioId).toBe(dezoitoHojeId)

    // Para menor sem responsável, prévia sob app_usuario e app_sistema rejeitam com o mesmo código SEM_CONTATO_PRINCIPAL.
    const execCrianca8 = porPessoa.get(crianca8Id)!
    const [evCrianca8] = await banco.db.select().from(eventos).where(eq(eventos.id, execCrianca8.gatilhoId))
    const baseCtxCrianca = {
      espacoId: DEMO_IDS.espacoA,
      fuso: 'America/Sao_Paulo',
      agora,
      parametros: { faltasSeguidas: 2 },
      execucaoId: execCrianca8.id,
      gatilhoId: execCrianca8.gatilhoId,
      evento: {
        id: evCrianca8!.id,
        espacoId: evCrianca8!.espacoId,
        tipo: evCrianca8!.tipo,
        atorId: evCrianca8!.atorId,
        pessoaId: evCrianca8!.pessoaId,
        alvoTipo: evCrianca8!.alvoTipo,
        alvoId: evCrianca8!.alvoId,
        dados: evCrianca8!.dados,
        ocorridoEm: String(evCrianca8!.ocorridoEm),
      },
    }
    await expect(
      comoDonoLeitura((tx) => receitaCuidado.previa!({ ...baseCtxCrianca, tx })),
    ).rejects.toMatchObject({ code: 'SEM_CONTATO_PRINCIPAL' })
    await expect(
      comoSistema((tx) => receitaCuidado.previa!({ ...baseCtxCrianca, tx, sistema: true })),
    ).rejects.toMatchObject({ code: 'SEM_CONTATO_PRINCIPAL' })
  })

  it('mensagem preparada esquecida há mais de 14 dias é descartada ao preparar a nova, sem mexer na mensagem de irmão', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-30 * DIA_MS, agora), modo: 'automatico' })

    const maeId = await criarResponsavelTeste('Helena Fila', '+5521988880201')
    const { pessoaId: criancaAId } = await criarPessoaTeste({
      nome: 'Arthur Fila',
      responsavel: { id: maeId, contatoPrincipal: true },
    })
    const { pessoaId: irmaoBId } = await criarPessoaTeste({
      nome: 'Breno Fila',
      responsavel: { id: maeId, contatoPrincipal: true },
    })

    // Arthur tem mensagem preparada há 16 dias (esquecida); Breno tem mensagem preparada há 5 dias.
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -18) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -16) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: criancaAId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -18), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -18), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: criancaAId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -16), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -16), 15))

    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: irmaoBId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: irmaoBId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 15))

    const msgsAntes = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgsAntes).toHaveLength(2)
    const msgArthurAntiga = msgsAntes.find((m) => m.textoFinal.includes('Arthur'))!
    const msgBreno = msgsAntes.find((m) => m.textoFinal.includes('Breno'))!
    expect(msgArthurAntiga.situacao).toBe('preparada')
    expect(msgBreno.situacao).toBe('preparada')

    // Nova falta de Arthur hoje (> 14 dias depois da antiga) prepara a nova e descarta a antiga na mesma transação.
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId: criancaAId, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })
    await despacharEExecutar(agora)

    const msgsArthur = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado'), sql`${mensagens.textoFinal} like '%Arthur%'`))
    expect(msgsArthur).toHaveLength(2)
    expect(msgsArthur.filter((m) => m.situacao === 'preparada')).toHaveLength(1)
    expect(msgsArthur.find((m) => m.id === msgArthurAntiga.id)?.situacao).toBe('descartada')

    // Mensagem preparada do irmão Breno permanece intacta como 'preparada'.
    const [msgBrenoApos] = await banco.db.select().from(mensagens).where(eq(mensagens.id, msgBreno.id))
    expect(msgBrenoApos?.situacao).toBe('preparada')
  })

  it('mensagem preparada e depois descartada bloqueia por 14 dias; preparada há 20 dias e enviada há 3 dias bloqueia', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-30 * DIA_MS, agora), modo: 'automatico' })

    const maeId = await criarResponsavelTeste('Helena Bloqueio', '+5521988880202')
    const { pessoaId: descarteMsgId } = await criarPessoaTeste({
      nome: 'Cadu Descarte',
      responsavel: { id: maeId, contatoPrincipal: true },
    })
    const { pessoaId: envioRecenteId } = await criarPessoaTeste({
      nome: 'Diogo Enviada',
      responsavel: { id: maeId, contatoPrincipal: true },
    })

    // 1) Diogo: mensagem preparada há 20 dias e enviada há 3 dias -> bloqueia por 14 dias (conta de enviada_em).
    const aAnt1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -22) })
    const aAnt2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -20) })
    await marcarPresencaEEvento({ compromissoId: aAnt1, pessoaId: envioRecenteId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -22), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -22), 15))
    await marcarPresencaEEvento({ compromissoId: aAnt2, pessoaId: envioRecenteId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -20), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -20), 15))
    const [msgDiogo] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), sql`${mensagens.textoFinal} like '%Diogo%'`))
    expect(msgDiogo?.situacao).toBe('preparada')
    const enviadaHa3Dias = horarioDiurnoDia(somarDiasIso(HOJE_SP, -3), 14)
    const resEnvioDiogo = await marcarMensagemEnviada(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      msgDiogo!.id,
      {},
      { agora: () => enviadaHa3Dias },
    )
    expect(resEnvioDiogo.ok).toBe(true)

    // 2) Cadu: mensagem preparada e depois descartada -> bloqueia por 14 dias com DESCARTADA_RECENTEMENTE.
    const aCadu1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -6) })
    const aCadu2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    await marcarPresencaEEvento({ compromissoId: aCadu1, pessoaId: descarteMsgId, situacao: 'falta', ocorridoEm: deslocar(-6 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-6 * DIA_MS + HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: aCadu2, pessoaId: descarteMsgId, situacao: 'falta', ocorridoEm: deslocar(-4 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-4 * DIA_MS + HORA_MS, agora))
    const [msgCadu] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), sql`${mensagens.textoFinal} like '%Cadu%'`))
    expect(msgCadu?.situacao).toBe('preparada')
    await banco.db.update(mensagens).set({ situacao: 'descartada' }).where(eq(mensagens.id, msgCadu!.id))

    // Nova falta para ambos hoje (Diogo também precisa ter falta nas aulas recentes para manter sequência >= 2).
    const aRecente = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: aCadu2, pessoaId: envioRecenteId, situacao: 'falta', ocorridoEm: deslocar(-3 * DIA_MS, agora) })
    await marcarPresencaEEvento({ compromissoId: aRecente, pessoaId: envioRecenteId, situacao: 'falta', ocorridoEm: deslocar(-20 * 60 * 1000, agora) })
    await marcarPresencaEEvento({ compromissoId: aRecente, pessoaId: descarteMsgId, situacao: 'falta', ocorridoEm: deslocar(-30 * 60 * 1000, agora) })
    await despacharEExecutar(agora)

    const execDescarteMsg = await banco.db
      .select({ situacao: execucoes.situacao, resultado: execucoes.resultado })
      .from(execucoes)
      .innerJoin(eventos, eq(eventos.id, execucoes.gatilhoId))
      .where(and(eq(eventos.pessoaId, descarteMsgId), sql`${eventos.dados} ->> 'compromissoId' = ${aRecente}`))
    expect(execDescarteMsg).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'DESCARTADA_RECENTEMENTE' } }])

    const execDiogo = await banco.db
      .select({ situacao: execucoes.situacao, resultado: execucoes.resultado })
      .from(execucoes)
      .innerJoin(eventos, eq(eventos.id, execucoes.gatilhoId))
      .where(and(eq(eventos.pessoaId, envioRecenteId), sql`${eventos.dados} ->> 'compromissoId' = ${aRecente}`))
    expect(execDiogo).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'INTERVALO_14_DIAS' } }])
  })

  it('pausa já encerrada não conta como falta', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-20 * DIA_MS, agora), modo: 'automatico' })

    const maeId = await criarResponsavelTeste('Helena Pausa', '+5521988880203')
    const { pessoaId: pausaEncerradaId, vinculoId: vinculoPausaEncId } = await criarPessoaTeste({
      nome: 'Fábio Pausa Encerrada',
      responsavel: { id: maeId, contatoPrincipal: true },
    })
    const assPausaId = gerarId()
    await banco.db.insert(assinaturas).values({
      id: assPausaId,
      espacoId: DEMO_IDS.espacoA,
      vinculoId: vinculoPausaEncId,
      ofertaId: DEMO_IDS.ofertaMensalSedeA,
      pagadorId: maeId,
      valorCombinadoCentavos: 15000,
      diaVencimento: 10,
      inicioEm: somarDiasIso(HOJE_SP, -120),
    })
    await banco.db.insert(pausas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      assinaturaId: assPausaId,
      inicio: somarDiasIso(HOJE_SP, -12),
      fim: somarDiasIso(HOJE_SP, -7),
      motivo: 'viagem',
      ativa: true,
    })

    const aulaNaPausa = await criarAula({ dia: somarDiasIso(HOJE_SP, -9) })
    const aulaDepois1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -3) })
    await marcarPresencaEEvento({ compromissoId: aulaNaPausa, pessoaId: pausaEncerradaId, situacao: 'falta', ocorridoEm: deslocar(-9 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-9 * DIA_MS + HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: aulaDepois1, pessoaId: pausaEncerradaId, situacao: 'falta', ocorridoEm: deslocar(-3 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-3 * DIA_MS + HORA_MS, agora))

    const execFabio1 = await banco.db
      .select({ situacao: execucoes.situacao, resultado: execucoes.resultado })
      .from(execucoes)
      .innerJoin(eventos, eq(eventos.id, execucoes.gatilhoId))
      .where(and(eq(eventos.pessoaId, pausaEncerradaId), sql`${eventos.dados} ->> 'compromissoId' = ${aulaDepois1}`))
    expect(execFabio1).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } }])
    expect(
      await banco.db.select().from(mensagens).where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), sql`${mensagens.textoFinal} like '%Fábio%'`)),
    ).toHaveLength(0)

    // 2ª falta depois do fim da pausa -> agora dispara!
    const aulaDepois2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -2) })
    await marcarPresencaEEvento({ compromissoId: aulaDepois2, pessoaId: pausaEncerradaId, situacao: 'falta', ocorridoEm: deslocar(-2 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-2 * DIA_MS + HORA_MS, agora))
    expect(
      await banco.db.select().from(mensagens).where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), sql`${mensagens.textoFinal} like '%Fábio%'`)),
    ).toHaveLength(1)
  })

  it('pessoa que saiu do tipo cuidado não recebe (PESSOA_SAIU); quem saiu só de avisos continua recebendo', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-10 * DIA_MS, agora), modo: 'automatico' })

    const respSaiuCuidado = await criarResponsavelTeste('Bianca Saiu', '+5521988883333')
    const respSaiuAvisos = await criarResponsavelTeste('Clara Avisos', '+5521988884444')
    await comoDono((tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, CENARIO_DEMO.donoA, {
        pessoaId: respSaiuCuidado,
        tipo: 'cuidado',
        recebe: false,
        canal: 'dono',
      }),
    )
    await comoDono((tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, CENARIO_DEMO.donoA, {
        pessoaId: respSaiuAvisos,
        tipo: 'avisos',
        recebe: false,
        canal: 'dono',
      }),
    )

    const { pessoaId: c1 } = await criarPessoaTeste({ nome: 'Duda Saiu', responsavel: { id: respSaiuCuidado, contatoPrincipal: true } })
    const { pessoaId: c2 } = await criarPessoaTeste({ nome: 'Enzo Recebe', responsavel: { id: respSaiuAvisos, contatoPrincipal: true } })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -5) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -3) })
    for (const id of [c1, c2]) {
      await marcarPresencaEEvento({ compromissoId: a1, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-5 * DIA_MS, agora) })
      await marcarPresencaEEvento({ compromissoId: a2, pessoaId: id, situacao: 'falta', ocorridoEm: deslocar(-3 * DIA_MS, agora) })
    }
    await despacharEExecutar(agora)

    const msgs = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgs).toHaveLength(1)
    expect(msgs[0]?.pessoaId).toBe(respSaiuAvisos)

    const motivos = (await banco.db.select({ r: execucoes.resultado }).from(execucoes)).map((x) => x.r.motivo)
    expect(motivos).toContain('PESSOA_SAIU')
  })

  it('descarte pelo dono bloqueia por 14 dias; vencimento sem aprovação NÃO bloqueia; parâmetro faltasSeguidas=3 é respeitado', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-20 * DIA_MS, agora), faltasSeguidas: 3, modo: 'aprovacao' })
    const { pessoaId } = await criarPessoaTeste({
      nome: 'Igor Parametro',
      responsavel: { id: DEMO_IDS.carlaA, contatoPrincipal: true },
    })

    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -8) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -6) })

    // Com faltasSeguidas = 3, 2 faltas seguidas são ignoradas com FALTAS_INSUFICIENTES (horário recente para não mascarar com janela de 48h).
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-8 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-7 * HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-6 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-5 * HORA_MS, agora))

    const execsApos2Faltas = await banco.db
      .select({ situacao: execucoes.situacao, resultado: execucoes.resultado })
      .from(execucoes)
      .where(eq(execucoes.espacoId, DEMO_IDS.espacoA))
    expect(execsApos2Faltas).toHaveLength(2)
    expect(execsApos2Faltas).toEqual([
      { situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } },
      { situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } },
    ])
    expect((await comoDonoLeitura((tx) => listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO))).grupos).toEqual([])

    // 3ª falta -> vai para "Aprovar" (aguardando_desde recente).
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-4 * HORA_MS, agora) })
    await despacharEExecutar(deslocar(-3 * HORA_MS, agora))
    const aprov1 = (await comoDonoLeitura((tx) => listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO))).grupos[0]!.execucoes[0]!

    // 1) Simula vencimento sem aprovação: nova falta NÃO fica bloqueada!
    await banco.db
      .update(execucoes)
      .set({ situacao: 'cancelada', resultado: { motivo: 'SEM_APROVACAO' }, concluidaEm: deslocar(-2 * HORA_MS, agora) })
      .where(eq(execucoes.id, aprov1.id))

    const a4 = await criarAula({ dia: somarDiasIso(HOJE_SP, -2) })
    await marcarPresencaEEvento({ compromissoId: a4, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-90 * 60 * 1000, agora) })
    await despacharEExecutar(deslocar(-60 * 60 * 1000, agora))

    const aprov2 = (await comoDonoLeitura((tx) => listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO))).grupos[0]!.execucoes[0]!
    expect(aprov2.id).not.toBe(aprov1.id)

    // 2) Dono descarta -> bloqueia nos próximos 14 dias com DESCARTADA_RECENTEMENTE!
    const resDescarte = await decidirAprovacoes(
      (fn) => comoDono(fn),
      { decisao: 'descartar', itens: [{ id: aprov2.id }] },
      CENARIO_DEMO.donoA,
    )
    expect(resDescarte.aceitas).toBe(1)

    const a5 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a5, pessoaId, situacao: 'falta', ocorridoEm: deslocar(-20 * 60 * 1000, agora) })
    await despacharEExecutar(agora)

    const bloqueioDescarte = await banco.db
      .select()
      .from(execucoes)
      .where(and(eq(execucoes.espacoId, DEMO_IDS.espacoA), sql`${execucoes.resultado} ->> 'motivo' = 'DESCARTADA_RECENTEMENTE'`))
    expect(bloqueioDescarte).toHaveLength(1)
  })

  it('LGPD: prévia, exportação sem telefone da mãe e exclusão apagam mensagens preparadas e enviadas da criança sem afetar irmão nem duplicar adulto', async () => {
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-30 * DIA_MS, agora), modo: 'automatico' })

    const maeId = await criarResponsavelTeste('Patrícia Titular', '+5521988885555')
    const { pessoaId: criancaId } = await criarPessoaTeste({
      nome: 'Alice Titular',
      responsavel: { id: maeId, contatoPrincipal: true },
    })
    const { pessoaId: irmaoId } = await criarPessoaTeste({
      nome: 'Bruno Titular',
      responsavel: { id: maeId, contatoPrincipal: true },
    })
    const { pessoaId: adultoId } = await criarPessoaTeste({
      nome: 'Carlos Adulto Titular',
      telefone: '+5521988885556',
      dataNascimento: dataNascimentoComAnos(HOJE_SP, 26),
    })

    // 1) Alice, Bruno e Adulto recebem a primeira mensagem de cuidado sobre as aulas a1 e a2.
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -19) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -17) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: criancaId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -19), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -19), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: criancaId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -17), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -17), 15))

    const [msgAliceEnviada] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.pessoaId, maeId)))
    const enviadaEm = horarioDiurnoDia(somarDiasIso(HOJE_SP, -16), 14)
    const resEnvio = await marcarMensagemEnviada(
      (_ctx, fn) => comoDono(fn),
      CENARIO_DEMO.donoA,
      msgAliceEnviada!.id,
      {},
      { agora: () => enviadaEm },
    )
    expect(resEnvio.ok).toBe(true)

    // 2) Irmão Bruno também recebe uma mensagem de cuidado enviada à mesma mãe.
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: irmaoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -10), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -10), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: irmaoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -9), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -9), 15))
    const [msgBruno] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), sql`${mensagens.textoFinal} like '%Bruno%'`))
    expect(msgBruno).toBeDefined()

    // 3) Aluno adulto recebe 1 mensagem de cuidado (não pode contar nem exportar em dobro).
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: adultoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -6), 15))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: adultoId, situacao: 'falta', ocorridoEm: horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 14) })
    await despacharEExecutar(horarioDiurnoDia(somarDiasIso(HOJE_SP, -5), 15))

    // 4) 2ª mensagem de cuidado de Alice, preparada hoje (fica em 'preparada' enquanto a 1ª já está 'enviada').
    const a3 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a3, pessoaId: criancaId, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })
    await despacharEExecutar(agora)

    // Resposta da mãe dentro das 72h após o envio de Alice.
    const respostaEm = new Date(enviadaEm.getTime() + HORA_MS)
    await comoSistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521988885555',
        enviadaEm: respostaEm,
        recebidaEm: respostaEm,
      }),
    )

    // Antes de apagar: pendente mostra "Resposta ao cuidado: Patrícia (Alice)".
    let lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: respostaEm, pagina: 0, limite: 20 }),
    )
    expect(lista.itens.find((i) => i.linkConversa?.includes('988885555'))?.titulo).toBe('Resposta ao cuidado: Patrícia (Alice)')

    // Prévia do titular: Alice conta 2 mensagens (1 enviada + 1 preparada); adulto conta 1 (sem duplicar).
    const previaCrianca = await comoDonoLeitura((tx) => previaTitular(tx, CENARIO_DEMO.donoA, criancaId))
    expect(previaCrianca.contagens.mensagens).toBe(2)

    const previaAdulto = await comoDonoLeitura((tx) => previaTitular(tx, CENARIO_DEMO.donoA, adultoId))
    expect(previaAdulto.contagens.mensagens).toBe(1)

    // Exportação da criança inclui as 2 mensagens de cuidado SEM o telefone da mãe.
    const expCrianca = await comoDono((tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, criancaId, ESPACO_A_INFO.blocosLigados),
    )
    expect((expCrianca.blocos.nucleo?.eventos ?? []).length).toBeGreaterThanOrEqual(2)
    const msgsExpCrianca = expCrianca.blocos.comunicacao?.mensagens ?? []
    expect(msgsExpCrianca).toHaveLength(2)
    expect(msgsExpCrianca.some((m) => m.situacao === 'enviada')).toBe(true)
    expect(msgsExpCrianca.some((m) => m.situacao === 'preparada')).toBe(true)
    expect(JSON.stringify(msgsExpCrianca)).not.toContain('988885555')
    for (const m of msgsExpCrianca) {
      expect('telefone' in m).toBe(false)
    }

    // Exportação do adulto tem exatamente 1 mensagem (sem duplicar).
    const expAdulto = await comoDono((tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, adultoId, ESPACO_A_INFO.blocosLigados),
    )
    expect(expAdulto.blocos.comunicacao?.mensagens ?? []).toHaveLength(1)

    // Exportação da mãe inclui mensagens e contato pendente.
    const expMae = await comoDono((tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, maeId, ESPACO_A_INFO.blocosLigados),
    )
    expect((expMae.blocos.comunicacao?.mensagens ?? []).some((m) => (m as { id: string }).id === msgAliceEnviada!.id)).toBe(true)
    expect((expMae.blocos.atendimento?.contatos_recebidos ?? []).length).toBeGreaterThanOrEqual(1)

    // Apagar a criança: apaga as mensagens preparada e enviada de Alice, remove o nome dela do pendente e preserva a do irmão Bruno!
    await comoDono((tx) => apagarTitular(tx, CENARIO_DEMO.donoA, criancaId, 'Alice Titular'))

    const todasMensagens = await banco.db
      .select({ id: mensagens.id, textoFinal: mensagens.textoFinal })
      .from(mensagens)
      .where(eq(mensagens.espacoId, DEMO_IDS.espacoA))
    expect(todasMensagens.some((m) => m.textoFinal.includes('Alice'))).toBe(false)
    expect(todasMensagens.some((m) => m.id === msgBruno!.id)).toBe(true)

    lista = await comoDonoLeitura((tx) =>
      listarPendentesAgregados({ tx, contexto: CENARIO_DEMO.donoA, espaco: ESPACO_A_INFO, agora: respostaEm, pagina: 0, limite: 20 }),
    )
    const itemMae = lista.itens.find((i) => i.linkConversa?.includes('988885555'))
    expect(itemMae?.titulo).toBe('Patrícia Titular')
    expect(JSON.stringify(lista.itens)).not.toContain('Alice')

    // Apagar o irmão Bruno e depois a mãe: limpa todas as mensagens e contatos recebidos restantes.
    await comoDono((tx) => apagarTitular(tx, CENARIO_DEMO.donoA, irmaoId, 'Bruno Titular'))
    await comoDono((tx) => apagarTitular(tx, CENARIO_DEMO.donoA, maeId, 'Patrícia Titular'))
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.pessoaId, maeId))).toHaveLength(0)
    expect(await banco.db.select().from(contatosRecebidos).where(eq(contatosRecebidos.pessoaId, maeId))).toHaveLength(0)
  })

  it('equipe recebe 403 nas rotas de receitas, aprovações, registro e pendentes; nomes longos funcionam e prévia bate entre app_usuario e app_sistema', async () => {
    function appCom(contexto: ContextoSessao) {
      const hono = new Hono<{ Variables: { contexto: ContextoSessao; espacoAtivo: typeof ESPACO_A_INFO } }>()
      hono.use('*', async (c, next) => {
        c.set('contexto', contexto)
        c.set('espacoAtivo', ESPACO_A_INFO)
        await next()
      })
      const exec = <T,>(_env: unknown, ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
      const execLeitura = <T,>(_env: unknown, ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        comTransacaoLeituraNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
      hono.route('/automacoes', criarRotasReceitas({ executarTransacao: exec }))
      hono.route('/automacoes', criarRotasAprovacoes({ executarTransacao: exec, executarTransacaoLeitura: execLeitura }))
      hono.route('/automacoes', criarRotasRegistroAutomacoes({ executarTransacao: execLeitura }))
      hono.route('/pendentes', criarRotasPendentes({ executarTransacao: exec, executarTransacaoLeitura: execLeitura }))
      return hono
    }

    const appEquipe = appCom(CENARIO_DEMO.equipeA)
    expect((await appEquipe.request('/automacoes/receitas')).status).toBe(403)
    expect((await appEquipe.request('/automacoes/aprovacoes')).status).toBe(403)
    expect((await appEquipe.request('/automacoes/registro')).status).toBe(403)
    expect((await appEquipe.request('/pendentes')).status).toBe(403)

    // Pior caso de nomes longos brasileiros na prévia e consistência entre app_usuario e app_sistema.
    const agora = new Date()
    await ligarReceitaCuidado({ ligadaEm: deslocar(-10 * DIA_MS, agora), modo: 'aprovacao' })
    const respLongaId = await criarResponsavelTeste(
      'Maria Aparecida dos Santos Albuquerque de Oliveira Conceição',
      '+5521988886666',
    )
    const { pessoaId: criancaLongaId } = await criarPessoaTeste({
      nome: 'Maximiliano Frederico Constâncio Vasconcelos Cavalcanti',
      responsavel: { id: respLongaId, contatoPrincipal: true },
    })
    const a1 = await criarAula({ dia: somarDiasIso(HOJE_SP, -4) })
    const a2 = await criarAula({ dia: somarDiasIso(HOJE_SP, -1) })
    await marcarPresencaEEvento({ compromissoId: a1, pessoaId: criancaLongaId, situacao: 'falta', ocorridoEm: deslocar(-4 * DIA_MS, agora) })
    await despacharEExecutar(deslocar(-4 * DIA_MS + HORA_MS, agora))
    await marcarPresencaEEvento({ compromissoId: a2, pessoaId: criancaLongaId, situacao: 'falta', ocorridoEm: deslocar(-2 * HORA_MS, agora) })
    await despacharEExecutar(agora)

    const aprovacoes = await comoDonoLeitura((tx) =>
      listarAprovacoesNoBanco(tx, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO),
    )
    expect(aprovacoes.grupos[0]?.execucoes[0]?.previa).toEqual({
      destinatario: 'Maria Aparecida dos Santos Albuquerque de Oliveira Conceição',
      texto: 'Oi, Maria! Senti falta de Maximiliano nas últimas aulas. Está tudo bem?',
    })

    // Confirma que a prévia sob app_sistema dá o mesmo resultado que sob app_usuario.
    const execId = aprovacoes.grupos[0]!.execucoes[0]!.id
    const [execRow] = await banco.db.select().from(execucoes).where(eq(execucoes.id, execId))
    const [eventoRow] = await banco.db.select().from(eventos).where(eq(eventos.id, execRow!.gatilhoId))
    const previaSistema = await comoSistema((tx) =>
      receitaCuidado.previa!({
        tx,
        espacoId: DEMO_IDS.espacoA,
        fuso: 'America/Sao_Paulo',
        agora,
        parametros: { faltasSeguidas: 2 },
        execucaoId: execId,
        gatilhoId: execRow!.gatilhoId,
        evento: {
          id: eventoRow!.id,
          espacoId: eventoRow!.espacoId,
          tipo: eventoRow!.tipo,
          atorId: eventoRow!.atorId,
          pessoaId: eventoRow!.pessoaId,
          alvoTipo: eventoRow!.alvoTipo,
          alvoId: eventoRow!.alvoId,
          dados: eventoRow!.dados,
          ocorridoEm: String(eventoRow!.ocorridoEm),
        },
        sistema: true,
      }),
    )
    expect(previaSistema.destinatario).toBe(aprovacoes.grupos[0]!.execucoes[0]!.previa!.destinatario)
    expect(previaSistema.texto).toBe(aprovacoes.grupos[0]!.execucoes[0]!.previa!.texto)
  })
})
