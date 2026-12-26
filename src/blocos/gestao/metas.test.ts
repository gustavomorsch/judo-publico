import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { INDICADORES_PRODUCAO, type Indicador } from '../../indicadores/index.ts'
import {
  formatarResumoRitmoMeta,
  mensagemPrazoFluxoMensal,
  type MetaCalculadaDto,
  type RespostaMetasDto,
} from '../../lib/metas.ts'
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
  pausas,
  recebimentos,
  registrarRecebimento,
} from '../dinheiro/index.ts'
import { espacos, eventos, gerarId } from '../nucleo/index.ts'
import { presencas, presencasLigacoes } from '../presenca/index.ts'
import {
  atualizarMeta,
  calcularIndicadores,
  criarMeta,
  listarMetas,
  metas,
  obterRealizadoContraMetas,
  TIPOS_EVENTO_META,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-15T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const MEMBRO_AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const MEMBRO_AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function limparMetas(banco: BancoTeste) {
  await banco.db.delete(metas)
}

function criarIndicadorSintetico(opcoes: {
  id: string
  bloco: 'pessoas' | 'dinheiro' | 'presenca'
  nome: string
  unidade: 'numero' | 'centavos' | 'percentual'
  sentidoBom: 'subir' | 'descer'
  calcular: Indicador['calcular']
}): Indicador {
  return {
    id: opcoes.id,
    bloco: opcoes.bloco,
    nome: () => opcoes.nome,
    unidade: opcoes.unidade,
    sentidoBom: opcoes.sentidoBom,
    papelMinimo: 'dono',
    calcular: opcoes.calcular,
  }
}

async function prepararAppHttp(
  banco: BancoTeste,
  agoraFixo: Date,
  indicadores: readonly Indicador[] = INDICADORES_PRODUCAO,
) {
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
    indicadores,
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_ges4' }), { status: 200 })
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
    let cookieHeader = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })

    if (espacoId) {
      const sel = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(sel.status).toBe(200)
      const setEspaco = sel.headers.get('set-cookie')
      if (setEspaco) cookieHeader = `${cookieHeader}; ${setEspaco.split(';')[0]}`
    }
    return cookieHeader
  }

  return { app, env, autenticar }
}

let banco: BancoTeste | undefined

afterEach(async () => {
  await banco?.fechar()
  banco = undefined
})

