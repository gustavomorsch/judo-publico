import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, eventos, gerarId, linhaDoTempo } from '../nucleo/index.ts'
import { vinculos } from './esquema.ts'
import { TIPOS_EVENTO_VINCULO } from './eventos.ts'
import { MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO } from './validacao.ts'
import {
  abrirVinculo,
  encerrarVinculo,
  listarAtivos,
  listarVinculosPessoa,
  ondeComecou,
  reabrirVinculo,
  trocarGrupo,
} from './vinculos.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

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

async function inserirGrupoDireto(
  banco: BancoTeste,
  dados: {
    espacoId?: string
    localId: string
    nome: string
    inicioEm: string
    fimEm?: string | null
    capacidade?: number | null
  },
): Promise<string> {
  const id = gerarId()
  await banco.db.execute(sql`
    insert into public.grupos (
      id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, capacidade, inicio_em, fim_em
    ) values (
      ${id}::uuid,
      ${dados.espacoId ?? DEMO_IDS.espacoA}::uuid,
      ${dados.localId}::uuid,
      ${dados.nome},
      array[1, 3]::smallint[],
      '18:00'::time,
      60,
      ${dados.capacidade ?? null},
      ${dados.inicioEm}::date,
      ${dados.fimEm ?? null}::date
    )
  `)
  return id
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: { ambiente?: 'teste' | 'producao'; agora?: () => Date } = {},
) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
    BETTER_AUTH_SECRET: 'teste-vinculos-periodo-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_vinculos',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: opcoes.agora ?? (() => new Date('2026-11-27T15:00:00.000Z')),
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_vinculos' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))

    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

    const resVerificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(resVerificar.status).toBe(200)
    const setCookies =
      typeof resVerificar.headers.getSetCookie === 'function'
        ? resVerificar.headers.getSetCookie()
        : [resVerificar.headers.get('set-cookie') ?? '']
    const cookieSessao = setCookies
      .map((c) => c.split(';', 1)[0])
      .filter(Boolean)
      .join('; ')

    const resEspaco = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
        body: JSON.stringify({ espacoId }),
      }),
      env,
    )
    expect(resEspaco.status).toBe(200)
    const cookiesEspaco =
      typeof resEspaco.headers.getSetCookie === 'function'
        ? resEspaco.headers.getSetCookie()
        : [resEspaco.headers.get('set-cookie') ?? '']
    const partes = [
      ...setCookies.map((c) => c.split(';', 1)[0]),
      ...cookiesEspaco.map((c) => c.split(';', 1)[0]),
    ].filter(Boolean)
    return partes.join('; ')
  }

  return { app, env, autenticar }
}

