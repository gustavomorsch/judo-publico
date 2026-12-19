import { and, asc, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { normalizarCaminhoRota, sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas, relacoes, trocarGrupo, vinculos } from '../pessoas/index.ts'
import {
  adicionarMesesCompetenciaIso,
  assinaturas,
  calcularCompetenciasElegiveisNoDia,
  calcularDiferencaMesesCompetenciaIso,
  calcularVencimentoCompetencia,
  cancelarCobranca,
  cobrancaItens,
  cobrancas,
  criarAssinatura,
  criarDesconto,
  criarOferta,
  formatarCompetenciaMesAno,
  gerarCobrancasDoEspacoNoBanco,
  montarDescricaoItemCobranca,
  obterCompetenciaIso,
  registrarPrecoOferta,
  registrarRecebimento,
  sincronizarAssinaturasPorEventosVinculoNoBanco,
  subtrairDiasIso,
  TIPO_TAREFA_GERAR_COBRANCAS,
  TIPOS_EVENTO_COBRANCA,
  trocarPlanoAssinatura,
  type CobrancaDetalhadaDto,
  type ResumoGeracaoCobrancasDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-01T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigoEsperado: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: { agoraFixo?: Date; ambiente?: 'teste' | 'desenvolvimento' | 'producao' } = {},
) {
  const agoraFixo = opcoes.agoraFixo ?? AGORA_BASE
  const codigos = new Map<string, string>()
  const filaEmail: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
    BETTER_AUTH_SECRET: 'teste-geracao-cobrancas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_geracao',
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
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_geracao' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      filaEmail.push(promessa)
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
    await Promise.all(filaEmail.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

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
    const cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
      origem: 'http://localhost',
    })
    return espacoId ? `${cookie}; espaco_ativo=${espacoId}` : cookie
  }

  return { app, env, autenticar }
}

async function limparCobrancasEAssinaturasEspacoA(banco: BancoTeste) {
  await banco.db.transaction(async (tx) => {
    await tx.execute(sql`delete from public.pausas where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(sql`delete from public.regras_periodo where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(sql`delete from public.acordos where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(sql`delete from public.recebimentos where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(sql`delete from public.cobranca_itens where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(sql`delete from public.cobrancas where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    await tx.execute(
      sql`update public.assinaturas set assinatura_anterior_id = null where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    await tx.execute(sql`delete from public.assinaturas where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
  })
}

async function manterGrupoDestinoAberto(banco: BancoTeste) {
  await banco.db.execute(sql`
    update public.grupos
    set fim_em = null
    where espaco_id = ${DEMO_IDS.espacoA}::uuid
      and id = ${DEMO_IDS.grupoHojeSemEquipe}::uuid
  `)
}

async function criarPessoaEVinculoComResponsavel(
  banco: BancoTeste,
  params: { nomePessoa: string; responsavelId: string; inicioEm: string },
): Promise<{ pessoaId: string; vinculoId: string }> {
  const pessoaId = gerarId()
  const vinculoId = gerarId()
  await banco.db.insert(pessoas).values({
    id: pessoaId,
    espacoId: DEMO_IDS.espacoA,
    nome: params.nomePessoa,
    origem: 'indicacao',
  })
  await banco.db.insert(relacoes).values({
    id: gerarId(),
    espacoId: DEMO_IDS.espacoA,
    pessoaId,
    relacionadaId: params.responsavelId,
    tipo: 'mae',
    financeiro: true,
    contatoPrincipal: true,
    podeBuscar: true,
  })
  await banco.db.insert(vinculos).values({
    id: vinculoId,
    espacoId: DEMO_IDS.espacoA,
    pessoaId,
    grupoId: DEMO_IDS.grupoA,
    localId: DEMO_IDS.localA,
    inicioEm: params.inicioEm,
    fimEm: null,
  })
  return { pessoaId, vinculoId }
}

describe('cálculo puro de competências, periodicidade e vencimentos (DIN.7)', () => {
  it('calcula competências, diferenças de meses, subtração de dias e descrição sem dado pessoal', () => {
    expect(obterCompetenciaIso('2026-11-15')).toBe('2026-11-01')
    expect(adicionarMesesCompetenciaIso('2026-12-01', 1)).toBe('2027-01-01')
    expect(adicionarMesesCompetenciaIso('2026-11-01', 12)).toBe('2027-11-01')
    expect(calcularDiferencaMesesCompetenciaIso('2026-11-01', '2027-02-01')).toBe(3)
    expect(subtrairDiasIso('2026-12-10', 10)).toBe('2026-11-30')
    expect(subtrairDiasIso('2027-01-02', 10)).toBe('2026-12-23')
    expect(subtrairDiasIso('2027-03-01', 28)).toBe('2027-02-01')
    expect(subtrairDiasIso('2028-03-01', 28)).toBe('2028-02-02')
    expect(formatarCompetenciaMesAno('2026-11-01')).toBe('11/2026')
    expect(montarDescricaoItemCobranca('Mensal Sede', '2026-11-01')).toBe('Mensal Sede 11/2026')
  })

  it('usa o dia de início na primeira cobrança quando começou depois do dia combinado', () => {
    expect(
      calcularVencimentoCompetencia({
        competencia: '2026-11-01',
        diaVencimento: 10,
        inicioEm: '2026-11-05',
      }),
    ).toBe('2026-11-10')

    expect(
      calcularVencimentoCompetencia({
        competencia: '2026-11-01',
        diaVencimento: 10,
        inicioEm: '2026-11-15',
      }),
    ).toBe('2026-11-15')

    expect(
      calcularVencimentoCompetencia({
        competencia: '2026-12-01',
        diaVencimento: 10,
        inicioEm: '2026-11-15',
      }),
    ).toBe('2026-12-10')
  })

  it('respeita janela de antecedência na virada de mês, virada de ano, dia 28 e antecedência 0 ou 28', () => {
    // Vencimento 10/12 com antecedência 10 -> libera em 30/11.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-11-01',
        fimEm: null,
        diaVencimento: 10,
        hoje: '2026-11-29',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2026-11-01', vencimento: '2026-11-10' }])

    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-11-01',
        fimEm: null,
        diaVencimento: 10,
        hoje: '2026-11-30',
        antecedenciaDias: 10,
      }),
    ).toEqual([
      { competencia: '2026-11-01', vencimento: '2026-11-10' },
      { competencia: '2026-12-01', vencimento: '2026-12-10' },
    ])

    // Virada de ano: vencimento 02/01/2027 libera em 23/12/2026.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-12-01',
        fimEm: null,
        diaVencimento: 2,
        hoje: '2026-12-22',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2026-12-01', vencimento: '2026-12-02' }])

    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-12-01',
        fimEm: null,
        diaVencimento: 2,
        hoje: '2026-12-23',
        antecedenciaDias: 10,
      }),
    ).toEqual([
      { competencia: '2026-12-01', vencimento: '2026-12-02' },
      { competencia: '2027-01-01', vencimento: '2027-01-02' },
    ])

    // Dia 28 em fevereiro comum (28/02/2027) com antecedência 10 -> libera em 18/02/2027.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2027-02-01',
        fimEm: null,
        diaVencimento: 28,
        hoje: '2027-02-17',
        antecedenciaDias: 10,
      }),
    ).toEqual([])
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2027-02-01',
        fimEm: null,
        diaVencimento: 28,
        hoje: '2027-02-18',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2027-02-01', vencimento: '2027-02-28' }])

    // Antecedência 0: libera só no próprio dia do vencimento.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-12-01',
        fimEm: null,
        diaVencimento: 15,
        hoje: '2026-12-14',
        antecedenciaDias: 0,
      }),
    ).toEqual([])
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-12-01',
        fimEm: null,
        diaVencimento: 15,
        hoje: '2026-12-15',
        antecedenciaDias: 0,
      }),
    ).toEqual([{ competencia: '2026-12-01', vencimento: '2026-12-15' }])

    // Antecedência 28 em março (01/03/2027) libera em 01/02/2027.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2027-01-01',
        fimEm: null,
        diaVencimento: 1,
        hoje: '2027-02-01',
        antecedenciaDias: 28,
      }),
    ).toEqual([
      { competencia: '2027-02-01', vencimento: '2027-02-01' },
      { competencia: '2027-03-01', vencimento: '2027-03-01' },
    ])
  })

  it('respeita periodicidades trimestral, semestral e anual, ignora avulsa e respeita fim_em exclusivo', () => {
    // Anual iniciada em 2026-11-10: gera 11/2026 e 11/2027, nunca 12/2026 nem 05/2027.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'anual',
        inicioEm: '2026-11-10',
        fimEm: null,
        diaVencimento: 10,
        hoje: '2026-11-30',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2026-11-01', vencimento: '2026-11-10' }])

    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'anual',
        inicioEm: '2026-11-10',
        fimEm: null,
        diaVencimento: 10,
        hoje: '2027-10-31',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2027-11-01', vencimento: '2027-11-10' }])

    // Trimestral iniciada em 2026-11-05: 02/2027 gera em 26/01/2027.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'trimestral',
        inicioEm: '2026-11-05',
        fimEm: null,
        diaVencimento: 5,
        hoje: '2027-01-26',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2027-02-01', vencimento: '2027-02-05' }])

    // Semestral iniciada em 2026-11-05: 05/2027 gera em 25/04/2027.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'semestral',
        inicioEm: '2026-11-05',
        fimEm: null,
        diaVencimento: 5,
        hoje: '2027-04-25',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2027-05-01', vencimento: '2027-05-05' }])

    // Oferta avulsa nunca gera na rotina.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'avulsa',
        periodicidade: null,
        inicioEm: '2026-12-01',
        fimEm: null,
        diaVencimento: 10,
        hoje: '2026-12-01',
        antecedenciaDias: 10,
      }),
    ).toEqual([])

    // fim_em exclusivo: se vencimento cai no dia de fim_em, não gera.
    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-11-01',
        fimEm: '2026-12-10',
        diaVencimento: 10,
        hoje: '2026-12-05',
        antecedenciaDias: 10,
      }),
    ).toEqual([])

    expect(
      calcularCompetenciasElegiveisNoDia({
        tipoOferta: 'recorrente',
        periodicidade: 'mensal',
        inicioEm: '2026-11-01',
        fimEm: '2026-12-11',
        diaVencimento: 10,
        hoje: '2026-12-05',
        antecedenciaDias: 10,
      }),
    ).toEqual([{ competencia: '2026-12-01', vencimento: '2026-12-10' }])
  })
})

