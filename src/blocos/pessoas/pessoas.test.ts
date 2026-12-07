import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { organizacoes, pessoas } from './esquema.ts'
import {
  diaNoFuso,
  idade,
  MENSAGEM_CONTATO_OBRIGATORIO,
  MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO,
  validarContato,
} from './regras.ts'
import { atualizar, buscarPorTelefone, criar, listar, obter } from './servico.ts'
import { normalizarTelefoneE164 } from './telefone.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const MEMBRO_AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

describe('normalização de telefone em E.164 (FUN.6)', () => {
  it('normaliza formatos brasileiros variados e números internacionais para E.164', () => {
    expect(normalizarTelefoneE164('(21) 99999-0000')).toBe('+5521999990000')
    expect(normalizarTelefoneE164('21999990000')).toBe('+5521999990000')
    expect(normalizarTelefoneE164('+55 21 99999-0000')).toBe('+5521999990000')
    expect(normalizarTelefoneE164('5521999990000')).toBe('+5521999990000')
    expect(normalizarTelefoneE164('(21) 3333-4444')).toBe('+552133334444')
    expect(normalizarTelefoneE164('+1 415 555 2671')).toBe('+14155552671')
  })

  it('devolve null para telefones inválidos ou vazios', () => {
    expect(normalizarTelefoneE164('')).toBeNull()
    expect(normalizarTelefoneE164('   ')).toBeNull()
    expect(normalizarTelefoneE164('123')).toBeNull()
    expect(normalizarTelefoneE164('nao-e-telefone')).toBeNull()
    expect(normalizarTelefoneE164('00000000000')).toBeNull()
  })
})

