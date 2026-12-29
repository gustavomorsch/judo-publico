import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { INDICADORES_EXEMPLO } from '../../../tests/fixtures/bloco-exemplo/indicadores.ts'
import {
  INDICADORES_PRODUCAO,
  montarCatalogoIndicadores,
  type Indicador,
} from '../../indicadores/index.ts'
import type { RespostaIndicadoresDto } from '../../lib/indicadores.ts'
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
import { compromissos } from '../agenda/index.ts'
import {
  acordos,
  assinaturas,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  desfazerRecebimento,
  ofertas,
  pausas,
  recebimentos,
  registrarAcordo,
  registrarRecebimento,
} from '../dinheiro/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import {
  listarFrequenciaGrupos,
  percentualComChamada,
  presencas,
  presencasLigacoes,
} from '../presenca/index.ts'
import { calcularIndicadores } from './index.ts'

const AGORA_FIXO = new Date('2026-12-15T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorEscrita(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: {
    agoraFixo?: Date
    indicadores?: readonly Indicador[]
  } = {},
) {
  const agoraFixo = opcoes.agoraFixo ?? AGORA_FIXO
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
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    indicadores: opcoes.indicadores,
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_ges1' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })
    if (espacoId) {
      const escolher = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(escolher.status).toBe(200)
      const setEspaco = escolher.headers.get('set-cookie')
      if (setEspaco) cookie = `${cookie}; ${setEspaco.split(';')[0]}`
    }
    return cookie
  }

  return { app, env, autenticar }
}

