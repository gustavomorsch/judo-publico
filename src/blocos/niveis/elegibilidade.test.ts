import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { idNivelDemo } from '../../../scripts/seed/niveis.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { descreverRequisitos, type CandidatoElegibilidadeDto, type ListaElegibilidadeDto } from '../../lib/elegibilidade.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarRotasCalendario } from '../agenda/index.ts'
import { criarTradutorDoEspaco, gerarId } from '../nucleo/index.ts'
import { frequencia } from '../presenca/index.ts'
import { listarCriterios, salvarCriterio } from './criterios.ts'
import {
  avaliarRequisitos,
  confirmarElegibilidade,
  montarElegibilidade,
  obterPercentualSugestoesAceitasNoBanco,
  requisitosAtendidos,
} from './elegibilidade.ts'
import { criarRotasNiveis } from './rotas.ts'
import type { ExecutorTransacaoNiveis } from './servico.ts'
import { LIMITE_PESSOAS_ELEGIBILIDADE } from './validacao.ts'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE: ContextoSessao = { ...DONO, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
// Hoje é 01/12 e o exame é em 15/12: tempo e idade só fecham na data do exame.
const AGORA = new Date('2026-12-01T15:00:00Z')
const EXAME = '2026-12-15'
const AMARELA = 6
const t = criarTradutorDoEspaco({ pacoteId: 'artes-marciais' })

let banco: BancoTeste
let executar: ExecutorTransacaoNiveis
let grupoId: string
let aulas: string[]

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })
  executar = (ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  grupoId = gerarId()
  await banco.db.execute(sql`
    insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
    values (${grupoId}::uuid, ${DONO.espacoId}::uuid, ${DEMO_IDS.localA}::uuid, 'Grupo do exame', '{2}', '08:00', 60, '2026-01-01')`)
  // 20 aulas realizadas entre 02/11 e 21/11, dentro dos 3 meses do critério.
  aulas = Array.from({ length: 20 }, () => gerarId())
  for (const [i, id] of aulas.entries()) {
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
      values (${id}::uuid, ${DONO.espacoId}::uuid, ${grupoId}::uuid, ${DEMO_IDS.localA}::uuid, '2026-11-02'::date + ${i}::int, '08:00', 60, 'extra', 'realizada')`)
  }
})
afterEach(async () => { await banco?.fechar() })

async function criarPessoa(nome: string, opcoes: {
  nascimento?: string | null
  nivel?: number | null
  concedidaEm?: string
  presencas?: number
  fimEm?: string
  inicioEm?: string
} = {}): Promise<string> {
  const { nascimento = '2015-01-01', nivel = AMARELA, concedidaEm = '2026-01-10', presencas = 20, fimEm = null, inicioEm = '2026-01-10' } = opcoes
  const id = gerarId()
  await banco.db.execute(sql`insert into public.pessoas (id, espaco_id, nome, data_nascimento) values (${id}::uuid, ${DONO.espacoId}::uuid, ${nome}, ${nascimento}::date)`)
  await banco.db.execute(sql`
    insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
    values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${id}::uuid, ${grupoId}::uuid, ${DEMO_IDS.localA}::uuid, ${inicioEm}::date, ${fimEm}::date, ${fimEm ? 'horario' : null})`)
  if (nivel !== null) {
    await banco.db.execute(sql`
      insert into public.progressoes (id, espaco_id, pessoa_id, nivel_id, concedida_em, origem)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${id}::uuid, ${idNivelDemo(1, nivel)}::uuid, ${concedidaEm}::date, 'exame')`)
  }
  for (const [i, aula] of aulas.entries()) {
    await banco.db.execute(sql`
      insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${aula}::uuid, ${id}::uuid, ${i < presencas ? 'presente' : 'falta'}, ${AGORA.toISOString()}::timestamptz)`)
  }
  return id
}
async function montar(contexto = DONO, dataAvaliacao = EXAME): Promise<ListaElegibilidadeDto> {
  const r = await montarElegibilidade(executar, contexto, { dataAvaliacao }, AGORA)
  if (!r.ok) throw new Error(r.message)
  return r.dados
}
const achar = (lista: ListaElegibilidadeDto, id: string) => lista.candidatos.find((c) => c.pessoaId === id)
const motivos = (c: CandidatoElegibilidadeDto | undefined) => descreverRequisitos(c!.requisitos!, EXAME, t, 'f').filter((m) => !m.atende).map((m) => m.texto)
const aptos = (lista: ListaElegibilidadeDto) => lista.candidatos.filter((c) => c.situacao === 'apto').map((c) => c.pessoaId)
async function alocarEquipe(papel: 'titular' | 'auxiliar') {
  await banco.db.execute(sql`
    insert into public.alocacoes (id, espaco_id, pessoa_id, grupo_id, papel, inicio_em)
    values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${DEMO_IDS.pessoaEquipeA}::uuid, ${grupoId}::uuid, ${papel}, '2026-01-11')`)
}

describe('NIV.3 lista de elegibilidade', () => {
  it('CA1: apto cumpre tempo, frequência e idade na data do exame, inclusive exatamente no limite', async () => {
    // Completa 6 meses de faixa e 10 anos no próprio dia 15/12, com 14 de 20 aulas (70%).
    const limite = await criarPessoa('Limite', { concedidaEm: '2026-06-15', nascimento: '2016-12-15', presencas: 14 })
    const umDiaTempo = await criarPessoa('Um dia de tempo', { concedidaEm: '2026-06-16' })
    const umDiaIdade = await criarPessoa('Um dia de idade', { nascimento: '2016-12-16' })
    const lista = await montar()
    expect(achar(lista, limite)).toMatchObject({
      situacao: 'apto', nivel: { nome: 'Amarela' }, proximoNivel: { nome: 'Amarela ponta laranja' }, grupos: ['Grupo do exame'],
      requisitos: { tempo: { meses: 6 }, frequencia: { presencas: 14, realizadas: 20 }, idade: { anos: 10 } },
    })
    expect(motivos(achar(lista, umDiaTempo))).toEqual(['Falta 1 dia de faixa (completa em 16/12/2026)'])
    expect(motivos(achar(lista, umDiaIdade))).toEqual(['9 anos na data, mínimo 10'])
  })

  it('CA2: quase aptos mostram o que falta, um motivo por critério', async () => {
    const pouca = await criarPessoa('Pouca frequência', { presencas: 11 })
    const recente = await criarPessoa('Faixa recente', { concedidaEm: '2026-06-29' })
    const lista = await montar()
    expect(achar(lista, pouca)?.situacao).toBe('quase_apto')
    expect(motivos(achar(lista, pouca))).toEqual(['Frequência de 55%, mínimo 70% (11 de 20 aulas)'])
    expect(motivos(achar(lista, recente))).toEqual(['Faltam 2 semanas de faixa (completa em 29/12/2026)'])
  })

  it('pior caso: sem nível, último nível, sem nascimento, sem aula, vínculo encerrado e nível seguinte desativado', async () => {
    const semNivel = await criarPessoa('Sem nível', { nivel: null })
    const ultimo = await criarPessoa('Último nível', { nivel: 13 })
    const semNascimento = await criarPessoa('Sem nascimento', { nascimento: null })
    const encerrado = await criarPessoa('Encerrado', { fimEm: '2026-11-25' })
    const encerraAntes = await criarPessoa('Encerra antes do exame', { fimEm: '2026-12-10' })
    // Entrou depois da última aula realizada: nenhuma aula conta para ela.
    const semAula = await criarPessoa('Sem aula', { inicioEm: '2026-11-30' })
    await banco.db.execute(sql`update public.niveis set ativo = false where id = ${idNivelDemo(1, AMARELA + 1)}::uuid`)
    const lista = await montar()
    expect(achar(lista, semNivel)).toMatchObject({ situacao: 'sem_avaliacao', motivoSemAvaliacao: 'sem_nivel', requisitos: null })
    expect(achar(lista, ultimo)).toMatchObject({ situacao: 'sem_avaliacao', motivoSemAvaliacao: 'ultimo_nivel', proximoNivel: null })
    expect(achar(lista, semNascimento)).toMatchObject({ situacao: 'quase_apto', proximoNivel: { nome: 'Laranja' } })
    expect(motivos(achar(lista, semNascimento))).toEqual(['Data de nascimento não informada, mínimo 10 anos'])
    expect(motivos(achar(lista, semAula))).toEqual(['Nenhuma aula com chamada de 01/09/2026 a 01/12/2026'])
    expect(achar(lista, encerrado)).toBeUndefined()
    expect(achar(lista, encerraAntes)).toBeUndefined()
  })

  it('compara a frequência sem arredondar e aceita mínimo zero sem aula', () => {
    const avaliar = (presencas: number, realizadas: number, frequenciaMinima = 70) => avaliarRequisitos({
      criterio: { mesesMinimos: 0, frequenciaMinima, periodoFrequenciaMeses: 3, idadeMinima: null },
      dataAvaliacao: EXAME, concedidaEm: EXAME, dataNascimento: null,
      frequencia: { presencas, realizadas }, periodo: { inicio: '2026-09-01', fim: '2026-12-01' },
    })
    expect(requisitosAtendidos(avaliar(16, 23))).toBe(false)
    expect(requisitosAtendidos(avaliar(7, 10))).toBe(true)
    expect(requisitosAtendidos(avaliar(0, 0))).toBe(false)
    expect(requisitosAtendidos(avaliar(0, 0, 0))).toBe(true)
  })

  it('a frequência em lote dá o mesmo resultado da frequência por pessoa (PRE.7), com todas as exceções', async () => {
    const id = await criarPessoa('Conferência', { presencas: 9 })
    // Marcação mais recente vale; experimental sai da base; aula só com visitante e aula sem grupo sem marcação não contam.
    const marcar = (aula: string, pessoa: string | null, situacao: string, quando: string) => banco.db.execute(sql`
      insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, nome_visitante, situacao, marcado_em)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${aula}::uuid, ${pessoa}::uuid, ${pessoa ? null : 'Visitante'}, ${situacao}, ${quando}::timestamptz)`)
    await marcar(aulas[19]!, id, 'presente', '2026-12-01T16:00:00Z')
    await marcar(aulas[18]!, id, 'experimental', '2026-12-01T16:00:00Z')
    await marcar(aulas[17]!, id, 'falta_justificada', '2026-12-01T16:00:00Z')
    const nova = async (dia: string, grupo: string | null) => {
      const aula = gerarId()
      await banco.db.execute(sql`insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
        values (${aula}::uuid, ${DONO.espacoId}::uuid, ${grupo}::uuid, ${DEMO_IDS.localA}::uuid, ${dia}::date, '15:00', 60, 'extra', 'realizada')`)
      return aula
    }
    await marcar(await nova('2026-11-23', grupoId), null, 'visitante', '2026-11-23T20:00:00Z')
    await nova('2026-11-24', grupoId)
    await marcar(await nova('2026-11-25', null), id, 'presente', '2026-11-25T20:00:00Z')
    await nova('2026-11-26', null)
    const individual = await frequencia(executar, DONO, id, { inicio: '2026-09-01', fim: '2026-12-01' }, { agora: () => AGORA })
    if (!individual.ok) throw new Error(individual.message)
    const { presencas, realizadas } = achar(await montar(), id)!.requisitos!.frequencia
    expect({ presencas, realizadas }).toEqual({ presencas: individual.dados.presencas, realizadas: individual.dados.realizadas })
    expect({ presencas, realizadas }).toEqual({ presencas: 11, realizadas: 21 })
  })

  it('aula cancelada por recesso (AGD.9) não conta como falta; a que teve chamada dentro do período continua contando', async () => {
    // 14 de 20 aulas: exatamente 70%. Uma única falta a mais tiraria a pessoa dos aptos.
    const id = await criarPessoa('Recesso', { presencas: 14 })
    const doRecesso = Array.from({ length: 5 }, () => gerarId())
    for (const [i, aula] of doRecesso.entries()) {
      await banco.db.execute(sql`
        insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
        values (${aula}::uuid, ${DONO.espacoId}::uuid, ${grupoId}::uuid, ${DEMO_IDS.localA}::uuid, '2026-11-23'::date + ${i}::int, '08:00', 60, 'extra')`)
    }
    const calendario = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    calendario.use('*', async (c, next) => { c.set('contexto', DONO); await next() })
    calendario.route('/', criarRotasCalendario({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => AGORA }))
    // O período começa em 21/11, dia da última aula com chamada.
    const criada = await calendario.request('/excecoes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ localId: DEMO_IDS.localA, inicio: '2026-11-21', fim: '2026-11-27', tipo: 'sem_aula', descricao: 'Recesso sintético' }),
    })
    expect(criada.status).toBe(201)
    const situacao = await banco.db.execute<{ situacao: string; motivo: string | null; total: number }>(sql`
      select situacao, motivo_cancelamento as motivo, count(*)::int as total from public.compromissos
      where grupo_id = ${grupoId}::uuid group by 1, 2 order by 1`)
    expect(situacao.rows).toEqual([{ situacao: 'cancelada', motivo: 'recesso', total: 5 }, { situacao: 'realizada', motivo: null, total: 20 }])
    expect(achar(await montar(), id)).toMatchObject({ situacao: 'apto', requisitos: { frequencia: { presencas: 14, realizadas: 20 } } })
    const individual = await frequencia(executar, DONO, id, { inicio: '2026-09-01', fim: '2026-12-01' }, { agora: () => AGORA })
    expect(individual).toMatchObject({ ok: true, dados: { presencas: 14, realizadas: 20 } })
    // Apagar o recesso devolve as aulas passadas como previstas. Sem chamada, continuam sem contar.
    const periodo = await banco.db.execute<{ id: string }>(sql`select id::text as id from public.excecoes_local where descricao = 'Recesso sintético'`)
    expect((await calendario.request(`/excecoes/${periodo.rows[0]!.id}`, { method: 'DELETE' })).status).toBeLessThan(300)
    const devolvidas = await banco.db.execute<{ total: number }>(sql`
      select count(*)::int as total from public.compromissos where situacao = 'prevista' and id = any(${`{${doRecesso.join(',')}}`}::uuid[])`)
    expect(devolvidas.rows[0]!.total).toBe(5)
    expect(achar(await montar(), id)).toMatchObject({ situacao: 'apto', requisitos: { frequencia: { presencas: 14, realizadas: 20 } } })
    // Pior caso: falta e cancelamento gravados ao mesmo tempo deixam uma aula cancelada com falta. Também não conta.
    await banco.db.execute(sql`
      insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${doRecesso[0]!}::uuid, ${id}::uuid, 'falta', ${AGORA.toISOString()}::timestamptz)`)
    await banco.db.execute(sql`update public.compromissos set situacao = 'cancelada', motivo_cancelamento = 'recesso' where id = ${doRecesso[0]!}::uuid`)
    expect(achar(await montar(), id)).toMatchObject({ situacao: 'apto', requisitos: { frequencia: { presencas: 14, realizadas: 20 } } })
    // Controle: se as mesmas aulas tivessem acontecido, contariam.
    await banco.db.execute(sql`update public.compromissos set situacao = 'realizada', motivo_cancelamento = null, excecao_id = null where id = any(${`{${doRecesso.join(',')}}`}::uuid[])`)
    expect(motivos(achar(await montar(), id))).toEqual(['Frequência de 56%, mínimo 70% (14 de 25 aulas)'])
  })

  it('CA3: desmarcar um apto e marcar um quase apto grava as duas mudanças, e reabrir mostra como ficou', async () => {
    const apto = await criarPessoa('Apto mantido')
    const retirado = await criarPessoa('Apto retirado')
    const incluido = await criarPessoa('Quase apto incluído', { presencas: 11 })
    const fora = await criarPessoa('Quase apto fora', { presencas: 5 })
    const lista = await montar()
    const incluidos = [...aptos(lista).filter((id) => id !== retirado), incluido]
    const r = await confirmarElegibilidade(executar, DONO, { dataAvaliacao: EXAME, versao: lista.versao, incluidos }, AGORA)
    expect(r).toMatchObject({ ok: true, dados: { incluidos: incluidos.length, desmarcados: 1, acrescentados: 1 } })
    if (!r.ok) return
    const gravados = await banco.db.execute<{ pessoa_id: string; sugerido: boolean; incluido: boolean; nivel_id: string; proximo_nivel_id: string }>(sql`
      select pessoa_id::text, sugerido, incluido, nivel_id::text, proximo_nivel_id::text from public.listas_elegibilidade_itens where lista_id = ${r.dados.id}::uuid`)
    const porPessoa = new Map(gravados.rows.map((i) => [i.pessoa_id, i]))
    expect(porPessoa.get(apto)).toMatchObject({ sugerido: true, incluido: true, nivel_id: idNivelDemo(1, AMARELA), proximo_nivel_id: idNivelDemo(1, AMARELA + 1) })
    expect(porPessoa.get(retirado)).toMatchObject({ sugerido: true, incluido: false })
    expect(porPessoa.get(incluido)).toMatchObject({ sugerido: false, incluido: true })
    expect(porPessoa.has(fora)).toBe(false)
    const reaberta = await montar()
    expect(reaberta.ultimaConfirmacao?.decisoes).toEqual(expect.arrayContaining([{ pessoaId: retirado, incluido: false }, { pessoaId: incluido, incluido: true }]))
    // A confirmação é de quem confirmou e daquela data.
    expect((await montar(DONO, '2026-12-16')).ultimaConfirmacao).toBeNull()
  })

  it('CA4: mudar o tempo mínimo da faixa amarela vale na lista seguinte, e o valor inicial deixa de ser "a conferir"', async () => {
    const pessoa = await criarPessoa('Cinco meses', { concedidaEm: '2026-07-10' })
    const antes = await montar()
    expect(achar(antes, pessoa)?.situacao).toBe('quase_apto')
    expect(antes.criteriosIniciais).toBe(true)
    const iniciais = await listarCriterios(executar, DONO)
    if (!iniciais.ok) throw new Error('criterios')
    const amarela = iniciais.dados.find((c) => c.nivelId === idNivelDemo(1, AMARELA))!
    expect(amarela).toMatchObject({ inicial: true, criterio: { mesesMinimos: 6, frequenciaMinima: 70 } })
    // Ler não grava: só o critério do seed existe no banco.
    expect((await banco.db.execute(sql`select 1 from public.criterios_nivel where espaco_id = ${DONO.espacoId}::uuid`)).rows).toHaveLength(1)
    const novo = { ...amarela.criterio!, mesesMinimos: 5 }
    expect(await salvarCriterio(executar, DONO, amarela.nivelId, novo)).toMatchObject({ ok: true, dados: { inicial: false, criterio: novo } })
    expect(achar(await montar(), pessoa)?.situacao).toBe('apto')
    // Segunda gravação atualiza a mesma linha.
    expect((await salvarCriterio(executar, DONO, amarela.nivelId, { ...novo, mesesMinimos: 8 })).ok).toBe(true)
    expect(achar(await montar(), pessoa)?.situacao).toBe('quase_apto')
    expect((await banco.db.execute(sql`select 1 from public.criterios_nivel where nivel_id = ${amarela.nivelId}::uuid`)).rows).toHaveLength(1)
  })

  it('recusa confirmar lista desatualizada, pessoa que não pode entrar e data fora do intervalo, sem gravar nada', async () => {
    const pessoa = await criarPessoa('Mudou no meio')
    const semNivel = await criarPessoa('Sem nível', { nivel: null })
    const lista = await montar()
    const total = async () => (await banco.db.execute(sql`select 1 from public.listas_elegibilidade`)).rows.length
    const inicial = await total()
    const confirmar = (dados: { versao?: string; incluidos?: string[]; dataAvaliacao?: string }) =>
      confirmarElegibilidade(executar, DONO, { dataAvaliacao: EXAME, versao: lista.versao, incluidos: [pessoa], ...dados }, AGORA)
    expect(await confirmar({ incluidos: [pessoa, semNivel] })).toMatchObject({ ok: false, status: 409 })
    expect(await confirmar({ incluidos: [DEMO_IDS.pessoaB1] })).toMatchObject({ ok: false, status: 409 })
    expect(await confirmar({ incluidos: [] })).toMatchObject({ ok: false, status: 400 })
    expect(await confirmar({ dataAvaliacao: '2026-11-30' })).toMatchObject({ ok: false, status: 400 })
    expect(await montarElegibilidade(executar, DONO, { dataAvaliacao: '2027-12-02' }, AGORA)).toMatchObject({ ok: false, status: 400 })
    expect(await montarElegibilidade(executar, DONO, { dataAvaliacao: '2026-02-30' }, AGORA)).toMatchObject({ ok: false, status: 400 })
    // Entre abrir e confirmar, a pessoa foi graduada: a lista aberta deixou de valer.
    await banco.db.execute(sql`insert into public.progressoes (id, espaco_id, pessoa_id, nivel_id, concedida_em, origem)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${pessoa}::uuid, ${idNivelDemo(1, AMARELA + 1)}::uuid, '2026-11-30', 'exame')`)
    expect(await confirmar({})).toMatchObject({ ok: false, status: 409 })
    expect(await total()).toBe(inicial)
  })

  it('no limite de pessoas a lista abre e grava todas; uma a mais é recusada com aviso', async () => {
    const [{ total }] = (await banco.db.execute<{ total: number }>(sql`
      select count(distinct pessoa_id)::int as total from public.vinculos
      where espaco_id = ${DONO.espacoId}::uuid and fim_em is null`)).rows as [{ total: number }]
    const criar = (quantas: number) => banco.db.execute(sql`
      with novas as (
        insert into public.pessoas (id, espaco_id, nome, data_nascimento)
        select gen_random_uuid(), ${DONO.espacoId}::uuid, 'Pessoa sintética', '2015-01-01' from generate_series(1, ${quantas}::int) returning id
      ), matriculadas as (
        insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em)
        select gen_random_uuid(), ${DONO.espacoId}::uuid, id, ${grupoId}::uuid, ${DEMO_IDS.localA}::uuid, '2026-01-10' from novas
      )
      insert into public.progressoes (id, espaco_id, pessoa_id, nivel_id, concedida_em, origem)
      select gen_random_uuid(), ${DONO.espacoId}::uuid, id, ${idNivelDemo(1, AMARELA)}::uuid, '2026-01-10', 'exame' from novas`)
    await criar(LIMITE_PESSOAS_ELEGIBILIDADE - total)
    const lista = await montar()
    expect(lista.candidatos).toHaveLength(LIMITE_PESSOAS_ELEGIBILIDADE)
    const incluidos = lista.candidatos.filter((c) => c.proximoNivel).map((c) => c.pessoaId)
    const r = await confirmarElegibilidade(executar, DONO, { dataAvaliacao: EXAME, versao: lista.versao, incluidos }, AGORA)
    if (!r.ok) throw new Error(r.message)
    const gravados = await banco.db.execute<{ n: number }>(sql`
      select count(*)::int as n from public.listas_elegibilidade_itens where lista_id = ${r.dados.id}::uuid and incluido`)
    expect(gravados.rows[0]!.n).toBe(incluidos.length)

    await criar(1)
    expect(await montarElegibilidade(executar, DONO, { dataAvaliacao: EXAME }, AGORA)).toMatchObject({
      ok: false, status: 409, message: expect.stringContaining(`A lista passa de ${LIMITE_PESSOAS_ELEGIBILIDADE} pessoas.`),
    })
  }, 60_000)

  it('equipe: titular vê e confirma só os seus; auxiliar e outro espaço não veem ninguém; critério é do dono', async () => {
    const pessoa = await criarPessoa('Do titular')
    expect((await montar(EQUIPE)).candidatos).toEqual([])
    await alocarEquipe('auxiliar')
    expect((await montar(EQUIPE)).candidatos).toEqual([])
    await banco.db.execute(sql`update public.alocacoes set papel = 'titular' where grupo_id = ${grupoId}::uuid`)
    const lista = await montar(EQUIPE)
    expect(lista.candidatos.map((c) => c.pessoaId)).toEqual([pessoa])
    expect(lista.candidatos[0]?.situacao).toBe('apto')
    // Pessoa de um grupo alheio (Bento, apto para o dono) é recusada.
    expect(await confirmarElegibilidade(executar, EQUIPE, { dataAvaliacao: EXAME, versao: lista.versao, incluidos: [pessoa, DEMO_IDS.bentoA] }, AGORA)).toMatchObject({ ok: false, status: 409 })
    const confirmada = await confirmarElegibilidade(executar, EQUIPE, { dataAvaliacao: EXAME, versao: lista.versao, incluidos: [pessoa] }, AGORA)
    if (!confirmada.ok) throw new Error(confirmada.message)
    const contar = (ctx: ContextoSessao, tabela: 'listas_elegibilidade' | 'listas_elegibilidade_itens') =>
      executar(ctx, async (tx) => (await tx.execute(sql`select 1 from public.${sql.identifier(tabela)}`)).rows.length)
    // A equipe relê só a própria lista; o dono vê a dela e a do seed; o outro espaço, só a dele.
    expect([await contar(EQUIPE, 'listas_elegibilidade'), await contar(EQUIPE, 'listas_elegibilidade_itens')]).toEqual([1, 1])
    expect([await contar(DONO, 'listas_elegibilidade'), await contar(DONO, 'listas_elegibilidade_itens')]).toEqual([2, 2])
    expect([await contar(AMBOS_B, 'listas_elegibilidade'), await contar(DONO_B, 'listas_elegibilidade_itens')]).toEqual([1, 1])
    expect((await montar(DONO_B)).candidatos.some((c) => c.pessoaId === pessoa)).toBe(false)
    expect(await listarCriterios(executar, EQUIPE)).toMatchObject({ ok: false, status: 403 })
    const criterio = { mesesMinimos: 1, frequenciaMinima: 1, periodoFrequenciaMeses: 1, idadeMinima: null }
    expect(await salvarCriterio(executar, EQUIPE, idNivelDemo(1, AMARELA), criterio)).toMatchObject({ ok: false, status: 403 })
    expect(await salvarCriterio(executar, DONO, idNivelDemo(2, AMARELA), criterio)).toMatchObject({ ok: false, status: 404 })

    // O banco barra por conta própria, mesmo que o serviço deixasse passar.
    const recusado = async (ctx: ContextoSessao, comando: ReturnType<typeof sql>) => {
      let erro: unknown
      try { await executar(ctx, (tx) => tx.execute(comando)) } catch (e) { erro = e }
      expect(extrairCodigoErroBanco(erro)).toBe('42501')
    }
    const inserirLista = (por: string) => sql`insert into public.listas_elegibilidade (id, espaco_id, data_avaliacao, confirmada_por) values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${EXAME}, ${por}::uuid)`
    await recusado(EQUIPE, inserirLista(DONO.usuarioId))
    await recusado(EQUIPE, sql`insert into public.listas_elegibilidade_itens (id, espaco_id, lista_id, pessoa_id, nivel_id, proximo_nivel_id, sugerido, incluido)
      values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${confirmada.dados.id}::uuid, ${DEMO_IDS.bentoA}::uuid, ${idNivelDemo(1, 2)}::uuid, ${idNivelDemo(1, 3)}::uuid, true, true)`)
    await recusado(EQUIPE, sql`insert into public.criterios_nivel (id, espaco_id, nivel_id, meses_minimos, frequencia_minima, periodo_frequencia_meses) values (${gerarId()}::uuid, ${DONO.espacoId}::uuid, ${idNivelDemo(1, 0)}::uuid, 1, 1, 1)`)
    await recusado(DONO, sql`update public.listas_elegibilidade_itens set incluido = false`)
    await recusado(DONO, sql`delete from public.listas_elegibilidade`)
    await banco.db.execute(sql`update public.alocacoes set papel = 'auxiliar' where grupo_id = ${grupoId}::uuid`)
    await recusado(EQUIPE, inserirLista(EQUIPE.usuarioId))
    expect(await contar(EQUIPE, 'listas_elegibilidade_itens')).toBe(0)
  })

  it('indicador: percentual de sugestões mantidas, sem contar lista refeita nem outro espaço', async () => {
    const ids = [await criarPessoa('Um'), await criarPessoa('Dois'), await criarPessoa('Três')]
    const extra = await criarPessoa('Extra', { presencas: 5 })
    const lista = await montar()
    const outros = aptos(lista).filter((id) => !ids.includes(id))
    const confirmar = async (incluidos: string[], quando: string) => {
      const r = await confirmarElegibilidade(executar, DONO, { dataAvaliacao: EXAME, versao: lista.versao, incluidos }, AGORA)
      if (!r.ok) throw new Error(r.message)
      await banco.db.execute(sql`update public.listas_elegibilidade set confirmada_em = ${quando}::timestamptz where id = ${r.dados.id}::uuid`)
    }
    const calcular = (ctx: ContextoSessao, inicio = '2026-12-01', fim = '2026-12-31') =>
      executar(ctx, (tx) => obterPercentualSugestoesAceitasNoBanco(tx, ctx.espacoId, { inicio, fim }))
    expect(await calcular(DONO)).toBeNull()
    await confirmar([extra], '2026-12-01T15:00:00Z')
    expect(await calcular(DONO)).toBe(0)
    await confirmar([ids[0]!, ids[1]!, extra], '2026-12-01T16:00:00Z')
    expect(await calcular(DONO)).toBe(Math.round((2 / (3 + outros.length)) * 100))
    // 01:00 UTC de 01/01 ainda é 31/12 em São Paulo.
    await confirmar([...ids, ...outros], '2027-01-01T01:00:00Z')
    expect(await calcular(DONO)).toBe(100)
    expect(await calcular(DONO_B)).toBeNull()
  })

  it('LGPD: itens da lista entram na exportação e na prévia e são apagados com a pessoa', async () => {
    const pessoa = await criarPessoa('Titular dos dados')
    const lista = await montar()
    expect((await confirmarElegibilidade(executar, DONO, { dataAvaliacao: EXAME, versao: lista.versao, incluidos: [pessoa] }, AGORA)).ok).toBe(true)
    const exportado = await executar(DONO, (tx) => exportarTitular(tx, DONO, pessoa, ['pessoas', 'niveis']))
    expect(exportado.blocos.niveis?.itens_elegibilidade).toHaveLength(1)
    expect((await executar(DONO, (tx) => previaTitular(tx, DONO, pessoa))).contagens).toMatchObject({ itens_elegibilidade: 1 })
    await executar(DONO, (tx) => apagarTitular(tx, DONO, pessoa, 'Titular dos dados'))
    expect((await banco.db.execute(sql`select 1 from public.listas_elegibilidade_itens where pessoa_id = ${pessoa}::uuid`)).rows).toHaveLength(0)
    expect((await banco.db.execute(sql`select 1 from public.pessoas where id = ${pessoa}::uuid`)).rows).toHaveLength(0)
  })

  it('demonstração: com os 4 meses de presença do seed, Bento fica apto e Ana quase apta', async () => {
    const lista = await montar()
    expect(achar(lista, DEMO_IDS.bentoA)?.situacao).toBe('apto')
    expect(achar(lista, DEMO_IDS.anaA)?.situacao).toBe('quase_apto')
    expect(motivos(achar(lista, DEMO_IDS.anaA))).toEqual([expect.stringMatching(/^Frequência de \d+%, mínimo 80% \(\d+ de \d+ aulas\)$/)])
  })

  it('rotas: contratos de leitura e gravação, 403 para equipe nos critérios e 400 com entrada inválida', async () => {
    const pessoa = await criarPessoa('Pela rota')
    const app = (contexto: ContextoSessao) => {
      const raiz = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      raiz.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
      return raiz.route('/api/niveis', criarRotasNiveis({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => AGORA }))
    }
    const enviar = (contexto: ContextoSessao, metodo: string, caminho: string, corpo?: unknown) =>
      app(contexto).request(`/api/niveis${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) })
    const criterio = { mesesMinimos: 3, frequenciaMinima: 50, periodoFrequenciaMeses: 2, idadeMinima: null }
    const caminhoCriterio = `/${idNivelDemo(1, 0)}/criterio`
    expect((await enviar(EQUIPE, 'GET', '/criterios')).status).toBe(403)
    expect((await enviar(EQUIPE, 'PUT', caminhoCriterio, criterio)).status).toBe(403)
    expect((await enviar(DONO, 'PUT', caminhoCriterio, criterio)).status).toBe(200)
    for (const invalido of [{ ...criterio, frequenciaMinima: 101 }, { ...criterio, mesesMinimos: 1.5 }, { ...criterio, periodoFrequenciaMeses: 0 }, { ...criterio, extra: 1 }]) {
      expect((await enviar(DONO, 'PUT', caminhoCriterio, invalido)).status).toBe(400)
    }
    const criterios = (await (await enviar(DONO, 'GET', '/criterios')).json()) as { criterios: unknown[] }
    expect(criterios.criterios).toContainEqual({ nivelId: idNivelDemo(1, 0), criterio, inicial: false })
    expect((await enviar(DONO, 'GET', '/elegibilidade')).status).toBe(400)
    const resposta = await enviar(DONO, 'GET', `/elegibilidade?dataAvaliacao=${EXAME}`)
    expect(resposta.status).toBe(200)
    const lista = (await resposta.json()) as ListaElegibilidadeDto
    expect(lista).toMatchObject({ dataAvaliacao: EXAME, fuso: 'America/Sao_Paulo' })
    // A sugestão é do servidor: o cliente não consegue declarar quem foi sugerido.
    const corpo = { dataAvaliacao: EXAME, versao: lista.versao, incluidos: [pessoa] }
    expect((await enviar(DONO, 'POST', '/elegibilidade', { ...corpo, sugeridos: [] })).status).toBe(400)
    expect((await enviar(DONO, 'POST', '/elegibilidade', { ...corpo, versao: 'a'.repeat(64) })).status).toBe(409)
    expect((await enviar(DONO, 'POST', '/elegibilidade', corpo)).status).toBe(201)
  })
})
