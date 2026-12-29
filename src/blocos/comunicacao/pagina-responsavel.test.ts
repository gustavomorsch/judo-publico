import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { gerarCsvTitular } from '../../lib/dados-titular.ts'
import { FINALIDADES_LINK, type FinalidadeLink } from '../../lib/links.ts'
import { FRASES_CANCELAMENTO, type ConteudoPaginaResponsavelDto } from '../../lib/pagina-responsavel.ts'
import { criarApp } from '../../servidor/app.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { comTransacaoNoBanco, comTransacaoPublicaSemLinkNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarLink, revogarLink } from '../nucleo/index.ts'
import { nivelAtual } from '../niveis/index.ts'
import { frequencia } from '../presenca/index.ts'
import { cancelarCompromisso, remarcarCompromisso } from '../agenda/index.ts'

const AGORA = new Date('2026-12-29T12:00:00Z')
const DONO = CENARIO_DEMO.donoA
let banco: BancoTeste
function executar<T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
}
async function link(finalidade: FinalidadeLink = 'pagina_responsavel', pessoaId: string = DEMO_IDS.carlaA) {
  const gerado = await gerarLink(executar, DONO, { finalidade, pessoaId })
  if (!gerado.ok) throw new Error('Não gerou link')
  return gerado.dados
}
function prepararApp(agora = AGORA) {
  const publico = vi.fn(<T,>(_env: unknown, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)))
  const env: Bindings = { AMBIENTE: 'teste', LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) } }
  const app = criarApp({ agora: () => agora, executarTransacaoPublicaSemLink: (_env, fn) => publico(_env, fn) as ReturnType<typeof fn> })
  const postar = (rota: string, corpo: unknown) => app.request(rota, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' }, body: JSON.stringify(corpo),
  }, env)
  return { publico, env, postar, abrir: (token: string) => postar('/api/publico/link', { token }),
    mudar: (token: string, recebe = false, extra = {}) => postar('/api/publico/responsavel/preferencias', { token, tipo: 'aniversario', recebe, ...extra }) }
}
async function conteudo(token: string, agora = AGORA) {
  const res = await prepararApp(agora).abrir(token)
  expect(res.status).toBe(200)
  const json = await res.json() as { paginaResponsavel: ConteudoPaginaResponsavelDto }
  return json.paginaResponsavel
}

beforeEach(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db, { agora: AGORA }) })
afterEach(async () => { await banco?.fechar() })

