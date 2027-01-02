import { SQL, sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { uuidv7 } from 'uuidv7'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import {
  criarEspacoComoOperador,
  eventos,
  membros,
  type EspacoDoUsuario,
} from '../blocos/nucleo/index.ts'
import { criarGrupo, criarLocal } from '../blocos/agenda/index.ts'
import { abrirVinculo, criar as criarPessoa } from '../blocos/pessoas/index.ts'
import { ENCAIXES_PRODUCAO, executarEncaixesHoje } from '../encaixes/index.ts'
import { GANCHOS_CRIACAO_ESPACO } from '../ganchos/index.ts'
import {
  ROTULOS_EVENTO_NUCLEO,
  TIPO_EVENTO_APP_INSTALADO,
  TIPO_EVENTO_IMPLANTACAO_CONCLUIDA,
  type RespostaImplantacao,
} from '../lib/implantacao.ts'
import { normalizarCaminhoRota } from '../lib/sanitizar-sentry.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import { criarApp } from '../servidor/app.ts'
import {
  comBancoAuthNoBanco,
  prepararCodigoParaMembro,
  verificarCodigoNoBanco,
  type TransacaoAuth,
} from '../servidor/autenticacao.ts'
import type { Bindings } from '../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { concluirSegundoFatorNoResultadoHttp } from '../../tests/banco/segundo-fator-teste.ts'
import { avaliarImplantacao, PASSOS_IMPLANTACAO_PRODUCAO } from './index.ts'

const SEGREDO_TESTE = 'x'.repeat(40)
const CHAVE_EMAIL_TESTE = 're_' + 'x'.repeat(20)
const AGORA_FIXO = new Date('2026-11-28T15:00:00.000Z')
// Um dia antes do sábado 28/11 usado em AGORA_FIXO: mantém 28/11 sem compromissos semeados por construção.
const AGORA_SEED = new Date('2026-11-27T15:00:00.000Z')

const DONO_A: ContextoSessao = {
  espacoId: DEMO_IDS.espacoA,
  usuarioId: DEMO_IDS.donoA,
  papel: 'dono',
}

const EQUIPE_A: ContextoSessao = {
  espacoId: DEMO_IDS.espacoA,
  usuarioId: DEMO_IDS.equipeA,
  papel: 'equipe',
}

function extrairCookies(headers: Headers): string {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : []
  return lista.map((cookie) => cookie.split(';', 1)[0]!).join('; ')
}

function criarAppDeTeste(banco: BancoTeste, agora = () => AGORA_FIXO) {
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: CHAVE_EMAIL_TESTE,
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const codigo = await comBancoAuthNoBanco(banco.db, (tx) =>
      prepararCodigoParaMembro(tx, {
        segredo: SEGREDO_TESTE,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: new Headers(),
        email,
      }),
    )
    if (!codigo?.codigo) {
      throw new Error(`Não foi possível gerar código para ${email}`)
    }
    const verificacao = await comBancoAuthNoBanco(banco.db, (tx) =>
      verificarCodigoNoBanco(tx, {
        segredo: SEGREDO_TESTE,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: new Headers(),
        ip: '127.0.0.1',
        email,
        codigo: codigo.codigo,
      }),
    )
    if (!verificacao.ok) {
      throw new Error(`Falha ao verificar código para ${email}`)
    }
    let cookie = await concluirSegundoFatorNoResultadoHttp({
      app,
      env,
      banco,
      email,
      cookieInicial: extrairCookies(verificacao.headers),
      segundoFatorPendente: verificacao.segundoFatorPendente,
      exigeSegundoFator: !verificacao.segundoFatorPendente
        ? verificacao.usuario.exigeSegundoFator
        : undefined,
      segundoFatorVerificado: !verificacao.segundoFatorPendente
        ? verificacao.usuario.segundoFatorVerificado
        : undefined,
    })
    if (espacoId) {
      const selecao = await app.fetch(
        new Request('http://localhost/api/espacos/ativo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        }),
        env,
      )
      if (selecao.status !== 200) {
        throw new Error(`Falha ao selecionar espaço ${espacoId}: ${selecao.status}`)
      }
      const cookieEspaco = extrairCookies(selecao.headers)
      if (cookieEspaco) cookie = `${cookie}; ${cookieEspaco}`
    }
    return cookie
  }

  return { app, env, autenticar }
}

async function criarEspacoNovoParaTeste(banco: BancoTeste, nome: string, donoEmail: string) {
  const resultado = await criarEspacoComoOperador(
    (usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) =>
        fn(tx as unknown as TransacaoNodePg),
      ),
    DEMO_IDS.membroAmbos,
    {
      nome,
      pacoteId: 'artes-marciais',
      fuso: 'America/Sao_Paulo',
      donoEmail,
      donoNome: 'Dono Teste',
    },
    { ganchos: GANCHOS_CRIACAO_ESPACO },
  )
  if (!resultado.ok) {
    throw new Error(`Falha ao criar espaço: ${resultado.message}`)
  }
  const espacoId = resultado.dados.espaco.id
  const [membroDono] = await banco.db
    .select({ usuarioId: membros.usuarioId })
    .from(membros)
    .where(sql`${membros.espacoId} = ${espacoId}::uuid and ${membros.papel} = 'dono'`)
    .limit(1)
  if (!membroDono) throw new Error('Dono não encontrado no espaço criado.')
  return { espacoId, donoUsuarioId: membroDono.usuarioId }
}

