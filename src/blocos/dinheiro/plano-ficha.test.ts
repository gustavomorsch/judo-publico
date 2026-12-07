import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  criarAssinatura,
  descreverImpactoTrocaOferta,
  formatarResumoAssinaturaFicha,
  formatarSituacaoMesPessoa,
  listarOfertas,
  obterOferta,
  obterPlanoEPagamentoPessoa,
  trocarPlanoAssinatura,
  type PlanoEPagamentoPessoaDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-06T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function prepararAppHttp(banco: BancoTeste, opcoes: { agoraFixo?: Date } = {}) {
  const agoraFixo = opcoes.agoraFixo ?? AGORA_BASE
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-din5-assinaturas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_din5',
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
      return new Response(JSON.stringify({ id: 'msg_din5' }), { status: 200 })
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
    })

    if (espacoId) {
      const selecionar = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(selecionar.status).toBe(200)
      const setCookie = selecionar.headers.get('set-cookie') ?? ''
      const par = setCookie.split(';')[0]
      return par ? `${cookie}; ${par}` : cookie
    }
    return cookie
  }

  return { app, env, autenticar }
}

describe('helpers puros de formatação do plano na ficha (DIN.5)', () => {
  it('formata o resumo do critério 1 com desconto de irmão, sem desconto e com recebedor organização', () => {
    expect(
      formatarResumoAssinaturaFicha({
        ofertaNome: 'Mensal Sede',
        valorCombinadoCentavos: 16200,
        descontoMotivo: 'irmao',
        pagadorNome: 'Carla Souza',
        recebedor: 'espaco',
        organizacaoRecebedoraNome: null,
        diaVencimento: 10,
      }),
    ).toBe('Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10')

    expect(
      formatarResumoAssinaturaFicha({
        ofertaNome: 'Mensal Sede',
        valorCombinadoCentavos: 18000,
        descontoMotivo: null,
        pagadorNome: 'Clara Exemplo',
        recebedor: 'espaco',
        organizacaoRecebedoraNome: null,
        diaVencimento: 10,
      }),
    ).toBe('Mensal Sede · R$ 180,00 · paga Clara Exemplo · vence dia 10')

    expect(
      formatarResumoAssinaturaFicha({
        ofertaNome: 'Mensal Sede',
        valorCombinadoCentavos: 18000,
        descontoMotivo: null,
        pagadorNome: 'Carla Souza',
        recebedor: 'organizacao',
        organizacaoRecebedoraNome: 'Colégio X',
        diaVencimento: 10,
      }),
    ).toBe('Mensal Sede · recebe Colégio X')
  })

  it('formata todas as situações do mês vindas da DIN.8', () => {
    expect(
      formatarSituacaoMesPessoa({
        situacaoMes: 'sem_cobranca',
        emAbertoCentavos: 0,
        recebidoCentavos: 0,
        maiorDiasAtraso: 0,
      }),
    ).toBeNull()
    expect(
      formatarSituacaoMesPessoa({
        situacaoMes: 'pago',
        emAbertoCentavos: 0,
        recebidoCentavos: 18000,
        maiorDiasAtraso: 0,
      }),
    ).toBe('Pago')
    expect(
      formatarSituacaoMesPessoa({
        situacaoMes: 'parcial',
        emAbertoCentavos: 6200,
        recebidoCentavos: 10000,
        maiorDiasAtraso: 0,
      }),
    ).toBe('Parcial · faltam R$ 62,00')
    expect(
      formatarSituacaoMesPessoa({
        situacaoMes: 'em_aberto',
        emAbertoCentavos: 18000,
        recebidoCentavos: 0,
        maiorDiasAtraso: 0,
      }),
    ).toBe('Em aberto')
    expect(
      formatarSituacaoMesPessoa({
        situacaoMes: 'em_atraso',
        emAbertoCentavos: 12000,
        recebidoCentavos: 0,
        maiorDiasAtraso: 9,
      }),
    ).toBe('Vencida há 9 dias')
  })

  it('descreve o impacto da troca de oferta conforme a regra da DIN.7', () => {
    expect(
      descreverImpactoTrocaOferta(
        { ofertaTipo: 'recorrente', ofertaPeriodicidade: 'mensal' },
        { tipo: 'recorrente', periodicidade: 'mensal' },
        'espaco',
      ),
    ).toContain('não será cobrado de novo')

    expect(
      descreverImpactoTrocaOferta(
        { ofertaTipo: 'recorrente', ofertaPeriodicidade: 'mensal' },
        { tipo: 'recorrente', periodicidade: 'anual' },
        'espaco',
      ),
    ).toContain('novo ciclo')

    expect(
      descreverImpactoTrocaOferta(
        { ofertaTipo: 'recorrente', ofertaPeriodicidade: 'mensal' },
        { tipo: 'creditos', periodicidade: null },
        'espaco',
      ),
    ).toContain('cobrança do pacote será criada hoje')

    expect(
      descreverImpactoTrocaOferta(
        { ofertaTipo: 'recorrente', ofertaPeriodicidade: 'mensal' },
        { tipo: 'recorrente', periodicidade: 'mensal' },
        'organizacao',
      ),
    ).toContain('nenhuma cobrança será gerada pelo espaço')
  })
})

