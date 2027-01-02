import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import {
  formatarDataPorExtenso,
  MENSAGEM_ERRO_ENCAIXE,
  ordenarCartoes,
  type RespostaHoje,
} from '../lib/hoje.ts'
import { criarApp } from '../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../servidor/autenticacao.ts'
import type { Bindings } from '../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../servidor/transacao.ts'
import { ENCAIXES_PRODUCAO, executarEncaixesHoje } from './index.ts'
import { ENCAIXES_TESTE_COMPLETOS, ENCAIXES_TESTE_HORARIOS } from './teste.ts'
import type { Cartao, Encaixe } from './tipos.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
// Um dia antes do sábado 28/11 lido nos testes: garante 28/11 sem compromissos por construção, independente da data real.
const AGORA_SEED = new Date('2026-11-27T15:00:00.000Z')

function espacoResumo(blocosLigados: readonly ('nucleo' | 'pessoas' | 'agenda' | 'presenca')[]) {
  return {
    id: DEMO_IDS.espacoA,
    nome: 'Judô Exemplo',
    papel: 'dono' as const,
    pacoteId: 'artes-marciais' as const,
    pacoteVersao: '1.0.0',
    blocosLigados,
    dicionario: {},
  }
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes?: {
    agora?: () => Date
    capturarErro?: (erro: unknown, contexto: Record<string, unknown>) => void
  },
) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-hoje-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_hoje',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: opcoes?.agora,
    capturarErro: opcoes?.capturarErro as Parameters<typeof criarApp>[0] extends { capturarErro?: infer F }
      ? F
      : never,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_hoje' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(
    email: string,
    opcoesAuth?: { espacoId?: string; env?: Bindings; origem?: string; ip?: string },
  ) {
    const envAuth = opcoesAuth?.env ?? env
    const origem = opcoesAuth?.origem ?? 'http://localhost'
    const cabecalhos: Record<string, string> = { 'Content-Type': 'application/json' }
    if (opcoesAuth?.ip) cabecalhos['CF-Connecting-IP'] = opcoesAuth.ip
    const pedir = await app.request(
      `${origem}/api/auth/pedir-codigo`,
      {
        method: 'POST',
        headers: cabecalhos,
        body: JSON.stringify({ email }),
      },
      envAuth,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

    const verificar = await app.request(
      `${origem}/api/auth/verificar-codigo`,
      {
        method: 'POST',
        headers: cabecalhos,
        body: JSON.stringify({ email, codigo }),
      },
      envAuth,
    )
    expect(verificar.status).toBe(200)
    const cookies = verificar.headers.getSetCookie().map((c) => c.split(';')[0]!)
    if (opcoesAuth?.espacoId) {
      cookies.push(`espaco_ativo=${opcoesAuth.espacoId}`)
    }
    return cookies.join('; ')
  }

  return { app, env, autenticar }
}

describe('helpers puros da tela Hoje (NUC.6)', () => {
  it('ordena cartões por horário crescente, depois sem horário por prioridade e por id', () => {
    const cartoes: Cartao[] = [
      { id: 'sem-hora-b', encaixeId: 'e1', bloco: 'nucleo', titulo: 'B', prioridade: 2, conteudo: { tipo: 'texto', mensagem: 'b' } },
      { id: 'tarde', encaixeId: 'e2', bloco: 'agenda', titulo: 'Tarde', horario: '17:00', prioridade: 1, conteudo: { tipo: 'texto', mensagem: 't' } },
      { id: 'sem-hora-a', encaixeId: 'e3', bloco: 'nucleo', titulo: 'A', prioridade: 1, conteudo: { tipo: 'texto', mensagem: 'a' } },
      { id: 'manha-2', encaixeId: 'e4', bloco: 'agenda', titulo: 'Manhã 2', horario: '09:00', prioridade: 3, conteudo: { tipo: 'texto', mensagem: 'm2' } },
      { id: 'manha-1', encaixeId: 'e5', bloco: 'agenda', titulo: 'Manhã 1', horario: '09:00', prioridade: 1, conteudo: { tipo: 'texto', mensagem: 'm1' } },
      { id: 'sem-hora-a2', encaixeId: 'e6', bloco: 'nucleo', titulo: 'A2', prioridade: 1, conteudo: { tipo: 'texto', mensagem: 'a2' } },
    ]

    expect(ordenarCartoes(cartoes).map((c) => c.id)).toEqual([
      'manha-1',
      'manha-2',
      'tarde',
      'sem-hora-a',
      'sem-hora-a2',
      'sem-hora-b',
    ])
  })

  it('formata a data do espaço por extenso em português sem deslocar o dia', () => {
    expect(formatarDataPorExtenso('2026-11-27')).toBe('sexta-feira, 27 de novembro')
    expect(formatarDataPorExtenso('2026-11-28')).toBe('sábado, 28 de novembro')
  })
})