async function limparFinanceiroEspacoA(banco: BancoTeste) {
  await banco.db.transaction(async (tx) => {
    await tx.delete(acordos).where(eq(acordos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    await tx.delete(pausas).where(eq(pausas.espacoId, DEMO_IDS.espacoA))
    await tx.delete(assinaturas).where(eq(assinaturas.espacoId, DEMO_IDS.espacoA))
  })
}

async function limparPresencaEspacoA(banco: BancoTeste) {
  await banco.db.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(presencas).where(eq(presencas.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA))
}

describe('GES.1: catálogo de indicadores e bloco gestão', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    await banco?.fechar()
    banco = undefined
  })

  it('CA1: GET /api/indicadores do mês como dono devolve os 11 indicadores com nome pelo dicionário, valor, unidade e sentidoBom', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_FIXO })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const resposta = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('cache-control')).toBe('no-store')

    const corpo = (await resposta.json()) as RespostaIndicadoresDto
    expect(corpo.periodo).toBe('2026-12')
    expect(corpo.inicio).toBe('2026-12-01')
    expect(corpo.fim).toBe('2026-12-31')
    expect(corpo.dataReferencia).toBe('2026-12-15')
    expect(corpo.fuso).toBe('America/Sao_Paulo')
    expect(corpo.indicadores).toHaveLength(12)

    expect(
      corpo.indicadores.map((item) => ({
        id: item.id,
        nome: item.nome,
        unidade: item.unidade,
        sentidoBom: item.sentidoBom,
      })),
    ).toEqual([
      {
        id: 'gestao.clientes_ativos_em_dia',
        nome: 'Alunos ativos com pagamento em dia',
        unidade: 'numero',
        sentidoBom: 'subir',
      },
      {
        id: 'pessoas.clientes_ativos',
        nome: 'Alunos ativos',
        unidade: 'numero',
        sentidoBom: 'subir',
      },
      {
        id: 'pessoas.entradas',
        nome: 'Entradas de alunos',
        unidade: 'numero',
        sentidoBom: 'subir',
      },
      {
        id: 'pessoas.saidas',
        nome: 'Saídas de alunos',
        unidade: 'numero',
        sentidoBom: 'descer',
      },
      {
        id: 'presenca.compromissos_com_presenca',
        nome: 'Aulas com chamada',
        unidade: 'percentual',
        sentidoBom: 'subir',
      },
      {
        id: 'presenca.frequencia_media',
        nome: 'Frequência média',
        unidade: 'percentual',
        sentidoBom: 'subir',
      },
      {
        id: 'dinheiro.recebido',
        nome: 'Recebido',
        unidade: 'centavos',
        sentidoBom: 'subir',
      },
      {
        id: 'dinheiro.em_atraso',
        nome: 'Em atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
      },
      {
        id: 'dinheiro.pagos_ate_vencimento',
        nome: 'Pagos até o vencimento',
        unidade: 'percentual',
        sentidoBom: 'subir',
      },
      {
        id: 'retencao.em_risco',
        nome: 'Alunos em risco',
        unidade: 'numero',
        sentidoBom: 'descer',
      },
      {
        id: 'niveis.sugestoes_aceitas',
        nome: 'Sugestões aceitas para exame de faixa',
        unidade: 'percentual',
        sentidoBom: 'subir',
      },
      {
        id: 'atendimento.respostas_em_24h',
        nome: 'Contatos com resposta humana em até 24 horas',
        unidade: 'percentual',
        sentidoBom: 'subir',
      },
    ])

    // Troca no dicionário do espaço reflete automaticamente nos nomes devolvidos.
    await banco.db
      .update(espacos)
      .set({
        dicionario: {
          cliente: { singular: 'atleta', plural: 'atletas', genero: 'm' },
          compromisso: { singular: 'treino', plural: 'treinos', genero: 'm' },
          presenca: { singular: 'lista', plural: 'listas', genero: 'f' },
        },
      })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const respostaPersonalizada = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respostaPersonalizada.status).toBe(200)
    const corpoPersonalizado = (await respostaPersonalizada.json()) as RespostaIndicadoresDto
    const nomesPorId = new Map(corpoPersonalizado.indicadores.map((i) => [i.id, i.nome]))
    expect(nomesPorId.get('gestao.clientes_ativos_em_dia')).toBe('Atletas ativos com pagamento em dia')
    expect(nomesPorId.get('pessoas.clientes_ativos')).toBe('Atletas ativos')
    expect(nomesPorId.get('presenca.compromissos_com_presenca')).toBe('Treinos com lista')
  })

  it('CA2: "Alunos ativos com pagamento em dia" devolve 34 quando há 40 ativos e 6 com cobrança em atraso (incluindo responsável, parcelamento e sem descontar inativos ou acordo em dia)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await limparFinanceiroEspacoA(banco)
    await banco.db.delete(vinculos).where(eq(vinculos.espacoId, DEMO_IDS.espacoA))

    const [ofertaBase] = await banco.db
      .select({ id: ofertas.id })
      .from(ofertas)
      .where(eq(ofertas.espacoId, DEMO_IDS.espacoA))
      .limit(1)
    expect(ofertaBase).toBeDefined()

    const executarEscrita = criarExecutorEscrita(banco)

    // Cria exatamente 40 pessoas com vínculo ativo em 2026-12-15 (uma delas com 2 vínculos ativos para provar COUNT DISTINCT).
    const ativosIds: string[] = []
    const vinculosAtivosIds: string[] = []
    for (let i = 1; i <= 40; i += 1) {
      const pessoaId = gerarId()
      const vinculoId = gerarId()
      ativosIds.push(pessoaId)
      vinculosAtivosIds.push(vinculoId)
      await banco.db.insert(pessoas).values({
        id: pessoaId,
        espacoId: DEMO_IDS.espacoA,
        nome: `Participante Ativo ${String(i).padStart(2, '0')}`,
      })
      await banco.db.insert(vinculos).values({
        id: vinculoId,
        espacoId: DEMO_IDS.espacoA,
        pessoaId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-10',
        fimEm: null,
      })
    }

    // Segundo vínculo ativo para o primeiro participante: continua contando como 40 ativos.
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: ativosIds[0]!,
      grupoId: DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-06-01',
      fimEm: null,
    })

    // Cria 1 pessoa inativa (vínculo encerrado antes de 2026-12-15) com cobrança em atraso: NÃO deve descontar dos 40 ativos.
    const inativoId = gerarId()
    const vinculoInativoId = gerarId()
    await banco.db.insert(pessoas).values({
      id: inativoId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Participante Encerrado',
    })
    await banco.db.insert(vinculos).values({
      id: vinculoInativoId,
      espacoId: DEMO_IDS.espacoA,
      pessoaId: inativoId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-10',
      fimEm: '2026-11-30',
      motivoSaida: 'mudou_de_cidade',
    })

    // Cria 1 responsável (sem vínculo próprio) que paga por 2 crianças ativas (#2 e #3) e por 1 criança parcelada (#4).
    const responsavelId = gerarId()
    await banco.db.insert(pessoas).values({
      id: responsavelId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Responsável Financeiro Teste',
    })

    // Helper para criar assinatura de um vínculo.
    const db = banco.db
    async function criarAssinatura(vinculoId: string, pagadorId: string) {
      const id = gerarId()
      await db.insert(assinaturas).values({
        id,
        espacoId: DEMO_IDS.espacoA,
        vinculoId,
        ofertaId: ofertaBase!.id,
        valorCombinadoCentavos: 18_000,
        pagadorId,
        diaVencimento: 10,
        inicioEm: '2026-01-10',
      })
      return id
    }

    // 1) Ativo #1 (adulto pagador próprio) com cobrança avulsa em atraso (1 de 6).
    const cob1 = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: ativosIds[0]!,
        vencimento: '2026-12-05',
        itens: [{ descricao: 'Mensalidade dez/2026', competencia: '2026-12-01', valorCentavos: 18_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cob1.ok).toBe(true)

    // 2 e 3) Crianças #2 e #3 na mesma cobrança agrupada vencida do responsável (2 e 3 de 6).
    const ass2 = await criarAssinatura(vinculosAtivosIds[1]!, responsavelId)
    const ass3 = await criarAssinatura(vinculosAtivosIds[2]!, responsavelId)
    const cob23 = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: responsavelId,
        vencimento: '2026-12-08',
        itens: [
          { assinaturaId: ass2, descricao: 'Mensalidade filho 2', competencia: '2026-12-01', valorCentavos: 18_000 },
          { assinaturaId: ass3, descricao: 'Mensalidade filho 3', competencia: '2026-12-01', valorCentavos: 16_200 },
        ],
      },
      { agora: AGORA_FIXO },
    )
    expect(cob23.ok).toBe(true)

    // 4) Criança #4 cuja cobrança foi parcelada em DIN.9 e a 1a parcela venceu em 2026-12-10 (4 de 6).
    const responsavelParcelaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: responsavelParcelaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Responsável Parcelamento',
    })
    const ass4 = await criarAssinatura(vinculosAtivosIds[3]!, responsavelParcelaId)
    const cob4Original = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: responsavelParcelaId,
        vencimento: '2026-11-10',
        itens: [{ assinaturaId: ass4, descricao: 'Mensalidade nov/2026', competencia: '2026-11-01', valorCentavos: 20_000 }],
      },
      { agora: new Date('2026-12-01T15:00:00.000Z') },
    )
    expect(cob4Original.ok).toBe(true)
    if (!cob4Original.ok) throw new Error('falha ao criar cob4Original')
    const acordoParcela = await registrarAcordo(
      executarEscrita,
      DONO_A,
      cob4Original.dados.id,
      { tipo: 'parcelamento', vencimentos: ['2026-12-10', '2027-01-10'] },
      { agora: new Date('2026-12-01T15:00:00.000Z') },
    )
    expect(acordoParcela.ok).toBe(true)

    // 5 e 6) Ativos #5 e #6 com cobrança parcial vencida e cobrança aberta vencida (5 e 6 de 6).
    const cob5 = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: ativosIds[4]!,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Mensalidade 5', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cob5.ok).toBe(true)
    if (!cob5.ok) throw new Error('falha ao criar cob5')
    await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cob5.dados.id,
      { valorCentavos: 5_000, forma: 'pix', recebidoEm: '2026-12-11T12:00:00.000Z' },
      { agora: AGORA_FIXO },
    )

    const cob6 = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: ativosIds[5]!,
        vencimento: '2026-12-14',
        itens: [{ descricao: 'Mensalidade 6', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cob6.ok).toBe(true)

    // Ativo #7 com acordo de NOVA DATA futura (2026-12-20): saiu do atraso pela regra da DIN.9 -> continua em dia!
    const cob7 = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: ativosIds[6]!,
        vencimento: '2026-12-05',
        itens: [{ descricao: 'Mensalidade 7', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cob7.ok).toBe(true)
    if (!cob7.ok) throw new Error('falha ao criar cob7')
    const acordoNovaData = await registrarAcordo(
      executarEscrita,
      DONO_A,
      cob7.dados.id,
      { tipo: 'nova_data', vencimentoNovo: '2026-12-20' },
      { agora: AGORA_FIXO },
    )
    expect(acordoNovaData.ok).toBe(true)

    // Inativo com cobrança em atraso: não pode derrubar os 34 ativos em dia.
    const cobInativo = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: inativoId,
        vencimento: '2026-11-10',
        itens: [{ descricao: 'Mensalidade inativo', competencia: '2026-11-01', valorCentavos: 18_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobInativo.ok).toBe(true)

    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_FIXO })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const resposta = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as RespostaIndicadoresDto
    const mapa = new Map(corpo.indicadores.map((i) => [i.id, i.valor]))

    expect(mapa.get('pessoas.clientes_ativos')).toBe(40)
    expect(mapa.get('gestao.clientes_ativos_em_dia')).toBe(34)
  })

  it('CA3: com o bloco de dinheiro desligado, a resposta não mostra os indicadores de dinheiro nem executa seus cálculos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      (tx) => tx.execute(sql`select privado.alterar_bloco('dinheiro', false)`),
    )

    const espiaoDinheiro = vi.fn(async () => 999)
    const catalogoComEspiao: Indicador[] = INDICADORES_PRODUCAO.map((ind) =>
      ind.bloco === 'dinheiro' || ind.blocosNecessarios?.includes('dinheiro')
        ? { ...ind, calcular: espiaoDinheiro }
        : ind,
    )

    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agoraFixo: AGORA_FIXO,
      indicadores: catalogoComEspiao,
    })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const resposta = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as RespostaIndicadoresDto
    const ids = corpo.indicadores.map((i) => i.id)

    expect(ids).toEqual([
      'pessoas.clientes_ativos',
      'pessoas.entradas',
      'pessoas.saidas',
      'presenca.compromissos_com_presenca',
      'presenca.frequencia_media',
      'retencao.em_risco',
      'niveis.sugestoes_aceitas',
      'atendimento.respostas_em_24h',
    ])
    expect(ids.some((id) => id.startsWith('dinheiro.'))).toBe(false)
    expect(ids).not.toContain('gestao.clientes_ativos_em_dia')
    expect(espiaoDinheiro).not.toHaveBeenCalled()
  })

  it('CA4: com o papel equipe, a resposta não mostra os indicadores de dinheiro nem executa seus cálculos, e respeita EQP.2', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const espiaoFinanceiro = vi.fn(async () => 999)
    const catalogoComEspiao: Indicador[] = INDICADORES_PRODUCAO.map((ind) =>
      ind.papelMinimo === 'dono' ? { ...ind, calcular: espiaoFinanceiro } : ind,
    )

    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agoraFixo: AGORA_FIXO,
      indicadores: catalogoComEspiao,
    })
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const resposta = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as RespostaIndicadoresDto
    const ids = corpo.indicadores.map((i) => i.id)

    expect(ids).toEqual([
      'pessoas.clientes_ativos',
      'presenca.compromissos_com_presenca',
      'presenca.frequencia_media',
    ])
    expect(ids.some((id) => id.startsWith('dinheiro.'))).toBe(false)
    expect(ids).not.toContain('gestao.clientes_ativos_em_dia')
    expect(espiaoFinanceiro).not.toHaveBeenCalled()
  })

  it('CA5: um bloco de exemplo com indicadores.ts aparece no catálogo sem mudar o código do bloco gestão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const catalogoEstendido = montarCatalogoIndicadores([INDICADORES_PRODUCAO, INDICADORES_EXEMPLO])
    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agoraFixo: AGORA_FIXO,
      indicadores: catalogoEstendido,
    })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const resposta = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as RespostaIndicadoresDto

    expect(corpo.indicadores).toHaveLength(13)
    const exemplo = corpo.indicadores.find((i) => i.id === 'exemplo.total_locais')
    expect(exemplo).toEqual({
      id: 'exemplo.total_locais',
      bloco: 'agenda',
      nome: 'Locais de aula cadastrados',
      valor: expect.any(Number),
      unidade: 'numero',
      sentidoBom: 'subir',
    })
    expect(exemplo!.valor).toBeGreaterThanOrEqual(2)
  })

  it('calcula exatamente recebido (fuso/caixa/desfeito), em atraso (DIN.9), pagos até o vencimento, aulas com chamada (PRE.6) e frequência média (PRE.7)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await limparFinanceiroEspacoA(banco)
    await limparPresencaEspacoA(banco)
    // Garante vínculos ativos desde 2026-01-10 independentemente da data em que a suíte roda.
    await banco.db
      .update(vinculos)
      .set({ inicioEm: '2026-01-10' })
      .where(eq(vinculos.espacoId, DEMO_IDS.espacoA))

    const executarEscrita = criarExecutorEscrita(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // --- Cenário de Presença em 2026-12 (hoje = 2026-12-15 12:00 BRT) ---
    // Grupo A tem filhoA1 e filhoA2 ativos no seed.
    // Aula 1 (2026-12-03, realizada): filhoA1 presente, filhoA2 falta + 1 visitante (visitante não muda média).
    const aula1 = gerarId()
    await banco.db.insert(compromissos).values({
      id: aula1,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-03',
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'grupo',
      situacao: 'realizada',
    })
    await banco.db.insert(presencas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aula1,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-03T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aula1,
        pessoaId: DEMO_IDS.filhoA2,
        situacao: 'falta',
        marcadoEm: new Date('2026-12-03T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aula1,
        pessoaId: null,
        nomeVisitante: 'Visitante Fora Media',
        situacao: 'visitante',
        marcadoEm: new Date('2026-12-03T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
    ])

    // Aula 2 (2026-12-08, realizada): filhoA1 presente, filhoA2 falta_justificada (conta no denominador, não no numerador).
    const aula2 = gerarId()
    await banco.db.insert(compromissos).values({
      id: aula2,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-08',
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'grupo',
      situacao: 'realizada',
    })
    await banco.db.insert(presencas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aula2,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-08T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aula2,
        pessoaId: DEMO_IDS.filhoA2,
        situacao: 'falta_justificada',
        marcadoEm: new Date('2026-12-08T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
    ])

    // Aula 3 (2026-12-10, prevista já terminada, SEM marcação): derruba "aulas com chamada" para 2/3 = 67%.
    const aula3 = gerarId()
    await banco.db.insert(compromissos).values({
      id: aula3,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-10',
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'grupo',
      situacao: 'prevista',
    })

    // Aula 4 (2026-12-11, cancelada): não entra em nenhum dos dois indicadores.
    await banco.db.insert(compromissos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-11',
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'grupo',
      situacao: 'cancelada',
      motivoCancelamento: 'chuva',
    })

    // --- Cenário de Dinheiro em 2026-12 (fuso America/Sao_Paulo) ---
    // Cobrança A: vence 2026-12-10, R$ 180,00, paga em 2026-12-11T01:30:00Z (= 2026-12-10 22:30 BRT -> PAGA ATÉ O VENCIMENTO!).
    const cobA = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Cobrança A', competencia: '2026-12-01', valorCentavos: 18_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobA.ok).toBe(true)
    if (!cobA.ok) throw new Error('cobA')
    await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobA.dados.id,
      { valorCentavos: 18_000, forma: 'pix', recebidoEm: '2026-12-11T01:30:00.000Z' },
      { agora: AGORA_FIXO },
    )

    // Cobrança B: vence 2026-12-10, R$ 120,00, paga em 2026-12-12T15:00:00Z (PAGA COM ATRASO -> conta em recebido, não em pagos até vencimento).
    const cobB = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Cobrança B', competencia: '2026-12-01', valorCentavos: 12_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobB.ok).toBe(true)
    if (!cobB.ok) throw new Error('cobB')
    await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobB.dados.id,
      { valorCentavos: 12_000, forma: 'pix', recebidoEm: '2026-12-12T15:00:00.000Z' },
      { agora: AGORA_FIXO },
    )

    // Cobrança C: vence 2026-12-05, R$ 150,00, recebimento de R$ 50,00 DESFEITO no mesmo dia -> saldo em atraso = R$ 150,00 e recebido = 0.
    const cobC = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2026-12-05',
        itens: [{ descricao: 'Cobrança C', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobC.ok).toBe(true)
    if (!cobC.ok) throw new Error('cobC')
    const recDesfeito = await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobC.dados.id,
      { valorCentavos: 5_000, forma: 'dinheiro', recebidoEm: '2026-12-15T14:00:00.000Z' },
      { agora: AGORA_FIXO },
    )
    expect(recDesfeito.ok).toBe(true)
    if (!recDesfeito.ok) throw new Error('recDesfeito')
    // Desfaz o recebimento no mesmo dia em que o Postgres gravou criado_em (regra DIN.8).
    const desfazer = await desfazerRecebimento(
      executarEscrita,
      DONO_A,
      cobC.dados.id,
      recDesfeito.dados.recebimento.id,
      { agora: new Date() },
    )
    expect(desfazer.ok).toBe(true)

    // Cobrança D (novembro): recebida em 2026-12-01T01:00:00Z (= 2026-11-30 22:00 BRT) -> cai em NOVEMBRO, NÃO em dezembro!
    const cobD = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA2,
        vencimento: '2026-11-30',
        itens: [{ descricao: 'Cobrança Nov', competencia: '2026-11-01', valorCentavos: 20_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobD.ok).toBe(true)
    if (!cobD.ok) throw new Error('cobD')
    await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobD.dados.id,
      { valorCentavos: 20_000, forma: 'pix', recebidoEm: '2026-12-01T01:00:00.000Z' },
      { agora: AGORA_FIXO },
    )

    // Conferência direta contra PRE.6 e PRE.7 para provar paridade de regra.
    const refChamada = await percentualComChamada(
      executarLeitura,
      DONO_A,
      { inicio: '2026-12-01', fim: '2026-12-31' },
      { agora: () => AGORA_FIXO },
    )
    const refFreq = await listarFrequenciaGrupos(
      executarLeitura,
      DONO_A,
      { inicio: '2026-12-01', fim: '2026-12-31' },
      { agora: () => AGORA_FIXO },
    )
    expect(refChamada.ok).toBe(true)
    expect(refFreq.ok).toBe(true)

    const resultadoDez = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(resultadoDez.ok).toBe(true)
    if (!resultadoDez.ok) throw new Error('resultadoDez')

    const dez = new Map(resultadoDez.dados.indicadores.map((i) => [i.id, i.valor]))
    // 2 aulas com chamada de 3 acontecidas (aula1, aula2, aula3; aula4 cancelada) -> 67%
    expect(dez.get('presenca.compromissos_com_presenca')).toBe(67)
    if (refChamada.ok) {
      expect(dez.get('presenca.compromissos_com_presenca')).toBe(refChamada.dados.percentual)
    }
    // 2 presenças de 4 elegíveis (2 aulas x 2 alunos; visitante excluído; justificada no denominador) -> 50%
    expect(dez.get('presenca.frequencia_media')).toBe(50)
    if (refFreq.ok) {
      const somaP = refFreq.dados.grupos.reduce((s, g) => s + g.presencas, 0)
      const somaR = refFreq.dados.grupos.reduce((s, g) => s + g.realizadas, 0)
      expect(dez.get('presenca.frequencia_media')).toBe(Math.round((somaP / somaR) * 100))
    }
    // Recebido em dezembro BRT: cobA (18.000) + cobB (12.000) = 30.000 (desfeito fora, 2026-12-01T01:00Z = nov BRT fora)
    expect(dez.get('dinheiro.recebido')).toBe(30_000)
    // Em atraso: cobC (15.000)
    expect(dez.get('dinheiro.em_atraso')).toBe(15_000)
    // Pagos até o vencimento em dezembro: cobA (sim), cobB (não), cobC (não) -> 1 de 3 = 33%
    expect(dez.get('dinheiro.pagos_ate_vencimento')).toBe(33)

    // Em novembro: cobD recebida em 2026-12-01T01:00Z (= 2026-11-30 22:00 BRT) conta como 20.000 e 100% paga até o vencimento!
    const resultadoNov = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-11',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(resultadoNov.ok).toBe(true)
    if (!resultadoNov.ok) throw new Error('resultadoNov')
    const nov = new Map(resultadoNov.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(nov.get('dinheiro.recebido')).toBe(20_000)
    expect(nov.get('dinheiro.pagos_ate_vencimento')).toBe(100)
    // Sem aulas em novembro -> percentuais de presença devolvem null (nunca NaN)
    expect(nov.get('presenca.compromissos_com_presenca')).toBeNull()
    expect(nov.get('presenca.frequencia_media')).toBeNull()
  })

  it('pagos até o vencimento ignora cobrança aberta com vencimento futuro e conta cobrança futura já paga no prazo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await limparFinanceiroEspacoA(banco)

    const executarEscrita = criarExecutorEscrita(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // (a) Com AGORA_FIXO = 2026-12-15, cobrança aberta que vence em 2026-12-20 não entra na conta -> null.
    const cobAbertaFutura = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-20',
        itens: [{ descricao: 'Mensalidade futura aberta', competencia: '2026-12-01', valorCentavos: 18_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobAbertaFutura.ok).toBe(true)

    const soAbertaFutura = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(soAbertaFutura.ok).toBe(true)
    if (!soAbertaFutura.ok) throw new Error('soAbertaFutura')
    const mapaA = new Map(soAbertaFutura.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaA.get('dinheiro.pagos_ate_vencimento')).toBeNull()

    // (b) Cobrança com vencimento em 2026-12-20 já paga em 2026-12-10 entra como paga no prazo (1 de 1 = 100%; a aberta futura segue fora).
    const cobPagaAntecipada = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-12-20',
        itens: [{ descricao: 'Mensalidade futura paga antes', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobPagaAntecipada.ok).toBe(true)
    if (!cobPagaAntecipada.ok) throw new Error('cobPagaAntecipada')
    const recAntecipado = await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobPagaAntecipada.dados.id,
      { valorCentavos: 15_000, forma: 'pix', recebidoEm: '2026-12-10T15:00:00.000Z' },
      { agora: AGORA_FIXO },
    )
    expect(recAntecipado.ok).toBe(true)

    const comAntecipada = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(comAntecipada.ok).toBe(true)
    if (!comAntecipada.ok) throw new Error('comAntecipada')
    const mapaB = new Map(comAntecipada.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaB.get('dinheiro.pagos_ate_vencimento')).toBe(100)

    // Soma 1 cobrança já vencida em 2026-12-10 ainda aberta: denominador = 2 (vencida + paga antecipada), numerador = 1 -> 50% (aberta futura segue fora).
    const cobVencidaAberta = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Mensalidade vencida aberta', competencia: '2026-12-01', valorCentavos: 12_000 }],
      },
      { agora: AGORA_FIXO },
    )
    expect(cobVencidaAberta.ok).toBe(true)

    const comVencida = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(comVencida.ok).toBe(true)
    if (!comVencida.ok) throw new Error('comVencida')
    const mapaC = new Map(comVencida.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaC.get('dinheiro.pagos_ate_vencimento')).toBe(50)
  })

  it('valida período AAAA-MM (400), exige autenticação (401) e recusa acesso sem vínculo ao espaço (403)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_FIXO })

    // Sem sessão -> 401
    const semSessao = await app.request('http://localhost/api/indicadores', {}, env)
    expect(semSessao.status).toBe(401)

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Períodos inválidos -> 400 VALIDATION_FAILED
    for (const periodoInvalido of ['2026-13', '2026-00', '2026-1', 'abc', '2026-12-01', '']) {
      const resp = await app.request(
        `http://localhost/api/indicadores?periodo=${encodeURIComponent(periodoInvalido)}`,
        { headers: { Cookie: cookieDono } },
        env,
      )
      expect(resp.status).toBe(400)
      const erro = (await resp.json()) as { error: { code: string; message: string } }
      expect(erro.error.code).toBe('VALIDATION_FAILED')
    }

    // Sem query ?periodo usa mês atual no fuso do espaço (2026-12)
    const padrao = await app.request(
      'http://localhost/api/indicadores',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(padrao.status).toBe(200)
    const corpoPadrao = (await padrao.json()) as RespostaIndicadoresDto
    expect(corpoPadrao.periodo).toBe('2026-12')

    // Dono B tentando forçar cookie de espaço A -> 403
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const cookieForjado = cookieDonoB.replace(
      /espaco_ativo=[^;]+/,
      `espaco_ativo=${DEMO_IDS.espacoA}`,
    )
    const negado = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieForjado } },
      env,
    )
    expect(negado.status).toBe(403)

    // Vínculo de equipe encerrado -> sessão/acesso revogado (401).
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    await banco.db.execute(sql`
      update public.membros
      set encerrado_em = now()
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and usuario_id = ${DEMO_IDS.equipeA}::uuid
    `)
    const encerrado = await app.request(
      'http://localhost/api/indicadores?periodo=2026-12',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(encerrado.status).toBe(401)

    // Restaura vínculo para não afetar eventual inspeção.
    await banco.db.execute(sql`
      update public.membros
      set encerrado_em = null
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and usuario_id = ${DEMO_IDS.equipeA}::uuid
    `)

    // Confirma também que EQUIPE_A via serviço direto não recebe nenhum indicador de dinheiro.
    const diretoEquipe = await calcularIndicadores(criarExecutorLeitura(banco), EQUIPE_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(diretoEquipe.ok).toBe(true)
    if (diretoEquipe.ok) {
      expect(diretoEquipe.dados.indicadores.map((i) => i.id)).toEqual([
        'pessoas.clientes_ativos',
        'presenca.compromissos_com_presenca',
        'presenca.frequencia_media',
      ])
    }
  })

  it('mantém isolamento de filtro quando todos os blocos financeiros/operacionais têm base vazia em período distante', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const resultadoVazio = await calcularIndicadores(criarExecutorLeitura(banco), DONO_A, {
      periodo: '2020-01',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_FIXO,
    })
    expect(resultadoVazio.ok).toBe(true)
    if (!resultadoVazio.ok) throw new Error('resultadoVazio')

    const mapa = new Map(resultadoVazio.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapa.get('pessoas.clientes_ativos')).toBe(0)
    expect(mapa.get('gestao.clientes_ativos_em_dia')).toBe(0)
    expect(mapa.get('presenca.compromissos_com_presenca')).toBeNull()
    expect(mapa.get('presenca.frequencia_media')).toBeNull()
    expect(mapa.get('dinheiro.recebido')).toBe(0)
    expect(mapa.get('dinheiro.em_atraso')).toBe(0)
    expect(mapa.get('dinheiro.pagos_ate_vencimento')).toBeNull()
    expect(and(eq(espacos.id, DEMO_IDS.espacoA))).toBeDefined()
  })
})