describe('bloco pessoas e organizações (FUN.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('NUC.1: criar e atualizar registram somente IDs e nomes dos campos realmente alterados', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const criada = await criar(executar, DONO_A, {
      nome: 'Pessoa Sintética', email: 'pessoa@teste.local', telefone: '(21) 98888-1234',
    })
    expect(criada.ok).toBe(true)
    if (!criada.ok) throw new Error('Criação deveria ter sucesso.')

    await atualizar(executar, DONO_A, criada.dados.id, { nome: 'Novo Nome Sintético', email: 'pessoa@teste.local', origem: 'site' })
    const registros = await banco.db.execute<{
      tipo: string; pessoa_id: string; alvo_tipo: string; alvo_id: string; ator_id: string; dados: unknown; id: string
    }>(sql`select * from public.eventos where pessoa_id = ${criada.dados.id}::uuid order by ocorrido_em, id`)
    expect(registros.rows).toHaveLength(2)
    expect(registros.rows.map(({ tipo, pessoa_id, alvo_tipo, alvo_id, ator_id, dados }) =>
      ({ tipo, pessoa_id, alvo_tipo, alvo_id, ator_id, dados }),
    )).toEqual([
      { tipo: 'pessoa.criada', pessoa_id: criada.dados.id, alvo_tipo: 'pessoa', alvo_id: criada.dados.id,
        ator_id: DONO_A.usuarioId, dados: { camposAlterados: ['nome', 'email', 'telefone'] } },
      { tipo: 'pessoa.atualizada', pessoa_id: criada.dados.id, alvo_tipo: 'pessoa', alvo_id: criada.dados.id,
        ator_id: DONO_A.usuarioId, dados: { camposAlterados: ['nome', 'origem'] } },
    ])
    expect(registros.rows.every((evento) => /^[0-9a-f-]{14}7/.test(evento.id))).toBe(true)
  })

  it('NUC.1: rollback depois do evento desfaz a criação ou atualização e o histórico juntos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const pessoasAntes = await banco.db.select().from(pessoas)
    const eventosAntes = (await banco.db.execute(sql`select * from public.eventos order by id`)).rows
    const vistosNaTransacao: number[] = []
    const executarComRollback = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, async (tx) => {
        await fn(tx as unknown as TransacaoNodePg)
        const eventos = await tx.execute(sql`select id from public.eventos where espaco_id = ${contexto.espacoId}::uuid`)
        vistosNaTransacao.push(eventos.rows.length)
        throw new Error('FALHA_APOS_EVENTO')
      })

    await expect(
      criar(executarComRollback, DONO_A, { nome: 'Pessoa para rollback', telefone: '(21) 98888-0001' }),
    ).rejects.toThrow('FALHA_APOS_EVENTO')
    await expect(atualizar(executarComRollback, DONO_A, DEMO_IDS.pessoaA1, { nome: 'Alteração para rollback' })).rejects.toThrow('FALHA_APOS_EVENTO')
    expect(vistosNaTransacao).toEqual([2, 2])
    expect(await banco.db.select().from(pessoas)).toEqual(pessoasAntes)
    expect((await banco.db.execute(sql`select * from public.eventos order by id`)).rows).toEqual(eventosAntes)
  })

  it('NUC.1: falha real na inserção do evento desfaz a pessoa criada ou atualizada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const pessoasAntes = await banco.db.select().from(pessoas)
    const eventosAntes = (await banco.db.execute(sql`select * from public.eventos order by id`)).rows
    // Falha injetada só no banco descartável, sem substituir registrarEvento ou a transação.
    await banco.db.execute(sql`create function privado.recusar_evento_teste() returns trigger language plpgsql as $$
      begin raise exception 'FALHA_EVENTO_TESTE' using errcode = 'P0001'; end; $$`)
    await banco.db.execute(sql`create trigger recusar_evento_teste before insert on public.eventos
      for each row execute function privado.recusar_evento_teste()`)
    const executar = criarExecutor(banco)

    await expect(
      criar(executar, DONO_A, { nome: 'Pessoa sem evento', telefone: '(21) 98888-0002' }),
    ).rejects.toMatchObject({ cause: { code: 'P0001' } })
    await expect(atualizar(executar, DONO_A, DEMO_IDS.pessoaA1, { nome: 'Alteração sem evento' })).rejects.toMatchObject({ cause: { code: 'P0001' } })
    expect(await banco.db.select().from(pessoas)).toEqual(pessoasAntes)
    expect((await banco.db.execute(sql`select * from public.eventos order by id`)).rows).toEqual(eventosAntes)
  })

  it('NUC.1: entrada inválida, referência recusada e pessoa inexistente não deixam eventos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const antes = (await banco.db.execute(sql`select * from public.eventos order by id`)).rows
    expect((await criar(executar, DONO_A, { nome: '' })).ok).toBe(false)
    expect(
      (
        await criar(executar, DONO_A, {
          nome: 'Referência cruzada',
          telefone: '(21) 98888-0003',
          organizacaoId: DEMO_IDS.organizacaoB,
        })
      ).ok,
    ).toBe(false)
    expect((await atualizar(executar, DONO_A, DEMO_IDS.pessoaB1, { nome: 'Pessoa invisível' })).ok).toBe(false)
    expect((await atualizar(executar, DONO_A, DEMO_IDS.pessoaA1, {})).ok).toBe(false)
    expect((await banco.db.execute(sql`select * from public.eventos order by id`)).rows).toEqual(antes)
  })

  it('CA1: pessoa criada no espaço A fica invisível para dono de B e membro compartilhado com B ativo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const criada = await criar(executar, DONO_A, {
      nome: 'Mariana Alencar de Souza',
      email: '  Mariana.Alencar@Exemplo.Invalid ',
      telefone: '(21) 98888-1234',
      origem: 'instagram',
    })
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    expect(criada.dados.espacoId).toBe(DEMO_IDS.espacoA)
    expect(criada.dados.email).toBe('mariana.alencar@exemplo.invalid')
    expect(criada.dados.telefone).toBe('+5521988881234')

    const obtidaEmA = await obter(executar, DONO_A, criada.dados.id)
    expect(obtidaEmA.ok).toBe(true)

    const obtidaPorDonoB = await obter(executar, DONO_B, criada.dados.id)
    expect(obtidaPorDonoB).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    })

    const obtidaPorMembroAmbosEmB = await obter(executar, MEMBRO_AMBOS_B, criada.dados.id)
    expect(obtidaPorMembroAmbosEmB.ok).toBe(false)
    if (!obtidaPorMembroAmbosEmB.ok) {
      expect(obtidaPorMembroAmbosEmB.status).toBe(404)
    }

    const buscaEmB = await buscarPorTelefone(executar, DONO_B, '(21) 98888-1234')
    expect(buscaEmB).toEqual({ ok: true, dados: [] })

    const listaEmB = await listar(executar, DONO_B)
    expect(listaEmB.some((p) => p.id === criada.dados.id)).toBe(false)
  })

  it('CA2: banco recusa com 23503 pessoa apontando para organização de outro espaço e serviço devolve 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Prova direta no banco (inclusive sem RLS, como dono da tabela): FK composta impede o vínculo cruzado.
    let erroBanco: unknown
    try {
      await banco.db.insert(pessoas).values({
        espacoId: DEMO_IDS.espacoA,
        organizacaoId: DEMO_IDS.organizacaoB,
        nome: 'Tentativa Cruzada',
      })
    } catch (erro) {
      erroBanco = erro
    }
    expect(erroBanco).toBeDefined()
    expect(extrairCodigoErroBanco(erroBanco)).toBe('23503')

    // No serviço, criar com organizacaoId de outro espaço devolve 404 NOT_FOUND.
    const resultadoCriar = await criar(executar, DONO_A, {
      nome: 'Pessoa Sem Vinculo Cruzado',
      telefone: '(21) 98888-0004',
      organizacaoId: DEMO_IDS.organizacaoB,
    })
    expect(resultadoCriar).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Organização não encontrada neste espaço.',
    })

    // Atualizar pessoa existente tentando apontar para organização de B também devolve 404.
    const resultadoAtualizar = await atualizar(executar, DONO_A, DEMO_IDS.pessoaA1, {
      organizacaoId: DEMO_IDS.organizacaoB,
    })
    expect(resultadoAtualizar).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Organização não encontrada neste espaço.',
    })

    // Organização do próprio espaço A é aceita normalmente.
    const resultadoValido = await criar(executar, DONO_A, {
      nome: 'Pessoa Na Organizacao A',
      telefone: '(21) 98888-0005',
      organizacaoId: DEMO_IDS.organizacaoA,
    })
    expect(resultadoValido.ok).toBe(true)
    if (resultadoValido.ok) {
      expect(resultadoValido.dados.organizacaoId).toBe(DEMO_IDS.organizacaoA)
    }
  })

  it('CA3: buscarPorTelefone encontra pessoa gravada em E.164 independente do formato de entrada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const criada = await criar(executar, DONO_A, {
      nome: 'Rafael Nogueira',
      telefone: '+5521999990000',
    })
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    for (const formato of ['(21) 99999-0000', '21999990000', '+55 21 99999-0000', '5521999990000']) {
      const busca = await buscarPorTelefone(executar, DONO_A, formato)
      expect(busca.ok).toBe(true)
      if (busca.ok) {
        expect(busca.dados.map((p) => p.id)).toEqual([criada.dados.id])
      }
    }

    const buscaInvalida = await buscarPorTelefone(executar, DONO_A, '12345')
    expect(buscaInvalida.ok).toBe(false)
    if (!buscaInvalida.ok) {
      expect(buscaInvalida.status).toBe(400)
      expect(buscaInvalida.code).toBe('VALIDATION_FAILED')
    }
  })

  it('CA4: aceita duas pessoas com o mesmo telefone no mesmo espaço e devolve ambas na busca', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const mae = await criar(executar, DONO_A, {
      nome: 'Carla Ferreira da Silva',
      telefone: '(21) 97777-8888',
    })
    const filho = await criar(executar, DONO_A, {
      nome: 'Lucas Ferreira da Silva',
      telefone: '21977778888',
    })

    expect(mae.ok).toBe(true)
    expect(filho.ok).toBe(true)
    if (!mae.ok || !filho.ok) return

    const busca = await buscarPorTelefone(executar, DONO_A, '+55 21 97777-8888')
    expect(busca.ok).toBe(true)
    if (busca.ok) {
      expect(busca.dados.map((p) => p.id)).toEqual([mae.dados.id, filho.dados.id])
      expect(busca.dados.every((p) => p.telefone === '+5521977778888')).toBe(true)
    }
  })

  it('aceita nome longo brasileiro, e-mail e telefone opcionais, e rejeita dados acima dos limites ou inválidos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const nomeLongo =
      'Maria Eduarda de Conceição Albuquerque Vasconcelos Pereira dos Santos Guimarães Ferreira de Oliveira Nogueira Cavalcanti de Andrade Ribeiro Mendes Júnior'
    expect(nomeLongo.length).toBeGreaterThan(140)
    expect(nomeLongo.length).toBeLessThanOrEqual(200)

    // Sem contato próprio e sem responsável: recusado com a mensagem do critério 2 (PES.1).
    const semContatoSemResponsavel = await criar(executar, DONO_A, { nome: nomeLongo })
    expect(semContatoSemResponsavel).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CONTATO_OBRIGATORIO,
      details: { contato: [MENSAGEM_CONTATO_OBRIGATORIO] },
    })

    // Sem contato próprio, mas com responsável que tem telefone no mesmo espaço: aceito.
    const semContatoComResponsavel = await criar(executar, DONO_A, {
      nome: nomeLongo,
      responsaveis: [{ pessoaId: DEMO_IDS.pessoaA1, tipo: 'pai', contatoPrincipal: true }],
    })
    expect(semContatoComResponsavel.ok).toBe(true)
    if (semContatoComResponsavel.ok) {
      expect(semContatoComResponsavel.dados.nome).toBe(nomeLongo)
      expect(semContatoComResponsavel.dados.email).toBeNull()
      expect(semContatoComResponsavel.dados.telefone).toBeNull()
    }

    const emailInvalido = await criar(executar, DONO_A, {
      nome: 'Teste Email',
      email: 'nao-e-email',
    })
    expect(emailInvalido.ok).toBe(false)
    if (!emailInvalido.ok) {
      expect(emailInvalido.status).toBe(400)
      expect(emailInvalido.code).toBe('VALIDATION_FAILED')
    }

    const telefoneInvalido = await criar(executar, DONO_A, {
      nome: 'Teste Telefone',
      telefone: '999',
    })
    expect(telefoneInvalido.ok).toBe(false)
    if (!telefoneInvalido.ok) {
      expect(telefoneInvalido.status).toBe(400)
      expect(telefoneInvalido.code).toBe('VALIDATION_FAILED')
    }

    // Check de tamanho no banco (23514) como última barreira.
    let erroCheck: unknown
    try {
      await banco.db.insert(pessoas).values({
        espacoId: DEMO_IDS.espacoA,
        nome: 'A'.repeat(201),
      })
    } catch (erro) {
      erroCheck = erro
    }
    expect(extrairCodigoErroBanco(erroCheck)).toBe('23514')
  })

  it('atualiza atualizado_em por gatilho em UPDATE e impede troca de espaco_id por gatilho em pessoas e organizacoes', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Força atualizado_em antigo para comprovar que o gatilho renova o carimbo no UPDATE.
    const passado = new Date('2025-01-01T00:00:00.000Z')
    await banco.db
      .execute(sql`update public.pessoas set atualizado_em = ${passado} where id = ${DEMO_IDS.pessoaA1}::uuid`)

    const antes = await banco.db
      .select({ atualizadoEm: pessoas.atualizadoEm })
      .from(pessoas)
      .where(eq(pessoas.id, DEMO_IDS.pessoaA1))

    const atualizada = await atualizar(executar, DONO_A, DEMO_IDS.pessoaA1, {
      origem: 'indicacao',
    })
    expect(atualizada.ok).toBe(true)
    if (!atualizada.ok) return

    expect(atualizada.dados.origem).toBe('indicacao')
    expect(atualizada.dados.atualizadoEm.getTime()).toBeGreaterThan(antes[0]!.atualizadoEm.getTime())

    // Gatilho impedir_troca_de_espaco bloqueia com 42501 mesmo como dono da tabela.
    let erroPessoa: unknown
    try {
      await banco.db
        .update(pessoas)
        .set({ espacoId: DEMO_IDS.espacoB })
        .where(eq(pessoas.id, DEMO_IDS.pessoaA1))
    } catch (erro) {
      erroPessoa = erro
    }
    expect(extrairCodigoErroBanco(erroPessoa)).toBe('42501')

    let erroOrg: unknown
    try {
      await banco.db
        .update(organizacoes)
        .set({ espacoId: DEMO_IDS.espacoB })
        .where(eq(organizacoes.id, DEMO_IDS.organizacaoA))
    } catch (erro) {
      erroOrg = erro
    }
    expect(extrairCodigoErroBanco(erroOrg)).toBe('42501')
  })
})