describe('motor de encaixes da tela Hoje com transação somente leitura e savepoints (NUC.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: sem encaixes de produção devolve lista vazia de cartões e fuso do espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const resposta = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoResumo(['nucleo', 'agenda', 'pessoas', 'presenca']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )

    expect(ENCAIXES_PRODUCAO.map((encaixe) => encaixe.id)).toEqual([
      'nucleo.implantacao',
      'pendentes.resumo',
      'nucleo.instalar_app',
      'automacoes.aprovacoes',
      'automacoes.falhas',
      'agenda.grupos_alocados',
      'agenda.compromissos_hoje',
      'dinheiro.pendencias_provedor',
      'dinheiro.contas_amanha',
      'documentos.aceites_pendentes',
      'presenca.pendentes',
      'presenca.completar_cadastro',
      'presenca.sem_registro',
      'retencao.risco_afastamento',
      'vendas.perguntar_como_foi',
    ])
    expect(resposta).toMatchObject({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        {
          id: 'nucleo.implantacao',
          titulo: 'Implantação: 4 de 5',
          acao: { destino: '/implantacao' },
        },
        {
          id: 'pendentes.resumo',
          titulo: '3 pendentes',
          acao: { destino: '/pendentes' },
        },
        {
          id: 'presenca.pendentes',
          titulo: 'Chamada pendente',
        },
        { id: 'retencao.risco_afastamento', titulo: 'Sinais de afastamento (1)' },
        {
          id: 'presenca.sem_registro',
          titulo: 'Aulas sem chamada',
          conteudo: { tipo: 'indicador', valor: '1' },
          acao: { destino: '/presencas/sem-registro' },
        },
        {
          id: 'nucleo.instalar_app',
          titulo: 'Instalar o app no celular',
          acao: { destino: '/instalar' },
        },
      ],
    })

    const respostaEquipe = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoResumo(['nucleo', 'agenda', 'pessoas', 'presenca']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(respostaEquipe).toMatchObject({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        {
          id: 'presenca.pendentes',
          titulo: 'Chamada pendente',
        },
        {
          id: 'nucleo.instalar_app',
          titulo: 'Instalar o app no celular',
          acao: { destino: '/instalar' },
        },
        { id: 'agenda.grupos_alocados', conteudo: { tipo: 'lista', itens: [{ id: DEMO_IDS.grupoA, titulo: 'Infantil 6 a 9' }] } },
      ],
    })

    // Quando equipeA já registrou o app instalado, o cartão de instalar some e restam pendentes e turmas.
    await banco.db.execute(sql`
      insert into public.eventos (id, espaco_id, tipo, alvo_tipo, alvo_id, dados)
      values (
        '019a0000-0000-7000-8000-000000009811'::uuid,
        ${DEMO_IDS.espacoA}::uuid,
        'nucleo.app_instalado',
        'usuario',
        ${DEMO_IDS.equipeA}::uuid,
        '{"modo":"standalone"}'::jsonb
      )
    `)
    const respostaEquipeInstalada = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoResumo(['nucleo', 'agenda', 'pessoas', 'presenca']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(respostaEquipeInstalada.cartoes).toHaveLength(2)
    expect(respostaEquipeInstalada).toMatchObject({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        { id: 'presenca.pendentes', encaixeId: 'presenca.pendentes', bloco: 'presenca', prioridade: 12, titulo: 'Chamada pendente' },
        { id: 'agenda.grupos_alocados', encaixeId: 'agenda.grupos_alocados', bloco: 'agenda', prioridade: 30, titulo: 'Turmas', acao: { rotulo: 'Ver agenda', destino: '/agenda' }, conteudo: { tipo: 'lista', itens: [{ id: DEMO_IDS.grupoA, titulo: 'Infantil 6 a 9' }] } },
      ],
    })

    // Rahz nunca vê o cartão de instalar o app; quando dono e equipe já instalaram, vê só os cartões de presença pendente/sem registro do espaço.
    await banco.db.execute(sql`
      insert into public.eventos (id, espaco_id, tipo, alvo_tipo, alvo_id, dados)
      values (
        '019a0000-0000-7000-8000-000000009812'::uuid,
        ${DEMO_IDS.espacoA}::uuid,
        'nucleo.app_instalado',
        'usuario',
        ${DEMO_IDS.donoA}::uuid,
        '{"modo":"standalone"}'::jsonb
      )
    `)
    const respostaRahz = await comTransacaoLeituraNoBanco(banco.db, RAHZ_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: RAHZ_A,
        espaco: espacoResumo(['nucleo', 'agenda', 'pessoas', 'presenca']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(respostaRahz.cartoes.map((c) => c.id)).toEqual(['pendentes.resumo', 'presenca.pendentes', 'retencao.risco_afastamento', 'presenca.sem_registro'])
  })

  it('papeisExcluidos é opcional e não altera encaixes existentes sem o campo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const execucoesSemCampo: string[] = []
    const encaixeSemExclusao: Encaixe = {
      id: 'teste.sem_exclusao',
      tela: 'hoje',
      bloco: 'nucleo',
      prioridade: 1,
      papelMinimo: 'equipe',
      async carregar(contexto) {
        execucoesSemCampo.push(contexto.papel)
        return [
          {
            id: 'cartao.sem_exclusao',
            encaixeId: 'teste.sem_exclusao',
            bloco: 'nucleo',
            prioridade: 1,
            titulo: 'Sem exclusão',
            conteudo: { tipo: 'texto', mensagem: 'Ativo para todos os papéis' },
          },
        ]
      },
    }

    const execucoesComExclusao: string[] = []
    const encaixeComExclusao: Encaixe = {
      id: 'teste.com_exclusao',
      tela: 'hoje',
      bloco: 'nucleo',
      prioridade: 2,
      papelMinimo: 'equipe',
      papeisExcluidos: ['rahz'],
      async carregar(contexto) {
        execucoesComExclusao.push(contexto.papel)
        return [
          {
            id: 'cartao.com_exclusao',
            encaixeId: 'teste.com_exclusao',
            bloco: 'nucleo',
            prioridade: 2,
            titulo: 'Com exclusão',
            conteudo: { tipo: 'texto', mensagem: 'Oculto para rahz' },
          },
        ]
      },
    }

    for (const ctx of [EQUIPE_A, DONO_A, RAHZ_A]) {
      const res = await comTransacaoLeituraNoBanco(banco.db, ctx, (tx) =>
        executarEncaixesHoje({
          tx: tx as unknown as TransacaoNodePg,
          contexto: ctx,
          espaco: espacoResumo(['nucleo']),
          agora: new Date('2026-11-28T14:00:00.000Z'),
          encaixes: [encaixeSemExclusao, encaixeComExclusao],
        }),
      )
      expect(res.cartoes.some((c) => c.id === 'cartao.sem_exclusao')).toBe(true)
      expect(res.cartoes.some((c) => c.id === 'cartao.com_exclusao')).toBe(ctx.papel !== 'rahz')
    }

    expect(execucoesSemCampo).toEqual(['equipe', 'dono', 'rahz'])
    expect(execucoesComExclusao).toEqual(['equipe', 'dono'])
  })

  it('calcula a virada do dia pelo fuso do espaço (America/Sao_Paulo)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    // 02:30 UTC ainda é 23:30 do dia anterior em America/Sao_Paulo (-03:00).
    const antesDaMeiaNoite = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoResumo(['nucleo']),
        agora: new Date('2026-11-28T02:30:00.000Z'),
        encaixes: [],
      }),
    )
    expect(antesDaMeiaNoite.data).toBe('2026-11-27')
    expect(formatarDataPorExtenso(antesDaMeiaNoite.data)).toBe('sexta-feira, 27 de novembro')

    // 03:30 UTC já é 00:30 do novo dia em America/Sao_Paulo (-03:00).
    const depoisDaMeiaNoite = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoResumo(['nucleo']),
        agora: new Date('2026-11-28T03:30:00.000Z'),
        encaixes: [],
      }),
    )
    expect(depoisDaMeiaNoite.data).toBe('2026-11-28')
    expect(formatarDataPorExtenso(depoisDaMeiaNoite.data)).toBe('sábado, 28 de novembro')
  })

  it('CA2: ordena dois encaixes em ordem cronológica mesmo registrados invertidos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const resposta = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoResumo(['nucleo', 'agenda']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes: ENCAIXES_TESTE_HORARIOS,
      }),
    )

    expect(resposta.cartoes.map((c) => `${c.horario} ${c.encaixeId}`)).toEqual([
      '09:00 teste.horario-manha',
      '17:00 teste.horario-tarde',
    ])
  })

  it('CA3: erro real de SQL (42P01), tentativa de escrita (25006) e erro de JS falham isolados em savepoints sem derrubar os demais cartões nem vazar detalhes', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const falhasRegistradas: Array<{ encaixeId: string; erro: unknown }> = []
    const encaixeEscritaProibida: Encaixe = {
      id: 'teste.escrita-proibida',
      tela: 'hoje',
      bloco: 'nucleo',
      prioridade: 45,
      papelMinimo: 'equipe',
      async carregar(contexto) {
        await contexto.tx.execute(sql`create temp table se_nao_barrar (id int)`)
        return []
      },
    }

    const encaixes: readonly Encaixe[] = [
      ENCAIXES_TESTE_COMPLETOS[0]!, // 17:00 tarde
      ENCAIXES_TESTE_COMPLETOS[2]!, // erro-sql (42P01)
      encaixeEscritaProibida, // erro-sql (25006 read-only)
      ENCAIXES_TESTE_COMPLETOS[3]!, // erro-js
      ENCAIXES_TESTE_COMPLETOS[1]!, // 09:00 manhã (executa depois das falhas SQL na MESMA transação!)
    ]

    const resposta = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoResumo(['nucleo', 'agenda']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes,
        aoFalharEncaixe: (encaixe, erro) => {
          falhasRegistradas.push({ encaixeId: encaixe.id, erro })
        },
      }),
    )

    // Os dois cartões sadios (inclusive o que rodou DEPOIS dos erros SQL) foram carregados na mesma transação.
    expect(resposta.cartoes.filter((c) => !c.erro).map((c) => c.encaixeId)).toEqual([
      'teste.horario-manha',
      'teste.horario-tarde',
    ])

    // Cada encaixe com erro virou cartão de erro sanitizado.
    const cartoesErro = resposta.cartoes.filter((c) => c.erro)
    expect(cartoesErro).toHaveLength(3)
    for (const cartao of cartoesErro) {
      expect(cartao.conteudo).toEqual({ tipo: 'erro', mensagem: MENSAGEM_ERRO_ENCAIXE })
    }

    // Nenhum detalhe interno de SQL ou mensagem JS vaza na resposta.
    const serializado = JSON.stringify(resposta)
    expect(serializado).not.toContain('tabela_inexistente_prova_hoje')
    expect(serializado).not.toContain('Falha controlada de prova')
    expect(serializado).not.toContain('read-only')
    expect(serializado).not.toContain('42P01')
    expect(serializado).not.toContain('25006')

    // Todas as três falhas foram reportadas ao callback de observabilidade.
    expect(falhasRegistradas.map((f) => f.encaixeId)).toEqual([
      'teste.erro-sql',
      'teste.escrita-proibida',
      'teste.erro-js',
    ])
  })

  it('CA4 e CA5: encaixe de bloco desligado ou de papel acima do usuário não roda nenhuma consulta', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const spyBlocoDesligado = vi.fn(async () => [
      {
        id: 'nao-deve-rodar-bloco',
        encaixeId: 'spy.bloco-desligado',
        bloco: 'presenca' as const,
        titulo: 'Presença',
        prioridade: 1,
        conteudo: { tipo: 'texto' as const, mensagem: 'Nunca deve aparecer' },
      },
    ])
    const spySoDono = vi.fn(async () => [
      {
        id: 'nao-deve-rodar-dono',
        encaixeId: 'spy.so-dono',
        bloco: 'nucleo' as const,
        titulo: 'Só dono',
        prioridade: 1,
        conteudo: { tipo: 'texto' as const, mensagem: 'Nunca deve aparecer' },
      },
    ])
    const spyOutraTela = vi.fn(async () => [
      {
        id: 'nao-deve-rodar-ficha',
        encaixeId: 'spy.outra-tela',
        bloco: 'nucleo' as const,
        titulo: 'Ficha',
        prioridade: 1,
        conteudo: { tipo: 'texto' as const, mensagem: 'Nunca deve aparecer' },
      },
    ])

    const encaixes: readonly Encaixe[] = [
      { id: 'spy.bloco-desligado', tela: 'hoje', bloco: 'presenca', prioridade: 10, papelMinimo: 'equipe', carregar: spyBlocoDesligado },
      { id: 'spy.so-dono', tela: 'hoje', bloco: 'nucleo', prioridade: 11, papelMinimo: 'dono', carregar: spySoDono },
      { id: 'spy.outra-tela', tela: 'ficha', bloco: 'nucleo', prioridade: 12, papelMinimo: 'equipe', carregar: spyOutraTela },
      ENCAIXES_TESTE_HORARIOS[1]!, // 09:00 nucleo (ligado, equipe)
    ]

    const resposta = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoResumo(['nucleo', 'agenda']),
        agora: new Date('2026-11-28T14:00:00.000Z'),
        encaixes,
      }),
    )

    expect(spyBlocoDesligado).not.toHaveBeenCalled()
    expect(spySoDono).not.toHaveBeenCalled()
    expect(spyOutraTela).not.toHaveBeenCalled()
    expect(resposta.cartoes.map((c) => c.encaixeId)).toEqual(['teste.horario-manha'])
  })
})