describe('COM.10, página do responsável', () => {
  it('CA1: Carla acompanha os dois dependentes, com grupos, horários da semana e local', async () => {
    const pagina = await conteudo((await link()).token)
    expect(pagina.criancas.map((c) => c.primeiroNome)).toEqual(['Ana', 'Bento'])
    expect(pagina).toMatchObject({ escola: 'Judô Exemplo', semanaInicio: '2026-12-28', semanaFim: '2027-01-03', proximosFim: '2027-01-04' })
    expect(pagina.criancas[0]!.grupos).toContainEqual(expect.objectContaining({ nome: 'Iniciação da manhã', local: 'Colégio X', horarios: expect.arrayContaining([expect.objectContaining({ diaSemana: 4, horaInicio: '10:00:00' })]) }))
    expect(pagina.criancas[1]!.grupos).toContainEqual(expect.objectContaining({ nome: 'Iniciação da tarde', horarios: expect.arrayContaining([expect.objectContaining({ diaSemana: 5, horaInicio: '16:00:00' })]) }))
  })

  it('CA2: faixa, tempo e frequência coincidem com NIV.2 e PRE.7 vistos pelo dono; JSON só contém dados permitidos', async () => {
    // Observações confidenciais não podem passar nem com texto que parece inofensivo.
    await banco.db.execute(sql`insert into public.observacoes (id, espaco_id, pessoa_id, texto, saude, autor_id)
      values (gen_random_uuid(), ${DONO.espacoId}::uuid, ${DEMO_IDS.anaA}::uuid, 'Detalhe confidencial da família', false, ${DONO.usuarioId}::uuid)`)
    const pagina = await conteudo((await link()).token)
    for (const crianca of pagina.criancas) {
      const donoNivel = await nivelAtual(executar, DONO, crianca.id, { agora: AGORA })
      const donoFrequencia = await frequencia(executar, DONO, crianca.id, undefined, { agora: () => AGORA })
      expect(crianca.nivel).toEqual({ nome: donoNivel!.nivel.nome, meses: donoNivel!.meses, concedidaEm: donoNivel!.concedidaEm })
      expect(donoFrequencia.ok).toBe(true)
      if (donoFrequencia.ok) expect(crianca.frequencia).toEqual({ presencas: donoFrequencia.dados.presencas, realizadas: donoFrequencia.dados.realizadas, percentual: donoFrequencia.dados.percentual })
    }
    const chaves = new Set(['escola', 'pacoteId', 'dicionario', 'marca', 'logo', 'corPrincipal', 'whatsapp', 'hoje', 'semanaInicio', 'semanaFim', 'proximosFim', 'criancas', 'id', 'primeiroNome', 'grupos', 'nome', 'local', 'horarios', 'diaSemana', 'dia', 'horaInicio', 'duracaoMin', 'compromissos', 'grupo', 'motivoCancelamento', 'nivel', 'concedidaEm', 'meses', 'frequencia', 'realizadas', 'presencas', 'percentual', 'preferencias', 'tipo', 'recebe', 'alteradoEm', 'canal'])
    function varrer(valor: unknown) {
      if (Array.isArray(valor)) { valor.forEach(varrer); return }
      if (valor && typeof valor === 'object') for (const [chave, item] of Object.entries(valor)) {
        expect(chaves.has(chave), chave).toBe(true); varrer(item)
      }
    }
    varrer(pagina)
    const json = JSON.stringify(pagina)
    for (const proibido of ['observacao', 'saude', 'nascimento', 'telefone', 'capacidade', 'valor', 'Souza', 'Detalhe confidencial', 'Gabriel', 'Sofia', 'Filial', 'token', 'hash']) expect(json).not.toContain(proibido)
  })

  it('CA3: chuva nos próximos 7 dias substitui horário por motivo enumerado e todos os motivos têm frase', async () => {
    const pagina = await conteudo((await link()).token)
    const chuva = pagina.criancas[1]!.compromissos!.find((c) => c.motivoCancelamento === 'chuva')!
    expect(chuva).toMatchObject({ dia: '2027-01-04', horaInicio: null })
    expect(FRASES_CANCELAMENTO[chuva.motivoCancelamento!]).toBe('Cancelada: chuva')
    expect(Object.values(FRASES_CANCELAMENTO)).toHaveLength(7)
    expect(Object.values(FRASES_CANCELAMENTO).every((frase) => frase.startsWith('Cancelada: '))).toBe(true)
  })

  it.each(['chuva', 'remarcada'] as const)('CA3: %s pelo serviço da agenda não deixa horário datado na grade habitual', async (motivo) => {
    const regular = await banco.db.execute<{ id: string }>(sql`select id from public.compromissos
      where espaco_id = ${DONO.espacoId}::uuid and grupo_id = ${DEMO_IDS.grupoPaginaResponsavelManha}::uuid
        and dia = '2026-12-31' and tipo = 'grupo' and situacao = 'prevista'`)
    expect(regular.rows).toHaveLength(1)
    const id = regular.rows[0]!.id
    const resultado = motivo === 'chuva'
      ? await cancelarCompromisso(executar, DONO, id, { motivo }, { agora: AGORA })
      : await remarcarCompromisso(executar, DONO, id, { dia: '2027-01-02', horaInicio: '11:30' }, { agora: AGORA })
    expect(resultado.ok).toBe(true)
    const pagina = await conteudo((await link()).token)
    const ana = pagina.criancas[0]!
    expect(ana.compromissos).toContainEqual(expect.objectContaining({ id, dia: '2026-12-31', horaInicio: null, motivoCancelamento: motivo }))
    expect(ana.grupos![0]!.horarios).toEqual([{ diaSemana: 4, horaInicio: '10:00:00', duracaoMin: 60 }])
    for (const crianca of pagina.criancas) {
      for (const grupo of crianca.grupos!) for (const horario of grupo.horarios) expect(horario).not.toHaveProperty('dia')
      expect(crianca.compromissos!.filter((c) => c.dia === '2026-12-31' && c.horaInicio !== null)).toEqual([])
    }
    if (motivo === 'remarcada') expect(ana.compromissos).toContainEqual(expect.objectContaining({ dia: '2027-01-02', horaInicio: '11:30:00', motivoCancelamento: null }))
  })

  it('CA3: feriado sem compromisso não vira uma aula datada a partir da grade habitual', async () => {
    const pagina = await conteudo((await link()).token)
    const bento = pagina.criancas[1]!
    expect(bento.grupos![0]!.horarios).toEqual([{ diaSemana: 5, horaInicio: '16:00:00', duracaoMin: 60 }])
    expect(bento.compromissos!.filter((c) => c.dia === '2027-01-01')).toEqual([])
    expect(JSON.stringify(pagina)).not.toContain('2027-01-01')
  })

  it('CA4: desliga aniversário, grava data e canal link; repetir não muda data nem evento, e religa após SAIR', async () => {
    const gerado = await link()
    const api = prepararApp()
    expect((await api.mudar(gerado.token)).status).toBe(200)
    const primeira = await banco.db.execute(sql`select recebe, canal, alterado_em from public.preferencias_envio where pessoa_id = ${DEMO_IDS.carlaA}::uuid and tipo = 'aniversario'`)
    expect(primeira.rows).toEqual([expect.objectContaining({ recebe: false, canal: 'link', alterado_em: expect.any(String) })])
    expect((await api.mudar(gerado.token)).status).toBe(200)
    expect((await banco.db.execute(sql`select recebe, canal, alterado_em from public.preferencias_envio where pessoa_id = ${DEMO_IDS.carlaA}::uuid and tipo = 'aniversario'`)).rows).toEqual(primeira.rows)
    const eventos = await banco.db.execute(sql`select dados, pessoa_id, ator_id from public.eventos where tipo = 'comunicacao.preferencia_envio_alterada' and pessoa_id = ${DEMO_IDS.carlaA}::uuid`)
    expect(eventos.rows).toEqual([{ pessoa_id: DEMO_IDS.carlaA, ator_id: null, dados: { tipo: 'aniversario', recebe: false, canal: 'link' } }])
    await banco.db.execute(sql`update public.preferencias_envio set canal = 'whatsapp' where pessoa_id = ${DEMO_IDS.carlaA}::uuid and tipo = 'aniversario'`)
    expect((await api.mudar(gerado.token, true)).status).toBe(200)
    expect((await conteudo(gerado.token)).preferencias).toContainEqual(expect.objectContaining({ tipo: 'aniversario', recebe: true, canal: 'link' }))
    const repetirPadrao = await api.postar('/api/publico/responsavel/preferencias', { token: gerado.token, tipo: 'avisos', recebe: true })
    expect(repetirPadrao.status).toBe(200)
    expect((await banco.db.execute(sql`select id from public.preferencias_envio where pessoa_id = ${DEMO_IDS.carlaA}::uuid and tipo = 'avisos'`)).rows).toHaveLength(0)
  })

  it('recusa ID de outra pessoa, escola, canal ou data no corpo e não altera outra preferência', async () => {
    const api = prepararApp(); const gerado = await link()
    for (const extra of [{ pessoaId: DEMO_IDS.pessoaA2 }, { espacoId: DEMO_IDS.espacoB }, { canal: 'dono' }, { alteradoEm: AGORA.toISOString() }]) expect((await api.mudar(gerado.token, false, extra)).status).toBe(404)
    expect((await banco.db.execute(sql`select id from public.preferencias_envio where pessoa_id = ${DEMO_IDS.carlaA}::uuid`)).rows).toHaveLength(0)
  })

  it('revogado dá o mesmo 404 do inexistente na leitura e na preferência, imediatamente', async () => {
    const gerado = await link(); const api = prepararApp()
    await revogarLink(executar, DONO, gerado.id)
    const inexistente = await api.abrir(crypto.randomUUID())
    for (const res of [await api.abrir(gerado.token), await api.mudar(gerado.token)]) {
      expect(res.status).toBe(404); expect(await res.json()).toEqual(await inexistente.clone().json())
      expect(res.headers.get('cache-control')).toBe('no-store'); expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    }
  })

  it('a relação é refeita em cada acesso; vínculo encerrado também oculta a criança; sem crianças é sucesso vazio', async () => {
    const gerado = await link()
    await banco.db.execute(sql`delete from public.relacoes where pessoa_id = ${DEMO_IDS.anaA}::uuid and relacionada_id = ${DEMO_IDS.carlaA}::uuid`)
    expect((await conteudo(gerado.token)).criancas.map((c) => c.id)).toEqual([DEMO_IDS.bentoA])
    await banco.db.execute(sql`update public.vinculos set fim_em = '2026-12-29', motivo_saida = 'outro' where pessoa_id = ${DEMO_IDS.bentoA}::uuid`)
    expect((await conteudo(gerado.token)).criancas).toEqual([])
  })

  it('blocos desligados somem da API, incluindo agenda, presença e níveis', async () => {
    await banco.db.execute(sql`update public.espacos set blocos_ligados = array['nucleo','pessoas']::text[] where id = ${DONO.espacoId}::uuid`)
    const gerado = await link(); const pagina = await conteudo(gerado.token)
    expect(pagina.criancas).toEqual([{ id: DEMO_IDS.anaA, primeiroNome: 'Ana' }, { id: DEMO_IDS.bentoA, primeiroNome: 'Bento' }])
    expect(pagina.preferencias).toHaveLength(5)
  })

  it('sem progressão e sem aula realizada no mês devolve vazio sem 0%', async () => {
    await banco.db.execute(sql`delete from public.progressoes where pessoa_id in (${DEMO_IDS.anaA}::uuid, ${DEMO_IDS.bentoA}::uuid)`)
    const pagina = await conteudo((await link()).token, new Date('2027-02-01T12:00:00Z'))
    expect(pagina.criancas).toHaveLength(2)
    for (const c of pagina.criancas) { expect(c.nivel).toBeNull(); expect(c.frequencia).toEqual({ presencas: 0, realizadas: 0, percentual: null }) }
  })

  it('virada de semana e mês usa o fuso do espaço, inclusive 7 dias exatos nas bordas', async () => {
    const gerado = await link()
    const antes = await conteudo(gerado.token, new Date('2027-02-01T02:59:59Z'))
    expect(antes).toMatchObject({ hoje: '2027-01-31', semanaInicio: '2027-01-25', semanaFim: '2027-01-31', proximosFim: '2027-02-06' })
    const depois = await conteudo(gerado.token, new Date('2027-02-01T03:00:00Z'))
    expect(depois).toMatchObject({ hoje: '2027-02-01', semanaInicio: '2027-02-01', semanaFim: '2027-02-07', proximosFim: '2027-02-07' })
    await banco.db.execute(sql`update public.espacos set fuso = 'Pacific/Auckland' where id = ${DONO.espacoId}::uuid`)
    expect(await conteudo(gerado.token, new Date('2027-01-31T12:00:00Z'))).toMatchObject({ hoje: '2027-02-01', semanaInicio: '2027-02-01' })
  })

  it('mês local muda a conta da frequência, e os próximos 7 dias incluem hoje + 6 e excluem hoje + 7', async () => {
    const ids = Array.from({ length: 5 }, () => crypto.randomUUID())
    for (const [indice, data] of ['2027-01-31','2027-02-01','2027-02-02','2027-02-06','2027-02-07'].entries()) {
      await banco.db.execute(sql`insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
        values (${ids[indice]}::uuid, ${DONO.espacoId}::uuid, '019a0000-0000-7000-8000-000000950004', ${DEMO_IDS.localColegioX}::uuid, ${data}::date, '10:00', 60, 'extra', ${indice < 3 ? 'realizada' : 'prevista'})`)
    }
    const gerado = await link()
    const antes = await conteudo(gerado.token, new Date('2027-02-01T02:59:59Z'))
    expect(antes.criancas[0]!.frequencia).toEqual({ presencas: 0, realizadas: 1, percentual: 0 })
    const programacao = antes.criancas[0]!.compromissos!.map((c) => c.id)
    expect(programacao).toEqual(ids.slice(0, 4))
    const depois = await conteudo(gerado.token, new Date('2027-02-01T03:00:00Z'))
    expect(depois.criancas[0]!.frequencia).toEqual({ presencas: 0, realizadas: 2, percentual: 0 })
    expect(depois.criancas[0]!.compromissos!.map((c) => c.id)).toEqual(ids.slice(1))
  })

  it('matrícula em pausa continua aberta e visível, como no cadastro e no PRE.7', async () => {
    await banco.db.execute(sql`insert into public.pausas (id, espaco_id, assinatura_id, inicio, fim, ativa)
      values (gen_random_uuid(), ${DONO.espacoId}::uuid, ${DEMO_IDS.assinaturaA3}::uuid, '2026-12-01', '2027-01-15', true)`)
    const pagina = await conteudo((await link()).token)
    expect(pagina.criancas.map((c) => c.id)).toEqual([DEMO_IDS.anaA, DEMO_IDS.bentoA])
  })

  it('todas as outras finalidades exigem data e preservam 30 ou 90 dias; apenas a nova exige NULL também no banco', async () => {
    expect((await link()).expiraEm).toBeNull()
    for (const finalidade of FINALIDADES_LINK) {
      const semPrazo = finalidade === 'pagina_responsavel'
      const maximo = ['aceite', 'avaliacao', 'pesquisa_saida'].includes(finalidade) ? 30 : 90
      const invalido = await gerarLink(executar, DONO, { pessoaId: DEMO_IDS.carlaA, finalidade, ...(semPrazo ? { prazoDias: 1 } : { expiraEm: null }) })
      expect(invalido.ok).toBe(false)
      const fora = semPrazo ? new Date(Date.now() + 86400_000) : null
      await expect(banco.db.execute(sql`insert into public.links_acesso (espaco_id, pessoa_id, finalidade, token_hash, expira_em)
        values (${DONO.espacoId}::uuid, ${DEMO_IDS.carlaA}::uuid, ${finalidade}, ${crypto.randomUUID().replaceAll('-', '').repeat(2)}, ${fora})`)).rejects.toThrow()
      if (!semPrazo) {
        expect((await gerarLink(executar, DONO, { pessoaId: DEMO_IDS.carlaA, finalidade, prazoDias: maximo })).ok).toBe(true)
        expect((await gerarLink(executar, DONO, { pessoaId: DEMO_IDS.carlaA, finalidade, prazoDias: maximo + 1 })).ok).toBe(false)
        await expect(banco.db.execute(sql`insert into public.links_acesso (espaco_id, pessoa_id, finalidade, token_hash, expira_em)
          values (${DONO.espacoId}::uuid, ${DEMO_IDS.carlaA}::uuid, ${finalidade}, ${crypto.randomUUID().replaceAll('-', '').repeat(2)}, now() + (${maximo + 1}::int * interval '1 day'))`)).rejects.toThrow()
      }
    }
  })

  it('limita IP antes do banco, preserva headers e não registra token em resposta ou logs', async () => {
    const api = prepararApp(); const gerado = await link()
    api.env.LIMITE_LINK_PUBLICO = { limit: async () => ({ success: false }) }
    for (const res of [await api.abrir(gerado.token), await api.mudar(gerado.token)]) {
      expect(res.status).toBe(429); expect(res.headers.get('referrer-policy')).toBe('no-referrer'); expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(api.publico).not.toHaveBeenCalled()
    api.env.LIMITE_LINK_PUBLICO = { limit: async () => ({ success: true }) }
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {})
    api.publico.mockRejectedValueOnce(new Error(gerado.token))
    const res = await api.abrir(gerado.token)
    expect(res.status).toBe(503); expect(await res.text()).not.toContain(gerado.token)
    expect(JSON.stringify(erro.mock.calls)).not.toContain(gerado.token)
    erro.mockRestore()
  })

  it('LGPD exporta link sem prazo sem token nem hash e exclusão o inutiliza', async () => {
    const pessoaId = crypto.randomUUID()
    await banco.db.execute(sql`insert into public.pessoas (id, espaco_id, nome) values (${pessoaId}::uuid, ${DONO.espacoId}::uuid, 'Titular Demonstração')`)
    const gerado = await link('pagina_responsavel', pessoaId)
    const exportado = await executar(DONO, (tx) => exportarTitular(tx, DONO, pessoaId, ['nucleo','pessoas']))
    expect(JSON.stringify(exportado)).toContain('pagina_responsavel')
    expect(JSON.stringify(exportado)).not.toContain(gerado.token)
    expect(JSON.stringify(exportado)).not.toContain('token_hash')
    const csv = gerarCsvTitular(exportado)
    expect(csv).toContain('pagina_responsavel')
    expect(csv).not.toContain(gerado.token)
    expect(csv).not.toContain('token_hash')
    expect((await executar(DONO, (tx) => previaTitular(tx, DONO, pessoaId))).impedimento).toBeNull()
    await executar(DONO, (tx) => apagarTitular(tx, DONO, pessoaId, 'Titular Demonstração'))
    expect((await prepararApp().abrir(gerado.token)).status).toBe(404)
  })
})