describe('PES.1: validarContato, idade, data_nascimento e veio_de', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('validarContato (puro): testa regra proprio_ou_responsavel e regra proprio com mensagens distintas', () => {
    const pacoteProprio = { configuracao: { pessoas: { contato: 'proprio' as const } } }

    // Regra proprio_ou_responsavel (artes-marciais):
    expect(validarContato({ telefone: '+5521999990001' }, [], PACOTE_ARTES_MARCIAIS)).toEqual({ ok: true })
    expect(validarContato({ email: 'adulto@demo.example' }, [], PACOTE_ARTES_MARCIAIS)).toEqual({ ok: true })
    expect(
      validarContato(
        { telefone: null, email: null },
        [{ telefone: '+5521999990001' }],
        PACOTE_ARTES_MARCIAIS,
      ),
    ).toEqual({ ok: true })
    expect(validarContato({ telefone: null, email: null }, [], PACOTE_ARTES_MARCIAIS)).toEqual({
      ok: false,
      mensagem: MENSAGEM_CONTATO_OBRIGATORIO,
    })
    // Responsável sem telefone ou relação de outro tipo não basta.
    expect(
      validarContato(
        { telefone: null, email: null },
        [{ telefone: null }, { tipo: 'emergencia', telefone: '+5521999990001' }],
        PACOTE_ARTES_MARCIAIS,
      ),
    ).toEqual({
      ok: false,
      mensagem: MENSAGEM_CONTATO_OBRIGATORIO,
    })

    // Regra proprio: exige telefone ou e-mail da própria pessoa e devolve mensagem própria.
    expect(validarContato({ telefone: '+5521999990001' }, [], pacoteProprio)).toEqual({ ok: true })
    expect(validarContato({ email: 'pessoa@demo.example' }, [], pacoteProprio)).toEqual({ ok: true })
    expect(
      validarContato({ telefone: null, email: null }, [{ telefone: '+5521999990001' }], pacoteProprio),
    ).toEqual({
      ok: false,
      mensagem: MENSAGEM_CONTATO_PROPRIO_OBRIGATORIO,
    })
  })

  it('CA3: idade (pura) calcula aniversário, virada de dia no fuso, nulo sem data e nascidos em 29 de fevereiro', () => {
    // Critério 3: nascido em 20/11/2018 -> 7 em 19/11/2026 e 8 em 20/11/2026.
    expect(idade({ dataNascimento: '2018-11-20' }, '2026-11-19')).toBe(7)
    expect(idade({ dataNascimento: '2018-11-20' }, '2026-11-20')).toBe(8)

    // Virada do dia no fuso do espaço (America/Sao_Paulo, UTC-3):
    const antesDaMeiaNoiteSp = diaNoFuso(new Date('2026-11-20T02:30:00.000Z'), 'America/Sao_Paulo')
    const depoisDaMeiaNoiteSp = diaNoFuso(new Date('2026-11-20T03:30:00.000Z'), 'America/Sao_Paulo')
    expect(antesDaMeiaNoiteSp).toBe('2026-11-19')
    expect(depoisDaMeiaNoiteSp).toBe('2026-11-20')
    expect(idade({ dataNascimento: '2018-11-20' }, antesDaMeiaNoiteSp)).toBe(7)
    expect(idade({ dataNascimento: '2018-11-20' }, depoisDaMeiaNoiteSp)).toBe(8)

    // Sem data de nascimento ou data de referência anterior ao nascimento -> null.
    expect(idade({ dataNascimento: null }, '2026-11-20')).toBeNull()
    expect(idade({}, '2026-11-20')).toBeNull()
    expect(idade({ dataNascimento: '2026-11-21' }, '2026-11-20')).toBeNull()

    // Nascido em 29 de fevereiro (2020-02-29):
    // Ano bissexto (2024): 3 anos em 28/02 e 4 anos em 29/02.
    expect(idade({ dataNascimento: '2020-02-29' }, '2024-02-28')).toBe(3)
    expect(idade({ dataNascimento: '2020-02-29' }, '2024-02-29')).toBe(4)
    // Ano não bissexto (2026): 5 anos em 28/02 e completa 6 anos em 01/03.
    expect(idade({ dataNascimento: '2020-02-29' }, '2026-02-28')).toBe(5)
    expect(idade({ dataNascimento: '2020-02-29' }, '2026-03-01')).toBe(6)
  })

  it('CA1 e CA2 no serviço: grava criança sem telefone com responsável válido e recusa responsável de outro espaço, inexistente ou sem telefone', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agoraFixo = () => new Date('2026-11-20T15:00:00.000Z')

    // CA1: grava criança sem telefone nem e-mail acompanhada de responsável com telefone no mesmo espaço.
    const crianca = await criar(
      executar,
      DONO_A,
      {
        nome: 'Enzo Exemplo',
        dataNascimento: '2018-11-20',
        veioDe: '  Dojô Central  ',
        responsaveis: [{ pessoaId: DEMO_IDS.pessoaA1, tipo: 'pai', contatoPrincipal: true }],
      },
      { agora: agoraFixo },
    )
    expect(crianca.ok).toBe(true)
    if (!crianca.ok) return
    expect(crianca.dados.telefone).toBeNull()
    expect(crianca.dados.email).toBeNull()
    expect(crianca.dados.dataNascimento).toBe('2018-11-20')
    expect(crianca.dados.veioDe).toBe('Dojô Central')

    // Evento pessoa.criada registra só nomes dos campos novos, nunca valores.
    const evCriacao = await banco.db.execute<{ dados: unknown }>(
      sql`select dados from public.eventos where pessoa_id = ${crianca.dados.id}::uuid and tipo = 'pessoa.criada'`,
    )
    expect(evCriacao.rows).toEqual([
      { dados: { camposAlterados: ['nome', 'dataNascimento', 'veioDe'] } },
    ])

    // CA2: sem contato próprio e sem responsável -> recusa com mensagem exata e sem evento.
    const semNada = await criar(executar, DONO_A, { nome: 'Sem Contato' }, { agora: agoraFixo })
    expect(semNada).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CONTATO_OBRIGATORIO,
      details: { contato: [MENSAGEM_CONTATO_OBRIGATORIO] },
    })

    // Responsável de outro espaço (pessoaB1) não existe sob RLS -> 404.
    const outroEspaco = await criar(
      executar,
      DONO_A,
      { nome: 'Responsável Alheio', responsaveis: [{ pessoaId: DEMO_IDS.pessoaB1, tipo: 'pai' }] },
      { agora: agoraFixo },
    )
    expect(outroEspaco).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Responsável não encontrado neste espaço.',
    })

    // Responsável inexistente -> 404.
    const inexistente = await criar(
      executar,
      DONO_A,
      {
        nome: 'Responsável Inexistente',
        responsaveis: [{ pessoaId: '019a0000-0000-7000-8000-000000009999', tipo: 'mae' }],
      },
      { agora: agoraFixo },
    )
    expect(inexistente.ok).toBe(false)
    if (!inexistente.ok) expect(inexistente.status).toBe(404)

    // Responsável do mesmo espaço que não tem telefone (a própria criança sem telefone) não conta.
    const responsavelSemTelefone = await criar(
      executar,
      DONO_A,
      { nome: 'Segundo Filho', responsaveis: [{ pessoaId: crianca.dados.id, tipo: 'outro' }] },
      { agora: agoraFixo },
    )
    expect(responsavelSemTelefone.ok).toBe(false)
    if (!responsavelSemTelefone.ok) {
      expect(responsavelSemTelefone.message).toBe(MENSAGEM_CONTATO_OBRIGATORIO)
    }

    // Responsável apenas com e-mail (sem telefone) também não conta.
    const soEmail = await criar(
      executar,
      DONO_A,
      { nome: 'Adulto Só Email', email: 'so-email@demo.example' },
      { agora: agoraFixo },
    )
    expect(soEmail.ok).toBe(true)
    if (!soEmail.ok) return
    const criancaComRespSoEmail = await criar(
      executar,
      DONO_A,
      { nome: 'Criança Resp Sem Tel', responsaveis: [{ pessoaId: soEmail.dados.id, tipo: 'mae' }] },
      { agora: agoraFixo },
    )
    expect(criancaComRespSoEmail.ok).toBe(false)
    if (!criancaComRespSoEmail.ok) {
      expect(criancaComRespSoEmail.message).toBe(MENSAGEM_CONTATO_OBRIGATORIO)
    }
  })

  it('edição: permite PATCH em outros campos de criança sem contato, mas recusa deixar pessoa sem telefone nem e-mail', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agoraFixo = () => new Date('2026-11-20T15:00:00.000Z')

    const crianca = await criar(
      executar,
      DONO_A,
      { nome: 'Criança Edição', responsaveis: [{ pessoaId: DEMO_IDS.maeA, tipo: 'mae' }] },
      { agora: agoraFixo },
    )
    expect(crianca.ok).toBe(true)
    if (!crianca.ok) return

    // PATCH em outros campos (nome, veioDe, dataNascimento) é permitido sem tocar em telefone/email.
    const editada = await atualizar(
      executar,
      DONO_A,
      crianca.dados.id,
      { nome: 'Criança Editada', veioDe: 'Academia Sul', dataNascimento: '2018-11-20' },
      { agora: agoraFixo },
    )
    expect(editada.ok).toBe(true)
    if (editada.ok) {
      expect(editada.dados.veioDe).toBe('Academia Sul')
      expect(editada.dados.dataNascimento).toBe('2018-11-20')
    }

    // Remover telefone de quem só tem telefone (pessoaA2) é recusado com a mensagem do critério 2.
    const removerUnicoTel = await atualizar(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { telefone: null },
      { agora: agoraFixo },
    )
    expect(removerUnicoTel).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CONTATO_OBRIGATORIO,
      details: { contato: [MENSAGEM_CONTATO_OBRIGATORIO] },
    })

    // Remover telefone e e-mail juntos de quem tinha ambos (pessoaA1) também é recusado.
    const removerAmbos = await atualizar(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { telefone: null, email: null },
      { agora: agoraFixo },
    )
    expect(removerAmbos.ok).toBe(false)
    if (!removerAmbos.ok) expect(removerAmbos.message).toBe(MENSAGEM_CONTATO_OBRIGATORIO)

    // Remover apenas telefone de quem mantém e-mail (pessoaA1) continua permitido.
    const manterEmail = await atualizar(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { telefone: null },
      { agora: agoraFixo },
    )
    expect(manterEmail.ok).toBe(true)
    if (manterEmail.ok) {
      expect(manterEmail.dados.telefone).toBeNull()
      expect(manterEmail.dados.email).not.toBeNull()
    }
  })

  it('CA4 e CHECKs no banco: veio_de (0..80, vazio -> null) e data_nascimento (1900-01-01..hoje)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agoraFixo = () => new Date('2026-11-20T15:00:00.000Z')

    // Omitido ou só espaços -> null; 80 caracteres -> aceito; 81 -> recusado.
    const semVeioDe = await criar(
      executar,
      DONO_A,
      { nome: 'Sem Veio De', telefone: '(21) 98888-1001', veioDe: '   ' },
      { agora: agoraFixo },
    )
    expect(semVeioDe.ok).toBe(true)
    if (semVeioDe.ok) expect(semVeioDe.dados.veioDe).toBeNull()

    const exatos80 = 'A'.repeat(80)
    const com80 = await criar(
      executar,
      DONO_A,
      { nome: 'Com 80', telefone: '(21) 98888-1002', veioDe: exatos80, origem: 'indicacao' },
      { agora: agoraFixo },
    )
    expect(com80.ok).toBe(true)
    if (com80.ok) {
      expect(com80.dados.veioDe).toBe(exatos80)
      expect(com80.dados.origem).toBe('indicacao')
    }

    const com81 = await criar(
      executar,
      DONO_A,
      { nome: 'Com 81', telefone: '(21) 98888-1003', veioDe: 'A'.repeat(81) },
      { agora: agoraFixo },
    )
    expect(com81.ok).toBe(false)
    if (!com81.ok) expect(com81.status).toBe(400)

    // Data futura no fuso do espaço e anterior a 1900-01-01 são recusadas no serviço.
    const futura = await criar(
      executar,
      DONO_A,
      { nome: 'Data Futura', telefone: '(21) 98888-1004', dataNascimento: '2026-11-21' },
      { agora: agoraFixo },
    )
    expect(futura.ok).toBe(false)
    if (!futura.ok) expect(futura.status).toBe(400)

    const antigaDemais = await criar(
      executar,
      DONO_A,
      { nome: 'Antiga Demais', telefone: '(21) 98888-1005', dataNascimento: '1899-12-31' },
      { agora: agoraFixo },
    )
    expect(antigaDemais.ok).toBe(false)
    if (!antigaDemais.ok) expect(antigaDemais.status).toBe(400)

    const dataInexistente = await criar(
      executar,
      DONO_A,
      { nome: 'Fevereiro 30', telefone: '(21) 98888-1006', dataNascimento: '2026-02-30' },
      { agora: agoraFixo },
    )
    expect(dataInexistente.ok).toBe(false)

    // Provas diretas dos CHECKs no banco (23514) como última barreira.
    for (const valoresInvalidos of [
      { espacoId: DEMO_IDS.espacoA, nome: 'Check Data Antiga', dataNascimento: '1899-12-31' },
      { espacoId: DEMO_IDS.espacoA, nome: 'Check Data Futura', dataNascimento: '2099-01-01' },
      { espacoId: DEMO_IDS.espacoA, nome: 'Check VeioDe 81', veioDe: 'B'.repeat(81) },
      { espacoId: DEMO_IDS.espacoA, nome: 'Check VeioDe Espaco', veioDe: ' Dojô ' },
      { espacoId: DEMO_IDS.espacoA, nome: 'Check VeioDe Vazio', veioDe: '' },
    ]) {
      let erroCheck: unknown
      try {
        await banco.db.insert(pessoas).values(valoresInvalidos)
      } catch (erro) {
        erroCheck = erro
      }
      expect(extrairCodigoErroBanco(erroCheck)).toBe('23514')
    }
  })
})