describe('rotas HTTP /api/hoje e /api/demo/hoje (NUC.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('GET /api/hoje exige sessão (401), devolve cartoes: [] para equipe, cartão de implantação para dono e nunca executa encaixes de teste', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })
    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
    })

    const semSessao = await app.request('http://localhost/api/hoje', {}, env)
    expect(semSessao.status).toBe(401)

    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, { espacoId: DEMO_IDS.espacoA })
    const resposta = await app.request(
      'http://localhost/api/hoje?cenario=horarios',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    expect(await resposta.json()).toMatchObject({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        { id: 'presenca.pendentes', titulo: 'Chamada pendente' },
        { id: 'nucleo.instalar_app', titulo: 'Instalar o app no celular' },
        { id: 'agenda.grupos_alocados', conteudo: { tipo: 'lista', itens: [{ id: DEMO_IDS.grupoA, titulo: 'Infantil 6 a 9' }] } },
      ],
    })

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, { espacoId: DEMO_IDS.espacoA })
    const respostaDono = await app.request(
      'http://localhost/api/hoje?cenario=horarios',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respostaDono.status).toBe(200)
    expect(await respostaDono.json()).toMatchObject({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        { id: 'nucleo.implantacao', titulo: 'Implantação: 5 de 7' },
        { id: 'pendentes.resumo', titulo: '3 pendentes' },
        { id: 'presenca.pendentes', titulo: 'Chamada pendente' },
        { id: 'retencao.risco_afastamento', titulo: 'Sinais de afastamento (1)' },
        { id: 'documentos.aceites_pendentes', titulo: 'Consentimentos pendentes' },
        { id: 'presenca.sem_registro', titulo: 'Aulas sem chamada' },
        { id: 'nucleo.instalar_app', titulo: 'Instalar o app no celular' },
      ],
    })
  })

  it('GET /api/demo/hoje devolve 404 antes do handler fora de desenvolvimento/teste e roda em teste respeitando papel, blocos e observabilidade sanitizada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const errosCapturados: Array<{ erro: unknown; contexto: Record<string, unknown> }> = []
    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
      capturarErro: (erro, contexto) => {
        errosCapturados.push({ erro, contexto })
      },
    })

    // Em produção e sem AMBIENTE: 404 mesmo sem sessão e também autenticado (nunca entra no handler).
    const cookieDonoProd = await autenticar(DEMO_EMAILS.donoA, {
      espacoId: DEMO_IDS.espacoA,
      env: { ...env, AMBIENTE: 'producao' },
      origem: 'https://app.example',
      ip: '198.51.100.20',
    })
    for (const ambienteProibido of ['producao', 'staging', '', undefined]) {
      const semSessao404 = await app.request(
        'https://app.example/api/demo/hoje',
        {},
        { ...env, AMBIENTE: ambienteProibido },
      )
      expect(semSessao404.status).toBe(404)

      const autenticado404 = await app.request(
        'https://app.example/api/demo/hoje',
        { headers: { Cookie: cookieDonoProd } },
        { ...env, AMBIENTE: ambienteProibido },
      )
      expect(autenticado404.status).toBe(404)
    }

    // Em ambiente teste: dono vê cartão de gestão (papelMinimo: dono), cards ordenados e 2 cards de erro sanitizados.
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, { espacoId: DEMO_IDS.espacoA })
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const respDono = await app.request(
        'http://localhost/api/demo/hoje',
        { headers: { Cookie: cookieDono } },
        env,
      )
      expect(respDono.status).toBe(200)
      const corpoDono = (await respDono.json()) as RespostaHoje
      expect(corpoDono.cartoes.filter((c) => !c.erro).map((c) => c.encaixeId)).toEqual([
        'teste.horario-manha',
        'teste.bloco-presenca',
        'teste.horario-tarde',
        'teste.so-dono',
      ])
      expect(corpoDono.cartoes.filter((c) => c.erro)).toHaveLength(2)

      // Log estruturado + Sentry receberam as duas falhas sem vazar dados pessoais ou stack na resposta.
      expect(erroConsole).toHaveBeenCalledTimes(2)
      expect(errosCapturados).toHaveLength(2)
      const logs = erroConsole.mock.calls.map(([linha]) => JSON.parse(String(linha)) as Record<string, unknown>)
      expect(logs).toEqual([
        {
          rota: '/api/demo/hoje',
          encaixeId: 'teste.erro-sql',
          bloco: 'nucleo',
          codigo: '42P01',
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.donoA,
        },
        {
          rota: '/api/demo/hoje',
          encaixeId: 'teste.erro-js',
          bloco: 'nucleo',
          codigo: 'DESCONHECIDO',
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.donoA,
        },
      ])

      // Cenário ?cenario=horarios retorna apenas os 2 cartões em ordem cronológica (09:00 antes de 17:00).
      const respHorarios = await app.request(
        'http://localhost/api/demo/hoje?cenario=horarios',
        { headers: { Cookie: cookieDono } },
        env,
      )
      expect(respHorarios.status).toBe(200)
      const corpoHorarios = (await respHorarios.json()) as RespostaHoje
      expect(corpoHorarios.cartoes.map((c) => `${c.horario} ${c.encaixeId}`)).toEqual([
        '09:00 teste.horario-manha',
        '17:00 teste.horario-tarde',
      ])

      // Equipe não recebe o cartão exclusivo do dono.
      const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, { espacoId: DEMO_IDS.espacoA })
      const respEquipe = await app.request(
        'http://localhost/api/demo/hoje',
        { headers: { Cookie: cookieEquipe } },
        env,
      )
      expect(respEquipe.status).toBe(200)
      const corpoEquipe = (await respEquipe.json()) as RespostaHoje
      expect(corpoEquipe.cartoes.some((c) => c.encaixeId === 'teste.so-dono')).toBe(false)
    } finally {
      erroConsole.mockRestore()
    }
  })

  it('DIN.9 CA4 (NUC-11): com cobranças vencidas no banco, GET /api/hoje do dono não traz nenhum dado de atraso nem do bloco dinheiro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })
    const { app, env, autenticar } = await prepararAppHttp(banco, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
    })

    // Confirma que existem cobranças vencidas no banco do espaço A.
    const vencidas = await banco.pglite.query<{ total: number }>(
      `select count(*)::int as total from public.cobrancas
       where espaco_id = $1 and situacao in ('aberta', 'parcial') and vencimento < date '2026-11-28'`,
      [DEMO_IDS.espacoA],
    )
    expect(vencidas.rows[0]?.total).toBeGreaterThan(0)

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, { espacoId: DEMO_IDS.espacoA })
    const resposta = await app.request(
      'http://localhost/api/hoje',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as RespostaHoje

    // Nenhum cartão do bloco dinheiro e nenhuma menção a atraso, acordo ou cobrança vencida.
    expect(corpo.cartoes.some((c) => c.bloco === 'dinheiro')).toBe(false)
    const texto = JSON.stringify(corpo).toLowerCase()
    expect(texto).not.toContain('atraso')
    expect(texto).not.toContain('vencid')
    expect(texto).not.toContain('inadimpl')
    expect(texto).not.toContain('acordo')
    expect(texto).not.toContain('cobranca')
  })

  it('DIN.14 CA3: na véspera do vencimento, Hoje do dono mostra "Conta a pagar amanhã: Aluguel da sede", ignora pagas e oculta da equipe', async () => {
    banco = await prepararBanco()
    const vespera = new Date('2026-06-04T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: vespera })
    const { app, env, autenticar } = await prepararAppHttp(banco, { agora: () => vespera })

    // Dono vê o cartão da conta aberta que vence amanhã (05/06) e não vê a conta já paga no mesmo dia.
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, { espacoId: DEMO_IDS.espacoA })
    const respDono = await app.request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }, env)
    expect(respDono.status).toBe(200)
    const hojeDono = (await respDono.json()) as RespostaHoje
    const cartaoConta = hojeDono.cartoes.find((c) => c.encaixeId === 'dinheiro.contas_amanha')
    expect(cartaoConta).toMatchObject({
      id: 'dinheiro.contas_amanha',
      bloco: 'dinheiro',
      titulo: 'Conta a pagar amanhã: Aluguel da sede',
      subtitulo: 'Locador da sede · Aluguel',
      conteudo: {
        tipo: 'texto',
        mensagem: 'R$ 1.500,00 · vence em 05/06/2026',
      },
      acao: {
        rotulo: 'Ver contas a pagar',
        destino: '/contas',
      },
    })
    expect(JSON.stringify(hojeDono.cartoes)).not.toContain('Conta paga de demonstração')

    // Equipe não recebe o cartão nem qualquer texto da conta a pagar.
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, { espacoId: DEMO_IDS.espacoA })
    const respEquipe = await app.request('http://localhost/api/hoje', { headers: { Cookie: cookieEquipe } }, env)
    expect(respEquipe.status).toBe(200)
    const hojeEquipe = (await respEquipe.json()) as RespostaHoje
    expect(hojeEquipe.cartoes.some((c) => c.bloco === 'dinheiro')).toBe(false)
    expect(JSON.stringify(hojeEquipe.cartoes)).not.toContain('Aluguel da sede')
  })

  it('DIN.14 CA3: calcula a véspera na virada de mês e agrupa múltiplas contas sem misturar espaços', async () => {
    banco = await prepararBanco()
    const viradaMes = new Date('2026-06-30T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: viradaMes })

    const catA = (
      await banco.pglite.query<{ id: string }>(
        `select id from public.categorias where espaco_id = $1 and chave_pacote = 'federacao' limit 1`,
        [DEMO_IDS.espacoA],
      )
    ).rows[0]!

    await banco.pglite.query(
      `insert into public.contas_pagar
        (id, espaco_id, favorecido_organizacao_id, categoria_id, descricao, valor_centavos, vencimento, competencia, recorrente, situacao)
       values
        ('019a0000-0000-7000-8000-000000009911'::uuid, $1::uuid, $2::uuid, $3::uuid, 'Federação', 25000, date '2026-07-01', date '2026-07-01', false, 'aberta'),
        ('019a0000-0000-7000-8000-000000009912'::uuid, $1::uuid, $2::uuid, $3::uuid, 'Taxa anual', 18000, date '2026-07-01', date '2026-07-01', false, 'aberta')`,
      [DEMO_IDS.espacoA, DEMO_IDS.organizacaoFederacaoA, catA.id],
    )

    const { app, env, autenticar } = await prepararAppHttp(banco, { agora: () => viradaMes })
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, { espacoId: DEMO_IDS.espacoA })
    const respA = await app.request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoA } }, env)
    expect(respA.status).toBe(200)
    const hojeA = (await respA.json()) as RespostaHoje
    const cartaoA = hojeA.cartoes.find((c) => c.encaixeId === 'dinheiro.contas_amanha')
    expect(cartaoA).toMatchObject({
      titulo: 'Contas a pagar amanhã (2)',
      acao: { destino: '/contas' },
    })
    expect(cartaoA?.conteudo).toEqual({
      tipo: 'lista',
      itens: [
        {
          id: '019a0000-0000-7000-8000-000000009911',
          titulo: 'Conta a pagar amanhã: Federação',
          detalhe: 'R$ 250,00 · Federação de Judô do RJ',
          etiqueta: '01/07/2026',
        },
        {
          id: '019a0000-0000-7000-8000-000000009912',
          titulo: 'Conta a pagar amanhã: Taxa anual',
          detalhe: 'R$ 180,00 · Federação de Judô do RJ',
          etiqueta: '01/07/2026',
        },
      ],
    })

    // Dono do espaço B não vê nenhuma das contas do espaço A na virada do mês.
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, { espacoId: DEMO_IDS.espacoB })
    const respB = await app.request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoB } }, env)
    expect(respB.status).toBe(200)
    const hojeB = (await respB.json()) as RespostaHoje
    expect(hojeB.cartoes.some((c) => c.encaixeId === 'dinheiro.contas_amanha')).toBe(false)
    expect(JSON.stringify(hojeB.cartoes)).not.toContain('Taxa anual')
  })
})
