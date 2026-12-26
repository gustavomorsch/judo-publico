import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import {
  DATA_INICIO_PESQUISA_SAIDA,
  LIMITE_COMENTARIO_PESQUISA_SAIDA,
  MENSAGEM_PESQUISA_JA_RESPONDIDA,
  type ConteudoPesquisaSaidaLinkDto,
  type RespostaListaSaidasFichaDto,
} from '../../lib/pesquisa-saida.ts'
import { MENSAGEM_LINK_INVALIDO } from '../../lib/links.ts'
import { normalizarCaminhoRota, sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { grupos } from '../agenda/index.ts'
import { listarMensagens, mensagens } from '../comunicacao/index.ts'
import { eventos, gerarId, gerarLink, linksAcesso, revogarLink } from '../nucleo/index.ts'
import {
  abrirVinculo,
  criar as criarPessoa,
  encerrarVinculo,
  reabrirVinculo,
  trocarGrupo,
} from '../pessoas/index.ts'
import { respostasSaida } from './esquema-pesquisa-saida.ts'
import {
  chaveIdempotenciaPesquisaSaida,
  listarRespostasSaidaPessoaNoBanco,
  prepararPesquisasSaidaNoBanco,
} from './pesquisa-saida.ts'
import { TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA } from './rotinas.ts'

const DONO_A: ContextoSessao = CENARIO_DEMO.donoA
const EQUIPE_A: ContextoSessao = CENARIO_DEMO.equipeA
const DONO_B: ContextoSessao = CENARIO_DEMO.donoB
const TODOS_BLOCOS = [
  'nucleo',
  'pessoas',
  'agenda',
  'presenca',
  'niveis',
  'documentos',
  'equipe',
  'dinheiro',
] as const
const DIA_MS = 24 * 60 * 60 * 1000
const ORIGEM_URL_TESTE = 'https://rahz-escola.mtdmanagement.workers.dev'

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

function extrairTokenDoTexto(texto: string): string {
  const match = texto.match(/\/l\/([A-Za-z0-9_-]{20,})/)
  expect(match?.[1]).toBeTruthy()
  return match![1]!
}

function prepararAppPublico(banco: BancoTeste, agoraFn: () => Date = () => new Date()) {
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'segredo-teste-pesquisa-saida-com-mais-de-32-caracteres-1',
    RESEND_API_KEY: 're_teste_pesquisa_saida',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) },
  }
  const app = criarApp({
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: agoraFn,
  })
  const postar = (caminho: string, corpo: unknown) =>
    app.request(
      `http://localhost${caminho}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.77',
        },
        body: JSON.stringify(corpo),
      },
      env,
    )
  return {
    abrir: (token: string) => postar('/api/publico/link', { token }),
    responder: (token: string, motivo: string, comentario?: string) =>
      postar('/api/publico/pesquisa-saida', {
        token,
        motivo,
        ...(comentario !== undefined ? { comentario } : {}),
      }),
  }
}

describe('pesquisa de saída (RET.3)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: prepara envio assistido 2 dias depois no fuso do espaço, com link de 30 dias e idempotência por vínculo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const diaSaida = new Date('2026-12-25T15:00:00.000Z')
    const encerrado = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: () => diaSaida },
    )
    expect(encerrado.ok).toBe(true)

    // 26/12 às 23:30 em America/Sao_Paulo (27/12 02:30 UTC): ainda falta 1 dia no fuso do espaço.
    const antesDaMeiaNoiteSp = new Date('2026-12-27T02:30:00.000Z')
    const cedo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: antesDaMeiaNoiteSp,
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    expect(cedo.mensagensCriadas).toBe(0)

    // 27/12 às 00:05 em America/Sao_Paulo (27/12 03:05 UTC): completou 2 dias no fuso do espaço.
    const doisDiasSp = new Date('2026-12-27T03:05:00.000Z')
    const preparado = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: doisDiasSp,
        origemUrl: 'https://escola.example',
      }),
    )
    expect(preparado.mensagensCriadas).toBe(1)
    expect(preparado.saidasAvaliadas).toBe(1)

    const chave = chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA3)
    const [mensagem] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.chaveIdempotencia, chave)))
    expect(mensagem).toBeDefined()
    expect(mensagem!.pessoaId).toBe(DEMO_IDS.carlaA)
    expect(mensagem!.modeloChave).toBe('pesquisa_saida')
    expect(mensagem!.origemBloco).toBe('retencao')
    expect(mensagem!.origemId).toBe(DEMO_IDS.vinculoA3)
    expect(mensagem!.situacao).toBe('preparada')
    expect(mensagem!.textoFinal).toContain('Carla')
    expect(mensagem!.textoFinal).toContain('Ana')
    expect(mensagem!.textoFinal).toContain('https://escola.example/l/')

    // Link criado tem finalidade pesquisa_saida, alvo = vinculoA3 e prazo de 30 dias.
    const [linkCriado] = await banco.db
      .select()
      .from(linksAcesso)
      .where(
        and(
          eq(linksAcesso.espacoId, DEMO_IDS.espacoA),
          eq(linksAcesso.finalidade, 'pesquisa_saida'),
          eq(linksAcesso.alvoId, DEMO_IDS.vinculoA3),
        ),
      )
    expect(linkCriado).toBeDefined()
    expect(linkCriado!.pessoaId).toBe(DEMO_IDS.carlaA)
    const prazoMs = linkCriado!.expiraEm.getTime() - linkCriado!.criadoEm.getTime()
    expect(prazoMs).toBeGreaterThan(30 * DIA_MS - 60_000)
    expect(prazoMs).toBeLessThanOrEqual(30 * DIA_MS)

    // Prazo maior que 30 dias é recusado em gerarLink.
    const prazoLongo = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.carlaA,
      finalidade: 'pesquisa_saida',
      alvoId: DEMO_IDS.vinculoA3,
      prazoDias: 31,
    })
    expect(prazoLongo.ok).toBe(false)
    if (!prazoLongo.ok) expect(prazoLongo.status).toBe(400)

    // Rodar de novo no mesmo dia e no dia seguinte não cria segunda mensagem nem link órfão.
    const repetido = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T12:00:00.000Z'),
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    expect(repetido.mensagensCriadas).toBe(0)
    const totalLinks = await banco.db
      .select({ id: linksAcesso.id })
      .from(linksAcesso)
      .where(
        and(
          eq(linksAcesso.espacoId, DEMO_IDS.espacoA),
          eq(linksAcesso.finalidade, 'pesquisa_saida'),
          eq(linksAcesso.alvoId, DEMO_IDS.vinculoA3),
        ),
      )
    expect(totalLinks).toHaveLength(1)
  })

  it('CA2 e CA4: página mostra motivos sem troca_de_grupo, grava comentário puro, ficha mostra os 2 motivos só para o dono e 2a resposta é recusada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'horario', fimEm: '2026-12-25', observacaoSaida: 'Dono registrou choque de horário.' },
      { agora: () => new Date('2026-12-25T15:00:00.000Z') },
    )
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-27T12:00:00.000Z'),
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )

    const [mensagem] = await banco.db
      .select()
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA3)),
        ),
      )
    const token = extrairTokenDoTexto(mensagem!.textoFinal)
    const { abrir, responder } = prepararAppPublico(banco)

    // Abrir link devolve apenas escola, primeiro nome e motivos sem troca_de_grupo.
    const respAbrir = await abrir(token)
    expect(respAbrir.status).toBe(200)
    const aberto = (await respAbrir.json()) as {
      valido: boolean
      finalidade: string
      pesquisaSaida: ConteudoPesquisaSaidaLinkDto
    }
    expect(aberto.finalidade).toBe('pesquisa_saida')
    expect(aberto.pesquisaSaida.escola).toBe('Judô Exemplo')
    expect(aberto.pesquisaSaida.primeiroNome).toBe('Ana')
    expect(aberto.pesquisaSaida.jaRespondida).toBe(false)
    const chavesMotivos = aberto.pesquisaSaida.motivos.map((m) => m.chave)
    expect(chavesMotivos).toEqual([
      'mudou_de_cidade',
      'horario',
      'financeiro',
      'perdeu_interesse',
      'outra_academia',
      'outro',
    ])
    expect(chavesMotivos).not.toContain('troca_de_grupo')

    // Recusa motivo troca_de_grupo, comentário acima de 1000 chars e comentário com caractere nulo (400, não 503).
    const respTroca = await responder(token, 'troca_de_grupo')
    expect(respTroca.status).toBe(400)
    const respLongo = await responder(token, 'financeiro', 'a'.repeat(LIMITE_COMENTARIO_PESQUISA_SAIDA + 1))
    expect(respLongo.status).toBe(400)
    const respNulo = await responder(token, 'financeiro', 'Comentário com \u0000 caractere nulo')
    expect(respNulo.status).toBe(400)
    expect(await respNulo.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', details: { comentario: ['O comentário contém caracteres inválidos.'] } },
    })

    // Envio válido com conteúdo com HTML (guardado como texto puro, nunca em evento).
    const comentarioHtml = '<script>alert(1)</script> Precisamos rever o orçamento.'
    const respEnvio = await responder(token, 'financeiro', comentarioHtml)
    expect(respEnvio.status).toBe(201)

    // CA4: segunda tentativa pelo mesmo link é recusada com a mensagem exata.
    const respSegunda = await responder(token, 'outro', 'Tentativa 2')
    expect(respSegunda.status).toBe(409)
    expect(await respSegunda.json()).toEqual({
      error: { code: 'JA_RESPONDIDA', message: MENSAGEM_PESQUISA_JA_RESPONDIDA },
    })

    // Abrir novamente já indica jaRespondida = true.
    const respReabrir = await abrir(token)
    expect(respReabrir.status).toBe(200)
    const reaberto = (await respReabrir.json()) as { pesquisaSaida: ConteudoPesquisaSaidaLinkDto }
    expect(reaberto.pesquisaSaida.jaRespondida).toBe(true)

    // Ficha para o dono mostra o motivo do dono (não substituído) E o motivo + comentário da família.
    const fichaDono = await executar(DONO_A, (tx) =>
      listarRespostasSaidaPessoaNoBanco(tx, DONO_A, DEMO_IDS.anaA),
    )
    expect(fichaDono.ok).toBe(true)
    if (fichaDono.ok) {
      const dados: RespostaListaSaidasFichaDto = fichaDono.dados
      expect(dados.respostas).toHaveLength(1)
      expect(dados.respostas[0]).toMatchObject({
        vinculoId: DEMO_IDS.vinculoA3,
        motivoDono: 'horario',
        motivoFamilia: 'financeiro',
        comentario: comentarioHtml,
      })
    }

    // Equipe não vê nada em respostas_saida no banco (RLS).
    const linhasEquipe = await executar(EQUIPE_A, (tx) =>
      tx.select().from(respostasSaida).where(eq(respostasSaida.pessoaId, DEMO_IDS.anaA)),
    )
    expect(linhasEquipe).toEqual([])

    // Comentário nunca aparece em public.eventos.
    const todosEventos = await banco.db.select({ dados: eventos.dados }).from(eventos)
    expect(JSON.stringify(todosEventos)).not.toContain('alert(1)')
    expect(JSON.stringify(todosEventos)).not.toContain('orçamento')
  })

  it('CA4 (concorrência): dois envios simultâneos no mesmo link gravam 1 resposta e recusam o segundo pela UNIQUE', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'outro', fimEm: '2026-12-25' },
      { agora: () => new Date('2026-12-25T15:00:00.000Z') },
    )
    const link = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.carlaA,
      finalidade: 'pesquisa_saida',
      alvoId: DEMO_IDS.vinculoA3,
    })
    expect(link.ok).toBe(true)
    const token = link.ok ? link.dados.token : ''
    const { responder } = prepararAppPublico(banco)

    const [r1, r2] = await Promise.all([
      responder(token, 'horario', 'Primeiro envio'),
      responder(token, 'financeiro', 'Segundo envio'),
    ])
    const statuses = [r1.status, r2.status].sort()
    expect(statuses).toEqual([201, 409])

    const recusada = r1.status === 409 ? r1 : r2
    expect(await recusada.json()).toEqual({
      error: { code: 'JA_RESPONDIDA', message: MENSAGEM_PESQUISA_JA_RESPONDIDA },
    })

    const salvas = await banco.db
      .select()
      .from(respostasSaida)
      .where(and(eq(respostasSaida.espacoId, DEMO_IDS.espacoA), eq(respostasSaida.vinculoId, DEMO_IDS.vinculoA3)))
    expect(salvas).toHaveLength(1)
  })

  it('CA3 e bordas de negócio: troca de grupo, data de corte, segundo vínculo ativo e retorno antes de 2 dias não criam pesquisa', async () => {
    banco = await prepararBanco()
    const dia25 = () => new Date('2026-12-25T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: dia25() })
    const executar = criarExecutor(banco)

    // 1. CA3: troca de grupo para Gabriel (filhoA1) -> motivoSaida = troca_de_grupo.
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { novoGrupoId: DEMO_IDS.grupoHojeSemEquipe, data: '2026-12-25' },
      { agora: dia25 },
    )
    expect(troca.ok).toBe(true)

    // 2. Saiu de um grupo mas continua ativo em outro: Davi (filhoA2) entra em grupoHojeSemEquipe e encerra grupoA.
    const segundoVinculo = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA2,
      { grupoId: DEMO_IDS.grupoHojeSemEquipe, inicioEm: '2026-12-25' },
      { agora: dia25 },
    )
    expect(segundoVinculo.ok).toBe(true)
    const encerraUm = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA2,
      DEMO_IDS.vinculoA2,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: dia25 },
    )
    expect(encerraUm.ok).toBe(true)

    // 3. Voltou antes dos 2 dias: Ana encerra em 25/12 e reabre em 26/12.
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'financeiro', fimEm: '2026-12-25' },
      { agora: dia25 },
    )
    const reaberta = await reabrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-12-26' },
      { agora: () => new Date('2026-12-26T15:00:00.000Z') },
    )
    expect(reaberta.ok).toBe(true)

    // 4. Saída antiga anterior à data de corte (2026-12-24 < DATA_INICIO_PESQUISA_SAIDA = 2026-12-25).
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'perdeu_interesse', fimEm: '2026-12-24' },
      { agora: () => new Date('2026-12-24T15:00:00.000Z') },
    )

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-27T15:00:00.000Z'),
        dataInicioRecurso: DATA_INICIO_PESQUISA_SAIDA,
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    expect(resumo.saidasAvaliadas).toBe(0)
    expect(resumo.mensagensCriadas).toBe(0)
  })

  it('duas turmas encerradas no mesmo dia ou com 3 dias de diferença geram 1 pesquisa 2 dias após o último encerramento, e retorno seguido de nova saída gera outra pesquisa', async () => {
    banco = await prepararBanco()
    const dia25 = () => new Date('2026-12-25T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: dia25() })
    const executar = criarExecutor(banco)

    // Caso 1: Ana tem duas turmas encerradas no mesmo dia (25/12).
    const anaSegundo = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-12-25' },
      { agora: dia25 },
    )
    expect(anaSegundo.ok).toBe(true)
    const anaSegundoId = anaSegundo.ok ? anaSegundo.dados.vinculo.id : ''

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: dia25 },
    )
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      anaSegundoId,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: dia25 },
    )

    // Caso 2: Bento tem duas turmas encerradas com 3 dias de diferença (25/12 e 28/12).
    const bentoSegundo = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-12-25' },
      { agora: dia25 },
    )
    expect(bentoSegundo.ok).toBe(true)
    const bentoSegundoId = bentoSegundo.ok ? bentoSegundo.dados.vinculo.id : ''

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: dia25 },
    )
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      bentoSegundoId,
      { motivoSaida: 'financeiro', fimEm: '2026-12-28' },
      { agora: () => new Date('2026-12-28T15:00:00.000Z') },
    )

    // Roda vários dias seguidos (27/12 a 31/12).
    const criadasPorDia: Record<string, number> = {}
    for (const dia of ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']) {
      const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date(`${dia}T15:00:00.000Z`),
          origemUrl: ORIGEM_URL_TESTE,
        }),
      )
      criadasPorDia[dia] = resumo.mensagensCriadas
    }

    // 27/12: 1 pesquisa para Ana (2 dias após 25/12); Bento ainda sai em 28/12.
    // 28/12 e 29/12: 0 pesquisas (Ana não duplica na 2a turma; Bento ainda não completou 2 dias da última saída).
    // 30/12: 1 pesquisa para Bento (2 dias após 28/12, vinculada ao último encerramento).
    // 31/12: 0 pesquisas (Bento não duplica no vínculo antigo de 25/12).
    expect(criadasPorDia).toEqual({
      '2026-12-27': 1,
      '2026-12-28': 0,
      '2026-12-29': 0,
      '2026-12-30': 1,
      '2026-12-31': 0,
    })

    const msgsCriadas = await banco.db
      .select({ origemId: mensagens.origemId })
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.origemBloco, 'retencao')))
    expect(msgsCriadas).toHaveLength(2)
    expect(msgsCriadas.map((m) => m.origemId)).toContain(bentoSegundoId)
    expect(msgsCriadas.map((m) => m.origemId)).not.toContain(DEMO_IDS.vinculoA4)

    // Caso 3: Ana volta em 05/01/2027 e sai novamente em 10/01/2027 -> nova saída gera outra pesquisa em 12/01.
    const anaVolta = await reabrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2027-01-05' },
      { agora: () => new Date('2027-01-05T15:00:00.000Z') },
    )
    expect(anaVolta.ok).toBe(true)
    const anaVoltaId = anaVolta.ok ? anaVolta.dados.vinculo.id : ''
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      anaVoltaId,
      { motivoSaida: 'mudou_de_cidade', fimEm: '2027-01-10' },
      { agora: () => new Date('2027-01-10T15:00:00.000Z') },
    )

    const resumoNovaSaida = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-12T15:00:00.000Z'),
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    expect(resumoNovaSaida.mensagensCriadas).toBe(1)

    const [msgNovaSaida] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(anaVoltaId)))
    expect(msgNovaSaida).toBeDefined()
  })

  it('dois irmãos saindo juntos geram pesquisas independentes e responsável sem telefone é ignorado sem link órfão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const dia25 = () => new Date('2026-12-25T15:00:00.000Z')

    // Ana e Bento (irmãos, ambos filhos de Carla) saem no mesmo dia 25/12.
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: dia25 },
    )
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'perdeu_interesse', fimEm: '2026-12-25' },
      { agora: dia25 },
    )

    // Terceira pessoa com responsável sem telefone (só e-mail): não deve quebrar a rotina nem gerar link órfão.
    const respSemTel = await criarPessoa(executar, DONO_A, {
      nome: 'Responsável Sem Telefone',
      email: 'sem-tel@demo.example',
      telefone: '+5521999998888',
    })
    expect(respSemTel.ok).toBe(true)
    const respSemTelId = respSemTel.ok ? respSemTel.dados.id : ''
    const clienteSemTel = await criarPessoa(executar, DONO_A, {
      nome: 'Caio Sem Telefone',
      responsaveis: [{ pessoaId: respSemTelId, tipo: 'pai', contatoPrincipal: true }],
    })
    expect(clienteSemTel.ok).toBe(true)
    // Simula responsável que ficou sem telefone cadastrado (mantendo apenas o e-mail).
    await banco.db.execute(sql`
      update public.pessoas
      set telefone = null
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and id = ${respSemTelId}::uuid
    `)
    const clienteSemTelId = clienteSemTel.ok ? clienteSemTel.dados.id : ''
    const vincSemTel = await abrirVinculo(
      executar,
      DONO_A,
      clienteSemTelId,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-12-01' },
      { agora: () => new Date('2026-12-01T15:00:00.000Z') },
    )
    expect(vincSemTel.ok).toBe(true)
    const vincSemTelId = vincSemTel.ok ? vincSemTel.dados.vinculo.id : ''
    await encerrarVinculo(
      executar,
      DONO_A,
      clienteSemTelId,
      vincSemTelId,
      { motivoSaida: 'outro', fimEm: '2026-12-25' },
      { agora: dia25 },
    )

    const avisoConsole = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-27T15:00:00.000Z'),
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    expect(resumo.saidasAvaliadas).toBe(3)
    expect(resumo.mensagensCriadas).toBe(2)
    expect(resumo.ignoradasSemTelefone).toBe(1)
    expect(resumo.ignoradasSemTelefoneVinculosIds).toEqual([vincSemTelId])

    // Log estruturado não contém nome nem e-mail.
    const logs = avisoConsole.mock.calls.map((c) => String(c[0])).join('\n')
    expect(logs).toContain('PESQUISA_SAIDA_SEM_TELEFONE')
    expect(logs).not.toContain('Caio')
    expect(logs).not.toContain('sem-tel@demo.example')

    // Sem link órfão para o responsável sem telefone.
    const linksSemTel = await banco.db
      .select()
      .from(linksAcesso)
      .where(and(eq(linksAcesso.espacoId, DEMO_IDS.espacoA), eq(linksAcesso.alvoId, vincSemTelId)))
    expect(linksSemTel).toHaveLength(0)

    // Responder o link de Ana não marca o link de Bento como respondido.
    const [msgAna] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA3)))
    const [msgBento] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA4)))
    const tokenAna = extrairTokenDoTexto(msgAna!.textoFinal)
    const tokenBento = extrairTokenDoTexto(msgBento!.textoFinal)
    expect(tokenAna).not.toBe(tokenBento)

    const { abrir, responder } = prepararAppPublico(banco)
    expect((await responder(tokenAna, 'horario')).status).toBe(201)

    const bentoAberto = (await (await abrir(tokenBento)).json()) as {
      pesquisaSaida: ConteudoPesquisaSaidaLinkDto
    }
    expect(bentoAberto.pesquisaSaida.primeiroNome).toBe('Bento')
    expect(bentoAberto.pesquisaSaida.jaRespondida).toBe(false)
  })

  it('link vencido, revogado, inventado e de outra finalidade devolvem exatamente o mesmo 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'outro', fimEm: '2026-12-25' },
      { agora: () => new Date('2026-12-25T15:00:00.000Z') },
    )

    const linkRevogar = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.carlaA,
      finalidade: 'pesquisa_saida',
      alvoId: DEMO_IDS.vinculoA3,
    })
    expect(linkRevogar.ok).toBe(true)
    if (!linkRevogar.ok) return
    await revogarLink(executar, DONO_A, linkRevogar.dados.id)

    const linkVencer = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.carlaA,
      finalidade: 'pesquisa_saida',
      alvoId: DEMO_IDS.vinculoA3,
    })
    expect(linkVencer.ok).toBe(true)
    if (!linkVencer.ok) return
    await banco.db.execute(sql`alter table public.links_acesso disable trigger links_acesso_proteger_campos`)
    await banco.db.execute(sql`
      update public.links_acesso
      set criado_em = clock_timestamp() - interval '35 days',
          expira_em = clock_timestamp() - interval '5 days'
      where id = ${linkVencer.dados.id}::uuid
    `)
    await banco.db.execute(sql`alter table public.links_acesso enable trigger links_acesso_proteger_campos`)

    const linkOutraFinalidade = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.carlaA,
      finalidade: 'aceite',
    })
    expect(linkOutraFinalidade.ok).toBe(true)
    if (!linkOutraFinalidade.ok) return

    const { abrir, responder } = prepararAppPublico(banco)
    const esperado404 = { error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO } }

    for (const token of ['token-inventado-qualquer', linkRevogar.dados.token, linkVencer.dados.token]) {
      const rAbrir = await abrir(token)
      expect(rAbrir.status).toBe(404)
      expect(await rAbrir.json()).toEqual(esperado404)

      const rResponder = await responder(token, 'horario')
      expect(rResponder.status).toBe(404)
      expect(await rResponder.json()).toEqual(esperado404)
    }

    // Link de outra finalidade (aceite) falha em /api/publico/pesquisa-saida com o mesmo 404.
    const rOutra = await responder(linkOutraFinalidade.dados.token, 'horario')
    expect(rOutra.status).toBe(404)
    expect(await rOutra.json()).toEqual(esperado404)
  })

  it('LGPD: prévia, exportação e exclusão cobrem respostas_saida; exclusão antes da resposta invalida o link', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // 1. Helena (exAlunoA, semeada com saída respondida) entra na prévia, na exportação e na exclusão.
    const previa = await executar(DONO_A, (tx) => previaTitular(tx, DONO_A, DEMO_IDS.exAlunoA))
    expect(previa.contagens.respostas_saida).toBe(1)

    const exportado = await executar(DONO_A, (tx) =>
      exportarTitular(tx, DONO_A, DEMO_IDS.exAlunoA, TODOS_BLOCOS),
    )
    expect(exportado.blocos.retencao?.respostas_saida).toHaveLength(1)

    // Exportação com apenas nucleo e pessoas ligados (sem presenca) ainda inclui respostas_saida.
    const exportadoSemPresenca = await executar(DONO_A, (tx) =>
      exportarTitular(tx, DONO_A, DEMO_IDS.exAlunoA, ['nucleo', 'pessoas']),
    )
    expect(exportadoSemPresenca.blocos.retencao?.respostas_saida).toHaveLength(1)
    expect(exportadoSemPresenca.blocos.retencao?.riscos).toBeUndefined()

    await executar(DONO_A, (tx) => apagarTitular(tx, DONO_A, DEMO_IDS.exAlunoA, 'Helena Oliveira'))
    const restantesHelena = await banco.db
      .select()
      .from(respostasSaida)
      .where(eq(respostasSaida.pessoaId, DEMO_IDS.exAlunoA))
    expect(restantesHelena).toHaveLength(0)

    // 2. Exclusão do cliente depois do envio do link (antes da resposta): prévia conta mensagem e link que serão apagados,
    // e a exclusão remove ambos fazendo o link devolver 404.
    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: () => new Date('2026-12-25T15:00:00.000Z') },
    )
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararPesquisasSaidaNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-27T15:00:00.000Z'),
        origemUrl: ORIGEM_URL_TESTE,
      }),
    )
    const [msgBento] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA4)))
    const tokenBento = extrairTokenDoTexto(msgBento!.textoFinal)

    const previaBento = await executar(DONO_A, (tx) => previaTitular(tx, DONO_A, DEMO_IDS.bentoA))
    expect(previaBento.contagens.mensagens).toBe(1)
    expect(previaBento.contagens.links).toBe(1)

    await executar(DONO_A, (tx) => apagarTitular(tx, DONO_A, DEMO_IDS.bentoA, 'Bento Souza'))

    const { abrir, responder } = prepararAppPublico(banco)
    expect((await abrir(tokenBento)).status).toBe(404)
    expect((await responder(tokenBento, 'horario')).status).toBe(404)
    const msgRestante = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA4)))
    expect(msgRestante).toHaveLength(0)
  })

  it('isolamento e privilégios mínimos: app_publico só grava no vínculo do próprio link e app_sistema só opera no espaço ativo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // app_publico com finalidade diferente (aceite) ou sem finalidade não lê nem grava em respostas_saida,
    // mesmo para o próprio vínculo encerrado.
    const visiveisAceite = await comTransacaoPublicaNoBanco(
      banco.db,
      { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.exAlunoA, finalidade: 'aceite' },
      (tx) => tx.select().from(respostasSaida),
    )
    expect(visiveisAceite).toEqual([])

    const visiveisPesquisa = await comTransacaoPublicaNoBanco(
      banco.db,
      { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.exAlunoA, finalidade: 'pesquisa_saida' },
      (tx) => tx.select().from(respostasSaida),
    )
    expect(visiveisPesquisa).toHaveLength(1)

    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(
          banco!.db,
          { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.exAlunoA, finalidade: 'aceite' },
          (tx) =>
            tx.insert(respostasSaida).values({
              id: gerarId(),
              espacoId: DEMO_IDS.espacoA,
              vinculoId: DEMO_IDS.vinculoSaidaA,
              pessoaId: DEMO_IDS.exAlunoA,
              motivo: 'outro',
            }),
        ),
      '42501',
    )

    // app_publico com link de Carla (mãe de Ana/Bento) não lê nem insere resposta no vínculo encerrado de Helena (exAlunoA) nem no espaço B.
    const visiveisCarla = await comTransacaoPublicaNoBanco(
      banco.db,
      { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.carlaA, finalidade: 'pesquisa_saida' },
      (tx) => tx.select().from(respostasSaida),
    )
    expect(visiveisCarla).toEqual([])

    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(
          banco!.db,
          { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.carlaA, finalidade: 'pesquisa_saida' },
          (tx) =>
            tx.insert(respostasSaida).values({
              id: gerarId(),
              espacoId: DEMO_IDS.espacoB,
              vinculoId: DEMO_IDS.vinculoSaidaB,
              pessoaId: DEMO_IDS.exAlunoB,
              motivo: 'outro',
            }),
        ),
      '42501',
    )

    // app_publico não tem acesso a vinculos nem pessoas.
    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(
          banco!.db,
          { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.carlaA },
          (tx) => tx.execute(sql`select * from public.vinculos`),
        ),
      '42501',
    )

    // Dono B não vê respostas do espaço A.
    const fichaCruzada = await criarExecutor(banco)(DONO_B, (tx) =>
      listarRespostasSaidaPessoaNoBanco(tx, DONO_B, DEMO_IDS.exAlunoA),
    )
    expect(fichaCruzada).toMatchObject({ ok: false, status: 404 })

    // Funções SECURITY DEFINER novas têm search_path="" e EXECUTE mínimo.
    const metaFuncoes = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in (
          'e_vinculo_pesquisa_do_link',
          'contexto_pesquisa_saida_link',
          'saidas_elegiveis_pesquisa_sistema',
          'criar_link_pesquisa_saida_sistema'
        )
      order by p.proname
    `)
    expect(metaFuncoes.rows).toHaveLength(4)
    for (const fn of metaFuncoes.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_usuario).toBe(false)
      if (fn.nome.endsWith('_sistema')) {
        expect(fn.exec_sistema).toBe(true)
        expect(fn.exec_publico).toBe(false)
      } else {
        expect(fn.exec_sistema).toBe(false)
        expect(fn.exec_publico).toBe(true)
      }
    }
  })

  it('agendador diário exige APP_URL válido (sem criar link/mensagem quando ausente) e gera https://.../l/ no texto e no wa.me', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.anaA,
      DEMO_IDS.vinculoA3,
      { motivoSaida: 'horario', fimEm: '2026-12-25' },
      { agora: () => new Date('2026-12-25T15:00:00.000Z') },
    )

    // Desliga outros grupos de teste só para focar na rodada diária.
    await banco.db.update(grupos).set({ fimEm: '2026-12-01' }).where(eq(grupos.espacoId, DEMO_IDS.espacoB))

    // 1. Sem APP_URL configurado: não cria link nem mensagem, registra aviso só com IDs e deixa a saída elegível.
    const avisoConsole = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rodadaSemUrl = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-12-27T09:00:00.000Z'),
    })
    expect(rodadaSemUrl.falharam).toBe(0)
    expect(rodadaSemUrl.desistiram).toBe(0)

    const logsSemUrl = avisoConsole.mock.calls.map((c) => String(c[0])).join('\n')
    expect(logsSemUrl).toContain('PESQUISA_SAIDA_SEM_ENDERECO_PUBLICO')
    expect(logsSemUrl).toContain(DEMO_IDS.espacoA)
    expect(logsSemUrl).not.toContain('Ana')
    expect(logsSemUrl).not.toContain('Carla')

    const msgsAntes = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA3)))
    expect(msgsAntes).toHaveLength(0)

    const linksAntes = await banco.db
      .select()
      .from(linksAcesso)
      .where(and(eq(linksAcesso.espacoId, DEMO_IDS.espacoA), eq(linksAcesso.finalidade, 'pesquisa_saida')))
    expect(linksAntes).toHaveLength(0)

    // 2. Rodada seguinte com APP_URL válido: prepara link completo https://.../l/ no texto_final e no link wa.me.
    const rodadaComUrl = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-12-28T09:00:00.000Z'),
      env: { APP_URL: `${ORIGEM_URL_TESTE}/` },
    })
    expect(rodadaComUrl.falharam).toBe(0)
    expect(rodadaComUrl.desistiram).toBe(0)

    const tarefasPesquisa = await banco.db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from public.tarefas
      where tipo = ${TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA}
        and situacao = 'feita'
    `)
    expect(tarefasPesquisa.rows[0]?.total).toBe(4)

    const [msgAna] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.chaveIdempotencia, chaveIdempotenciaPesquisaSaida(DEMO_IDS.vinculoA3)))
    expect(msgAna).toBeDefined()
    expect(msgAna!.textoFinal).toContain(`${ORIGEM_URL_TESTE}/l/`)

    const listadas = await listarMensagens(executar, DONO_A, { origem: 'retencao' })
    expect(listadas.ok).toBe(true)
    if (listadas.ok) {
      const item = listadas.dados.mensagens.find((m) => m.id === msgAna!.id)
      expect(item).toBeDefined()
      expect(item!.textoFinal).toContain(`${ORIGEM_URL_TESTE}/l/`)
      expect(item!.linkWhatsApp).toContain('https://wa.me/')
      const linkDecodificado = decodeURIComponent(item!.linkWhatsApp)
      expect(linkDecodificado).toContain(`${ORIGEM_URL_TESTE}/l/`)
    }
  })

  it('HTTP e Sentry: equipe recebe 403 em respostas-saida, outro espaço recebe 404, demo devolve 404 em produção e Sentry sanitiza rotas/comentários', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const codigos: Array<{ email: string; codigo: string }> = []
    const tarefasSegundoPlano: Promise<unknown>[] = []
    const envTeste: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: 'segredo-teste-http-pesquisa-saida-com-mais-de-32-caracteres-1',
      RESEND_API_KEY: 're_teste_http_ret3',
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
      LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) },
    }
    const app = criarApp({
      executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, contexto, fn) =>
        comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacaoPublicaSemLink: (_env, fn) =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacaoSistema: (_env, espacoId, fn) =>
        comTransacaoSistemaNoBanco(banco!.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const match = corpo.text?.match(/\b(\d{6})\b/)
        if (corpo.to?.[0] && match?.[1]) codigos.push({ email: corpo.to[0], codigo: match[1] })
        return new Response(JSON.stringify({ id: 'http_ret3' }), { status: 200 })
      },
      agendarSegundoPlano: (p) => {
        tarefasSegundoPlano.push(p)
      },
    })

    async function autenticar(email: string, ip: string): Promise<string> {
      await app.request(
        'http://localhost/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ email }),
        },
        envTeste,
      )
      await Promise.all(tarefasSegundoPlano.splice(0))
      const ultimo = codigos.at(-1)!
      const verif = await app.request(
        'http://localhost/api/auth/verificar-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ email, codigo: ultimo.codigo }),
        },
        envTeste,
      )
      expect(verif.status).toBe(200)
      const getSetCookie = (verif.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
      const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(verif.headers) : []
      return cookies.map((c) => c.split(';', 1)[0]).join('; ')
    }

    const cookieDonoA = `${await autenticar(DEMO_EMAILS.donoA, '198.51.100.11')}; espaco_ativo=${DEMO_IDS.espacoA}`
    const cookieEquipeA = `${await autenticar(DEMO_EMAILS.equipeA, '198.51.100.12')}; espaco_ativo=${DEMO_IDS.espacoA}`

    // Dono lê resposta semeada de Helena Oliveira (200) com os dois motivos.
    const respDono = await app.request(
      `http://localhost/api/retencao/pessoas/${DEMO_IDS.exAlunoA}/respostas-saida`,
      { headers: { Cookie: cookieDonoA } },
      envTeste,
    )
    expect(respDono.status).toBe(200)
    const dadosDono = (await respDono.json()) as RespostaListaSaidasFichaDto
    expect(dadosDono.respostas).toHaveLength(1)
    expect(dadosDono.respostas[0]).toMatchObject({ motivoDono: 'horario', motivoFamilia: 'financeiro' })

    // Equipe recebe 403.
    const respEquipe = await app.request(
      `http://localhost/api/retencao/pessoas/${DEMO_IDS.exAlunoA}/respostas-saida`,
      { headers: { Cookie: cookieEquipeA } },
      envTeste,
    )
    expect(respEquipe.status).toBe(403)

    // Dono do espaço A tentando ler pessoa do espaço B recebe 404.
    const respOutroEspaco = await app.request(
      `http://localhost/api/retencao/pessoas/${DEMO_IDS.exAlunoB}/respostas-saida`,
      { headers: { Cookie: cookieDonoA } },
      envTeste,
    )
    expect(respOutroEspaco.status).toBe(404)

    // Rota demo: 403 para equipe em teste e 404 em produção.
    const respDemoEquipe = await app.request(
      'http://localhost/api/demo/retencao/pesquisas-saida',
      { method: 'POST', headers: { Cookie: cookieEquipeA, 'Content-Type': 'application/json' }, body: '{}' },
      envTeste,
    )
    expect(respDemoEquipe.status).toBe(403)

    const respDemoProd = await app.request(
      'http://localhost/api/demo/retencao/pesquisas-saida',
      { method: 'POST', headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' }, body: '{}' },
      { ...envTeste, AMBIENTE: 'producao' },
    )
    expect(respDemoProd.status).toBe(404)

    // Sanitização do Sentry preserva rotas novas e descarta comentário/token.
    expect(normalizarCaminhoRota('/api/publico/pesquisa-saida')).toBe('/api/publico/pesquisa-saida')
    expect(normalizarCaminhoRota(`/api/retencao/pessoas/${DEMO_IDS.exAlunoA}/respostas-saida`)).toBe(
      '/api/retencao/pessoas/:param/respostas-saida',
    )
    const eventoSanitizado = sanitizarEventoSentry({
      platform: 'node',
      environment: 'teste',
      tags: { rota: '/api/publico/pesquisa-saida', tipo_tarefa: TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA },
      extra: { comentario: 'Texto sensível da família', token: 'segredo123' },
    })
    expect(eventoSanitizado?.tags).toEqual({
      rota: '/api/publico/pesquisa-saida',
      tipo_tarefa: TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA,
    })
    expect(JSON.stringify(eventoSanitizado)).not.toContain('Texto sensível')
    expect(JSON.stringify(eventoSanitizado)).not.toContain('segredo123')
  })
})
