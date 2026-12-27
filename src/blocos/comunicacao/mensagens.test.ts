import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { criarApp } from '../../servidor/app.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { criar as criarPessoa } from '../pessoas/index.ts'
import { mensagens } from './esquema.ts'
import {
  atualizarTextoMensagem,
  desfazerEnvioMensagem,
  listarMensagens,
  marcarMensagemEnviada,
  prepararMensagem,
  prepararMensagensTesteDemo,
  TIPO_EVENTO_MENSAGEM_DESFEITA,
  TIPO_EVENTO_MENSAGEM_ENVIADA,
  TIPO_EVENTO_MENSAGEM_PREPARADA,
} from './mensagens.ts'
import { criarRotasComunicacao } from './rotas.ts'
import { criarRotasDemoMensagens } from './rotas-mensagens.ts'
import { salvarModeloMensagem } from './servico.ts'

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

function criarExecutor(banco: BancoTeste) {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarAppMensagensTeste(
  banco: BancoTeste,
  contexto: ContextoSessao,
  agora: () => Date,
  ambiente: 'desenvolvimento' | 'teste' | 'producao' = 'teste',
) {
  const app = new Hono<{ Bindings: Bindings; Variables: { contexto: ContextoSessao } }>()
  app.use('*', async (c, next) => {
    c.set('contexto', contexto)
    if (!c.env) {
      ;(c as unknown as { env: Partial<Bindings> }).env = { AMBIENTE: ambiente }
    } else {
      c.env.AMBIENTE = ambiente
    }
    await next()
  })
  const executar = <T,>(_env: Bindings | undefined, ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

  app.route('/api/comunicacao', criarRotasComunicacao({ executarTransacao: executar, agora }))
  app.route('/api/demo/mensagens', criarRotasDemoMensagens({ executarTransacao: executar, agora }))
  return app
}

describe('COM.2: Envio assistido pelo WhatsApp do dono (serviço, banco e rotas)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: prepara mensagem com modelo padrão ou personalizado, lista com nome, telefone, texto e link wa.me', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const relogio = new Date('2026-12-17T14:00:00.000Z')

    // Usa o modelo lembrete_depois já personalizado no seed do espaço A.
    const preparada = await prepararMensagem(
      executar,
      CENARIO_DEMO.donoA,
      {
        pessoaId: DEMO_IDS.carlaA,
        modelo: 'lembrete_depois',
        variaveis: {
          responsavel: 'Carla',
          aluno: 'Ana',
          valor: 'R$ 162,00',
          vencimento: '10/12',
        },
        origem: { bloco: 'dinheiro', id: DEMO_IDS.cobrancaParcialA },
        chave: 'teste:ca1:cobranca:1',
      },
      { agora: () => relogio },
    )

    expect(preparada.ok).toBe(true)
    if (!preparada.ok) return

    expect(preparada.dados.criada).toBe(true)
    expect(preparada.dados.mensagem).toMatchObject({
      pessoaId: DEMO_IDS.carlaA,
      destinatarioNome: 'Carla Souza',
      telefone: '+5521999990020',
      modeloChave: 'lembrete_depois',
      origemBloco: 'dinheiro',
      origemId: DEMO_IDS.cobrancaParcialA,
      canal: 'whatsapp_assistido',
      situacao: 'preparada',
      preparadaEm: relogio.toISOString(),
      enviadaEm: null,
    })
    expect(preparada.dados.mensagem.textoFinal).toContain('Oi, Carla! Tudo bem?')
    expect(preparada.dados.mensagem.textoFinal).toContain('R$ 162,00')
    expect(preparada.dados.mensagem.textoFinal).toContain('Judô Exemplo')
    expect(preparada.dados.mensagem.linkWhatsApp).toBe(
      gerarLinkWhatsApp('+5521999990020', preparada.dados.mensagem.textoFinal),
    )

    // Confere que o evento não leva nome, telefone nem texto da mensagem.
    const eventosGravados = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, preparada.dados.mensagem.id)))
    expect(eventosGravados).toHaveLength(1)
    expect(eventosGravados[0]).toMatchObject({
      tipo: TIPO_EVENTO_MENSAGEM_PREPARADA,
      pessoaId: DEMO_IDS.carlaA,
      alvoTipo: 'mensagem',
      dados: { modeloChave: 'lembrete_depois', origemBloco: 'dinheiro', canal: 'whatsapp_assistido' },
    })
    expect(JSON.stringify(eventosGravados[0]!.dados)).not.toContain('Carla')
    expect(JSON.stringify(eventosGravados[0]!.dados)).not.toContain('999990020')

    // Lista devolve a mensagem preparada com filtro de origem funcionando (base para DIN.15).
    const lista = await listarMensagens(executar, CENARIO_DEMO.donoA, {
      situacao: 'preparada',
      origem: 'dinheiro',
    })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return
    expect(lista.dados.mensagens.some((m) => m.id === preparada.dados.mensagem.id)).toBe(true)
    expect(lista.dados.contagens.preparadas).toBeGreaterThanOrEqual(2)
  })

  it('CA1 + COM.1: respeita variáveis obrigatórias do modelo (ex.: consentimento exige link) e personalização salva', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const semLink = await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'consentimento',
      variaveis: { responsavel: 'Carla', aluno: 'Ana' },
      origem: { bloco: 'documentos' },
      chave: 'teste:consentimento:sem-link',
    })
    expect(semLink).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Este modelo precisa da variável {{link}}.',
    })

    const salvo = await salvarModeloMensagem(executar, CENARIO_DEMO.donoA, 'boas_vindas', {
      texto: 'Bem-vindo(a), {{responsavel}}! {{aluno}} começa na {{escola}}.',
    })
    expect(salvo.ok).toBe(true)

    const comPersonalizado = await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'boas_vindas',
      variaveis: { aluno: 'Bento' },
      origem: { bloco: 'pessoas' },
      chave: 'teste:boas-vindas:personalizado',
    })
    expect(comPersonalizado.ok).toBe(true)
    if (!comPersonalizado.ok) return
    expect(comPersonalizado.dados.mensagem.textoFinal).toBe(
      'Bem-vindo(a), Carla! Bento começa na Judô Exemplo.',
    )
  })

  it('CA3: preparar 2 vezes com a mesma chave de idempotência mantém uma linha só e devolve a existente', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const primeira = await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'boas_vindas',
      variaveis: { responsavel: 'Carla', aluno: 'Ana' },
      origem: { bloco: 'pessoas' },
      chave: 'teste:idempotencia:unica',
    })
    const segunda = await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'boas_vindas',
      variaveis: { responsavel: 'Carla', aluno: 'Ana' },
      origem: { bloco: 'pessoas' },
      chave: 'teste:idempotencia:unica',
    })

    expect(primeira.ok).toBe(true)
    expect(segunda.ok).toBe(true)
    if (!primeira.ok || !segunda.ok) return

    expect(primeira.dados.criada).toBe(true)
    expect(segunda.dados.criada).toBe(false)
    expect(segunda.dados.mensagem.id).toBe(primeira.dados.mensagem.id)

    const linhas = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.chaveIdempotencia, 'teste:idempotencia:unica')))
    expect(linhas).toHaveLength(1)

    const eventosCriacao = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.alvoId, primeira.dados.mensagem.id), eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_PREPARADA)))
    expect(eventosCriacao).toHaveLength(1)
  })

  it('CA4: recusa preparar mensagem para pessoa sem telefone devolvendo "Pessoa sem telefone válido."', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const criado = await criarPessoa(executar, CENARIO_DEMO.donoA, {
      nome: 'Pedro Souza',
      email: 'pedro.souza@demo.example',
    })
    expect(criado.ok).toBe(true)
    if (!criado.ok) return

    const resultado = await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: criado.dados.id,
      modelo: 'boas_vindas',
      origem: { bloco: 'pessoas' },
      chave: 'teste:ca4:sem-telefone',
    })

    expect(resultado).toEqual({
      ok: false,
      status: 400,
      code: 'SEM_TELEFONE',
      message: 'Pessoa sem telefone válido.',
    })

    const linhas = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.pessoaId, criado.dados.id)))
    expect(linhas).toHaveLength(0)
  })

  it('CA2 + ajuste de texto: permite ajustar texto, marcar como enviada e desfazer dentro de 10s (recusando após o prazo)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    let instante = new Date('2026-12-17T15:00:00.000Z')
    const agora = () => instante

    const ajustada = await atualizarTextoMensagem(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      { textoFinal: 'Oi, Carla! Texto ajustado pelo dono antes de enviar.' },
    )
    expect(ajustada.ok).toBe(true)
    if (!ajustada.ok) return
    expect(ajustada.dados.textoFinal).toBe('Oi, Carla! Texto ajustado pelo dono antes de enviar.')
    expect(ajustada.dados.linkWhatsApp).toBe(
      gerarLinkWhatsApp('+5521999990020', 'Oi, Carla! Texto ajustado pelo dono antes de enviar.'),
    )

    // Marca como enviada e grava texto ajustado no mesmo ato.
    const enviada = await marcarMensagemEnviada(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      { textoFinal: 'Oi, Carla! Versão final enviada no WhatsApp.' },
      { agora },
    )
    expect(enviada.ok).toBe(true)
    if (!enviada.ok) return
    expect(enviada.dados.situacao).toBe('enviada')
    expect(enviada.dados.enviadaEm).toBe('2026-12-17T15:00:00.000Z')
    expect(enviada.dados.textoFinal).toBe('Oi, Carla! Versão final enviada no WhatsApp.')

    // Editar mensagem já enviada é recusado com 409.
    const edicaoAposEnvio = await atualizarTextoMensagem(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      { textoFinal: 'Tentativa tardia' },
    )
    expect(edicaoAposEnvio).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Dentro de 8 segundos: Desfazer reverte para preparada com enviadaEm = null.
    instante = new Date('2026-12-17T15:00:08.000Z')
    const desfeita = await desfazerEnvioMensagem(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      { agora },
    )
    expect(desfeita.ok).toBe(true)
    if (!desfeita.ok) return
    expect(desfeita.dados.situacao).toBe('preparada')
    expect(desfeita.dados.enviadaEm).toBeNull()

    // Envia de novo em 15:00:10 e tenta desfazer após expirar a janela (15:00:30): 409.
    instante = new Date('2026-12-17T15:00:10.000Z')
    const reenviada = await marcarMensagemEnviada(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      undefined,
      { agora },
    )
    expect(reenviada.ok).toBe(true)

    instante = new Date('2026-12-17T15:00:30.000Z')
    const desfazerExpirado = await desfazerEnvioMensagem(
      executar,
      CENARIO_DEMO.donoA,
      DEMO_IDS.mensagemPreparadaA1,
      { agora },
    )
    expect(desfazerExpirado).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
    })

    // Confere eventos de envio e desfazer sem dado pessoal.
    const evs = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.alvoId, DEMO_IDS.mensagemPreparadaA1))
    const tipos = evs.map((e) => e.tipo)
    expect(tipos).toContain(TIPO_EVENTO_MENSAGEM_ENVIADA)
    expect(tipos).toContain(TIPO_EVENTO_MENSAGEM_DESFEITA)
    for (const ev of evs) {
      expect(JSON.stringify(ev.dados)).not.toContain('Carla')
      expect(JSON.stringify(ev.dados)).not.toContain('999990020')
    }
  })

  it('HTTP e autorização: equipe recebe 403, outro espaço recebe 404, demo devolve 5 mensagens e responde 404 em produção', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const agora = () => new Date('2026-12-17T16:00:00.000Z')

    // Equipe recebe 403 em todas as rotas de mensagens e demo.
    const appEquipe = criarAppMensagensTeste(banco, CENARIO_DEMO.equipeA, agora)
    expect((await appEquipe.request('/api/comunicacao/mensagens')).status).toBe(403)
    expect(
      (
        await appEquipe.request(`/api/comunicacao/mensagens/${DEMO_IDS.mensagemPreparadaA1}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ textoFinal: 'Tentativa' }),
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await appEquipe.request(`/api/comunicacao/mensagens/${DEMO_IDS.mensagemPreparadaA1}/enviar`, {
          method: 'POST',
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await appEquipe.request(`/api/comunicacao/mensagens/${DEMO_IDS.mensagemPreparadaA1}/desfazer`, {
          method: 'POST',
        })
      ).status,
    ).toBe(403)
    expect((await appEquipe.request('/api/demo/mensagens/preparar', { method: 'POST' })).status).toBe(403)

    // Dono do espaço A recebe 404 para mensagem do espaço B e prepara 5 mensagens pela rota demo.
    const appDono = criarAppMensagensTeste(banco, CENARIO_DEMO.donoA, agora)
    const cruzada = await appDono.request(`/api/comunicacao/mensagens/${DEMO_IDS.mensagemPreparadaB1}/enviar`, {
      method: 'POST',
    })
    expect(cruzada.status).toBe(404)

    const demoResp = await appDono.request('/api/demo/mensagens/preparar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lote: 'lote1' }),
    })
    expect(demoResp.status).toBe(201)
    expect(demoResp.headers.get('cache-control')).toBe('no-store')
    const demoCorpo = (await demoResp.json()) as { mensagens: unknown[]; criadas: number }
    expect(demoCorpo.mensagens).toHaveLength(5)
    expect(demoCorpo.criadas).toBe(5)

    // Repetir com o mesmo lote é idempotente (criadas = 0).
    const demoRepetido = await appDono.request('/api/demo/mensagens/preparar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lote: 'lote1' }),
    })
    expect(demoRepetido.status).toBe(201)
    expect(((await demoRepetido.json()) as { criadas: number }).criadas).toBe(0)

    // No app real, /api/demo/mensagens/preparar responde 404 em produção antes mesmo da sessão.
    const appReal = criarApp()
    const respostaProd = await appReal.request(
      'http://localhost/api/demo/mensagens/preparar',
      { method: 'POST' },
      { AMBIENTE: 'producao' } as Bindings,
    )
    expect(respostaProd.status).toBe(404)
  })

  it('RLS e integridade no banco: equipe lê zero linhas, DELETE/TRUNCATE bloqueados, FK composta e troca de espaco_id recusadas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Equipe recebe 0 linhas em mensagens e 0 eventos de comunicacao.mensagem_*.
    const leituraEquipe = await executar(CENARIO_DEMO.equipeA, (tx) => tx.select().from(mensagens))
    expect(leituraEquipe).toEqual([])

    await prepararMensagem(executar, CENARIO_DEMO.donoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'boas_vindas',
      origem: { bloco: 'pessoas' },
      chave: 'rls:evento:restrito',
    })
    const eventosEquipe = await executar(CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_PREPARADA)),
    )
    expect(eventosEquipe).toEqual([])

    // Equipe não consegue inserir em mensagens (42501).
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(mensagens).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.carlaA,
            telefone: '+5521999990020',
            modeloChave: 'boas_vindas',
            textoFinal: 'Teste',
            origemBloco: 'pessoas',
            chaveIdempotencia: 'intruso:equipe',
          }),
        ),
      '42501',
    )

    // Dono não consegue DELETE nem TRUNCATE nem DISABLE RLS em mensagens (42501).
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx.delete(mensagens).where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1)),
        ),
      '42501',
    )
    await esperarErroPg(
      () => executar(CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.mensagens`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`alter table public.mensagens disable row level security`),
        ),
      '42501',
    )

    // FK composta recusa pessoa de outro espaço (23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(mensagens).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaB1,
          telefone: '+5511999990002',
          modeloChave: 'boas_vindas',
          textoFinal: 'Cruzada',
          origemBloco: 'pessoas',
          chaveIdempotencia: 'fk:cruzada',
        }),
      '23503',
    )

    // Gatilho impedir_troca_de_espaco bloqueia mesmo como dono da tabela (42501).
    await esperarErroPg(
      () =>
        banco!.db
          .update(mensagens)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1)),
      '42501',
    )

    // CHECK recusa situacao enviada sem enviada_em (23514).
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.mensagens (id, espaco_id, pessoa_id, telefone, modelo_chave, texto_final, origem_bloco, canal, situacao, chave_idempotencia, enviada_em)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.carlaA}::uuid, '+5521999990020', 'boas_vindas', 'Teste', 'pessoas', 'whatsapp_assistido', 'enviada', 'check:inconsistente', null)
        `),
      '23514',
    )

    // Preparar demo direto pelo serviço devolve 5 mensagens válidas.
    const demo = await prepararMensagensTesteDemo(executar, CENARIO_DEMO.donoA, { lote: 'direto' })
    expect(demo.ok).toBe(true)
    if (!demo.ok) return
    expect(demo.dados.mensagens).toHaveLength(5)
    expect(demo.dados.criadas).toBe(5)
  })

  it('recomendações do revisor COM.2 (DIN.15): normaliza telefone E.164, preserva texto na idempotência e evita eventos duplicados em enviar/desfazer', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const relogio = new Date('2026-12-17T14:00:00.000Z')

    // Telefone salvo em formato brasileiro local (sem +55) é normalizado para E.164 em prepararMensagemNoBanco.
    const pessoaLocalId = gerarId()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone, origem)
      values (${pessoaLocalId}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Paulo Formato Local', '(21) 99876-5432', 'indicacao')
    `)

    const primeira = await prepararMensagem(
      executar,
      CENARIO_DEMO.donoA,
      {
        pessoaId: pessoaLocalId,
        modelo: 'lembrete_antes',
        variaveis: { responsavel: 'Paulo', aluno: 'Lucas', valor: 'R$ 180,00', vencimento: '20/12/2026' },
        origem: { bloco: 'dinheiro' },
        chave: 'com2:revisor:idempotencia',
      },
      { agora: () => relogio },
    )
    expect(primeira.ok).toBe(true)
    if (!primeira.ok) return
    expect(primeira.dados.criada).toBe(true)
    expect(primeira.dados.mensagem.telefone).toBe('+5521998765432')
    expect(primeira.dados.mensagem.linkWhatsApp).toContain('https://wa.me/5521998765432?text=')

    // Segunda chamada com mesma chave e valores diferentes devolve a original sem mudar texto nem gravar novo evento.
    const segunda = await prepararMensagem(
      executar,
      CENARIO_DEMO.donoA,
      {
        pessoaId: pessoaLocalId,
        modelo: 'lembrete_antes',
        variaveis: { responsavel: 'Outro', aluno: 'Outro', valor: 'R$ 999,00', vencimento: '31/12/2026' },
        origem: { bloco: 'dinheiro' },
        chave: 'com2:revisor:idempotencia',
      },
      { agora: () => relogio },
    )
    expect(segunda.ok).toBe(true)
    if (!segunda.ok) return
    expect(segunda.dados.criada).toBe(false)
    expect(segunda.dados.mensagem.id).toBe(primeira.dados.mensagem.id)
    expect(segunda.dados.mensagem.textoFinal).toBe(primeira.dados.mensagem.textoFinal)

    // Cliques repetidos em marcarMensagemEnviada e desfazerEnvioMensagem gravam exatamente 1 evento por transição.
    const [env1, env2] = await Promise.all([
      marcarMensagemEnviada(executar, CENARIO_DEMO.donoA, primeira.dados.mensagem.id, {}, { agora: () => relogio }),
      marcarMensagemEnviada(executar, CENARIO_DEMO.donoA, primeira.dados.mensagem.id, {}, { agora: () => relogio }),
    ])
    expect(env1.ok && env2.ok).toBe(true)
    const eventosEnvio = await banco.db
      .select({ id: eventos.id })
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.alvoId, primeira.dados.mensagem.id),
          eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_ENVIADA),
        ),
      )
    expect(eventosEnvio).toHaveLength(1)

    const [des1, des2] = await Promise.all([
      desfazerEnvioMensagem(executar, CENARIO_DEMO.donoA, primeira.dados.mensagem.id, { agora: () => relogio }),
      desfazerEnvioMensagem(executar, CENARIO_DEMO.donoA, primeira.dados.mensagem.id, { agora: () => relogio }),
    ])
    expect(des1.ok && des2.ok).toBe(true)
    const eventosDesfazer = await banco.db
      .select({ id: eventos.id })
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.alvoId, primeira.dados.mensagem.id),
          eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_DESFEITA),
        ),
      )
    expect(eventosDesfazer).toHaveLength(1)
  })
})