function resumirEspaco(
  id: string,
  nome: string,
  blocosLigados: BlocoId[],
): Pick<EspacoDoUsuario, 'id' | 'nome' | 'pacoteId' | 'blocosLigados' | 'dicionario'> {
  return {
    id,
    nome,
    pacoteId: 'artes-marciais',
    blocosLigados,
    dicionario: {},
  }
}

describe('checklist de implantação (NUC.7)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA2, CA3 e CA4 completos: espaço novo começa 0 de N, avança automaticamente, some do Hoje e grava conclusão 1 vez mesmo em chamadas simultâneas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })
    const { app, env, autenticar } = criarAppDeTeste(banco)

    const novo = await criarEspacoNovoParaTeste(
      banco,
      'Judô Implantação',
      'dono-implantacao@demo.example',
    )
    const cookieDono = await autenticar('dono-implantacao@demo.example', novo.espacoId)
    const contextoNovo: ContextoSessao = {
      espacoId: novo.espacoId,
      usuarioId: novo.donoUsuarioId,
      papel: 'dono',
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // CA1: espaço novo mostra "Implantação: 0 de N" no Hoje do dono com link para /implantacao.
    const resHojeInicial = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(resHojeInicial.status).toBe(200)
    const hojeInicial = (await resHojeInicial.json()) as {
      cartoes: Array<{ id: string; titulo: string; acao?: { destino: string } }>
      implantacaoConcluidaPendente?: boolean
    }
    expect(hojeInicial.cartoes).toHaveLength(2)
    expect(hojeInicial.cartoes[0]).toMatchObject({
      id: 'nucleo.implantacao',
      titulo: `Implantação: 0 de ${PASSOS_IMPLANTACAO_PRODUCAO.length}`,
      acao: { destino: '/implantacao' },
    })
    expect(hojeInicial.cartoes[1]).toMatchObject({
      id: 'nucleo.instalar_app',
      titulo: 'Instalar o app no celular',
      acao: { destino: '/instalar' },
    })
    expect(hojeInicial.implantacaoConcluidaPendente).toBeUndefined()

    // CA2: GET /api/nucleo/implantacao mostra cada passo e seu motivo pelo dicionário.
    const resListaInicial = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(resListaInicial.status).toBe(200)
    const listaInicial = (await resListaInicial.json()) as RespostaImplantacao
    expect(listaInicial.concluidos).toBe(0)
    expect(listaInicial.total).toBe(7)
    expect(listaInicial.concluida).toBe(false)
    expect(listaInicial.rotuloConclusao).toBe('Implantação concluída')
    expect(listaInicial.passos).toEqual([
      expect.objectContaining({
        id: 'agenda.locais',
        texto: 'Cadastrar locais de aula',
        concluido: false,
        link: '/locais',
      }),
      expect.objectContaining({
        id: 'agenda.grupos',
        texto: 'Cadastrar turmas',
        motivo: 'Sem turmas cadastradas, não dá para fazer a chamada',
        concluido: false,
        link: '/grupos',
      }),
      expect.objectContaining({
        id: 'equipe.pessoas_equipe',
        texto: 'Cadastrar professores',
        concluido: false,
        link: '/equipe',
      }),
      expect.objectContaining({
        id: 'pessoas.clientes_com_responsaveis',
        texto: 'Cadastrar alunos com responsáveis',
        concluido: false,
        link: '/clientes/novo',
      }),
      expect.objectContaining({
        id: 'documentos.enviar_consentimentos',
        texto: 'Enviar consentimentos',
        concluido: false,
        link: '/termos/pendentes',
      }),
      expect.objectContaining({
        id: 'nucleo.app_instalado',
        texto: 'Instalar o app no celular',
        concluido: false,
        link: '/instalar',
      }),
      expect.objectContaining({
        id: 'presenca.primeiro_registro',
        texto: 'Fazer a primeira chamada',
        concluido: false,
        link: '/demo/agenda',
        linkDemo: true,
      }),
    ])

    // Tentar concluir antes de completar todos os passos é recusado pelo servidor sem gravar evento.
    const resConcluirAntes = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao/concluir', {
        method: 'POST',
        headers: { Cookie: cookieDono },
      }),
      env,
    )
    expect(resConcluirAntes.status).toBe(200)
    expect(await resConcluirAntes.json()).toEqual({
      concluida: false,
      registradaAgora: false,
      jaExistia: false,
    })

    // Passo 1: local inativo não conclui; local ativo conclui.
    const localInativo = await criarLocal(executar, contextoNovo, {
      nome: 'Quadra Temporária',
      tipo: 'sede',
    })
    if (!localInativo.ok) throw new Error(localInativo.message)
    await banco.db.execute(
      sql`update public.locais set ativo = false where id = ${localInativo.dados.id}::uuid`,
    )
    const aposInativo = await comTransacaoLeituraNoBanco(banco.db, contextoNovo, (tx) =>
      avaliarImplantacao(tx as unknown as TransacaoNodePg, {
        espacoId: novo.espacoId,
        blocosLigados: ['nucleo', 'agenda', 'pessoas'],
        agora: AGORA_FIXO,
      }),
    )
    expect(aposInativo.passos.find((p) => p.id === 'agenda.locais')?.concluido).toBe(false)

    const localAtivo = await criarLocal(executar, contextoNovo, {
      nome: 'Dojo Central',
      tipo: 'sede',
    })
    if (!localAtivo.ok) throw new Error(localAtivo.message)

    // CA3: criar a primeira turma faz "Cadastrar turmas" mudar para concluído automaticamente.
    const grupo = await criarGrupo(
      executar,
      contextoNovo,
      {
        nome: 'Infantil',
        localId: localAtivo.dados.id,
        diasSemana: [2, 4],
        horaInicio: '17:00',
        duracaoMin: 60,
        inicioEm: '2026-11-01',
      },
      { agora: AGORA_FIXO },
    )
    if (!grupo.ok) throw new Error(grupo.message)

    const resAposGrupo = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao', { headers: { Cookie: cookieDono } }),
      env,
    )
    const aposGrupo = (await resAposGrupo.json()) as RespostaImplantacao
    expect(aposGrupo.concluidos).toBe(2)
    expect(aposGrupo.passos.find((p) => p.id === 'agenda.locais')?.concluido).toBe(true)
    expect(aposGrupo.passos.find((p) => p.id === 'agenda.grupos')?.concluido).toBe(true)
    expect(
      aposGrupo.passos.find((p) => p.id === 'pessoas.clientes_com_responsaveis')?.concluido,
    ).toBe(false)

    // Passo 3 (Opção 1A): criança com responsável com telefone mas SEM vínculo ativo ainda não conclui.
    const mae = await criarPessoa(executar, contextoNovo, {
      nome: 'Ana Mãe',
      telefone: '+5511999990001',
    })
    if (!mae.ok) throw new Error(mae.message)
    const crianca = await criarPessoa(executar, contextoNovo, {
      nome: 'Lucas Filho',
      dataNascimento: '2018-05-10',
      responsaveis: [
        { pessoaId: mae.dados.id, tipo: 'mae', financeiro: true, contatoPrincipal: true },
      ],
    })
    if (!crianca.ok) throw new Error(crianca.message)

    const semVinculo = await comTransacaoLeituraNoBanco(banco.db, contextoNovo, (tx) =>
      avaliarImplantacao(tx as unknown as TransacaoNodePg, {
        espacoId: novo.espacoId,
        blocosLigados: ['nucleo', 'agenda', 'pessoas'],
        agora: AGORA_FIXO,
      }),
    )
    expect(
      semVinculo.passos.find((p) => p.id === 'pessoas.clientes_com_responsaveis')?.concluido,
    ).toBe(false)

    // Vínculo com início no futuro também não conta como ativo hoje.
    const vinculoFuturo = await abrirVinculo(
      executar,
      contextoNovo,
      crianca.dados.id,
      { grupoId: grupo.dados.id, inicioEm: '2026-12-10' },
      { agora: () => AGORA_FIXO },
    )
    if (!vinculoFuturo.ok) throw new Error(vinculoFuturo.message)

    const comVinculoFuturo = await comTransacaoLeituraNoBanco(banco.db, contextoNovo, (tx) =>
      avaliarImplantacao(tx as unknown as TransacaoNodePg, {
        espacoId: novo.espacoId,
        blocosLigados: ['nucleo', 'agenda', 'pessoas'],
        agora: AGORA_FIXO,
      }),
    )
    expect(
      comVinculoFuturo.passos.find((p) => p.id === 'pessoas.clientes_com_responsaveis')?.concluido,
    ).toBe(false)

    // Vínculo ativo hoje (inicio_em <= hoje) conclui o passo 3.
    await banco.db.execute(
      sql`update public.vinculos set inicio_em = '2026-11-28' where id = ${vinculoFuturo.dados.vinculo.id}::uuid`,
    )
    const comVinculoAtivo = await comTransacaoLeituraNoBanco(banco.db, contextoNovo, (tx) =>
      avaliarImplantacao(tx as unknown as TransacaoNodePg, {
        espacoId: novo.espacoId,
        blocosLigados: ['nucleo', 'agenda', 'pessoas'],
        agora: AGORA_FIXO,
      }),
    )
    expect(comVinculoAtivo.concluidos).toBe(3)
    expect(
      comVinculoAtivo.passos.find((p) => p.id === 'pessoas.clientes_com_responsaveis')?.concluido,
    ).toBe(true)

    // Passo 4: duas chamadas simultâneas a POST /api/nucleo/app-instalado gravam 1 único evento sem PII.
    const [resApp1, resApp2] = await Promise.all([
      app.fetch(
        new Request('http://localhost/api/nucleo/app-instalado', {
          method: 'POST',
          headers: { Cookie: cookieDono },
        }),
        env,
      ),
      app.fetch(
        new Request('http://localhost/api/nucleo/app-instalado', {
          method: 'POST',
          headers: { Cookie: cookieDono },
        }),
        env,
      ),
    ])
    expect(resApp1.status).toBe(200)
    expect(resApp2.status).toBe(200)
    const eventosApp = await banco.db
      .select()
      .from(eventos)
      .where(sql`${eventos.espacoId} = ${novo.espacoId}::uuid and ${eventos.tipo} = ${TIPO_EVENTO_APP_INSTALADO}`)
    expect(eventosApp).toHaveLength(1)
    expect(eventosApp[0]).toMatchObject({
      pessoaId: null,
      alvoTipo: 'usuario',
      alvoId: novo.donoUsuarioId,
      dados: { modo: 'standalone' },
    })

    // Passo 5 (EQP.1): dono se cadastra como professor (sem mudar papel) -> vai de 4 de 7 para 5 de 7.
    const resHoje4de7 = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(await resHoje4de7.json()).toMatchObject({
      cartoes: [
        { id: 'nucleo.implantacao', titulo: 'Implantação: 4 de 7' },
        { id: 'documentos.aceites_pendentes', titulo: 'Consentimentos pendentes' },
      ],
    })

    const resEquipeDono = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Dono Implantação',
          email: 'dono-implantacao@demo.example',
          funcao: 'principal',
          forma: 'autonomo',
          inicioEm: '2026-11-28',
        }),
      }),
      env,
    )
    expect(resEquipeDono.status).toBe(201)

    // Passo 6 (PRE.2): antes de qualquer presença ainda faltam chamada e consentimentos -> 5 de 7.
    const resHoje5de7 = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(await resHoje5de7.json()).toMatchObject({
      cartoes: [
        { id: 'nucleo.implantacao', titulo: 'Implantação: 5 de 7' },
        { id: 'documentos.aceites_pendentes', titulo: 'Consentimentos pendentes' },
      ],
    })

    const resAulaExtra = await app.fetch(
      new Request('http://localhost/api/agenda/compromissos', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grupoId: grupo.dados.id,
          dia: '2026-11-28',
          horaInicio: '17:00',
        }),
      }),
      env,
    )
    expect(resAulaExtra.status).toBe(201)
    const { id: aulaExtraId } = (await resAulaExtra.json()) as { id: string }

    const resPrimeiraPresenca = await app.fetch(
      new Request('http://localhost/api/fila/presenca', {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: novo.espacoId,
          itens: [
            {
              id: uuidv7(),
              criadoEm: AGORA_FIXO.toISOString(),
              dados: {
                compromissoId: aulaExtraId,
                pessoaId: crianca.dados.id,
                nomeVisitante: null,
                situacao: 'presente',
                marcadoEm: AGORA_FIXO.toISOString(),
              },
            },
          ],
        }),
      }),
      env,
    )
    expect(resPrimeiraPresenca.status).toBe(200)
    expect(await resPrimeiraPresenca.json()).toMatchObject({
      resultados: [{ situacao: 'aceito' }],
    })

    // Passo 7 (DOC.3): registra aceite do consentimento para a criança ativa -> 7 de 7 concluídos.
    await banco.db.execute(sql`
      insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
      select ${uuidv7()}::uuid, ${novo.espacoId}::uuid, tv.id, ${mae.dados.id}::uuid, ${crianca.dados.id}::uuid, 'link'
      from public.termo_versoes tv
      inner join public.termos t on t.espaco_id = tv.espaco_id and t.id = tv.termo_id
      where tv.espaco_id = ${novo.espacoId}::uuid and t.obrigatorio
      order by tv.versao desc
      limit 1
    `)

    // CA4: com 7 de 7 concluídos, o cartão some do Hoje e sinaliza conclusão pendente.
    const resHojeConcluido = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(resHojeConcluido.status).toBe(200)
    expect(await resHojeConcluido.json()).toEqual({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Implantação',
      cartoes: [expect.objectContaining({ encaixeId: 'agenda.compromissos_hoje', titulo: 'Infantil', horario: '17:00' })],
      implantacaoConcluidaPendente: true,
    })

    // Duas chamadas simultâneas a POST /api/nucleo/implantacao/concluir gravam exatamente 1 evento.
    const [resConc1, resConc2] = await Promise.all([
      app.fetch(
        new Request('http://localhost/api/nucleo/implantacao/concluir', {
          method: 'POST',
          headers: { Cookie: cookieDono },
        }),
        env,
      ),
      app.fetch(
        new Request('http://localhost/api/nucleo/implantacao/concluir', {
          method: 'POST',
          headers: { Cookie: cookieDono },
        }),
        env,
      ),
    ])
    expect(resConc1.status).toBe(200)
    expect(resConc2.status).toBe(200)
    const corposConc = (await Promise.all([resConc1.json(), resConc2.json()])) as Array<{
      concluida: boolean
      registradaAgora: boolean
      jaExistia: boolean
    }>
    expect(corposConc.every((c) => c.concluida)).toBe(true)
    expect(corposConc.filter((c) => c.registradaAgora)).toHaveLength(1)
    expect(corposConc.filter((c) => c.jaExistia)).toHaveLength(1)

    const eventosConclusao = await banco.db
      .select()
      .from(eventos)
      .where(
        sql`${eventos.espacoId} = ${novo.espacoId}::uuid and ${eventos.tipo} = ${TIPO_EVENTO_IMPLANTACAO_CONCLUIDA}`,
      )
    expect(eventosConclusao).toHaveLength(1)
    expect(eventosConclusao[0]).toMatchObject({
      pessoaId: null,
      alvoTipo: 'espaco',
      alvoId: novo.espacoId,
      dados: {
        totalPassos: 7,
        passos: [
          'agenda.locais',
          'agenda.grupos',
          'equipe.pessoas_equipe',
          'pessoas.clientes_com_responsaveis',
          'documentos.enviar_consentimentos',
          'nucleo.app_instalado',
          'presenca.primeiro_registro',
        ],
      },
    })
    expect(ROTULOS_EVENTO_NUCLEO[TIPO_EVENTO_IMPLANTACAO_CONCLUIDA]).toBe('Implantação concluída')

    // Depois de registrada, GET /api/hoje não pede mais registro e mantém apenas o compromisso do dia.
    const resHojeDepois = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(await resHojeDepois.json()).toEqual({
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Implantação',
      cartoes: [expect.objectContaining({ encaixeId: 'agenda.compromissos_hoje', titulo: 'Infantil', horario: '17:00' })],
    })
  })

  it('consulta única SQL: 1 instrução para o checklist no Hoje (0 para equipe) e 1 em avaliarImplantacao', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const espacoCompleto = resumirEspaco(DEMO_IDS.espacoA, 'Judô Exemplo', [
      'nucleo',
      'agenda',
      'pessoas',
    ])

    // 1. Medição no Hoje para dono: 1 SELECT do espaço + 1 SELECT do checklist.
    const dialeto = new PgDialect()
    let consultasSelectDono = 0
    let consultasFalhas = 0
    function contarDemaisConsultas(instrucoes: unknown[]) {
      const consulta = instrucoes[0]
      if (consulta instanceof SQL && dialeto.sqlToQuery(consulta).sql.includes('privado.falhas_espaco()')) {
        consultasFalhas += 1
        return 0
      }
      return 1
    }
    await comTransacaoLeituraNoBanco(banco.db, DONO_A, async (tx) => {
      const txEspiao = new Proxy(tx as unknown as TransacaoNodePg, {
        get(alvo, prop, receptor) {
          if (prop === 'execute') {
            return (...args: unknown[]) => {
              consultasSelectDono += contarDemaisConsultas(args)
              return (alvo.execute as (...a: unknown[]) => unknown)(...args)
            }
          }
          if (prop === 'transaction') {
            return (fn: (subTx: unknown) => Promise<unknown>) =>
              alvo.transaction((sub) =>
                fn(
                  new Proxy(sub as unknown as TransacaoNodePg, {
                    get(subAlvo, subProp, subRec) {
                      if (subProp === 'execute') {
                        return (...args: unknown[]) => {
                          consultasSelectDono += contarDemaisConsultas(args)
                          return (subAlvo.execute as (...a: unknown[]) => unknown)(...args)
                        }
                      }
                      return Reflect.get(subAlvo, subProp, subRec)
                    },
                  }),
                ),
              )
          }
          return Reflect.get(alvo, prop, receptor)
        },
      })
      await executarEncaixesHoje({
        tx: txEspiao,
        contexto: DONO_A,
        espaco: espacoCompleto,
        agora: AGORA_FIXO,
        encaixes: ENCAIXES_PRODUCAO,
      })
    })
    // AUT.6 tem uma consulta própria no Hoje. O orçamento das consultas anteriores continua o mesmo.
    expect(consultasFalhas).toBe(1)
    expect(consultasSelectDono).toBe(4) // Inclui as leituras de compromissos do dia e de interessados a perguntar (VND.1), vazias nesta fixture.

    // 2. Medição no Hoje para equipe: 0 execuções do checklist, 1 consulta do cartão instalar_app.
    consultasFalhas = 0
    let consultasHojeEquipe = 0
    await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, async (tx) => {
      const txEspiao = new Proxy(tx as unknown as TransacaoNodePg, {
        get(alvo, prop, receptor) {
          if (prop === 'execute') {
            return (...args: unknown[]) => {
              consultasHojeEquipe += contarDemaisConsultas(args)
              return (alvo.execute as (...a: unknown[]) => unknown)(...args)
            }
          }
          if (prop === 'transaction') {
            return (fn: (subTx: unknown) => Promise<unknown>) =>
              alvo.transaction((sub) =>
                fn(
                  new Proxy(sub as unknown as TransacaoNodePg, {
                    get(subAlvo, subProp, subRec) {
                      if (subProp === 'execute') {
                        return (...args: unknown[]) => {
                          consultasHojeEquipe += contarDemaisConsultas(args)
                          return (subAlvo.execute as (...a: unknown[]) => unknown)(...args)
                        }
                      }
                      return Reflect.get(subAlvo, subProp, subRec)
                    },
                  }),
                ),
              )
          }
          return Reflect.get(alvo, prop, receptor)
        },
      })
      const resposta = await executarEncaixesHoje({
        tx: txEspiao,
        contexto: EQUIPE_A,
        espaco: espacoCompleto,
        agora: AGORA_FIXO,
        encaixes: ENCAIXES_PRODUCAO,
      })
      expect(resposta.cartoes.map((c) => c.id)).toEqual(['nucleo.instalar_app', 'agenda.grupos_alocados'])
    })
    expect(consultasFalhas).toBe(0)
    expect(consultasHojeEquipe).toBe(3) // Inclui a leitura de compromissos do dia.

    // 2b. Medição no Hoje para rahz: 1 consulta do checklist e 0 do cartão instalar_app (filtrado antes da consulta).
    const RAHZ_A: ContextoSessao = {
      espacoId: DEMO_IDS.espacoA,
      usuarioId: DEMO_IDS.membroAmbos,
      papel: 'rahz',
    }
    consultasFalhas = 0
    let consultasHojeRahz = 0
    await comTransacaoLeituraNoBanco(banco.db, RAHZ_A, async (tx) => {
      const txEspiao = new Proxy(tx as unknown as TransacaoNodePg, {
        get(alvo, prop, receptor) {
          if (prop === 'execute') {
            return (...args: unknown[]) => {
              consultasHojeRahz += contarDemaisConsultas(args)
              return (alvo.execute as (...a: unknown[]) => unknown)(...args)
            }
          }
          if (prop === 'transaction') {
            return (fn: (subTx: unknown) => Promise<unknown>) =>
              alvo.transaction((sub) =>
                fn(
                  new Proxy(sub as unknown as TransacaoNodePg, {
                    get(subAlvo, subProp, subRec) {
                      if (subProp === 'execute') {
                        return (...args: unknown[]) => {
                          consultasHojeRahz += contarDemaisConsultas(args)
                          return (subAlvo.execute as (...a: unknown[]) => unknown)(...args)
                        }
                      }
                      return Reflect.get(subAlvo, subProp, subRec)
                    },
                  }),
                ),
              )
          }
          return Reflect.get(alvo, prop, receptor)
        },
      })
      const resposta = await executarEncaixesHoje({
        tx: txEspiao,
        contexto: RAHZ_A,
        espaco: espacoCompleto,
        agora: AGORA_FIXO,
        encaixes: ENCAIXES_PRODUCAO,
      })
      expect(resposta.cartoes.map((c) => c.id)).toEqual(['nucleo.implantacao', 'pendentes.resumo'])
    })
    expect(consultasFalhas).toBe(1)
    expect(consultasHojeRahz).toBe(3) // Inclui as leituras de compromissos do dia e de interessados a perguntar (VND.1).

    // 3. Medição direta de avaliarImplantacao (tela /implantacao): exatamente 1 SQL SELECT.
    let consultasTela = 0
    await comTransacaoLeituraNoBanco(banco.db, DONO_A, async (tx) => {
      const txEspiao = new Proxy(tx as unknown as TransacaoNodePg, {
        get(alvo, prop, receptor) {
          if (prop === 'execute') {
            return (...args: unknown[]) => {
              consultasTela += 1
              return (alvo.execute as (...a: unknown[]) => unknown)(...args)
            }
          }
          return Reflect.get(alvo, prop, receptor)
        },
      })
      const resultado = await avaliarImplantacao(txEspiao, {
        espacoId: DEMO_IDS.espacoA,
        blocosLigados: ['nucleo', 'agenda', 'pessoas'],
        agora: AGORA_FIXO,
      })
      expect(resultado.concluidos).toBe(3)
      expect(resultado.total).toBe(4)
    })
    expect(consultasTela).toBe(1)
  })

  it('autorização, blocos desligados, dicionário personalizado e isolamento entre espaços (RLS)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })
    const { app, env, autenticar } = criarAppDeTeste(banco)

    // Equipe recebe 403 em GET /implantacao e POST /concluir, mas pode registrar app-instalado.
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const getEquipe = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao', {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(getEquipe.status).toBe(403)

    const concluirEquipe = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao/concluir', {
        method: 'POST',
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(concluirEquipe.status).toBe(403)

    const appEquipe = await app.fetch(
      new Request('http://localhost/api/nucleo/app-instalado', {
        method: 'POST',
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(appEquipe.status).toBe(200)
    expect(await appEquipe.json()).toEqual({ registrado: true })

    // Regra NUC.16: só equipeA instalou, donoA ainda não -> espaço A continua em 5 de 7 (faltam instalar app e consentimentos).
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const hojeDonoAPendente = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    expect(await hojeDonoAPendente.json()).toMatchObject({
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

    // Quando donoA também instala e os alunos ativos pendentes aceitam o consentimento -> 7 de 7 concluídos.
    const appDonoA = await app.fetch(
      new Request('http://localhost/api/nucleo/app-instalado', {
        method: 'POST',
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(appDonoA.status).toBe(200)

    await banco.db.execute(sql`
      insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
      values
        (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.termoVersaoA1}::uuid, ${DEMO_IDS.maeA}::uuid, ${DEMO_IDS.filhoA2}::uuid, 'link'),
        (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.termoVersaoA1}::uuid, ${DEMO_IDS.carlaA}::uuid, ${DEMO_IDS.anaA}::uuid, 'link'),
        (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.termoVersaoA1}::uuid, ${DEMO_IDS.carlaA}::uuid, ${DEMO_IDS.bentoA}::uuid, 'link')
    `)

    const hojeDonoA = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    expect(await hojeDonoA.json()).toMatchObject({
      cartoes: [
        { id: 'pendentes.resumo', titulo: '3 pendentes' },
        { id: 'presenca.pendentes', titulo: 'Chamada pendente' },
        { id: 'retencao.risco_afastamento', titulo: 'Sinais de afastamento (1)' },
        { id: 'presenca.sem_registro', titulo: 'Aulas sem chamada' },
      ],
      implantacaoConcluidaPendente: true,
    })

    // Espaço novo isolado não herda nenhum dado de espaço A ou B (RLS) e respeita bloco desligado + dicionário.
    const novo = await criarEspacoNovoParaTeste(banco, 'Dojo Isolado', 'dono-isolado@demo.example')
    const cookieDonoNovo = await autenticar('dono-isolado@demo.example', novo.espacoId)
    const cookieRahzNovo = await autenticar(DEMO_EMAILS.membroAmbos, novo.espacoId)

    // Personaliza dicionário: grupo -> classe / classes.
    const resDic = await app.fetch(
      new Request('http://localhost/api/nucleo/dicionario/grupo', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoNovo },
        body: JSON.stringify({ singular: 'classe', plural: 'classes', genero: 'f' }),
      }),
      env,
    )
    expect(resDic.status).toBe(200)

    // Desliga bloco pessoas -> total N cai de 6 para 5.
    const resBloco = await app.fetch(
      new Request('http://localhost/api/nucleo/blocos/pessoas', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieRahzNovo },
        body: JSON.stringify({ ligado: false }),
      }),
      env,
    )
    expect(resBloco.status).toBe(200)

    const resIsolado = await app.fetch(
      new Request('http://localhost/api/nucleo/implantacao', {
        headers: { Cookie: cookieDonoNovo },
      }),
      env,
    )
    const dadosIsolado = (await resIsolado.json()) as RespostaImplantacao
    expect(dadosIsolado.total).toBe(6)
    expect(dadosIsolado.concluidos).toBe(0)
    expect(dadosIsolado.passos.find((p) => p.id === 'agenda.grupos')).toMatchObject({
      texto: 'Cadastrar classes',
      motivo: 'Sem classes cadastradas, não dá para fazer a chamada',
    })
  })

  it('regra NUC.16 do passo Instalar o app: exige dono e toda a equipe, ignora rahz e somente_suporte, e em espaço sem equipe basta o dono', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_SEED })
    const { app, env, autenticar } = criarAppDeTeste(banco)

    const passoApp = PASSOS_IMPLANTACAO_PRODUCAO.find((p) => p.id === 'nucleo.app_instalado')!
    expect(passoApp.link).toBe('/instalar')
    expect(passoApp.orientacao).toBeUndefined()

    const avaliarAppEspacoA = () =>
      comTransacaoLeituraNoBanco(banco!.db, DONO_A, (tx) =>
        passoApp.concluido({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          dataHoje: '2026-11-28',
        }),
      )

    // 1. Ninguém instalou ainda -> false.
    expect(await avaliarAppEspacoA()).toBe(false)

    // 2. Só o dono instalou, com 1 membro de equipe (equipeA) ainda pendente -> false.
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    expect(
      (
        await app.fetch(
          new Request('http://localhost/api/nucleo/app-instalado', {
            method: 'POST',
            headers: { Cookie: cookieDonoA },
          }),
          env,
        )
      ).status,
    ).toBe(200)
    expect(await avaliarAppEspacoA()).toBe(false)

    // 3. Equipe também instala -> true, mesmo com membroAmbos (rahz permanente) e operadorSuporte (somente_suporte) sem evento.
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    expect(
      (
        await app.fetch(
          new Request('http://localhost/api/nucleo/app-instalado', {
            method: 'POST',
            headers: { Cookie: cookieEquipeA },
          }),
          env,
        )
      ).status,
    ).toBe(200)
    expect(await avaliarAppEspacoA()).toBe(true)

    // 4. Espaço novo sem equipe (só dono + rahz): basta o dono instalar.
    const novo = await criarEspacoNovoParaTeste(banco, 'Dojo Sem Equipe', 'dono-sozinho@demo.example')
    const cookieDonoSozinho = await autenticar('dono-sozinho@demo.example', novo.espacoId)
    const ctxNovo: ContextoSessao = {
      espacoId: novo.espacoId,
      usuarioId: novo.donoUsuarioId,
      papel: 'dono',
    }
    expect(
      await comTransacaoLeituraNoBanco(banco.db, ctxNovo, (tx) =>
        passoApp.concluido({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: novo.espacoId,
          dataHoje: '2026-11-28',
        }),
      ),
    ).toBe(false)

    expect(
      (
        await app.fetch(
          new Request('http://localhost/api/nucleo/app-instalado', {
            method: 'POST',
            headers: { Cookie: cookieDonoSozinho },
          }),
          env,
        )
      ).status,
    ).toBe(200)

    expect(
      await comTransacaoLeituraNoBanco(banco.db, ctxNovo, (tx) =>
        passoApp.concluido({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: novo.espacoId,
          dataHoje: '2026-11-28',
        }),
      ),
    ).toBe(true)
  })

  it('sanitizador do Sentry preserva os segmentos das rotas novas de implantação', () => {
    expect(normalizarCaminhoRota('/implantacao')).toBe('/implantacao')
    expect(normalizarCaminhoRota('/instalar')).toBe('/instalar')
    expect(normalizarCaminhoRota('/api/nucleo/implantacao')).toBe('/api/nucleo/implantacao')
    expect(normalizarCaminhoRota('/api/nucleo/implantacao/concluir')).toBe(
      '/api/nucleo/implantacao/concluir',
    )
    expect(normalizarCaminhoRota('/api/nucleo/app-instalado')).toBe('/api/nucleo/app-instalado')
  })
})
