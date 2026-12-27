import { and, asc, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { resolverNomeRotina } from '../../lib/automacoes.ts'
import { criarTradutorDoEspaco } from '../../lib/dicionario.ts'
import type { ResumoCampanhaAvaliacoesDto } from '../../lib/reputacao.ts'
import { normalizarCaminhoRota } from '../../lib/sanitizar-sentry.ts'
import { criarRodadaAgendador } from './campanha-auxiliar-teste.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { mensagens } from '../comunicacao/index.ts'
import { contratosEquipe } from '../equipe/index.ts'
import { authUsers, espacos, eventos, gerarId, membros, tarefas } from '../nucleo/index.ts'
import { pessoas, relacoes, vinculos } from '../pessoas/index.ts'
import {
  avaliacoes,
  chaveIdempotenciaCampanhaAvaliacao,
  LIMITE_SEMANAL_CAMPANHA_AVALIACOES,
  MODELO_CAMPANHA_AVALIACAO,
  pedidosAvaliacao,
  prepararCampanhaAvaliacoesNoBanco,
  TIPO_TAREFA_CAMPANHA_AVALIACOES,
} from './index.ts'

function criarAppHttpTeste(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-campanha-rep4-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_rep4',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    APP_URL: 'https://escola.example',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'rep4_email' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string, ip: string): Promise<string> {
    await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email }),
      },
      env,
    )
    await Promise.all(pendentes.splice(0))
    const ultimo = codigos.at(-1)!
    const verif = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email, codigo: ultimo.codigo }),
      },
      env,
    )
    expect(verif.status).toBe(200)
    const cookieSessao = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      ip,
      respostaVerificarCodigo: verif,
    })

    const sel = await app.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
        body: JSON.stringify({ espacoId }),
      },
      env,
    )
    expect(sel.status).toBe(200)
    const getSetCookie = (sel.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
    const cookiesEspaco = typeof getSetCookie === 'function' ? getSetCookie.call(sel.headers) : []
    return [cookieSessao, ...cookiesEspaco.map((c) => c.split(';')[0])].filter(Boolean).join('; ')
  }

  return { app, env, autenticar }
}

async function criarExClienteAdulto(
  banco: BancoTeste,
  params: {
    espacoId: string
    grupoId: string
    localId: string
    nome: string
    telefone: string | null
    inicioEm: string
    fimEm: string
  },
): Promise<string> {
  const id = gerarId()
  await banco.db.insert(pessoas).values({
    id,
    espacoId: params.espacoId,
    nome: params.nome,
    telefone: params.telefone,
  })
  await banco.db.insert(vinculos).values({
    id: gerarId(),
    espacoId: params.espacoId,
    pessoaId: id,
    grupoId: params.grupoId,
    localId: params.localId,
    inicioEm: params.inicioEm,
    fimEm: params.fimEm,
    motivoSaida: 'horario',
  })
  return id
}