describe('GES.4 Metas com ritmo (PGlite + HTTP + RLS)', () => {
  it('CA1 e CA2: dono cria meta de 220 clientes ativos até 31/03/2027, calcula ritmo necessário e marca "abaixo_do_ritmo" com 4 no mês contra 6 necessários', async () => {
    const agoraFimDezembro = new Date('2026-12-31T15:00:00.000Z')
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraFimDezembro })
    await limparMetas(banco)

    const indicadorAtivos = criarIndicadorSintetico({
      id: 'pessoas.clientes_ativos',
      bloco: 'pessoas',
      nome: 'Clientes ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      async calcular(_ctx, periodo) {
        return periodo.dataReferencia === '2026-12-01' ? 198 : 202
      },
    })

    const { app, env, autenticar } = await prepararAppHttp(banco, agoraFimDezembro, [indicadorAtivos])
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const respostaCriar = await app.request(
      'http://localhost/api/metas',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          indicadorId: 'pessoas.clientes_ativos',
          valorAlvo: 220,
          inicio: '2026-12-01',
          fim: '2027-03-31',
        }),
      },
      env,
    )

    expect(respostaCriar.status).toBe(201)
    expect(respostaCriar.headers.get('cache-control')).toBe('no-store')
    const criada = (await respostaCriar.json()) as MetaCalculadaDto
    expect(criada.valorInicial).toBe(198)
    expect(criada.valorAtual).toBe(202)
    expect(criada.valorAlvo).toBe(220)
    expect(criada.faltam).toBe(18)
    expect(criada.ritmoNecessario).toBeCloseTo(6, 6)
    expect(criada.ritmoAtual).toBeCloseTo(4, 6)
    expect(criada.situacao).toBe('abaixo_do_ritmo')

    // Evento gravado na mesma transação, sem dado pessoal e restrito a dono/rahz.
    const eventosDono = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_META.criada)),
    )
    expect(eventosDono).toHaveLength(1)
    expect(eventosDono[0]?.alvoId).toBe(criada.id)

    const eventosEquipe = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_META.criada)),
    )
    expect(eventosEquipe).toEqual([])
  })

  it('CA4: meta de "em atraso" (sentido descer) usando o catálogo real mostra "no_ritmo" após recebimentos reduzirem o saldo atrasado', async () => {
    banco = await prepararBanco()
    const dataCriacao = new Date('2026-06-15T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: dataCriacao })
    await limparMetas(banco)

    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // Cria a meta de dinheiro.em_atraso com o valor real do seed no dia da criação.
    const criada = await criarMeta(
      executar,
      DONO_A,
      {
        indicadorId: 'dinheiro.em_atraso',
        valorAlvo: 10_000,
        fim: '2026-09-15',
      },
      { indicadores: INDICADORES_PRODUCAO, agora: () => dataCriacao },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    expect(criada.dados.valorInicial).toBeGreaterThan(20_000)
    const inicial = criada.dados.valorInicial!

    // Quita cobranças que já estavam vencidas ou venceriam no intervalo, deixando só cobrancaLembreteDepoisA (R$ 150,00) em atraso.
    const cobrancasAQuitar = [
      { id: DEMO_IDS.cobrancaAtrasoAntigoA, valor: 32_400 },
      { id: DEMO_IDS.cobrancaAtrasoA, valor: 12_000 },
      { id: DEMO_IDS.cobrancaParcialA, valor: 6_200 },
      { id: DEMO_IDS.cobrancaLembreteAntesA, valor: 18_000 },
      { id: DEMO_IDS.cobrancaParcelaA1, valor: 10_000 },
    ]
    await banco.db.transaction(async (tx) => {
      for (const item of cobrancasAQuitar) {
        await tx.insert(recebimentos).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: item.id,
          valorCentavos: item.valor,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          recebidoEm: new Date('2026-07-10T15:00:00.000Z'),
          registradoPor: DEMO_IDS.donoA,
        })
        await tx
          .update(cobrancas)
          .set({ situacao: 'paga' })
          .where(eq(cobrancas.id, item.id))
      }
    })

    // Um mês depois, em 15/07/2026, o atraso real cai para R$ 150,00 e a meta fica no ritmo.
    const umMesDepois = new Date('2026-07-15T15:00:00.000Z')
    const listagem = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => umMesDepois,
    })
    expect(listagem.ok).toBe(true)
    if (!listagem.ok) return
    const metaAtraso = listagem.dados.metas.find((m) => m.indicadorId === 'dinheiro.em_atraso')
    expect(metaAtraso).toBeDefined()
    expect(metaAtraso!.valorInicial).toBe(inicial)
    expect(metaAtraso!.valorAtual).toBe(15_000)
    expect(metaAtraso!.valorAtual!).toBeLessThan(inicial)
    expect(metaAtraso!.situacao).toBe('no_ritmo')
  })

  it('CA3 (serviço): obterRealizadoContraMetas devolve realizado contra a meta filtrado por indicadores e recusa equipe com 403', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })

    const executarLeitura = criarExecutorLeitura(banco)

    const negadoEquipe = await obterRealizadoContraMetas(executarLeitura, EQUIPE_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_BASE,
    })
    expect(negadoEquipe).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' })

    const filtrado = await obterRealizadoContraMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      indicadorIds: ['pessoas.clientes_ativos'],
      agora: () => AGORA_BASE,
    })
    expect(filtrado.ok).toBe(true)
    if (!filtrado.ok) return
    expect(filtrado.dados.itens).toHaveLength(1)
    expect(filtrado.dados.itens[0]).toMatchObject({
      indicadorId: 'pessoas.clientes_ativos',
      valorAlvo: 22,
      situacao: 'abaixo_do_ritmo',
      disponibilidade: 'disponivel',
    })
    expect(filtrado.dados.itens[0]?.valorAtual).toBeTypeOf('number')

    // Confirma que o seed de demonstração tem pelo menos uma meta no ritmo e uma abaixo no espaço A.
    const todasA = await obterRealizadoContraMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_BASE,
    })
    expect(todasA.ok).toBe(true)
    if (!todasA.ok) return
    const situacoes = todasA.dados.itens.map((item) => item.situacao)
    expect(situacoes).toContain('no_ritmo')
    expect(situacoes).toContain('abaixo_do_ritmo')
  })

  it('trata casos de borda no banco: atingida, igual ao alvo, prazo vencido, último mês, bloco desligado e indicador fora do catálogo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    await limparMetas(banco)

    const calcularDinheiro = vi.fn(async () => 50_000)
    const indicadoresTeste: Indicador[] = [
      criarIndicadorSintetico({
        id: 'pessoas.clientes_ativos',
        bloco: 'pessoas',
        nome: 'Clientes ativos',
        unidade: 'numero',
        sentidoBom: 'subir',
        calcular: async () => 50,
      }),
      criarIndicadorSintetico({
        id: 'presenca.frequencia_media',
        bloco: 'presenca',
        nome: 'Frequência média',
        unidade: 'percentual',
        sentidoBom: 'subir',
        calcular: async () => 85,
      }),
      criarIndicadorSintetico({
        id: 'dinheiro.em_atraso',
        bloco: 'dinheiro',
        nome: 'Em atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        calcular: calcularDinheiro,
      }),
    ]

    // Insere metas diretamente para exercitar cada caso de borda sem depender do dia atual.
    await banco.db.insert(metas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'pessoas.clientes_ativos',
        inicio: '2026-10-01',
        fim: '2026-11-30', // prazo vencido em 2026-12-15
        valorInicial: 30,
        valorAlvo: 60,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'presenca.frequencia_media',
        inicio: '2026-12-01',
        fim: '2026-12-15', // último dia e valorAtual === valorAlvo (85 === 85)
        valorInicial: 70,
        valorAlvo: 85,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'dinheiro.em_atraso',
        inicio: '2026-12-01',
        fim: '2027-03-31',
        valorInicial: 100_000,
        valorAlvo: 20_000,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'legado.removido',
        inicio: '2026-12-01',
        fim: '2027-03-31',
        valorInicial: 10,
        valorAlvo: 20,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
    ])

    // Desliga o bloco dinheiro do espaço A para testar bloco_desligado sem chamar calcular().
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas', 'presenca'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    const listagem = await listarMetas(executarLeitura, DONO_A, {
      indicadores: indicadoresTeste,
      agora: () => AGORA_BASE,
    })
    expect(listagem.ok).toBe(true)
    if (!listagem.ok) return

    const porId = new Map(listagem.dados.metas.map((m) => [m.indicadorId, m]))
    expect(porId.get('pessoas.clientes_ativos')).toMatchObject({
      situacao: 'prazo_vencido',
      ritmoNecessario: null,
      periodosRestantes: 0,
      faltam: 10,
    })
    expect(porId.get('presenca.frequencia_media')).toMatchObject({
      situacao: 'atingida',
      valorAtual: 85,
      valorAlvo: 85,
      faltam: 0,
      percentualConcluido: 100,
    })
    expect(porId.get('dinheiro.em_atraso')).toMatchObject({
      disponibilidade: 'bloco_desligado',
      situacao: 'indisponivel',
      valorAtual: null,
    })
    expect(calcularDinheiro).not.toHaveBeenCalled()

    const foraCatalogo = porId.get('legado.removido')
    expect(foraCatalogo).toMatchObject({
      disponibilidade: 'fora_do_catalogo',
      situacao: 'indisponivel',
      unidade: null,
      valorAtual: null,
    })

    // Ainda permite encerrar a meta de indicador que saiu do catálogo.
    const encerrada = await atualizarMeta(
      executar,
      DONO_A,
      foraCatalogo!.id,
      { ativa: false },
      { indicadores: indicadoresTeste, agora: () => AGORA_BASE },
    )
    expect(encerrada.ok).toBe(true)
    if (encerrada.ok) {
      expect(encerrada.dados.ativa).toBe(false)
    }

    // Recusa criar nova meta para indicador de bloco desligado.
    const tentativaBlocoDesligado = await criarMeta(
      executar,
      DONO_A,
      { indicadorId: 'dinheiro.em_atraso', valorAlvo: 10_000, fim: '2027-03-31' },
      { indicadores: indicadoresTeste, agora: () => AGORA_BASE },
    )
    expect(tentativaBlocoDesligado).toMatchObject({ ok: false, status: 409, code: 'BLOCK_DISABLED' })
  })

  it('revisão itens 3 e 4: recusa dinheiro.recebido com prazo em outro mês, avalia meta encerrada na data fim (atingida em 31/12 continua atingida em 02/01) e separa o cache por período', async () => {
    const agoraDezembro = new Date('2026-12-20T15:00:00.000Z')
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraDezembro })
    await limparMetas(banco)

    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // Recusa criar dinheiro.recebido com prazo em outro mês (janeiro/2027).
    const recusadaCriar = await criarMeta(
      executar,
      DONO_A,
      { indicadorId: 'dinheiro.recebido', valorAlvo: 50_000, fim: '2027-01-31' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(recusadaCriar).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemPrazoFluxoMensal('Recebido'),
    })

    // Registra recebimento real em dezembro para garantir meta atingida em 31/12/2026.
    await banco.db.insert(recebimentos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: DEMO_IDS.cobrancaAtrasoA,
      valorCentavos: 12_000,
      taxaCentavos: 0,
      forma: 'pix',
      origem: 'manual',
      recebidoEm: new Date('2026-12-20T14:00:00.000Z'),
      registradoPor: DEMO_IDS.donoA,
    })

    // Cria meta de dinheiro.recebido no dia 20/12 até 31/12 com alvo já alcançado em dezembro.
    const criada = await criarMeta(
      executar,
      DONO_A,
      { indicadorId: 'dinheiro.recebido', valorAlvo: 30_000, fim: '2026-12-31' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    expect(criada.dados.situacao).toBe('atingida')
    expect(criada.dados.valorAtual).toBeGreaterThanOrEqual(30_000)

    // Recusa editar prazo de dinheiro.recebido para outro mês.
    const recusadaEditar = await atualizarMeta(
      executar,
      DONO_A,
      criada.dados.id,
      { fim: '2027-01-15' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(recusadaEditar).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemPrazoFluxoMensal('Recebido'),
    })

    // Consultada em 02/01/2027 (hoje > fim): avalia em 2026-12-31 e continua atingida;
    // indicadoresDisponiveis consulta janeiro/2027 (R$ 0,00) provando cache separado por período.
    const doisDeJaneiro = new Date('2027-01-02T15:00:00.000Z')
    const listagemJaneiro = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => doisDeJaneiro,
    })
    expect(listagemJaneiro.ok).toBe(true)
    if (!listagemJaneiro.ok) return

    const metaDezembro = listagemJaneiro.dados.metas.find((m) => m.id === criada.dados.id)
    expect(metaDezembro).toBeDefined()
    expect(metaDezembro!.situacao).toBe('atingida')
    expect(metaDezembro!.valorAtual).toBeGreaterThanOrEqual(30_000)
    expect(metaDezembro!.semHistoricoNoPrazo).toBe(false)

    const recebidoEmJaneiro = listagemJaneiro.dados.indicadoresDisponiveis.find(
      (ind) => ind.id === 'dinheiro.recebido',
    )
    expect(recebidoEmJaneiro?.valorAtual).toBe(0)

    // Indicador sem histórico retroativo (dinheiro.em_atraso) com hoje > fim marca semHistoricoNoPrazo e avisa no texto.
    await banco.db.insert(metas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      indicadorId: 'dinheiro.em_atraso',
      inicio: '2026-12-01',
      fim: '2026-12-31',
      valorInicial: 150_000,
      valorAlvo: 10_000,
      ativa: true,
      criadoPor: DEMO_IDS.donoA,
    })
    const listagemComAtraso = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => doisDeJaneiro,
    })
    expect(listagemComAtraso.ok).toBe(true)
    if (!listagemComAtraso.ok) return
    const metaAtrasoEncerrada = listagemComAtraso.dados.metas.find(
      (m) => m.indicadorId === 'dinheiro.em_atraso',
    )
    expect(metaAtrasoEncerrada?.semHistoricoNoPrazo).toBe(true)
    expect(formatarResumoRitmoMeta(metaAtrasoEncerrada!)).toContain('não guarda histórico da data final')
  })

  it('rodada 2 item 1: meta vencida no dia 20 não muda com fatos posteriores (recebido, pagos até o vencimento, compromissos com marcação e frequência média) e painel do mês fechado mantém o valor cheio', async () => {
    const inicioDezembro = new Date('2026-12-01T15:00:00.000Z')
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: inicioDezembro })
    await limparMetas(banco)

    // Limpa financeiro e presença do espaço A (em transação pelo gatilho deferido de cobranca_itens).
    await banco.db.transaction(async (tx) => {
      await tx.delete(acordos).where(eq(acordos.espacoId, DEMO_IDS.espacoA))
      await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
      await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
      await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
      await tx.delete(pausas).where(eq(pausas.espacoId, DEMO_IDS.espacoA))
      await tx.delete(assinaturas).where(eq(assinaturas.espacoId, DEMO_IDS.espacoA))
    })
    await banco.db.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, DEMO_IDS.espacoA))
    await banco.db.delete(presencas).where(eq(presencas.espacoId, DEMO_IDS.espacoA))
    await banco.db.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA))

    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // --- 1) dinheiro.recebido: 1000 em 05/12 e 6000 em 28/12, alvo 5000, prazo 20/12 ---
    const cob05 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-05',
        itens: [{ descricao: 'Parcela 05/12', competencia: '2026-12-01', valorCentavos: 1_000 }],
      },
      { agora: inicioDezembro },
    )
    expect(cob05.ok).toBe(true)
    if (!cob05.ok) return
    const rec05 = await registrarRecebimento(
      executar,
      DONO_A,
      cob05.dados.id,
      { valorCentavos: 1_000, forma: 'pix', recebidoEm: '2026-12-05T15:00:00.000Z' },
      { agora: inicioDezembro },
    )
    expect(rec05.ok).toBe(true)

    const cob28 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-12-28',
        itens: [{ descricao: 'Parcela 28/12', competencia: '2026-12-01', valorCentavos: 6_000 }],
      },
      { agora: inicioDezembro },
    )
    expect(cob28.ok).toBe(true)
    if (!cob28.ok) return
    const rec28 = await registrarRecebimento(
      executar,
      DONO_A,
      cob28.dados.id,
      { valorCentavos: 6_000, forma: 'pix', recebidoEm: '2026-12-28T15:00:00.000Z' },
      { agora: new Date('2026-12-28T15:00:00.000Z') },
    )
    expect(rec28.ok).toBe(true)

    await banco.db.insert(metas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      indicadorId: 'dinheiro.recebido',
      inicio: '2026-12-01',
      fim: '2026-12-20',
      valorInicial: 0,
      valorAlvo: 5_000,
      ativa: true,
      criadoPor: DEMO_IDS.donoA,
    })

    // Em 28/12 e em 05/01 a meta vencida em 20/12 continua prazo_vencido com 1000.
    const dia28Dez = new Date('2026-12-28T15:00:00.000Z')
    const lista28 = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia28Dez,
    })
    expect(lista28.ok).toBe(true)
    if (!lista28.ok) return
    const metaRec28 = lista28.dados.metas.find((m) => m.indicadorId === 'dinheiro.recebido')
    expect(metaRec28).toMatchObject({ situacao: 'prazo_vencido', valorAtual: 1_000 })
    // periodoAtual das metas em curso e indicadoresDisponiveis continua no mês inteiro (7000).
    const dispRec28 = lista28.dados.indicadoresDisponiveis.find((i) => i.id === 'dinheiro.recebido')
    expect(dispRec28?.valorAtual).toBe(7_000)

    const dia05Jan = new Date('2027-01-05T15:00:00.000Z')
    const lista05Jan = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia05Jan,
    })
    expect(lista05Jan.ok).toBe(true)
    if (!lista05Jan.ok) return
    const metaRec05Jan = lista05Jan.dados.metas.find((m) => m.indicadorId === 'dinheiro.recebido')
    expect(metaRec05Jan).toMatchObject({ situacao: 'prazo_vencido', valorAtual: 1_000 })

    // --- 2) dinheiro.pagos_ate_vencimento com prazo 20/12 ---
    // Limpa cobranças anteriores para isolar o cálculo exato de pagos até o vencimento.
    await banco.db.transaction(async (tx) => {
      await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
      await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
      await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    })

    // Cobrança A: vence 10/12, em aberto (entra no denominador em 20/12).
    const cobAberta10 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Vence 10/12 aberta', competencia: '2026-12-01', valorCentavos: 10_000 }],
      },
      { agora: inicioDezembro },
    )
    expect(cobAberta10.ok).toBe(true)

    // Cobrança B: vence 25/12 (depois do dia 20), paga ADIANTADA em 10/12 (antes do dia 20).
    // Deve contar igual no dia 20 e no dia 21 (1 paga no prazo de 2 = 50%).
    const cobAdiantada25 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-25',
        itens: [{ descricao: 'Vence 25/12 paga 10/12', competencia: '2026-12-01', valorCentavos: 12_000 }],
      },
      { agora: inicioDezembro },
    )
    expect(cobAdiantada25.ok).toBe(true)
    if (!cobAdiantada25.ok) return
    await registrarRecebimento(
      executar,
      DONO_A,
      cobAdiantada25.dados.id,
      { valorCentavos: 12_000, forma: 'pix', recebidoEm: '2026-12-10T15:00:00.000Z' },
      { agora: inicioDezembro },
    )

    // Cobrança C: vence 26/12 (depois do dia 20) e paga em 22/12 (depois do dia 20).
    // Não pode mudar o resultado do dia 20 nem da meta vencida em 20/12.
    const cobDepois26 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-12-26',
        itens: [{ descricao: 'Vence 26/12 paga 22/12', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: inicioDezembro },
    )
    expect(cobDepois26.ok).toBe(true)
    if (!cobDepois26.ok) return
    await registrarRecebimento(
      executar,
      DONO_A,
      cobDepois26.dados.id,
      { valorCentavos: 15_000, forma: 'pix', recebidoEm: '2026-12-22T15:00:00.000Z' },
      { agora: new Date('2026-12-22T15:00:00.000Z') },
    )

    // --- 3) compromissos com marcação e frequência média com prazo 20/12 ---
    const comp10 = gerarId()
    const comp15 = gerarId()
    const comp22 = gerarId()
    await banco.db.insert(compromissos).values([
      {
        id: comp10,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: '2026-12-10',
        horaInicio: '17:00',
        duracaoMin: 60,
        tipo: 'grupo',
        situacao: 'realizada',
      },
      {
        id: comp15,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: '2026-12-15',
        horaInicio: '17:00',
        duracaoMin: 60,
        tipo: 'grupo',
        situacao: 'prevista',
      },
      // Compromisso em 22/12 (depois do prazo 20/12): não pode alterar as metas vencidas.
      {
        id: comp22,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: '2026-12-22',
        horaInicio: '17:00',
        duracaoMin: 60,
        tipo: 'grupo',
        situacao: 'realizada',
      },
    ])
    await banco.db.insert(presencas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: comp10,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-10T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: comp10,
        pessoaId: DEMO_IDS.filhoA2,
        situacao: 'falta',
        marcadoEm: new Date('2026-12-10T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: comp22,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-22T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: comp22,
        pessoaId: DEMO_IDS.filhoA2,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-22T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
    ])

    await banco.db.insert(metas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'dinheiro.pagos_ate_vencimento',
        inicio: '2026-12-01',
        fim: '2026-12-20',
        valorInicial: 40,
        valorAlvo: 80,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'presenca.compromissos_com_presenca',
        inicio: '2026-12-01',
        fim: '2026-12-20',
        valorInicial: 40,
        valorAlvo: 90,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        indicadorId: 'presenca.frequencia_media',
        inicio: '2026-12-01',
        fim: '2026-12-20',
        valorInicial: 40,
        valorAlvo: 90,
        ativa: true,
        criadoPor: DEMO_IDS.donoA,
      },
    ])

    // No dia 20/12: pagos_ate_vencimento = 50% (cobrança B adiantada conta; cobrança C paga em 22/12 não conta).
    const dia20Dez = new Date('2026-12-20T22:00:00.000Z')
    const listaDia20 = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia20Dez,
    })
    expect(listaDia20.ok).toBe(true)
    if (!listaDia20.ok) return
    const porId20 = new Map(listaDia20.dados.metas.map((m) => [m.indicadorId, m]))
    expect(porId20.get('dinheiro.pagos_ate_vencimento')?.valorAtual).toBe(50)

    // No dia 21/12 (pós-prazo): pagos_ate_vencimento continua exatamente 50% (mesmo resultado do dia 20),
    // e compromissos_com_presenca / frequencia_media continuam em 50% (ignorando o evento de 22/12).
    const dia21Dez = new Date('2026-12-21T15:00:00.000Z')
    const listaDia21 = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia21Dez,
    })
    expect(listaDia21.ok).toBe(true)
    if (!listaDia21.ok) return
    const porId21 = new Map(listaDia21.dados.metas.map((m) => [m.indicadorId, m]))
    expect(porId21.get('dinheiro.pagos_ate_vencimento')).toMatchObject({
      situacao: 'prazo_vencido',
      valorAtual: 50,
    })

    // Em 28/12 (já após 22/12 e 26/12): nenhuma meta vencida muda com os fatos posteriores ao dia 20.
    const listaDia28 = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia28Dez,
    })
    expect(listaDia28.ok).toBe(true)
    if (!listaDia28.ok) return
    const porId28 = new Map(listaDia28.dados.metas.map((m) => [m.indicadorId, m]))
    expect(porId28.get('dinheiro.pagos_ate_vencimento')).toMatchObject({
      situacao: 'prazo_vencido',
      valorAtual: 50,
    })
    expect(porId28.get('presenca.compromissos_com_presenca')).toMatchObject({
      situacao: 'prazo_vencido',
      valorAtual: 50,
    })
    expect(porId28.get('presenca.frequencia_media')).toMatchObject({
      situacao: 'prazo_vencido',
      valorAtual: 50,
    })

    // Painel de mês fechado (2026-12 consultado em 2027-01) mantém o valor cheio do mês inteiro:
    // pagos_ate_vencimento = 2/3 (67%), compromissos_com_presenca = 2/3 (67%), frequencia_media = 3/4 (75%).
    const painelFechado = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => dia05Jan,
    })
    expect(painelFechado.ok).toBe(true)
    if (!painelFechado.ok) return
    const mapaPainel = new Map(painelFechado.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaPainel.get('dinheiro.pagos_ate_vencimento')).toBe(67)
    expect(mapaPainel.get('presenca.compromissos_com_presenca')).toBe(67)
    expect(mapaPainel.get('presenca.frequencia_media')).toBe(75)
  })

  it('GES.3 + GES.4: aceita pessoas.entradas dentro do mês, recusa prazo em outro mês com o nome do indicador e recusa pessoas.saidas e retencao.em_risco (400 e fora da escolha)', async () => {
    const agoraDezembro = new Date('2026-12-15T15:00:00.000Z')
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraDezembro })
    await limparMetas(banco)

    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // pessoas.entradas aparece em indicadoresDisponiveis como fluxo_mensal; saidas e em_risco não aparecem.
    const listagemInicial = await listarMetas(executarLeitura, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => agoraDezembro,
    })
    expect(listagemInicial.ok).toBe(true)
    if (!listagemInicial.ok) return

    const idsDisponiveis = listagemInicial.dados.indicadoresDisponiveis.map((i) => i.id)
    expect(idsDisponiveis).toContain('pessoas.entradas')
    expect(idsDisponiveis).not.toContain('pessoas.saidas')
    expect(idsDisponiveis).not.toContain('retencao.em_risco')

    const infoEntradas = listagemInicial.dados.indicadoresDisponiveis.find(
      (i) => i.id === 'pessoas.entradas',
    )
    expect(infoEntradas?.tipoRitmo).toBe('fluxo_mensal')
    const nomeEntradas = infoEntradas!.nome

    // Cria meta de pessoas.entradas dentro do mês.
    const criadaEntradas = await criarMeta(
      executar,
      DONO_A,
      { indicadorId: 'pessoas.entradas', valorAlvo: 12, fim: '2026-12-31' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(criadaEntradas.ok).toBe(true)
    if (!criadaEntradas.ok) return
    expect(criadaEntradas.dados.tipoRitmo).toBe('fluxo_mensal')
    expect(criadaEntradas.dados.unidadeRitmo).toBe('semana')

    // Recusa editar prazo de pessoas.entradas para outro mês usando o nome real do indicador.
    const editadaForaMes = await atualizarMeta(
      executar,
      DONO_A,
      criadaEntradas.dados.id,
      { fim: '2027-01-31' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(editadaForaMes).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemPrazoFluxoMensal(nomeEntradas),
    })

    // Encerra a meta para testar recusa na criação fora do mês.
    await atualizarMeta(
      executar,
      DONO_A,
      criadaEntradas.dados.id,
      { ativa: false },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )

    const criadaForaMes = await criarMeta(
      executar,
      DONO_A,
      { indicadorId: 'pessoas.entradas', valorAlvo: 12, fim: '2027-01-31' },
      { indicadores: INDICADORES_PRODUCAO, agora: () => agoraDezembro },
    )
    expect(criadaForaMes).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemPrazoFluxoMensal(nomeEntradas),
    })

    // API HTTP também recusa pessoas.saidas e retencao.em_risco com 400.
    const { app, env, autenticar } = await prepararAppHttp(banco, agoraDezembro)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    for (const indicadorId of ['pessoas.saidas', 'retencao.em_risco']) {
      const resp = await app.request(
        'http://localhost/api/metas',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
          body: JSON.stringify({ indicadorId, valorAlvo: 3, fim: '2026-12-31' }),
        },
        env,
      )
      expect(resp.status).toBe(400)
    }
  })

  it('isola metas entre os quatro usuários (equipe recebe 403 e 0 linhas no banco; dono B recebe 404 ao editar meta de A; membro dos dois só vê o espaço ativo)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })

    const { app, env, autenticar } = await prepararAppHttp(banco, AGORA_BASE)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const cookieAmbosB = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoB)

    // Equipe recebe 403 em GET, POST e PATCH.
    const getEquipe = await app.request('http://localhost/api/metas', { headers: { Cookie: cookieEquipeA } }, env)
    expect(getEquipe.status).toBe(403)
    const postEquipe = await app.request(
      'http://localhost/api/metas',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipeA },
        body: JSON.stringify({ indicadorId: 'presenca.frequencia_media', valorAlvo: 85, fim: '2027-03-31' }),
      },
      env,
    )
    expect(postEquipe.status).toBe(403)
    const patchEquipe = await app.request(
      `http://localhost/api/metas/${DEMO_IDS.metaAbaixoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipeA },
        body: JSON.stringify({ valorAlvo: 50 }),
      },
      env,
    )
    expect(patchEquipe.status).toBe(403)

    // No banco, RLS devolve 0 linhas para equipe e bloqueia INSERT/UPDATE.
    const leituraEquipeBanco = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select().from(metas),
    )
    expect(leituraEquipeBanco).toEqual([])

    // Dono B não enxerga metas de A e recebe 404 ao tentar editar meta de A.
    const getDonoB = await app.request('http://localhost/api/metas', { headers: { Cookie: cookieDonoB } }, env)
    expect(getDonoB.status).toBe(200)
    const corpoB = (await getDonoB.json()) as RespostaMetasDto
    expect(corpoB.metas.every((m) => m.espacoId === DEMO_IDS.espacoB)).toBe(true)

    const patchCruzado = await app.request(
      `http://localhost/api/metas/${DEMO_IDS.metaAbaixoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoB },
        body: JSON.stringify({ valorAlvo: 999 }),
      },
      env,
    )
    expect(patchCruzado.status).toBe(404)

    // Membro dos dois espaços com B ativo só vê metas de B (nunca de A).
    const getAmbosB = await app.request('http://localhost/api/metas', { headers: { Cookie: cookieAmbosB } }, env)
    expect(getAmbosB.status).toBe(200)
    const corpoAmbosB = (await getAmbosB.json()) as RespostaMetasDto
    expect(corpoAmbosB.metas.length).toBeGreaterThan(0)
    expect(corpoAmbosB.metas.every((m) => m.espacoId === DEMO_IDS.espacoB)).toBe(true)

    // Dono A edita meta existente e conflito 409 impede duplicar meta ativa do mesmo indicador.
    const dup = await app.request(
      'http://localhost/api/metas',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({ indicadorId: 'pessoas.clientes_ativos', valorAlvo: 250, fim: '2027-03-31' }),
      },
      env,
    )
    expect(dup.status).toBe(409)

    const editada = await app.request(
      `http://localhost/api/metas/${DEMO_IDS.metaAbaixoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({ valorAlvo: 30, fim: '2027-06-30' }),
      },
      env,
    )
    expect(editada.status).toBe(200)
    const metaEditada = (await editada.json()) as MetaCalculadaDto
    expect(metaEditada.valorAlvo).toBe(30)
    expect(metaEditada.fim).toBe('2027-06-30')

    // Membro dos dois espaços trocando entre A e B respeita o espaço ativo.
    const linhasAmbosA = await comTransacaoLeituraNoBanco(banco.db, MEMBRO_AMBOS_A, (tx) =>
      tx.select({ espacoId: metas.espacoId }).from(metas),
    )
    const linhasAmbosB = await comTransacaoLeituraNoBanco(banco.db, MEMBRO_AMBOS_B, (tx) =>
      tx.select({ espacoId: metas.espacoId }).from(metas),
    )
    expect(linhasAmbosA.every((r) => r.espacoId === DEMO_IDS.espacoA)).toBe(true)
    expect(linhasAmbosB.every((r) => r.espacoId === DEMO_IDS.espacoB)).toBe(true)

    // Fuso do espaço: 01:30 UTC em 16/12/2026 ainda é 15/12/2026 em America/Sao_Paulo.
    const madrugadaUtc = new Date('2026-12-16T01:30:00.000Z')
    const leituraFuso = await listarMetas(criarExecutorLeitura(banco), DONO_B, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => madrugadaUtc,
    })
    expect(leituraFuso.ok).toBe(true)
    if (leituraFuso.ok) {
      expect(leituraFuso.dados.hoje).toBe('2026-12-15')
    }

    // Gatilho de espaco_id fixo impede troca mesmo como dono da tabela.
    await expect(
      banco.db
        .update(metas)
        .set({ espacoId: DEMO_IDS.espacoB })
        .where(eq(metas.id, DEMO_IDS.metaAbaixoA)),
    ).rejects.toThrow()

    // CHECK do banco rejeita fim < inicio.
    await expect(
      banco.db.execute(sql`
        insert into public.metas (id, espaco_id, indicador_id, inicio, fim, valor_alvo, criado_por)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'dinheiro.recebido', '2027-03-31', '2027-03-01', 1000, ${DEMO_IDS.donoA}::uuid)
      `),
    ).rejects.toThrow()
  })
})