describe('vínculo como período (PES.3)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('banco: impede dois vínculos abertos no mesmo grupo (CA3), permite dois grupos diferentes e aplica CHECKs, FKs e espaco_fixo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // CA3: banco recusa dois vínculos abertos da mesma pessoa no mesmo grupo (23505).
    await esperarErroPg(
      () =>
        banco!.db.insert(vinculos).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          inicioEm: '2026-11-27',
        }),
      '23505',
    )

    // Permite dois vínculos abertos da mesma pessoa em grupos diferentes.
    const segundoGrupoId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Infantil Sede',
      inicioEm: '2026-01-01',
    })
    await banco.db.insert(vinculos).values({
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.filhoA1,
      grupoId: segundoGrupoId,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-03-01',
    })

    expect((await banco.db.select({grupoId:vinculos.grupoId}).from(vinculos).where(and(eq(vinculos.pessoaId,DEMO_IDS.filhoA1),sql`${vinculos.fimEm} is null`))).map(v=>v.grupoId).sort()).toEqual([DEMO_IDS.grupoA,segundoGrupoId].sort())

    // CHECKs: fim_em < inicio_em, fim_em sem motivo, aberto com motivo, motivo inválido e observação inválida -> 23514.
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', '2026-05-09', 'horario')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', '2026-06-01', null)
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', null, 'horario')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', '2026-06-01', 'motivo_invalido')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida, observacao_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', null, null, 'texto indevido')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida, observacao_saida)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-05-10', '2026-06-01', 'outro', ' com espaco ')
        `),
      '23514',
    )

    // FKs compostas impedem misturar pessoa, grupo ou local de outro espaço (23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(vinculos).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoB1,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          inicioEm: '2026-05-10',
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(vinculos).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA2,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localColegioX,
          inicioEm: '2026-05-10',
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(vinculos).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA2,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localB,
          inicioEm: '2026-05-10',
        }),
      '23503',
    )

    // Gatilho impede troca de espaco_id mesmo como dono da tabela (42501).
    await esperarErroPg(
      () =>
        banco!.db
          .update(vinculos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(vinculos.id, DEMO_IDS.vinculoA1)),
      '42501',
    )
  })

  it('CA1, CA4 e reabertura: lista ativos em 1 consulta SQL, exige motivo ao encerrar, preserva histórico ao reabrir e não vaza observação nos eventos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agoraBase = () => new Date('2026-11-27T15:00:00.000Z')

    const grupoSedeId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Infantil Sede',
      inicioEm: '2026-01-01',
      capacidade: 10,
    })

    // Antes de abrir vínculo para pessoaA2, ela não aparece em listarAtivos.
    let consultasAtivos = 0
    const ativosAntes = await listarAtivos(
      async (ctx, fn) =>
        comTransacaoNoBanco(banco!.db, ctx, (tx) => {
          const executeOriginal = tx.execute.bind(tx)
          const txContado = new Proxy(tx, {
            get(alvo, prop) {
              if (prop === 'execute') {
                return (...args: Parameters<typeof executeOriginal>) => {
                  consultasAtivos += 1
                  return executeOriginal(...args)
                }
              }
              return Reflect.get(alvo, prop)
            },
          })
          return fn(txContado as unknown as TransacaoNodePg)
        }),
      DONO_A,
      { agora: agoraBase },
    )
    expect(consultasAtivos).toBe(1)
    expect(ativosAntes.ok).toBe(true)
    if (!ativosAntes.ok) return
    expect(ativosAntes.dados.map((p) => p.pessoaId)).toEqual([
      DEMO_IDS.anaA,
      DEMO_IDS.bentoA,
      DEMO_IDS.filhoA2,
      DEMO_IDS.filhoA1,
    ])

    // Abre dois vínculos em grupos diferentes para pessoaA2 -> aparece 1 única vez com os 2 vínculos.
    const aberto1 = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: DEMO_IDS.grupoA },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(aberto1.ok).toBe(true)
    if (!aberto1.ok) return
    expect(aberto1.dados.vinculo.inicioEm).toBe('2026-11-27')
    expect(aberto1.dados.vinculo.fimEm).toBeNull()
    expect(aberto1.dados.vinculo.ativo).toBe(true)

    const aberto2 = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: grupoSedeId },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(aberto2.ok).toBe(true)
    if (!aberto2.ok) return

    const ativosComDois = await listarAtivos(executar, DONO_A, { agora: agoraBase })
    expect(ativosComDois.ok).toBe(true)
    if (!ativosComDois.ok) return
    const itemPessoaA2 = ativosComDois.dados.filter((p) => p.pessoaId === DEMO_IDS.pessoaA2)
    expect(itemPessoaA2).toHaveLength(1)
    expect(itemPessoaA2[0]!.vinculos.map((v) => v.grupoId).sort()).toEqual(
      [DEMO_IDS.grupoA, grupoSedeId].sort(),
    )

    // Filtro por grupoId traz só quem está ativo naquele grupo.
    const ativosSede = await listarAtivos(executar, DONO_A, { grupoId: grupoSedeId, agora: agoraBase })
    expect(ativosSede.ok).toBe(true)
    if (!ativosSede.ok) return
    expect(ativosSede.dados.map((p) => p.pessoaId)).toEqual([DEMO_IDS.pessoaA2])

    // Abrir segundo vínculo no mesmo grupo é recusado com 409.
    const duplicado = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: grupoSedeId },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(duplicado.ok).toBe(false)
    if (!duplicado.ok) expect(duplicado.status).toBe(409)

    // CA4: encerrar sem motivo devolve 400 com a mensagem exata "Escolha o motivo da saída".
    const semMotivo = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      aberto1.dados.vinculo.id,
      {} as { motivoSaida: string },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(semMotivo).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO,
    })

    // Encerra o primeiro vínculo hoje com motivo e observação sensível (não pode ir para o evento).
    const obsSensivel = 'Motivo pessoal confidencial da família'
    const encerrado1 = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      aberto1.dados.vinculo.id,
      { motivoSaida: 'horario', observacaoSaida: obsSensivel },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(encerrado1.ok).toBe(true)
    if (!encerrado1.ok) return
    expect(encerrado1.dados.fimEm).toBe('2026-11-27')
    expect(encerrado1.dados.motivoSaida).toBe('horario')
    expect(encerrado1.dados.observacaoSaida).toBe(obsSensivel)
    expect(encerrado1.dados.ativo).toBe(false)

    // Encerra o segundo vínculo com data futura (amanhã 2026-11-28): continua ativa hoje e some amanhã.
    const encerrado2 = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      aberto2.dados.vinculo.id,
      { motivoSaida: 'mudou_de_cidade', fimEm: '2026-11-28' },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(encerrado2.ok).toBe(true)
    if (!encerrado2.ok) return
    expect(encerrado2.dados.ativo).toBe(true)

    const ativosHoje = await listarAtivos(executar, DONO_A, { agora: agoraBase })
    expect(ativosHoje.ok && ativosHoje.dados.some((p) => p.pessoaId === DEMO_IDS.pessoaA2)).toBe(true)

    const ativosAmanha = await listarAtivos(executar, DONO_A, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
    })
    expect(ativosAmanha.ok && ativosAmanha.dados.some((p) => p.pessoaId === DEMO_IDS.pessoaA2)).toBe(false)

    // Reabrir no grupoSede com data 2026-11-27 (sobrepondo fim_em = 2026-11-28) falha com 409.
    const sobreposto = await reabrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: grupoSedeId, inicioEm: '2026-11-27' },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(sobreposto.ok).toBe(false)
    if (!sobreposto.ok) expect(sobreposto.status).toBe(409)

    // Reabrir no grupoA no mesmo dia em que encerrou (fim_em é exclusivo) cria NOVO registro sem apagar o anterior.
    const reaberto = await reabrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-11-27' },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(reaberto.ok).toBe(true)
    if (!reaberto.ok) return
    expect(reaberto.dados.vinculo.id).not.toBe(aberto1.dados.vinculo.id)

    const historicoVinculos = await listarVinculosPessoa(executar, DONO_A, DEMO_IDS.pessoaA2, {
      agora: agoraBase,
    })
    expect(historicoVinculos.ok).toBe(true)
    if (!historicoVinculos.ok) return
    expect(historicoVinculos.dados).toHaveLength(3)
    expect(historicoVinculos.dados.some((v) => v.id === aberto1.dados.vinculo.id && v.fimEm === '2026-11-27')).toBe(
      true,
    )
    expect(historicoVinculos.dados.some((v) => v.id === reaberto.dados.vinculo.id && v.fimEm === null)).toBe(
      true,
    )

    // Eventos gravados na linha do tempo: sem observacaoSaida e com reabertura: true.
    const eventosPessoa = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.pessoaId, DEMO_IDS.pessoaA2)))
    const eventoEncerrado = eventosPessoa.find(
      (e) => e.tipo === TIPOS_EVENTO_VINCULO.encerrado && e.alvoId === aberto1.dados.vinculo.id,
    )
    expect(eventoEncerrado).toBeDefined()
    expect(eventoEncerrado?.dados).toMatchObject({
      grupoId: DEMO_IDS.grupoA,
      fimEm: '2026-11-27',
      motivoSaida: 'horario',
    })
    expect(JSON.stringify(eventoEncerrado?.dados)).not.toContain(obsSensivel)

    const eventoReaberto = eventosPessoa.find(
      (e) => e.tipo === TIPOS_EVENTO_VINCULO.aberto && e.alvoId === reaberto.dados.vinculo.id,
    )
    expect(eventoReaberto?.dados).toMatchObject({
      grupoId: DEMO_IDS.grupoA,
      reabertura: true,
    })
  })

  it('CA2 e CA5: trocarGrupo encerra o antigo e abre o novo na mesma data gravando dois eventos na linha do tempo; ondeComecou devolve o local do primeiro vínculo em 1 consulta SQL', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agoraBase = () => new Date('2026-11-27T15:00:00.000Z')

    const grupoLocalAId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Iniciantes Sede',
      inicioEm: '2026-01-01',
    })

    // Pessoa sem vínculo devolve null em ondeComecou.
    const antesDeComecar = await ondeComecou(executar, DONO_A, DEMO_IDS.pessoaA2)
    expect(antesDeComecar).toEqual({ ok: true, dados: null })

    // Abre primeiro vínculo no grupo da Sede (localA).
    const primeiro = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      { grupoId: grupoLocalAId, inicioEm: '2026-03-10' },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(primeiro.ok).toBe(true)
    if (!primeiro.ok) return

    // Mesmo se o grupo original mudar de local depois, o vínculo guarda o local copiado na abertura.
    await banco.db.execute(sql`
      update public.grupos
      set local_id = ${DEMO_IDS.localColegioX}::uuid
      where id = ${grupoLocalAId}::uuid
    `)

    // CA2: troca para DEMO_IDS.grupoA (que está em localColegioX) na data 2026-11-27.
    const obsTroca = 'Nota interna de troca que não vai para evento'
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      primeiro.dados.vinculo.id,
      { novoGrupoId: DEMO_IDS.grupoA, data: '2026-11-27', observacaoSaida: obsTroca },
      { pacoteId: 'artes-marciais', agora: agoraBase },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return
    expect(troca.dados.vinculoAnterior.fimEm).toBe('2026-11-27')
    expect(troca.dados.vinculoAnterior.motivoSaida).toBe('troca_de_grupo')
    expect(troca.dados.vinculoNovo.inicioEm).toBe('2026-11-27')
    expect(troca.dados.vinculoNovo.fimEm).toBeNull()
    expect(troca.dados.vinculoNovo.grupoId).toBe(DEMO_IDS.grupoA)
    expect(troca.dados.vinculoNovo.localId).toBe(DEMO_IDS.localColegioX)

    // Linha do tempo registra os dois eventos da troca: pessoas.grupo_trocado no antigo e pessoas.vinculo_aberto no novo.
    const timeline = await linhaDoTempo(DEMO_IDS.pessoaA2, executar, DONO_A)
    const evTrocado = timeline.eventos.find((e) => e.tipo === TIPOS_EVENTO_VINCULO.grupoTrocado)
    const evAbertoNovo = timeline.eventos.find(
      (e) => e.tipo === TIPOS_EVENTO_VINCULO.aberto && e.alvoId === troca.dados.vinculoNovo.id,
    )
    expect(evTrocado).toBeDefined()
    expect(evTrocado?.alvoTipo).toBe('vinculo')
    expect(evTrocado?.alvoId).toBe(primeiro.dados.vinculo.id)
    expect(evTrocado?.dados).toMatchObject({
      vinculoNovoId: troca.dados.vinculoNovo.id,
      grupoAnteriorId: grupoLocalAId,
      grupoNovoId: DEMO_IDS.grupoA,
      localAnteriorId: DEMO_IDS.localA,
      localNovoId: DEMO_IDS.localColegioX,
      data: '2026-11-27',
      motivoSaida: 'troca_de_grupo',
    })
    expect(JSON.stringify(evTrocado?.dados)).not.toContain(obsTroca)

    expect(evAbertoNovo).toBeDefined()
    expect(evAbertoNovo?.alvoTipo).toBe('vinculo')
    expect(evAbertoNovo?.alvoId).toBe(troca.dados.vinculoNovo.id)
    expect(evAbertoNovo?.dados).toMatchObject({
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-11-27',
      trocaDeVinculoId: primeiro.dados.vinculo.id,
    })

    // CA5: ondeComecou executa 1 única consulta SQL e ainda devolve localA (do primeiro vínculo).
    let consultasOrigem = 0
    const origem = await ondeComecou(
      async (ctx, fn) =>
        comTransacaoNoBanco(banco!.db, ctx, (tx) => {
          const executeOriginal = tx.execute.bind(tx)
          const txContado = new Proxy(tx, {
            get(alvo, prop) {
              if (prop === 'execute') {
                return (...args: Parameters<typeof executeOriginal>) => {
                  consultasOrigem += 1
                  return executeOriginal(...args)
                }
              }
              return Reflect.get(alvo, prop)
            },
          })
          return fn(txContado as unknown as TransacaoNodePg)
        }),
      DONO_A,
      DEMO_IDS.pessoaA2,
    )
    expect(consultasOrigem).toBe(1)
    expect(origem).toEqual({
      ok: true,
      dados: {
        vinculoId: primeiro.dados.vinculo.id,
        localId: DEMO_IDS.localA,
        localNome: 'Sede Judô Exemplo',
        inicioEm: '2026-03-10',
      },
    })
  })

  it('regras do grupo: início futuro, grupo encerrado, avisoCapacidade sem bloquear e bloqueio de encerrarGrupo com dicionário do espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const hoje27 = () => new Date('2026-11-27T15:00:00.000Z')

    // Grupo com início no futuro (2026-12-10).
    const grupoFuturoId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Férias Dezembro',
      inicioEm: '2026-12-10',
      capacidade: 2,
    })

    // Recusa abrir com data anterior ao início do grupo (tanto omitida quanto explícita).
    const antesSemData = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { grupoId: grupoFuturoId },
      { agora: hoje27 },
    )
    expect(antesSemData.ok).toBe(false)
    if (!antesSemData.ok) expect(antesSemData.status).toBe(400)

    const antesExplicita = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { grupoId: grupoFuturoId, inicioEm: '2026-12-09' },
      { agora: hoje27 },
    )
    expect(antesExplicita.ok).toBe(false)
    if (!antesExplicita.ok) expect(antesExplicita.status).toBe(400)

    // Aceita quando inicioEm >= grupo.inicio_em; só conta como ativo a partir de 2026-12-10.
    const noInicioFuturo = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { grupoId: grupoFuturoId, inicioEm: '2026-12-10' },
      { agora: hoje27 },
    )
    expect(noInicioFuturo.ok).toBe(true)
    if (!noInicioFuturo.ok) return
    expect(noInicioFuturo.dados.vinculo.ativo).toBe(false)

    const ativosAntesInicio = await listarAtivos(executar, DONO_A, {
      grupoId: grupoFuturoId,
      agora: hoje27,
    })
    expect(ativosAntesInicio).toEqual({ ok: true, dados: [] })

    const ativosNoInicio = await listarAtivos(executar, DONO_A, {
      grupoId: grupoFuturoId,
      agora: () => new Date('2026-12-10T15:00:00.000Z'),
    })
    expect(ativosNoInicio.ok && ativosNoInicio.dados.map((p) => p.pessoaId)).toEqual([DEMO_IDS.pessoaA1])

    // Grupo encerrado recusa abertura com 409.
    const grupoEncerradoId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Grupo Encerrado',
      inicioEm: '2026-01-01',
      fimEm: '2026-11-27',
    })
    const emEncerrado = await abrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA1,
      { grupoId: grupoEncerradoId },
      { agora: hoje27 },
    )
    expect(emEncerrado.ok).toBe(false)
    if (!emEncerrado.ok) expect(emEncerrado.status).toBe(409)

    // Capacidade: não bloqueia, mas devolve avisoCapacidade { atingida, ativos, capacidade }.
    const grupoCapId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Grupo Capacidade 2',
      inicioEm: '2026-01-01',
      capacidade: 2,
    })
    const v1 = await abrirVinculo(executar, DONO_A, DEMO_IDS.pessoaA1, { grupoId: grupoCapId }, { agora: hoje27 })
    expect(v1.ok && v1.dados.avisoCapacidade).toEqual({ atingida: false, ativos: 1, capacidade: 2 })

    const v2 = await abrirVinculo(executar, DONO_A, DEMO_IDS.pessoaA2, { grupoId: grupoCapId }, { agora: hoje27 })
    expect(v2.ok && v2.dados.avisoCapacidade).toEqual({ atingida: true, ativos: 2, capacidade: 2 })

    const v3 = await abrirVinculo(executar, DONO_A, DEMO_IDS.filhoA1, { grupoId: grupoCapId }, { agora: hoje27 })
    expect(v3.ok && v3.dados.avisoCapacidade).toEqual({ atingida: true, ativos: 3, capacidade: 2 })

    // PATCH /api/grupos/:id recusado com 409 e mensagem pelo dicionário (3 ativos, depois com troca de dicionário).
    const { app, env, autenticar } = await prepararAppHttp(banco, { agora: hoje27 })
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const resBloqueioPadrao = await app.fetch(
      new Request(`http://localhost/api/grupos/${grupoCapId}`, {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ encerrar: true }),
      }),
      env,
    )
    expect(resBloqueioPadrao.status).toBe(409)
    expect(await resBloqueioPadrao.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'Esta turma tem 3 alunos ativos' },
    })

    // Troca dicionário do espaço (grupo -> classe [f], cliente -> estudante [m]) e confirma 1 ativo no singular.
    await banco.db
      .update(espacos)
      .set({
        dicionario: {
          grupo: { singular: 'classe', plural: 'classes', genero: 'f' },
          cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
        },
      })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const resBloqueioCustom = await app.fetch(
      new Request(`http://localhost/api/grupos/${grupoFuturoId}`, {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ encerrar: true, fimEm: '2026-12-10' }),
      }),
      env,
    )
    expect(resBloqueioCustom.status).toBe(409)
    expect(await resBloqueioCustom.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'Esta classe tem 1 estudante ativo' },
    })
  })

  it('RLS no banco e HTTP: equipe lê e abre matrícula (PES.4), mas não insere em outro espaço nem atualiza (42501 e 403), dono A não altera B, rotas demo dão 404 em produção e bloco desligado dá 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    for (const id of [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2]) await banco.db.execute(sql`insert into public.relacoes(id,espaco_id,pessoa_id,relacionada_id,tipo) values(${gerarId()}::uuid,${DEMO_IDS.espacoA}::uuid,${DEMO_IDS.filhoA1}::uuid,${id}::uuid,'pai')`)
    const executar = criarExecutor(banco)
    const agoraBase = () => new Date('2026-11-27T15:00:00.000Z')

    // Banco: equipe lê do espaço A. Desde o PES.4 ela também abre matrícula no espaço ativo (testado em cadastro-rapido.test.ts),
    // mas nunca insere em outro espaço nem atualiza (mesmo tentando forjar app.papel = 'dono').
    const leituraEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select({ id: vinculos.id }).from(vinculos),
    )
    expect(leituraEquipe).toHaveLength(2)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, { ...EQUIPE_A, papel: 'dono' }, (tx) =>
          tx.insert(vinculos).values({
            espacoId: DEMO_IDS.espacoB,
            pessoaId: DEMO_IDS.pessoaB1,
            grupoId: DEMO_IDS.grupoB,
            localId: DEMO_IDS.localB,
            inicioEm: '2026-11-27',
          }),
        ),
      '42501',
    )

    const updateEquipe = await comTransacaoNoBanco(banco.db, { ...EQUIPE_A, papel: 'dono' }, (tx) =>
      tx
        .update(vinculos)
        .set({ fimEm: '2026-11-27', motivoSaida: 'outro' })
        .where(eq(vinculos.id, DEMO_IDS.vinculoA1))
        .returning({ id: vinculos.id }),
    )
    expect(updateEquipe).toEqual([])

    // Dono de A não lê nem altera vínculo do espaço B.
    const updateCruzado = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx
        .update(vinculos)
        .set({ fimEm: '2026-11-27', motivoSaida: 'outro' })
        .where(eq(vinculos.id, DEMO_IDS.vinculoB1))
        .returning({ id: vinculos.id }),
    )
    expect(updateCruzado).toEqual([])

    const ativosB = await listarAtivos(executar, DONO_B, { agora: agoraBase })
    expect(ativosB.ok && ativosB.dados.map((p) => p.pessoaId)).toEqual([DEMO_IDS.filhoB1])

    // Rahz consegue abrir e encerrar no espaço A.
    const grupoRahzId = await inserirGrupoDireto(banco, {
      localId: DEMO_IDS.localA,
      nome: 'Grupo Rahz',
      inicioEm: '2026-01-01',
    })
    const abertoRahz = await abrirVinculo(
      executar,
      RAHZ_A,
      DEMO_IDS.pessoaA1,
      { grupoId: grupoRahzId },
      { agora: agoraBase },
    )
    expect(abertoRahz.ok).toBe(true)

    // HTTP em teste: equipe lê (200), escrita devolve 403; dono executa fluxo completo nas rotas reais e demo.
    const { app, env, autenticar } = await prepararAppHttp(banco, { agora: agoraBase })
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    expect(
      (await app.fetch(new Request('http://localhost/api/pessoas/ativos', { headers: { Cookie: cookieEquipe } }), env))
        .status,
    ).toBe(200)
    expect(
      (
        await app.fetch(
          new Request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/vinculos`, {
            headers: { Cookie: cookieEquipe },
          }),
          env,
        )
      ).status,
    ).toBe(200)
    expect(
      (
        await app.fetch(
          new Request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/onde-comecou`, {
            headers: { Cookie: cookieEquipe },
          }),
          env,
        )
      ).status,
    ).toBe(200)

    // PES.4: a equipe abre matrícula pela rota (201), mas não encerra (403).
    const resAbrirEquipe = await app.fetch(
      new Request(`http://localhost/api/pessoas/${DEMO_IDS.pessoaA1}/vinculos`, {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ grupoId: DEMO_IDS.grupoA }),
      }),
      env,
    )
    expect(resAbrirEquipe.status).toBe(201)
    const vinculoEquipe = ((await resAbrirEquipe.json()) as { vinculo: { id: string } }).vinculo
    expect(
      (
        await app.fetch(
          new Request(`http://localhost/api/pessoas/${DEMO_IDS.pessoaA1}/vinculos/${vinculoEquipe.id}/encerrar`, {
            method: 'POST',
            headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
            body: JSON.stringify({ motivoSaida: 'outro' }),
          }),
          env,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.fetch(
          new Request('http://localhost/api/demo/vinculos/abrir', {
            method: 'POST',
            headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
            body: JSON.stringify({ pessoaId: DEMO_IDS.pessoaA2, grupoId: DEMO_IDS.grupoA }),
          }),
          env,
        )
      ).status,
    ).toBe(403)

    // Dono executa demo: abrir -> trocar -> encerrar (sem motivo dá 400 com mensagem exata) -> linha-do-tempo.
    const resAbrirDemo = await app.fetch(
      new Request('http://localhost/api/demo/vinculos/abrir', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pessoaId: DEMO_IDS.pessoaA2, grupoId: grupoRahzId }),
      }),
      env,
    )
    expect(resAbrirDemo.status).toBe(201)
    const corpoAbrir = (await resAbrirDemo.json()) as { vinculo: { id: string } }

    const resTrocarDemo = await app.fetch(
      new Request('http://localhost/api/demo/vinculos/trocar', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pessoaId: DEMO_IDS.pessoaA2,
          vinculoId: corpoAbrir.vinculo.id,
          novoGrupoId: DEMO_IDS.grupoA,
        }),
      }),
      env,
    )
    expect(resTrocarDemo.status).toBe(200)
    const corpoTrocar = (await resTrocarDemo.json()) as {
      vinculoAnterior: { id: string; fimEm: string }
      vinculoNovo: { id: string; inicioEm: string }
    }
    expect(corpoTrocar.vinculoAnterior.fimEm).toBe(corpoTrocar.vinculoNovo.inicioEm)

    const resEncerrarSemMotivo = await app.fetch(
      new Request('http://localhost/api/demo/vinculos/encerrar', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pessoaId: DEMO_IDS.pessoaA2,
          vinculoId: corpoTrocar.vinculoNovo.id,
        }),
      }),
      env,
    )
    expect(resEncerrarSemMotivo.status).toBe(400)
    expect(await resEncerrarSemMotivo.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO },
    })

    const resEncerrarDemo = await app.fetch(
      new Request('http://localhost/api/demo/vinculos/encerrar', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pessoaId: DEMO_IDS.pessoaA2,
          vinculoId: corpoTrocar.vinculoNovo.id,
          motivoSaida: 'financeiro',
        }),
      }),
      env,
    )
    expect(resEncerrarDemo.status).toBe(200)

    const resLinha = await app.fetch(
      new Request(`http://localhost/api/demo/vinculos/${DEMO_IDS.pessoaA2}/linha-do-tempo`, {
        headers: { Cookie: cookieDono },
      }),
      env,
    )
    expect(resLinha.status).toBe(200)
    const corpoLinha = (await resLinha.json()) as {
      ondeComecou: { localId: string } | null
      linhaDoTempo: Array<{ tipo: string; alvoId: string }>
    }
    expect(corpoLinha.ondeComecou?.localId).toBe(DEMO_IDS.localA)
    expect(
      corpoLinha.linhaDoTempo.some(
        (e) => e.tipo === TIPOS_EVENTO_VINCULO.grupoTrocado && e.alvoId === corpoAbrir.vinculo.id,
      ),
    ).toBe(true)
    expect(
      corpoLinha.linhaDoTempo.some(
        (e) => e.tipo === TIPOS_EVENTO_VINCULO.aberto && e.alvoId === corpoTrocar.vinculoNovo.id,
      ),
    ).toBe(true)

    // Em produção, todas as rotas /api/demo/vinculos/* devolvem 404 antes do handler.
    const prod = await prepararAppHttp(banco, { ambiente: 'producao', agora: agoraBase })
    for (const [metodo, caminho] of [
      ['POST', '/api/demo/vinculos/abrir'],
      ['POST', '/api/demo/vinculos/trocar'],
      ['POST', '/api/demo/vinculos/encerrar'],
      ['GET', `/api/demo/vinculos/${DEMO_IDS.pessoaA2}/linha-do-tempo`],
    ] as const) {
      const resProd = await prod.app.fetch(
        new Request(`http://localhost${caminho}`, { method: metodo }),
        prod.env,
      )
      expect(resProd.status).toBe(404)
    }

    // Bloco pessoas desligado devolve 404.
    await banco.db.execute(
      sql`update public.espacos set blocos_ligados = array['nucleo', 'agenda']::text[] where id = ${DEMO_IDS.espacoA}::uuid`,
    )
    const resDesligado = await app.fetch(
      new Request('http://localhost/api/pessoas/ativos', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(resDesligado.status).toBe(404)
  })
})