describe('campanha de avaliações com a base antiga (REP.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA2: dispara somente na segunda no fuso do espaço, prepara 15 por semana da saída mais recente para a mais antiga, sem duplicar nem passar de 15 na mesma segunda', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Cria 20 ex-clientes adultos no espaço A com datas de saída distintas (2026-11-01 a 2026-11-20).
    // O seed já inclui DEMO_IDS.exAlunoA com saída em 2026-10-15 (mais antiga que os 20 criados).
    // Os 15 mais recentes são índice 5..19 (saídas 2026-11-20 até 2026-11-06).
    const criados: Array<{ id: string; fimEm: string; nome: string }> = []
    for (let i = 0; i < 20; i += 1) {
      const dia = String(i + 1).padStart(2, '0')
      const fimEm = `2026-11-${dia}`
      const nome = `ExCliente ${String(i + 1).padStart(2, '0')}`
      const id = await criarExClienteAdulto(banco, {
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        nome,
        telefone: `+552199990${String(1000 + i)}`,
        inicioEm: '2026-01-10',
        fimEm,
      })
      criados.push({ id, fimEm, nome })
    }

    // 1. Domingo 2026-12-27 09:00 UTC (06:00 SP): rotina de segunda não dispara.
    await criarRodadaAgendador(banco, {
      gatilho: 'diaria',
      agora: new Date('2026-12-27T09:00:00Z'),
      appUrl: 'https://escola.example',
    })
    const tarefasDomingo = await banco.db
      .select()
      .from(tarefas)
      .where(
        and(
          eq(tarefas.espacoId, DEMO_IDS.espacoA),
          eq(tarefas.tipo, TIPO_TAREFA_CAMPANHA_AVALIACOES),
        ),
      )
    expect(tarefasDomingo).toHaveLength(0)

    // 2a. A própria função SQL aplica o teto de 15 mesmo recebendo limite maior (500).
    const diretoAntes = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ destinatario_id: string }>(
        sql`select destinatario_id::text as destinatario_id from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 500)`,
      ),
    )
    expect(diretoAntes.rows).toHaveLength(15)

    // 2. Segunda 2026-12-28 09:00 UTC (06:00 SP): prepara exatamente 15 mensagens (os 15 mais recentes).
    const segunda1 = new Date('2026-12-28T09:00:00Z')
    await criarRodadaAgendador(banco, {
      gatilho: 'diaria',
      agora: segunda1,
      appUrl: 'https://escola.example',
    })

    // 2b. Após 15 preparadas na mesma segunda, a própria função SQL devolve 0 linhas.
    const diretoDepois = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ destinatario_id: string }>(
        sql`select destinatario_id::text as destinatario_id from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      ),
    )
    expect(diretoDepois.rows).toHaveLength(0)

    const filaSemana1 = await banco.db
      .select({
        id: mensagens.id,
        pessoaId: mensagens.pessoaId,
        modeloChave: mensagens.modeloChave,
        origemBloco: mensagens.origemBloco,
        textoFinal: mensagens.textoFinal,
        chaveIdempotencia: mensagens.chaveIdempotencia,
      })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )
      .orderBy(asc(mensagens.preparadaEm), asc(mensagens.id))

    expect(filaSemana1).toHaveLength(LIMITE_SEMANAL_CAMPANHA_AVALIACOES)
    const esperadosSemana1 = [...criados].reverse().slice(0, 15).map((c) => c.id)
    expect(filaSemana1.map((m) => m.pessoaId)).toEqual(esperadosSemana1)
    for (const item of filaSemana1) {
      expect(item.chaveIdempotencia).toBe(chaveIdempotenciaCampanhaAvaliacao(item.pessoaId))
      expect(item.textoFinal).toContain('https://escola.example/e/judo-exemplo/avaliar')
    }

    // 3. Reexecutar a rotina na MESMA segunda (mesmo mais tarde no dia) não pode passar de 15.
    const segunda1Tarde = new Date('2026-12-28T18:00:00Z')
    const reexecucao = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: segunda1Tarde,
        origemUrl: 'https://escola.example',
      }),
    )
    expect(reexecucao.jaPreparadasNaData).toBe(15)
    expect(reexecucao.mensagensCriadas).toBe(0)

    const totalAposReexecucao = await banco.db
      .select({ id: mensagens.id })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )
    expect(totalAposReexecucao).toHaveLength(15)

    // 4. Segunda seguinte (2027-01-04 09:00 UTC): prepara os 5 restantes, sem repetir ninguém.
    const segunda2 = new Date('2027-01-04T09:00:00Z')
    await criarRodadaAgendador(banco, {
      gatilho: 'diaria',
      agora: segunda2,
      appUrl: 'https://escola.example',
    })

    const filaSemana2 = await banco.db
      .select({
        pessoaId: mensagens.pessoaId,
      })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )

    expect(filaSemana2).toHaveLength(21)
    expect(new Set(filaSemana2.map((m) => m.pessoaId)).size).toBe(21)
    const esperadosTodos = new Set([...criados.map((c) => c.id), DEMO_IDS.exAlunoA])
    expect(new Set(filaSemana2.map((m) => m.pessoaId))).toEqual(esperadosTodos)

    // Eventos gravados nunca levam nome, telefone nem texto da mensagem.
    const eventosCampanha = await banco.db
      .select({ dados: eventos.dados })
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, 'comunicacao.mensagem_preparada'),
        ),
      )
    for (const ev of eventosCampanha) {
      const texto = JSON.stringify(ev.dados)
      expect(texto).not.toContain('ExCliente')
      expect(texto).not.toContain('+5521')
      expect(texto).not.toContain('judo-exemplo')
    }
  })

  it('respeita irmãos com mesmo responsável (1 mensagem só), exclui ativos e responsáveis com outro filho ativo, envia só para contato principal e nunca para criança', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Caso 1: Irmãos (ambos ex-clientes, mesma responsável) -> 1 mensagem só para a responsável, usando a saída mais recente (2026-11-20).
    const maeIrmaos = gerarId()
    const irmaoMaisAntigo = gerarId()
    const irmaoMaisRecente = gerarId()
    await banco.db.insert(pessoas).values([
      {
        id: maeIrmaos,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Responsavel Irmaos',
        telefone: '+5521999909999',
      },
      {
        id: irmaoMaisAntigo,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Irmao Um',
        telefone: null,
      },
      {
        id: irmaoMaisRecente,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Irmao Dois',
        telefone: null,
      },
    ])
    await banco.db.insert(relacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: irmaoMaisAntigo,
        relacionadaId: maeIrmaos,
        tipo: 'mae',
        contatoPrincipal: true,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: irmaoMaisRecente,
        relacionadaId: maeIrmaos,
        tipo: 'mae',
        contatoPrincipal: true,
      },
    ])
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: irmaoMaisAntigo,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-10',
        fimEm: '2026-09-01',
        motivoSaida: 'horario',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: irmaoMaisRecente,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-10',
        fimEm: '2026-11-20',
        motivoSaida: 'horario',
      },
    ])

    // Caso 2: Clara (maeA) tem filhoA1 (ativo no seed) e filhoA2 -> encerra só filhoA2, filhoA1 segue ativo -> Clara NÃO entra!
    await banco.db
      .update(vinculos)
      .set({ fimEm: '2026-11-25', motivoSaida: 'horario' })
      .where(eq(vinculos.id, DEMO_IDS.vinculoA2))

    // Caso 3: Ex-cliente adulto com matrícula ativa em outro grupo -> NÃO entra!
    const ativoOutroGrupo = gerarId()
    await banco.db.insert(pessoas).values({
      id: ativoOutroGrupo,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Ativo Outro Grupo',
      telefone: '+5521999911111',
    })
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: ativoOutroGrupo,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-01',
        fimEm: '2026-11-28',
        motivoSaida: 'troca_de_grupo',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: ativoOutroGrupo,
        grupoId: DEMO_IDS.grupoHojeSemEquipe,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-11-28',
        fimEm: null,
        motivoSaida: null,
      },
    ])

    // Caso 4: Criança com telefone próprio, mas responsável principal SEM telefone -> NUNCA manda para a criança!
    const criancaComTel = gerarId()
    const respSemTel = gerarId()
    await banco.db.insert(pessoas).values([
      {
        id: criancaComTel,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Crianca Telefone Proprio',
        telefone: '+5521999922222',
      },
      {
        id: respSemTel,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Responsavel Sem Telefone',
        telefone: null,
      },
    ])
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: criancaComTel,
      relacionadaId: respSemTel,
      tipo: 'mae',
      contatoPrincipal: true,
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: criancaComTel,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-01',
      fimEm: '2026-11-29',
      motivoSaida: 'financeiro',
    })

    // Caso 5: Criança com dois responsáveis (principal vs secundário) -> vai SOMENTE para o contato principal!
    const criancaDoisResps = gerarId()
    const respSecundario = gerarId()
    const respPrincipal = gerarId()
    await banco.db.insert(pessoas).values([
      {
        id: criancaDoisResps,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Crianca Dois Responsaveis',
        telefone: '+5521999933330',
      },
      {
        id: respSecundario,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Responsavel Secundario',
        telefone: '+5521999933331',
      },
      {
        id: respPrincipal,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Responsavel Principal',
        telefone: '+5521999933332',
      },
    ])
    await banco.db.insert(relacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: criancaDoisResps,
        relacionadaId: respSecundario,
        tipo: 'pai',
        contatoPrincipal: false,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: criancaDoisResps,
        relacionadaId: respPrincipal,
        tipo: 'mae',
        contatoPrincipal: true,
      },
    ])
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: criancaDoisResps,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-01',
      fimEm: '2026-11-10',
      motivoSaida: 'horario',
    })

    // Caso 6: Responsável que ela mesma tem vínculo ativo -> NÃO entra mesmo com filho encerrado!
    const respAtivaPropria = gerarId()
    const filhoDaRespAtiva = gerarId()
    await banco.db.insert(pessoas).values([
      {
        id: respAtivaPropria,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Responsavel Ativa Propria',
        telefone: '+5521999944444',
      },
      {
        id: filhoDaRespAtiva,
        espacoId: DEMO_IDS.espacoA,
        nome: 'Filho Da Ativa',
        telefone: null,
      },
    ])
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: filhoDaRespAtiva,
      relacionadaId: respAtivaPropria,
      tipo: 'mae',
      contatoPrincipal: true,
    })
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: filhoDaRespAtiva,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-01',
        fimEm: '2026-11-27',
        motivoSaida: 'horario',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: respAtivaPropria,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-02-01',
        fimEm: null,
        motivoSaida: null,
      },
    ])

    // Caso 7: Ex-cliente adulto sem telefone + 1 ex-cliente adulto antigo com telefone -> o sem telefone é ignorado e o com telefone entra.
    await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Adulto Sem Telefone',
      telefone: null,
      inicioEm: '2026-01-01',
      fimEm: '2026-11-26',
    })
    const adultoComTelefone = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Adulto Com Telefone',
      telefone: '+5521999955555',
      inicioEm: '2026-01-01',
      fimEm: '2026-11-05',
    })

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T09:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )

    expect(resumo.mensagensCriadas).toBe(4)

    const fila = await banco.db
      .select({
        pessoaId: mensagens.pessoaId,
        telefone: mensagens.telefone,
      })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )
      .orderBy(asc(mensagens.preparadaEm), asc(mensagens.id))

    // Ordem: maeIrmaos (2026-11-20), respPrincipal (2026-11-10), adultoComTelefone (2026-11-05), exAlunoA do seed (2026-10-15).
    expect(fila.map((f) => f.pessoaId)).toEqual([
      maeIrmaos,
      respPrincipal,
      adultoComTelefone,
      DEMO_IDS.exAlunoA,
    ])
    expect(fila.map((f) => f.pessoaId)).not.toContain(DEMO_IDS.maeA)
    expect(fila.map((f) => f.pessoaId)).not.toContain(ativoOutroGrupo)
    expect(fila.map((f) => f.pessoaId)).not.toContain(criancaComTel)
    expect(fila.map((f) => f.pessoaId)).not.toContain(respSecundario)
    expect(fila.map((f) => f.pessoaId)).not.toContain(respAtivaPropria)
  })

  it('respeita o fuso horário do espaço ao decidir se é segunda-feira e não gera mensagens sem apelido ou sem APP_URL (sem vazar dados pessoais nos logs)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Coloca espaço A em America/Manaus (UTC-4) e cria 1 ex-cliente.
    await banco.db
      .update(espacos)
      .set({ fuso: 'America/Manaus' })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Sigilo Completo Nome',
      telefone: '+5592999900001',
      inicioEm: '2026-01-01',
      fimEm: '2026-11-15',
    })

    // 2026-12-28 03:30 UTC é 2026-12-27 23:30 em Manaus (ainda domingo!) e 00:30 de segunda em São Paulo.
    await criarRodadaAgendador(banco, {
      gatilho: 'diaria',
      agora: new Date('2026-12-28T03:30:00Z'),
      appUrl: 'https://escola.example',
    })
    const tarefasManausDomingo = await banco.db
      .select()
      .from(tarefas)
      .where(
        and(
          eq(tarefas.espacoId, DEMO_IDS.espacoA),
          eq(tarefas.tipo, TIPO_TAREFA_CAMPANHA_AVALIACOES),
        ),
      )
    expect(tarefasManausDomingo).toHaveLength(0)

    // Remove o apelido do espaço A -> rotina avisa apenas espacoId e não cria mensagem.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await banco.db.update(espacos).set({ apelido: null }).where(eq(espacos.id, DEMO_IDS.espacoA))

    const semApelido = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T10:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )
    expect(semApelido.ignoradoSemApelido).toBe(true)
    expect(semApelido.mensagensCriadas).toBe(0)

    // Restaura apelido, testa sem APP_URL -> também não cria mensagem e não vaza dado pessoal.
    await banco.db
      .update(espacos)
      .set({ apelido: 'judo-exemplo' })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const semUrl = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T10:00:00Z'),
        origemUrl: undefined,
      }),
    )
    expect(semUrl.ignoradoSemEnderecoPublico).toBe(true)
    expect(semUrl.mensagensCriadas).toBe(0)

    const logs = warnSpy.mock.calls.map((c) => String(c[0])).join('\n')
    expect(logs).toContain('CAMPANHA_AVALIACOES_SEM_APELIDO')
    expect(logs).toContain('CAMPANHA_AVALIACOES_SEM_ENDERECO_PUBLICO')
    expect(logs).not.toContain('Sigilo Completo Nome')
    expect(logs).not.toContain('5592999900001')
  })

  it('CA3 e RBAC: GET /api/reputacao/campanha devolve contagens semanais só do link geral no fuso do espaço, bloqueia equipe (403), isola espaços e preserva rota no Sentry', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Limpa avaliações do seed no espaço A para testar datas exatas e fronteira de semana em America/Sao_Paulo.
    await banco.db.delete(avaliacoes).where(eq(avaliacoes.espacoId, DEMO_IDS.espacoA))

    // Insere avaliações no espaço A:
    // - 2 pelo link geral na semana de 2026-12-21 a 2026-12-27 (incluindo domingo 23:30 BRT = segunda 02:30 UTC!)
    // - 1 pelo link geral na semana de 2026-12-14 a 2026-12-20
    // - 1 pelo link PESSOAL na semana de 2026-12-21 (NÃO pode entrar na contagem do link geral!)
    await banco.db.insert(avaliacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pedidoId: null,
        pessoaId: null,
        nota: 5,
        comentario: 'Excelente',
        clicouGoogle: true,
        clicouGoogleEm: new Date('2026-12-22T14:00:00Z'),
        respondidoEm: new Date('2026-12-22T14:00:00Z'),
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pedidoId: null,
        pessoaId: null,
        nota: 4,
        comentario: null,
        clicouGoogle: false,
        clicouGoogleEm: null,
        // 2026-12-28 02:30 UTC = 2026-12-27 23:30 em America/Sao_Paulo (ainda semana de 2026-12-21!).
        respondidoEm: new Date('2026-12-28T02:30:00Z'),
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pedidoId: null,
        pessoaId: null,
        nota: 3,
        comentario: null,
        clicouGoogle: false,
        clicouGoogleEm: null,
        respondidoEm: new Date('2026-12-16T15:00:00Z'),
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pedidoId: DEMO_IDS.pedidoAvaliacaoA,
        pessoaId: DEMO_IDS.carlaA,
        nota: 5,
        comentario: 'Link pessoal',
        clicouGoogle: false,
        clicouGoogleEm: null,
        respondidoEm: new Date('2026-12-23T15:00:00Z'),
      },
    ])

    const { app, env, autenticar } = criarAppHttpTeste(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA, '198.51.100.81')
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA, '198.51.100.82')
    const cookieRahzA = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA, '198.51.100.83')
    const cookieRahzB = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoB, '198.51.100.84')

    // Equipe recebe 403.
    const respEquipe = await app.request(
      'http://localhost/api/reputacao/campanha',
      { headers: { Cookie: cookieEquipeA } },
      env,
    )
    expect(respEquipe.status).toBe(403)

    // Dono A recebe 200 com contagens corretas no fuso do espaço A.
    const respDonoA = await app.request(
      'http://localhost/api/reputacao/campanha',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(respDonoA.status).toBe(200)
    const dadosA = (await respDonoA.json()) as ResumoCampanhaAvaliacoesDto
    expect(dadosA).toMatchObject({
      fuso: 'America/Sao_Paulo',
      escolaNome: 'Judô Exemplo',
      apelido: 'judo-exemplo',
      caminhoLinkGeral: '/e/judo-exemplo/avaliar',
      ritmoSemanalSugerido: 15,
      totalAvaliacoesLinkGeral: 3,
      avaliacoesPorSemana: [
        { semanaInicio: '2026-12-21', semanaFim: '2026-12-27', total: 2 },
        { semanaInicio: '2026-12-14', semanaFim: '2026-12-20', total: 1 },
      ],
      filaAssistida: { preparadas: 0, enviadas: 0 },
    })

    // Rahz em A também recebe 200.
    const respRahzA = await app.request(
      'http://localhost/api/reputacao/campanha',
      { headers: { Cookie: cookieRahzA } },
      env,
    )
    expect(respRahzA.status).toBe(200)

    // Rahz em B vê apenas o espaço B (isolamento entre espaços).
    await banco.db.update(espacos).set({ apelido: null }).where(eq(espacos.id, DEMO_IDS.espacoB))
    const respRahzB = await app.request(
      'http://localhost/api/reputacao/campanha',
      { headers: { Cookie: cookieRahzB } },
      env,
    )
    expect(respRahzB.status).toBe(200)
    const dadosB = (await respRahzB.json()) as ResumoCampanhaAvaliacoesDto
    expect(dadosB.apelido).toBeNull()
    expect(dadosB.caminhoLinkGeral).toBeNull()
    expect(dadosB.totalAvaliacoesLinkGeral).toBe(1) // apenas avaliacaoGeralB do seed

    // Sanitização de rotas no Sentry preserva os segmentos da campanha.
    expect(normalizarCaminhoRota('/api/reputacao/campanha')).toBe('/api/reputacao/campanha')
    expect(normalizarCaminhoRota('/avaliacoes/campanha')).toBe('/avaliacoes/campanha')

    // Garante que nenhuma consulta direta de app_usuario alterou dados.
    const contagemTotal = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.avaliacoes where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    expect(Number(contagemTotal.rows[0]?.total)).toBe(4)

    // B.4: resolverNomeRotina traduz o identificador técnico da rotina para o nome amigável em Configurações > Automações.
    expect(
      resolverNomeRotina(
        TIPO_TAREFA_CAMPANHA_AVALIACOES,
        criarTradutorDoEspaco({ pacoteId: 'artes-marciais' }),
      ),
    ).toBe('Preparar campanha de avaliações')
  })

  it('C.6, C.7, C.9 e C.10: exclui contrato de equipe aberto, deduplica/bloqueia por dígitos de telefone entre semanas e ativos, exclui quem já avaliou pelo link pessoal (qualquer nota) e bloqueia vínculo futuro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Remove o ex-cliente padrão do seed para controlar todos os candidatos deste cenário.
    await banco.db.delete(vinculos).where(eq(vinculos.id, DEMO_IDS.vinculoSaidaA))

    // C.6: pessoa ex-cliente com contrato de equipe ABERTO não entra; pessoa com contrato ENCERRADO entra.
    const equipeAtivaPessoa = gerarId()
    const equipeAtivaUsuario = gerarId()
    const equipeEncerradaPessoa = gerarId()
    const equipeEncerradaUsuario = gerarId()
    await banco.db.insert(authUsers).values([
      { id: equipeAtivaUsuario, name: 'Integrante Ativo', email: 'integrante-ativo@teste.example', emailVerified: true },
      { id: equipeEncerradaUsuario, name: 'Integrante Antigo', email: 'integrante-antigo@teste.example', emailVerified: true },
    ])
    await banco.db.insert(membros).values([
      { espacoId: DEMO_IDS.espacoA, usuarioId: equipeAtivaUsuario, nome: 'Integrante Ativo', papel: 'equipe' },
      { espacoId: DEMO_IDS.espacoA, usuarioId: equipeEncerradaUsuario, nome: 'Integrante Antigo', papel: 'equipe' },
    ])
    await banco.db.insert(pessoas).values([
      { id: equipeAtivaPessoa, espacoId: DEMO_IDS.espacoA, nome: 'Integrante Ativo', telefone: '+5521988810001' },
      { id: equipeEncerradaPessoa, espacoId: DEMO_IDS.espacoA, nome: 'Integrante Antigo', telefone: '+5521988810002' },
    ])
    await banco.db.insert(contratosEquipe).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: equipeAtivaPessoa,
        usuarioId: equipeAtivaUsuario,
        funcao: 'instrutor',
        forma: 'autonomo',
        inicioEm: '2026-01-01',
        fimEm: null,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: equipeEncerradaPessoa,
        usuarioId: equipeEncerradaUsuario,
        funcao: 'auxiliar',
        forma: 'autonomo',
        inicioEm: '2025-01-01',
        fimEm: '2026-06-01',
      },
    ])
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: equipeAtivaPessoa,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2025-01-01',
        fimEm: '2026-11-25',
        motivoSaida: 'outro',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: equipeEncerradaPessoa,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2025-01-01',
        fimEm: '2026-11-18',
        motivoSaida: 'horario',
      },
    ])

    // C.7a: dois cadastros diferentes com o MESMO telefone em formatos distintos -> 1 mensagem só (inclusive na semana seguinte!).
    const dupRecente = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Duplicado Recente',
      telefone: '(21) 98882-0001',
      inicioEm: '2026-01-01',
      fimEm: '2026-11-22',
    })
    const dupAntigo = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Duplicado Antigo',
      telefone: '+55 21 98882-0001',
      inicioEm: '2025-06-01',
      fimEm: '2026-10-10',
    })

    // C.7b: ex-cliente com o mesmo telefone de alguém com vínculo ATIVO -> NÃO entra.
    const ativoMesmoTel = gerarId()
    await banco.db.insert(pessoas).values({
      id: ativoMesmoTel,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Pessoa Ativa Telefone',
      telefone: '+5521988830001',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: ativoMesmoTel,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-02-01',
      fimEm: null,
      motivoSaida: null,
    })
    const exMesmoTelAtivo = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Ex Mesmo Telefone Ativo',
      telefone: '(21) 98883-0001',
      inicioEm: '2025-01-01',
      fimEm: '2026-11-21',
    })

    // C.7c: ex-cliente com o mesmo telefone da responsável de filho ativo (DEMO_IDS.carlaA = +5521999990020) -> NÃO entra.
    const exMesmoTelRespAtivo = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Ex Mesmo Telefone Resp Ativo',
      telefone: '(21) 99999-0020',
      inicioEm: '2025-01-01',
      fimEm: '2026-11-23',
    })

    // C.9: quem já avaliou pelo link pessoal não recebe o convite, qualquer que seja a nota (testa nota 1 e nota 5).
    const jaAvaliouNota1 = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Avaliou Nota Baixa',
      telefone: '+5521988840001',
      inicioEm: '2025-01-01',
      fimEm: '2026-11-24',
    })
    const jaAvaliouNota5 = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Avaliou Nota Alta',
      telefone: '+5521988840002',
      inicioEm: '2025-01-01',
      fimEm: '2026-11-24',
    })
    const pedido1 = gerarId()
    const pedido5 = gerarId()
    await banco.db.insert(pedidosAvaliacao).values([
      { id: pedido1, espacoId: DEMO_IDS.espacoA, pessoaId: jaAvaliouNota1, motivo: 'manual', canal: 'link', linkId: null },
      { id: pedido5, espacoId: DEMO_IDS.espacoA, pessoaId: jaAvaliouNota5, motivo: 'manual', canal: 'link', linkId: null },
    ])
    await banco.db.insert(avaliacoes).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pedidoId: pedido1, pessoaId: jaAvaliouNota1, nota: 1, comentario: null, clicouGoogle: false },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pedidoId: pedido5, pessoaId: jaAvaliouNota5, nota: 5, comentario: null, clicouGoogle: false },
    ])

    // C.10: vínculo futuro agendado (tanto do próprio ex-cliente quanto de outro filho do responsável) -> NÃO entra.
    const comVinculoFuturo = await criarExClienteAdulto(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      nome: 'Retorno Futuro Agendado',
      telefone: '+5521988850001',
      inicioEm: '2025-01-01',
      fimEm: '2026-10-01',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: comVinculoFuturo,
      grupoId: DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2027-02-01',
      fimEm: null,
      motivoSaida: null,
    })

    const respComFilhoFuturo = gerarId()
    const filhoEx = gerarId()
    const filhoFuturo = gerarId()
    await banco.db.insert(pessoas).values([
      { id: respComFilhoFuturo, espacoId: DEMO_IDS.espacoA, nome: 'Resp Filho Futuro', telefone: '+5521988850002' },
      { id: filhoEx, espacoId: DEMO_IDS.espacoA, nome: 'Filho Encerrado', telefone: null },
      { id: filhoFuturo, espacoId: DEMO_IDS.espacoA, nome: 'Filho Futuro', telefone: null },
    ])
    await banco.db.insert(relacoes).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: filhoEx, relacionadaId: respComFilhoFuturo, tipo: 'mae', contatoPrincipal: true },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: filhoFuturo, relacionadaId: respComFilhoFuturo, tipo: 'mae', contatoPrincipal: true },
    ])
    await banco.db.insert(vinculos).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: filhoEx, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, inicioEm: '2025-01-01', fimEm: '2026-10-20', motivoSaida: 'horario' },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: filhoFuturo, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, inicioEm: '2027-02-01', fimEm: null, motivoSaida: null },
    ])

    // Segunda-feira 1: devem entrar apenas dupRecente (2026-11-22) e equipeEncerradaPessoa (2026-11-18).
    const semana1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T09:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )
    expect(semana1.mensagensCriadas).toBe(2)

    const fila1 = await banco.db
      .select({ pessoaId: mensagens.pessoaId })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )
      .orderBy(asc(mensagens.preparadaEm), asc(mensagens.id))

    expect(fila1.map((f) => f.pessoaId)).toEqual([dupRecente, equipeEncerradaPessoa])
    for (const bloqueado of [
      equipeAtivaPessoa,
      dupAntigo,
      exMesmoTelAtivo,
      exMesmoTelRespAtivo,
      jaAvaliouNota1,
      jaAvaliouNota5,
      comVinculoFuturo,
      respComFilhoFuturo,
    ]) {
      expect(fila1.map((f) => f.pessoaId)).not.toContain(bloqueado)
    }

    // Segunda-feira seguinte: dupAntigo (mesmo telefone em outro cadastro) continua bloqueado!
    const semana2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-04T09:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )
    expect(semana2.mensagensCriadas).toBe(0)
  })

  it('Item 2: adquire trava advisory por espaço em pg_locks durante a transação, usa chaves distintas entre espaços e libera ao fim', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    type TravaLinha = { classid: number; objid: number; granted: boolean }

    const travasA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      await tx.execute(
        sql`select * from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      )
      const res = await tx.execute<TravaLinha>(sql`
        select classid::int as classid, objid::int as objid, granted
        from pg_catalog.pg_locks
        where locktype = 'advisory'
      `)
      return res.rows
    })

    expect(travasA).toHaveLength(1)
    expect(travasA[0]?.granted).toBe(true)

    // Ao fim da transação, a trava transacional some.
    const aposA = await banco.db.execute<TravaLinha>(sql`
      select classid::int as classid, objid::int as objid, granted
      from pg_catalog.pg_locks
      where locktype = 'advisory'
    `)
    expect(aposA.rows).toHaveLength(0)

    const travasB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, async (tx) => {
      await tx.execute(
        sql`select * from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      )
      const res = await tx.execute<TravaLinha>(sql`
        select classid::int as classid, objid::int as objid, granted
        from pg_catalog.pg_locks
        where locktype = 'advisory'
      `)
      return res.rows
    })

    expect(travasB).toHaveLength(1)
    expect(travasB[0]?.granted).toBe(true)
    expect(`${travasA[0]!.classid}:${travasA[0]!.objid}`).not.toBe(
      `${travasB[0]!.classid}:${travasB[0]!.objid}`,
    )

    const aposB = await banco.db.execute<TravaLinha>(sql`
      select classid::int as classid, objid::int as objid, granted
      from pg_catalog.pg_locks
      where locktype = 'advisory'
    `)
    expect(aposB.rows).toHaveLength(0)
  })

  it('Item 3: descarta telefones inválidos dentro da função SQL antes do limite de vagas (15 inválidos + 5 válidos geram 5 mensagens)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.delete(vinculos).where(eq(vinculos.id, DEMO_IDS.vinculoSaidaA))

    const telefonesInvalidos = [
      '00000000000',
      '(00) 99999-0001',
      '+5500999990001',
      '+55219999900012',
      '+55219999900',
      '123456789012',
      '+001234567890',
      '+9991234567890',
      '5500999990001',
      '119999900012',
      '119999900',
      '12345678',
      'sem-numero',
      '+55 00 00000-0000',
      '0000000000',
    ]

    for (let i = 0; i < telefonesInvalidos.length; i += 1) {
      const dia = String(16 + i).padStart(2, '0')
      await criarExClienteAdulto(banco, {
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        nome: `Invalido ${i + 1}`,
        telefone: telefonesInvalidos[i]!,
        inicioEm: '2026-01-01',
        fimEm: `2026-11-${dia}`,
      })
    }

    const validosIds: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const dia = String(1 + i).padStart(2, '0')
      const id = await criarExClienteAdulto(banco, {
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        nome: `Valido ${i + 1}`,
        telefone: `+552197777000${i + 1}`,
        inicioEm: '2026-01-01',
        fimEm: `2026-11-${dia}`,
      })
      validosIds.push(id)
    }

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T09:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )

    expect(resumo.mensagensCriadas).toBe(5)
    expect(resumo.ignoradasSemTelefone).toBe(0)

    const fila = await banco.db
      .select({ pessoaId: mensagens.pessoaId })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )
      .orderBy(asc(mensagens.preparadaEm), asc(mensagens.id))

    expect(fila.map((f) => f.pessoaId)).toEqual([...validosIds].reverse())
  })

  it('Item 4: responsável de criança que já avaliou pelo link pessoal não recebe convite (qualquer nota), enquanto responsável de outra criança recebe', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.delete(vinculos).where(eq(vinculos.id, DEMO_IDS.vinculoSaidaA))

    const maeAvaliouNota2 = gerarId()
    const criancaAvaliouNota2 = gerarId()
    const maeAvaliouNota5 = gerarId()
    const criancaAvaliouNota5 = gerarId()
    const maeNaoAvaliou = gerarId()
    const criancaNaoAvaliou = gerarId()

    await banco.db.insert(pessoas).values([
      { id: maeAvaliouNota2, espacoId: DEMO_IDS.espacoA, nome: 'Resp Crianca Nota 2', telefone: '+5521966660001' },
      { id: criancaAvaliouNota2, espacoId: DEMO_IDS.espacoA, nome: 'Crianca Nota 2', telefone: null },
      { id: maeAvaliouNota5, espacoId: DEMO_IDS.espacoA, nome: 'Resp Crianca Nota 5', telefone: '+5521966660002' },
      { id: criancaAvaliouNota5, espacoId: DEMO_IDS.espacoA, nome: 'Crianca Nota 5', telefone: null },
      { id: maeNaoAvaliou, espacoId: DEMO_IDS.espacoA, nome: 'Resp Sem Avaliacao', telefone: '+5521966660003' },
      { id: criancaNaoAvaliou, espacoId: DEMO_IDS.espacoA, nome: 'Crianca Sem Avaliacao', telefone: null },
    ])

    await banco.db.insert(relacoes).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota2, relacionadaId: maeAvaliouNota2, tipo: 'mae', contatoPrincipal: true },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota5, relacionadaId: maeAvaliouNota5, tipo: 'mae', contatoPrincipal: true },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaNaoAvaliou, relacionadaId: maeNaoAvaliou, tipo: 'mae', contatoPrincipal: true },
    ])

    await banco.db.insert(vinculos).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota2, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, inicioEm: '2026-01-01', fimEm: '2026-11-25', motivoSaida: 'horario' },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota5, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, inicioEm: '2026-01-01', fimEm: '2026-11-24', motivoSaida: 'horario' },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: criancaNaoAvaliou, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, inicioEm: '2026-01-01', fimEm: '2026-11-20', motivoSaida: 'horario' },
    ])

    const pedidoCrianca2 = gerarId()
    const pedidoCrianca5 = gerarId()
    await banco.db.insert(pedidosAvaliacao).values([
      { id: pedidoCrianca2, espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota2, motivo: 'manual', canal: 'link', linkId: null },
      { id: pedidoCrianca5, espacoId: DEMO_IDS.espacoA, pessoaId: criancaAvaliouNota5, motivo: 'manual', canal: 'link', linkId: null },
    ])
    await banco.db.insert(avaliacoes).values([
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pedidoId: pedidoCrianca2, pessoaId: criancaAvaliouNota2, nota: 2, comentario: null, clicouGoogle: false },
      { id: gerarId(), espacoId: DEMO_IDS.espacoA, pedidoId: pedidoCrianca5, pessoaId: criancaAvaliouNota5, nota: 5, comentario: null, clicouGoogle: false },
    ])

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararCampanhaAvaliacoesNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-28T09:00:00Z'),
        origemUrl: 'https://escola.example',
      }),
    )

    expect(resumo.mensagensCriadas).toBe(1)

    const fila = await banco.db
      .select({ pessoaId: mensagens.pessoaId })
      .from(mensagens)
      .where(
        and(
          eq(mensagens.espacoId, DEMO_IDS.espacoA),
          eq(mensagens.origemBloco, 'reputacao'),
          eq(mensagens.modeloChave, MODELO_CAMPANHA_AVALIACAO),
        ),
      )

    expect(fila.map((f) => f.pessoaId)).toEqual([maeNaoAvaliou])
  })
})