describe('bloco dinheiro: rotas reais /api/assinaturas, plano na ficha e contador de ofertas (DIN.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('CA1, CA2 e contador assinaturasAtivas: dono escolhe plano com desconto de irmão, troca para Anual Sede, consulta histórico e vê contagem em /api/ofertas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // No seed: Mensal Sede tem 3 assinaturas ativas (Gabriel, Davi e Ana); Anual Sede tem 0.
    const ofertasAntes = await listarOfertas(executar, DONO_A, { agora: AGORA_BASE })
    expect(ofertasAntes.ok).toBe(true)
    if (!ofertasAntes.ok) return
    const mensalAntes = ofertasAntes.dados.find((o) => o.id === DEMO_IDS.ofertaMensalSedeA)
    const anualAntes = ofertasAntes.dados.find((o) => o.id === DEMO_IDS.ofertaAnualSedeA)
    expect(mensalAntes?.assinaturasAtivas).toBe(3)
    expect(anualAntes?.assinaturasAtivas).toBe(0)

    // Bento (vinculoA4) começa sem assinatura e tem Carla Souza como responsável financeira.
    const antes = await obterPlanoEPagamentoPessoa(executar, DONO_A, DEMO_IDS.bentoA, { agora: AGORA_BASE })
    expect(antes.ok).toBe(true)
    if (!antes.ok) return
    expect(antes.dados.responsavelFinanceiroId).toBe(DEMO_IDS.carlaA)
    expect(antes.dados.pagadores.map((p) => p.nome)).toEqual(['Carla Souza', 'Bento Souza'])
    expect(antes.dados.vinculos).toHaveLength(1)
    expect(antes.dados.vinculos[0]!.vigente).toBeNull()
    expect(antes.dados.vinculos[0]!.historico).toEqual([])

    // Escolhe Mensal Sede com desconto de irmão 10% (R$ 162,00), pagador padrão Carla Souza, vence dia 10.
    const criada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        recebedor: 'espaco',
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const comMensal = await obterPlanoEPagamentoPessoa(executar, DONO_A, DEMO_IDS.bentoA, { agora: AGORA_BASE })
    expect(comMensal.ok).toBe(true)
    if (!comMensal.ok) return
    const vigente1 = comMensal.dados.vinculos[0]!.vigente!
    expect(formatarResumoAssinaturaFicha(vigente1)).toBe(
      'Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10',
    )

    // Mensal Sede passou a 4 assinaturas ativas.
    const detalheMensal = await obterOferta(executar, DONO_A, DEMO_IDS.ofertaMensalSedeA, { agora: AGORA_BASE })
    expect(detalheMensal.ok).toBe(true)
    if (detalheMensal.ok) expect(detalheMensal.dados.assinaturasAtivas).toBe(4)

    // CA2: troca para Anual Sede -> encerra Mensal Sede e abre Anual Sede.
    const trocada = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      vigente1.id,
      {
        ofertaId: DEMO_IDS.ofertaAnualSedeA,
        descontoId: null,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(trocada.ok).toBe(true)
    if (!trocada.ok) return

    const aposTroca = await obterPlanoEPagamentoPessoa(executar, DONO_A, DEMO_IDS.bentoA, { agora: AGORA_BASE })
    expect(aposTroca.ok).toBe(true)
    if (!aposTroca.ok) return
    expect(aposTroca.dados.vinculos[0]!.vigente?.ofertaNome).toBe('Anual Sede')
    expect(aposTroca.dados.vinculos[0]!.vigente?.valorCombinadoCentavos).toBe(180000)
    expect(aposTroca.dados.vinculos[0]!.historico).toHaveLength(1)
    expect(aposTroca.dados.vinculos[0]!.historico[0]!.ofertaNome).toBe('Mensal Sede')
    expect(aposTroca.dados.vinculos[0]!.historico[0]!.fimEm).toBe('2026-12-06')

    // Contagem de assinaturas ativas atualizou nas duas ofertas (Mensal voltou a 3, Anual subiu para 1).
    const ofertasDepois = await listarOfertas(executar, DONO_A, { agora: AGORA_BASE })
    expect(ofertasDepois.ok).toBe(true)
    if (!ofertasDepois.ok) return
    expect(ofertasDepois.dados.find((o) => o.id === DEMO_IDS.ofertaMensalSedeA)?.assinaturasAtivas).toBe(3)
    expect(ofertasDepois.dados.find((o) => o.id === DEMO_IDS.ofertaAnualSedeA)?.assinaturasAtivas).toBe(1)
  })

  it('HTTP /api/assinaturas: equipe recebe 403 em todas as rotas, dono cria/troca e consulta situação do mês e pessoa de outro espaço devolve 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco)

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Equipe recebe 403 em GET, POST e POST /:id/trocar.
    for (const [metodo, caminho, corpo] of [
      ['GET', `/api/assinaturas?pessoaId=${DEMO_IDS.filhoA1}`, undefined],
      [
        'POST',
        '/api/assinaturas',
        {
          vinculoId: DEMO_IDS.vinculoA4,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          diaVencimento: 10,
        },
      ],
      [
        'POST',
        `/api/assinaturas/${DEMO_IDS.assinaturaA1}/trocar`,
        { ofertaId: DEMO_IDS.ofertaAnualSedeA },
      ],
    ] as const) {
      const resEquipe = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: {
            Cookie: cookieEquipe,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          body: corpo ? JSON.stringify(corpo) : undefined,
        },
        env,
      )
      expect(resEquipe.status, `${metodo} ${caminho}`).toBe(403)
    }

    // Dono consulta Gabriel (filhoA1): assinatura Mensal Sede + situação do mês Pago (do seed DIN.8).
    const resGabriel = await app.request(
      `http://localhost/api/assinaturas?pessoaId=${DEMO_IDS.filhoA1}`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resGabriel.status).toBe(200)
    const dadosGabriel = (await resGabriel.json()) as PlanoEPagamentoPessoaDto
    expect(dadosGabriel.vinculos[0]?.vigente?.ofertaNome).toBe('Mensal Sede')
    expect(dadosGabriel.situacaoMes.situacaoMes).toBe('pago')

    // Dono consulta Ana (anaA): assinatura com recebedor Colégio X.
    const resAna = await app.request(
      `http://localhost/api/assinaturas?pessoaId=${DEMO_IDS.anaA}`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resAna.status).toBe(200)
    const dadosAna = (await resAna.json()) as PlanoEPagamentoPessoaDto
    expect(dadosAna.vinculos[0]?.vigente?.recebedor).toBe('organizacao')
    expect(dadosAna.vinculos[0]?.vigente?.organizacaoRecebedoraNome).toBe('Colégio X')

    // Pessoa de outro espaço (espacoB) retorna 404.
    const resOutro = await app.request(
      `http://localhost/api/assinaturas?pessoaId=${DEMO_IDS.filhoB1}`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resOutro.status).toBe(404)

    // Dono cria assinatura para Bento via POST /api/assinaturas e troca via POST /api/assinaturas/:id/trocar.
    const resCriar = await app.request(
      'http://localhost/api/assinaturas',
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vinculoId: DEMO_IDS.vinculoA4,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: DEMO_IDS.descontoIrmaoA,
          recebedor: 'espaco',
          diaVencimento: 10,
        }),
      },
      env,
    )
    expect(resCriar.status).toBe(201)
    const criada = (await resCriar.json()) as { assinatura: { id: string; valorCombinadoCentavos: number } }
    expect(criada.assinatura.valorCombinadoCentavos).toBe(16200)

    const resTrocar = await app.request(
      `http://localhost/api/assinaturas/${criada.assinatura.id}/trocar`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ofertaId: DEMO_IDS.ofertaAnualSedeA,
          descontoId: null,
          diaVencimento: 10,
        }),
      },
      env,
    )
    expect(resTrocar.status).toBe(200)
    const trocada = (await resTrocar.json()) as {
      assinaturaAnterior: { fimEm: string | null }
      assinaturaNova: { ofertaId: string; valorCombinadoCentavos: number }
    }
    expect(trocada.assinaturaAnterior.fimEm).toBe('2026-12-06')
    expect(trocada.assinaturaNova.ofertaId).toBe(DEMO_IDS.ofertaAnualSedeA)
    expect(trocada.assinaturaNova.valorCombinadoCentavos).toBe(180000)
  })
})