describe('geração de cobranças no banco e rotina diária (DIN.7)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA2, CA3 e CA4: gera na data certa, agrupa irmãos numa única cobrança, é idempotente e ignora organização recebedora', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)

    const executar = criarExecutor(banco)

    // Dois irmãos com mesma pagadora (maeA) e dia de vencimento 15 (R$ 180,00 e R$ 162,00).
    const ass1 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 15,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ass1.ok).toBe(true)

    const ass2 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA2,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 15,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ass2.ok).toBe(true)

    // Assinatura com organização parceira como recebedora (CA4): nunca gera cobrança.
    const assOrg = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA3,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        recebedor: 'organizacao',
        organizacaoRecebedoraId: DEMO_IDS.organizacaoColegioX,
        diaVencimento: 15,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(assOrg.ok).toBe(true)

    // Outro pagador (carlaA) com dia de vencimento 15.
    const assCarla = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 15,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(assCarla.ok).toBe(true)

    // Dia 04/11 (faltam 11 dias para o vencimento 15/11, antecedência padrão = 10): nada é gerado.
    const antes = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-04T15:00:00.000Z'),
      }),
    )
    expect(antes).toMatchObject({
      dataReferencia: '2026-11-04',
      antecedenciaDias: 10,
      assinaturasAvaliadas: 3,
      cobrancasCriadas: 0,
      itensCriados: 0,
      truncado: false,
    })

    // 05/11 02:30 UTC ainda é 04/11 em America/Sao_Paulo (prova que usa fuso do espaço, não UTC).
    const antesNoFuso = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-05T02:30:00.000Z'),
      }),
    )
    expect(antesNoFuso.dataReferencia).toBe('2026-11-04')
    expect(antesNoFuso.itensCriados).toBe(0)

    // Dia 05/11 em São Paulo (faltam 10 dias para 15/11): gera 2 cobranças (1 agrupada dos irmãos + 1 da Carla).
    const noDia = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-05T15:00:00.000Z'),
      }),
    )
    expect(noDia).toEqual({
      dataReferencia: '2026-11-05',
      antecedenciaDias: 10,
      assinaturasAvaliadas: 3,
      assinaturasValorZeroIgnoradas: 0,
      cobrancasCriadas: 2,
      cobrancasAtualizadas: 0,
      itensCriados: 3,
      itensJaExistentes: 0,
      truncado: false,
    })

    const listaCobrancas = await banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
      .orderBy(asc(cobrancas.valorTotalCentavos))
    expect(listaCobrancas).toHaveLength(2)

    const cobrancaCarla = listaCobrancas.find((c) => c.pagadorId === DEMO_IDS.carlaA)!
    const cobrancaMae = listaCobrancas.find((c) => c.pagadorId === DEMO_IDS.maeA)!
    expect(cobrancaCarla.valorTotalCentavos).toBe(18000)
    expect(cobrancaCarla.vencimento).toBe('2026-11-15')
    expect(cobrancaMae.valorTotalCentavos).toBe(34200)
    expect(cobrancaMae.vencimento).toBe('2026-11-15')

    const itensMae = await banco.db
      .select()
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.cobrancaId, cobrancaMae.id)))
      .orderBy(asc(cobrancaItens.valorCentavos))
    expect(itensMae).toHaveLength(2)
    expect(itensMae.map((i) => ({ valor: i.valorCentavos, competencia: i.competencia, descricao: i.descricao }))).toEqual([
      { valor: 16200, competencia: '2026-11-01', descricao: 'Mensal Sede 11/2026' },
      { valor: 18000, competencia: '2026-11-01', descricao: 'Mensal Sede 11/2026' },
    ])
    // Nenhuma cobrança para a assinatura com organização recebedora (CA4).
    const itensOrg = await banco.db
      .select()
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.assinaturaId, assOrg.ok ? assOrg.dados.id : '')))
    expect(itensOrg).toEqual([])

    // Evento dinheiro.cobranca_gerada gravado na mesma transação sem dado pessoal.
    const eventosGerados = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.gerada)))
    expect(eventosGerados).toHaveLength(2)
    const textoEventos = JSON.stringify(eventosGerados.map((e) => e.dados))
    expect(textoEventos).not.toContain('Clara')
    expect(textoEventos).not.toContain('Gabriel')
    expect(textoEventos).not.toContain('Davi')
    expect(textoEventos).not.toContain('Carla')
    expect(textoEventos).not.toContain('Mensal Sede')

    // CA3: rodar de novo no mesmo mês não cria nenhum item nem evento a mais (e pula no SQL as já cobradas).
    const repetida = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-10T15:00:00.000Z'),
      }),
    )
    expect(repetida).toMatchObject({
      assinaturasAvaliadas: 0,
      cobrancasCriadas: 0,
      cobrancasAtualizadas: 0,
      itensCriados: 0,
    })

    const eventosDepois = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.gerada)))
    expect(eventosDepois).toHaveLength(2)
  })

  it('CA5: assinatura de pacote de créditos cria cobrança no dia da criação e não duplica na rotina', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const criada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaCreditosA,
        diaVencimento: 20,
      },
      { agora: new Date('2026-12-06T15:00:00.000Z') },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const lista = await banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({
      pagadorId: DEMO_IDS.maeA,
      vencimento: '2026-12-06',
      valorTotalCentavos: 32000,
      situacao: 'aberta',
    })

    const itens = await banco.db
      .select()
      .from(cobrancaItens)
      .where(eq(cobrancaItens.cobrancaId, lista[0]!.id))
    expect(itens).toHaveLength(1)
    expect(itens[0]).toMatchObject({
      assinaturaId: criada.dados.id,
      competencia: '2026-12-01',
      valorCentavos: 32000,
      descricao: 'Pacote 10 aulas 12/2026',
    })

    // Pacote de créditos com organização recebedora NÃO gera cobrança na criação.
    const creditosOrg = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA3,
        ofertaId: DEMO_IDS.ofertaCreditosA,
        recebedor: 'organizacao',
        organizacaoRecebedoraId: DEMO_IDS.organizacaoColegioX,
        diaVencimento: 20,
      },
      { agora: new Date('2026-12-06T15:00:00.000Z') },
    )
    expect(creditosOrg.ok).toBe(true)

    // Rodar rotina diária no mesmo dia e no mês seguinte não cria duplicado nem recorrência.
    const rMesmoDia = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-06T18:00:00.000Z'),
      }),
    )
    expect(rMesmoDia.itensCriados).toBe(0)

    const rMesSeguinte = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-10T15:00:00.000Z'),
      }),
    )
    expect(rMesSeguinte.itensCriados).toBe(0)

    // Troca para pacote de créditos também gera cobrança imediata.
    const assMensal = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 15,
        inicioEm: '2026-12-01',
      },
      { agora: new Date('2026-12-01T15:00:00.000Z') },
    )
    expect(assMensal.ok).toBe(true)
    if (!assMensal.ok) return

    const trocada = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      assMensal.dados.id,
      { ofertaId: DEMO_IDS.ofertaCreditosA, data: '2026-12-08' },
      { agora: new Date('2026-12-08T15:00:00.000Z') },
    )
    expect(trocada.ok).toBe(true)
    if (!trocada.ok) return

    const cobrancasDepois = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.carlaA)))
    expect(cobrancasDepois).toHaveLength(1)
    expect(cobrancasDepois[0]).toMatchObject({
      vencimento: '2026-12-08',
      valorTotalCentavos: 32000,
    })
  })

  it('agrupa novo item em cobrança aberta elegível, mas cria outra quando parcial, paga, cancelada ou com estado_provedor', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    // 1. Primeiro irmão gera cobrança aberta.
    const ass1 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ass1.ok).toBe(true)

    const r1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-01T15:00:00.000Z'),
      }),
    )
    expect(r1).toMatchObject({ cobrancasCriadas: 1, cobrancasAtualizadas: 0, itensCriados: 1 })

    // 2. Segundo irmão entra depois com mesmo pagador e vencimento: agrupa na cobrança aberta e atualiza total.
    const ass2 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA2,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 10,
        inicioEm: '2026-11-02',
      },
      { agora: new Date('2026-11-02T15:00:00.000Z') },
    )
    expect(ass2.ok).toBe(true)

    const r2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-02T15:00:00.000Z'),
      }),
    )
    expect(r2).toMatchObject({ cobrancasCriadas: 0, cobrancasAtualizadas: 1, itensCriados: 1 })

    const cobrancasMae1 = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.maeA)))
    expect(cobrancasMae1).toHaveLength(1)
    expect(cobrancasMae1[0]!.valorTotalCentavos).toBe(34200)

    // 3. Cobrança recebe pagamento parcial -> terceiro irmão com mesmo vencimento cria NOVA cobrança.
    const pagParcial = await registrarRecebimento(
      executar,
      DONO_A,
      cobrancasMae1[0]!.id,
      { valorCentavos: 10000, forma: 'pix' },
      { agora: new Date('2026-11-03T15:00:00.000Z') },
    )
    expect(pagParcial.ok).toBe(true)

    const irmao3 = await criarPessoaEVinculoComResponsavel(banco, {
      nomePessoa: 'Terceiro Dependente',
      responsavelId: DEMO_IDS.maeA,
      inicioEm: '2026-11-03',
    })
    const ass3 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: irmao3.vinculoId,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
        inicioEm: '2026-11-03',
      },
      { agora: new Date('2026-11-03T15:00:00.000Z') },
    )
    expect(ass3.ok).toBe(true)

    const r3 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-03T15:00:00.000Z'),
      }),
    )
    expect(r3).toMatchObject({ cobrancasCriadas: 1, cobrancasAtualizadas: 0, itensCriados: 1 })

    // 4. Marca a nova cobrança aberta como enviada ao provedor (estado_provedor = 'criada'):
    // quarto irmão NÃO pode agrupar nela; cria outra cobrança!
    const cobrancasMae2 = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.maeA)))
      .orderBy(asc(cobrancas.criadoEm))
    expect(cobrancasMae2).toHaveLength(2)
    const segundaCobranca = cobrancasMae2[1]!
    expect(segundaCobranca.situacao).toBe('aberta')

    await banco.db
      .update(cobrancas)
      .set({ estadoProvedor: 'criada' })
      .where(eq(cobrancas.id, segundaCobranca.id))

    const irmao4 = await criarPessoaEVinculoComResponsavel(banco, {
      nomePessoa: 'Quarto Dependente',
      responsavelId: DEMO_IDS.maeA,
      inicioEm: '2026-11-04',
    })
    const ass4 = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: irmao4.vinculoId,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
        inicioEm: '2026-11-04',
      },
      { agora: new Date('2026-11-04T15:00:00.000Z') },
    )
    expect(ass4.ok).toBe(true)

    const r4 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-04T15:00:00.000Z'),
      }),
    )
    expect(r4).toMatchObject({ cobrancasCriadas: 1, cobrancasAtualizadas: 0, itensCriados: 1 })

    const cobrancasMae3 = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.maeA)))
    expect(cobrancasMae3).toHaveLength(3)

    // 5. Cancelar a 3a cobrança mantém a competência ocupada: rodar de novo NÃO recria o item do 4o irmão.
    const terceiraCobranca = cobrancasMae3.find((c) => c.id !== cobrancasMae2[0]!.id && c.id !== segundaCobranca.id)!
    const cancelada = await cancelarCobranca(
      executar,
      DONO_A,
      terceiraCobranca.id,
      { motivo: 'isencao' },
      { agora: new Date('2026-11-05T15:00:00.000Z') },
    )
    expect(cancelada.ok).toBe(true)

    const r5 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-06T15:00:00.000Z'),
      }),
    )
    expect(r5.itensCriados).toBe(0)
    expect(r5.cobrancasCriadas).toBe(0)

    // E o índice único no banco recusa inserção direta duplicada para mesma (assinatura, competência).
    await esperarErroPg(
      () =>
        banco!.db.insert(cobrancaItens).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: segundaCobranca.id,
          assinaturaId: ass4.ok ? ass4.dados.id : null,
          descricao: 'Duplicada direta',
          competencia: '2026-11-01',
          valorCentavos: 18000,
        }),
      '23505',
    )
  })

  it('respeita periodicidades (anual, trimestral, semestral), avulsa, valor zero (bolsa 100%) e não recalcula preço após reajuste', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const ofertaAnual = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Anual Sede',
        tipo: 'recorrente',
        periodicidade: 'anual',
        valorCentavos: 180000,
        valeDesde: '2026-01-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ofertaAnual.ok).toBe(true)
    if (!ofertaAnual.ok) return

    const ofertaTrimestral = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Trimestral Sede',
        tipo: 'recorrente',
        periodicidade: 'trimestral',
        valorCentavos: 50000,
        valeDesde: '2026-01-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ofertaTrimestral.ok).toBe(true)
    if (!ofertaTrimestral.ok) return

    const bolsa100 = await criarDesconto(executar, DONO_A, {
      nome: 'Bolsa Integral',
      tipo: 'percentual',
      valor: 10000,
      motivo: 'bolsa',
    })
    expect(bolsa100.ok).toBe(true)
    if (!bolsa100.ok) return

    // Anual (R$ 1.800,00), Trimestral (R$ 500,00), Avulsa (não gera) e Bolsa 100% (valor 0, ignorada).
    const assAnual = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA1, ofertaId: ofertaAnual.dados.id, diaVencimento: 10, inicioEm: '2026-11-01' },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    const assTrim = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA2, ofertaId: ofertaTrimestral.dados.id, diaVencimento: 12, inicioEm: '2026-11-01' },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    const assAvulsa = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA3, ofertaId: DEMO_IDS.ofertaAvulsaA, diaVencimento: 10, inicioEm: '2026-11-01' },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    const assBolsa = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: bolsa100.dados.id,
        diaVencimento: 10,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(assAnual.ok && assTrim.ok && assAvulsa.ok && assBolsa.ok).toBe(true)
    if (!assAnual.ok || !assTrim.ok) return

    // Reajusta o preço da oferta anual para R$ 2.100,00 em 2027: assinatura mantém R$ 1.800,00.
    const reajuste = await registrarPrecoOferta(
      executar,
      DONO_A,
      ofertaAnual.dados.id,
      { valorCentavos: 210000, valeDesde: '2027-01-01' },
      { agora: new Date('2026-11-02T15:00:00.000Z') },
    )
    expect(reajuste.ok).toBe(true)

    // Novembro/2026: gera anual (11/2026) e trimestral (11/2026), ignora avulsa e bolsa 100%.
    const rNov = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-02T15:00:00.000Z'),
      }),
    )
    expect(rNov).toMatchObject({
      assinaturasAvaliadas: 4,
      assinaturasValorZeroIgnoradas: 1,
      itensCriados: 2,
    })

    // Dezembro/2026: nenhuma gera (anual só 11/2027, trimestral só 02/2027).
    const rDez = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-05T15:00:00.000Z'),
      }),
    )
    expect(rDez.itensCriados).toBe(0)

    // Fevereiro/2027 (gerado em 02/02/2027): só a trimestral gera!
    const rFev = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-02-02T15:00:00.000Z'),
      }),
    )
    expect(rFev.itensCriados).toBe(1)

    // Novembro/2027 (gerado em 31/10/2027): gera anual (com valor combinado original R$ 1.800,00) e trimestral (11/2027)!
    const rNov27 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-11-02T15:00:00.000Z'),
      }),
    )
    expect(rNov27.itensCriados).toBe(2)

    const itensAnual = await banco.db
      .select()
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.assinaturaId, assAnual.dados.id)))
      .orderBy(asc(cobrancaItens.competencia))
    expect(itensAnual.map((i) => ({ comp: i.competencia, valor: i.valorCentavos }))).toEqual([
      { comp: '2026-11-01', valor: 180000 },
      { comp: '2027-11-01', valor: 180000 },
    ])
  })

  it('lida com rotina parada pulando dias, não cria fila de meses antigos, respeita primeira cobrança tardia e antecedência em espacos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-06-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    // Antecedência configurável em espacos (CHECK 0..28).
    await esperarErroPg(
      () =>
        banco!.db
          .update(espacos)
          .set({ antecedenciaCobrancaDias: -1 })
          .where(eq(espacos.id, DEMO_IDS.espacoA)),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db
          .update(espacos)
          .set({ antecedenciaCobrancaDias: 29 })
          .where(eq(espacos.id, DEMO_IDS.espacoA)),
      '23514',
    )
    await banco.db
      .update(espacos)
      .set({ antecedenciaCobrancaDias: 5 })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    // Assinatura iniciada em junho/2026 (dia de vencimento 5) + assinatura nova iniciada em 15/12 (depois do dia 10).
    const assAntiga = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA1, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 5, inicioEm: '2026-06-01' },
      { agora: new Date('2026-06-01T15:00:00.000Z') },
    )
    const assTardia = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA4, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-12-15' },
      { agora: new Date('2026-12-15T15:00:00.000Z') },
    )
    expect(assAntiga.ok && assTardia.ok).toBe(true)
    if (!assAntiga.ok || !assTardia.ok) return

    // Rotina parada por meses e volta em 31/12/2026 (com antecedência = 5 dias):
    // Para assAntiga (dia 5): gera 12/2026 (atual) e 01/2027 (05/01 - 5 = 31/12), mas NUNCA gera 06..11/2026.
    // Para assTardia (início 15/12, dia 10): gera 12/2026 com vencimento 15/12 (não nasce atrasada) e ainda não gera 01/2027 (10/01 - 5 = 05/01).
    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-31T15:00:00.000Z'),
      }),
    )
    expect(resumo).toMatchObject({
      dataReferencia: '2026-12-31',
      antecedenciaDias: 5,
      itensCriados: 3,
    })

    const itensAntiga = await banco.db
      .select()
      .from(cobrancaItens)
      .where(eq(cobrancaItens.assinaturaId, assAntiga.dados.id))
      .orderBy(asc(cobrancaItens.competencia))
    expect(itensAntiga.map((i) => i.competencia)).toEqual(['2026-12-01', '2027-01-01'])

    const cobrancaTardia = await banco.db
      .select({ vencimento: cobrancas.vencimento, total: cobrancas.valorTotalCentavos })
      .from(cobrancas)
      .innerJoin(cobrancaItens, eq(cobrancaItens.cobrancaId, cobrancas.id))
      .where(eq(cobrancaItens.assinaturaId, assTardia.dados.id))
    // Em 15/12/2026 já vigora o reajuste programado da oferta no seed (R$ 200,00).
    expect(cobrancaTardia).toEqual([{ vencimento: '2026-12-15', total: 20000 }])
  })

  it('pagina e limita o trabalho por execução, registra aviso sem dado pessoal e conclui na próxima rodada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    // 3 assinaturas vigentes a cobrar.
    for (const vinculoId of [DEMO_IDS.vinculoA1, DEMO_IDS.vinculoA2, DEMO_IDS.vinculoA4]) {
      const criada = await criarAssinatura(
        executar,
        DONO_A,
        { vinculoId, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-12-01' },
        { agora: new Date('2026-12-01T15:00:00.000Z') },
      )
      expect(criada.ok).toBe(true)
    }

    const avisoSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // Rodada 1: limite de 1 item por execução com página de 1.
      const r1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date('2026-12-01T15:00:00.000Z'),
          limitePorPagina: 1,
          limiteItensPorExecucao: 1,
        }),
      )
      expect(r1).toMatchObject({ itensCriados: 1, truncado: true })
      expect(avisoSpy).toHaveBeenCalledTimes(1)
      const logTexto = String(avisoSpy.mock.calls[0]?.[0] ?? '')
      expect(logTexto).toContain('GERACAO_COBRANCAS_LIMITE_EXECUCAO')
      expect(logTexto).toContain(DEMO_IDS.espacoA)
      expect(logTexto).not.toContain('Clara')
      expect(logTexto).not.toContain('Gabriel')

      // Rodada 2 e 3: pula a já cobrada no SQL mesmo com maxPaginas = 1 e conclui todas as assinaturas.
      const r2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date('2026-12-01T15:00:00.000Z'),
          limitePorPagina: 1,
          maxPaginas: 1,
          limiteItensPorExecucao: 1,
        }),
      )
      expect(r2).toMatchObject({ assinaturasAvaliadas: 1, itensCriados: 1, truncado: true })

      const r3 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date('2026-12-01T15:00:00.000Z'),
          limitePorPagina: 1,
          maxPaginas: 1,
          limiteItensPorExecucao: 1,
        }),
      )
      expect(r3).toMatchObject({ assinaturasAvaliadas: 1, itensCriados: 1, truncado: false })

      const cobrancasMae = await banco.db
        .select()
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.maeA)))
      expect(cobrancasMae).toHaveLength(1)
      expect(cobrancasMae[0]!.valorTotalCentavos).toBe(36000)
    } finally {
      avisoSpy.mockRestore()
    }
  })

  it('troca de grupo em 15/11 após novembro gerado não cobra 11/2026 de novo e gera 12/2026 uma vez pela assinatura nova', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-10-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const assOriginal = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
        inicioEm: '2026-10-01',
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(assOriginal.ok).toBe(true)
    if (!assOriginal.ok) return

    // Em 01/11, a rotina gera 11/2026 vencendo em 10/11.
    const rNov = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-01T15:00:00.000Z'),
      }),
    )
    expect(rNov).toMatchObject({ cobrancasCriadas: 1, itensCriados: 1 })

    // Em 15/11, troca de grupo pelo serviço real (encerra vinculoA1, abre novo vínculo e grava pessoas.grupo_trocado).
    await manterGrupoDestinoAberto(banco)
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { novoGrupoId: DEMO_IDS.grupoHojeSemEquipe, data: '2026-11-15' },
      { agora: () => new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return
    const vinculoNovoId = troca.dados.vinculoNovo.id

    const sync = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T15:00:00.000Z'),
      }),
    )
    expect(sync.assinaturasTransferidas).toBe(1)

    const listaAssinaturas = await banco.db
      .select()
      .from(assinaturas)
      .where(and(eq(assinaturas.espacoId, DEMO_IDS.espacoA), eq(assinaturas.vinculoId, vinculoNovoId)))
    expect(listaAssinaturas).toHaveLength(1)
    const assNova = listaAssinaturas[0]!
    expect(assNova).toMatchObject({
      assinaturaAnteriorId: assOriginal.dados.id,
      origemCriacao: 'troca_grupo',
      cicloInicioEm: '2026-10-01',
      inicioEm: '2026-11-15',
    })

    // Em 15/11, a rotina NÃO pode cobrar 11/2026 de novo pela assinatura B.
    const rAposTroca = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T18:00:00.000Z'),
      }),
    )
    expect(rAposTroca).toMatchObject({ cobrancasCriadas: 0, itensCriados: 0, itensJaExistentes: 1 })

    const itensNov = await banco.db
      .select()
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.competencia, '2026-11-01')))
    expect(itensNov).toHaveLength(1)
    expect(itensNov[0]!.assinaturaId).toBe(assOriginal.dados.id)

    // Em 30/11 (10 dias antes de 10/12), dezembro sai uma única vez pela assinatura nova.
    const rDez = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-30T15:00:00.000Z'),
      }),
    )
    expect(rDez).toMatchObject({ cobrancasCriadas: 1, itensCriados: 1 })

    const itensDez = await banco.db
      .select({
        assinaturaId: cobrancaItens.assinaturaId,
        competencia: cobrancaItens.competencia,
        vencimento: cobrancas.vencimento,
      })
      .from(cobrancaItens)
      .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.competencia, '2026-12-01')))
    expect(itensDez).toEqual([
      { assinaturaId: assNova.id, competencia: '2026-12-01', vencimento: '2026-12-10' },
    ])
  })

  it('troca de grupo em plano anual preserva o ciclo original e só cobra 12 meses depois do início original', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-03-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const ofertaAnual = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Anual Sede',
        tipo: 'recorrente',
        periodicidade: 'anual',
        valorCentavos: 180000,
        valeDesde: '2026-01-01',
      },
      { agora: new Date('2026-03-01T15:00:00.000Z') },
    )
    expect(ofertaAnual.ok).toBe(true)
    if (!ofertaAnual.ok) return

    const assOriginal = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: ofertaAnual.dados.id,
        diaVencimento: 10,
        inicioEm: '2026-03-01',
      },
      { agora: new Date('2026-03-01T15:00:00.000Z') },
    )
    expect(assOriginal.ok).toBe(true)
    if (!assOriginal.ok) return

    // Em 01/03/2026 gera a primeira anuidade (03/2026).
    const rMar26 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-03-01T15:00:00.000Z'),
      }),
    )
    expect(rMar26.itensCriados).toBe(1)

    // Em 15/11/2026 troca de grupo pelo serviço real.
    await manterGrupoDestinoAberto(banco)
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { novoGrupoId: DEMO_IDS.grupoHojeSemEquipe, data: '2026-11-15' },
      { agora: () => new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return
    const sync = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T15:00:00.000Z'),
      }),
    )
    expect(sync.assinaturasTransferidas).toBe(1)

    // Em 15/11/2026 não pode cobrar nova anuidade.
    const rNov26 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T18:00:00.000Z'),
      }),
    )
    expect(rNov26.itensCriados).toBe(0)

    // Em 28/02/2027 (10 dias antes de 10/03/2027) gera 03/2027, 12 meses depois do ciclo original.
    const rMar27 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-02-28T15:00:00.000Z'),
      }),
    )
    expect(rMar27.itensCriados).toBe(1)

    const todosItens = await banco.db
      .select({ competencia: cobrancaItens.competencia, vencimento: cobrancas.vencimento, valor: cobrancaItens.valorCentavos })
      .from(cobrancaItens)
      .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
      .where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
      .orderBy(asc(cobrancaItens.competencia))
    expect(todosItens).toEqual([
      { competencia: '2026-03-01', vencimento: '2026-03-10', valor: 180000 },
      { competencia: '2027-03-01', vencimento: '2027-03-10', valor: 180000 },
    ])
  })

  it('troca de grupo com pacote de créditos transfere o saldo sem gerar cobrança nova do pacote', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const assCreditos = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaCreditosA,
        diaVencimento: 10,
        inicioEm: '2026-11-01',
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(assCreditos.ok).toBe(true)

    // Troca de grupo em 15/11 copia creditos_saldo = 10 para o vínculo novo.
    await manterGrupoDestinoAberto(banco)
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { novoGrupoId: DEMO_IDS.grupoHojeSemEquipe, data: '2026-11-15' },
      { agora: () => new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return
    const sync = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T15:00:00.000Z'),
      }),
    )
    expect(sync.assinaturasTransferidas).toBe(1)

    // Rodar rotina em 15/11 e em 01/12 não pode criar nenhuma cobrança nova pelo pacote copiado.
    const rNov = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T18:00:00.000Z'),
      }),
    )
    const rDez = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-01T15:00:00.000Z'),
      }),
    )
    expect(rNov.itensCriados).toBe(0)
    expect(rDez.itensCriados).toBe(0)

    const cobrancasFinais = await banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    expect(cobrancasFinais).toHaveLength(1)
  })

  it('troca de plano no meio do mês: mesma periodicidade não cobra o mês de novo; periodicidade diferente inicia novo ciclo; créditos cobra na troca', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-10-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    const mensalNova = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Mensal Avancado',
        tipo: 'recorrente',
        periodicidade: 'mensal',
        valorCentavos: 22000,
        valeDesde: '2026-01-01',
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    const anualOferta = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Anual Sede',
        tipo: 'recorrente',
        periodicidade: 'anual',
        valorCentavos: 180000,
        valeDesde: '2026-01-01',
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(mensalNova.ok && anualOferta.ok).toBe(true)
    if (!mensalNova.ok || !anualOferta.ok) return

    // Caso A: mensal -> mensal (mesma periodicidade) no meio de novembro.
    const assA = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA1, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-10-01' },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    // Caso B: mensal -> anual (periodicidade diferente) no meio de novembro.
    const assB = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA4, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-10-01' },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(assA.ok && assB.ok).toBe(true)
    if (!assA.ok || !assB.ok) return

    // Em 01/11 gera 11/2026 para ambas.
    const rNov1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-01T15:00:00.000Z'),
      }),
    )
    expect(rNov1.itensCriados).toBe(2)

    // Em 15/11: A troca mensal -> mensal; B troca mensal -> anual.
    const trocaA = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      assA.dados.id,
      { ofertaId: mensalNova.dados.id, data: '2026-11-15' },
      { agora: new Date('2026-11-15T15:00:00.000Z') },
    )
    const trocaB = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      assB.dados.id,
      { ofertaId: anualOferta.dados.id, data: '2026-11-15' },
      { agora: new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(trocaA.ok && trocaB.ok).toBe(true)
    if (!trocaA.ok || !trocaB.ok) return

    expect(trocaA.dados.assinaturaNova).toMatchObject({
      assinaturaAnteriorId: assA.dados.id,
      origemCriacao: 'troca_oferta',
      cicloInicioEm: '2026-10-01',
    })
    expect(trocaB.dados.assinaturaNova).toMatchObject({
      assinaturaAnteriorId: assB.dados.id,
      origemCriacao: 'troca_oferta',
      cicloInicioEm: '2026-11-15',
    })

    // Em 15/11: A (mensal -> mensal) NÃO cobra 11/2026 de novo; B (mensal -> anual) COBRA novo ciclo (R$ 1.800,00).
    const rNov15 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-15T18:00:00.000Z'),
      }),
    )
    expect(rNov15).toMatchObject({ itensCriados: 1, itensJaExistentes: 1 })

    const itensTrocaA = await banco.db
      .select()
      .from(cobrancaItens)
      .where(eq(cobrancaItens.assinaturaId, trocaA.dados.assinaturaNova.id))
    expect(itensTrocaA).toHaveLength(0)

    const itensTrocaB = await banco.db
      .select({ valor: cobrancaItens.valorCentavos, competencia: cobrancaItens.competencia, vencimento: cobrancas.vencimento })
      .from(cobrancaItens)
      .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
      .where(eq(cobrancaItens.assinaturaId, trocaB.dados.assinaturaNova.id))
    expect(itensTrocaB).toEqual([{ valor: 180000, competencia: '2026-11-01', vencimento: '2026-11-15' }])

    // Em 30/11: A gera 12/2026 no novo valor R$ 220,00.
    const rNov30 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-30T15:00:00.000Z'),
      }),
    )
    expect(rNov30.itensCriados).toBe(1)

    const itensTrocaADez = await banco.db
      .select({ valor: cobrancaItens.valorCentavos, competencia: cobrancaItens.competencia })
      .from(cobrancaItens)
      .where(eq(cobrancaItens.assinaturaId, trocaA.dados.assinaturaNova.id))
    expect(itensTrocaADez).toEqual([{ valor: 22000, competencia: '2026-12-01' }])

    // Caso C: troca de mensal para pacote de créditos no meio do mês gera a cobrança do pacote na hora da troca.
    const assC = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA2, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-10-01' },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(assC.ok).toBe(true)
    if (!assC.ok) return
    const trocaC = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      assC.dados.id,
      { ofertaId: DEMO_IDS.ofertaCreditosA, data: '2026-11-15' },
      { agora: new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(trocaC.ok).toBe(true)
    if (!trocaC.ok) return
    const itensTrocaC = await banco.db
      .select({ valor: cobrancaItens.valorCentavos, competencia: cobrancaItens.competencia, vencimento: cobrancas.vencimento })
      .from(cobrancaItens)
      .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
      .where(eq(cobrancaItens.assinaturaId, trocaC.dados.assinaturaNova.id))
    expect(itensTrocaC).toEqual([{ valor: 32000, competencia: '2026-11-01', vencimento: '2026-11-15' }])
  })

  it('pessoa com dois vínculos ativos legítimos continua gerando dois itens no mesmo mês', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-01T15:00:00.000Z') })
    await limparCobrancasEAssinaturasEspacoA(banco)
    const executar = criarExecutor(banco)

    // Mesma pessoa (filhoA1) em dois grupos ativos ao mesmo tempo, com duas assinaturas legítimas independentes.
    const segundoVinculoId = gerarId()
    await banco.db.insert(vinculos).values({
      id: segundoVinculoId,
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.filhoA1,
      grupoId: DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-11-01',
      fimEm: null,
    })

    const ass1 = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: DEMO_IDS.vinculoA1, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-11-01' },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    const ass2 = await criarAssinatura(
      executar,
      DONO_A,
      { vinculoId: segundoVinculoId, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10, inicioEm: '2026-11-01' },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(ass1.ok && ass2.ok).toBe(true)

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-11-01T15:00:00.000Z'),
      }),
    )
    expect(resumo).toMatchObject({ cobrancasCriadas: 1, itensCriados: 2 })

    const cobrancasMae = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.pagadorId, DEMO_IDS.maeA)))
    expect(cobrancasMae).toHaveLength(1)
    expect(cobrancasMae[0]!.valorTotalCentavos).toBe(36000)

    const itens = await banco.db
      .select()
      .from(cobrancaItens)
      .where(eq(cobrancaItens.cobrancaId, cobrancasMae[0]!.id))
    expect(itens).toHaveLength(2)
  })

  it('serializa duas execuções simultâneas no mesmo espaço sem duplicar itens nem quebrar a soma', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-06T15:00:00.000Z') })

    const [a, b] = await Promise.all([
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date('2026-12-06T15:00:00.000Z'),
        }),
      ),
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date('2026-12-06T15:00:00.000Z'),
        }),
      ),
    ])

    expect(a.itensCriados + b.itensCriados).toBe(2)
    expect(a.cobrancasCriadas + b.cobrancasCriadas).toBe(1)

    const itensDez = await banco.db
      .select()
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.competencia, '2026-12-01')))
    // 2 itens gerados agora (assinaturaA1 e assinaturaA2) + 1 item da assinaturaA3 semeado para lembretes (DIN.15).
    const itensAssinaturas = itensDez.filter((i) => i.assinaturaId !== null)
    expect(itensAssinaturas).toHaveLength(3)
  })

  it('integra a rotina diária no agendador, passa pela allowlist do Sentry e funciona via POST /api/demo/cobrancas/gerar', async () => {
    banco = await prepararBanco()
    const agoraDemo = new Date('2026-12-06T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraDemo })

    // Allowlist do Sentry aceita o novo tipo de tarefa e o novo segmento de rota.
    expect(normalizarCaminhoRota('/api/demo/cobrancas/gerar')).toBe('/api/demo/cobrancas/gerar')
    const eventoSentry = sanitizarEventoSentry({
      tags: { tipo_tarefa: TIPO_TAREFA_GERAR_COBRANCAS, rota: '/api/demo/cobrancas/gerar' },
    })
    expect(eventoSentry?.tags).toEqual({
      tipo_tarefa: TIPO_TAREFA_GERAR_COBRANCAS,
      rota: '/api/demo/cobrancas/gerar',
    })

    // 1. Disparo via rota de demonstração: exige papel dono (equipe recebe 403) e só existe em teste/desenvolvimento.
    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: agoraDemo, ambiente: 'teste' })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const resEquipe = await app.request(
      'http://localhost/api/demo/cobrancas/gerar',
      { method: 'POST', headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(resEquipe.status).toBe(403)

    const resDataInvalida = await app.request(
      'http://localhost/api/demo/cobrancas/gerar',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ data: '2026-02-30' }),
      },
      env,
    )
    expect(resDataInvalida.status).toBe(400)

    const resGerar = await app.request(
      'http://localhost/api/demo/cobrancas/gerar',
      { method: 'POST', headers: { Cookie: cookieDono } },
      env,
    )
    expect(resGerar.status).toBe(200)
    const corpoGerar = (await resGerar.json()) as { geracao: ResumoGeracaoCobrancasDto }
    expect(corpoGerar.geracao).toMatchObject({
      dataReferencia: '2026-12-06',
      cobrancasCriadas: 1,
      itensCriados: 2,
      truncado: false,
    })

    // Confere as cobranças dos dois irmãos de demonstração pela rota de listagem.
    const resLista = await app.request(
      `http://localhost/api/demo/cobrancas?pagadorId=${DEMO_IDS.maeA}`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resLista.status).toBe(200)
    const listaMae = (await resLista.json()) as { cobrancas: CobrancaDetalhadaDto[] }
    const cobrancaIrmaos = listaMae.cobrancas.find((c) => c.vencimento === '2026-12-10')
    expect(cobrancaIrmaos).toBeDefined()
    expect(cobrancaIrmaos?.valorTotalCentavos).toBe(34200)
    expect(cobrancaIrmaos?.itens).toHaveLength(2)

    // Segunda chamada no mesmo mês é idempotente.
    const resRepetida = await app.request(
      'http://localhost/api/demo/cobrancas/gerar',
      { method: 'POST', headers: { Cookie: cookieDono } },
      env,
    )
    expect(resRepetida.status).toBe(200)
    const corpoRepetida = (await resRepetida.json()) as { geracao: ResumoGeracaoCobrancasDto }
    expect(corpoRepetida.geracao.itensCriados).toBe(0)

    // Em produção, a rota de demonstração responde 404.
    const prod = await prepararAppHttp(banco, { agoraFixo: agoraDemo, ambiente: 'producao' })
    const resProd = await prod.app.request(
      'http://localhost/api/demo/cobrancas/gerar',
      { method: 'POST', headers: { Cookie: cookieDono } },
      prod.env,
    )
    expect(resProd.status).toBe(404)

    // 2. Execução completa pelo agendador diário (cria tarefa dinheiro.gerar_cobrancas para A e B e processa sob app_sistema).
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-12-06T09:00:00.000Z'),
    })
    expect(rodada.falharam).toBe(0)
    expect(rodada.desistiram).toBe(0)

    const tarefasGerar = await banco.db
      .select()
      .from(tarefas)
      .where(
        and(
          eq(tarefas.tipo, TIPO_TAREFA_GERAR_COBRANCAS),
          eq(tarefas.chaveIdempotencia, `${TIPO_TAREFA_GERAR_COBRANCAS}:2026-12-06`),
        ),
      )
      .orderBy(asc(tarefas.espacoId))
    expect(tarefasGerar).toHaveLength(2)
    expect(tarefasGerar.every((t) => t.situacao === 'feita')).toBe(true)
    expect(tarefasGerar.map((t) => t.chaveIdempotencia)).toEqual([
      `${TIPO_TAREFA_GERAR_COBRANCAS}:2026-12-06`,
      `${TIPO_TAREFA_GERAR_COBRANCAS}:2026-12-06`,
    ])

    // Espaço B também teve sua cobrança mensal gerada pelo agendador.
    const cobrancasBDez = await banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoB), eq(cobrancas.vencimento, '2026-12-10')))
    expect(cobrancasBDez).toHaveLength(1)
    expect(cobrancasBDez[0]!.valorTotalCentavos).toBe(16000)

    // Defesa em profundidade: com o bloco dinheiro desligado, a geração direta não avalia nem grava nada.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const desligado = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-05T15:00:00.000Z'),
      }),
    )
    expect(desligado).toMatchObject({
      assinaturasAvaliadas: 0,
      cobrancasCriadas: 0,
      itensCriados: 0,
    })
  })
})
