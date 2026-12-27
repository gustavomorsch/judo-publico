import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { EntradaLoteGraduacao, HistoricoGraduacaoDto, PreparacaoGraduacaoDto } from '../../lib/niveis.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarGruposImportacao } from '../agenda/index.ts'
import { espacos, gerarId, registrarEvento } from '../nucleo/index.ts'
import { listarAtivos, obter } from '../pessoas/index.ts'
import { niveis, progressoes } from './esquema.ts'
import { progressaoVigenteSql } from './progressao-vigente.ts'
import { listarNiveis, listarProgressoes, nivelAtual, registrarProgressao, TIPO_EVENTO_PROGRESSAO_REGISTRADA, type ExecutorTransacaoNiveis, type ResultadoServicoNiveis } from './servico.ts'
import { esquemaRegistrarProgressao } from './validacao.ts'

const id = z.uuid().transform((v) => v.toLowerCase())
export const esquemaPreparacaoGraduacao = z.object({ grupoId: id.optional(), pessoaId: id.optional(), pagina: z.coerce.number().int().min(0).max(10000).default(0) }).strict()
  .refine((v) => !(v.grupoId && v.pessoaId), 'Escolha um grupo ou uma pessoa.')
export const esquemaLoteGraduacao = z.object({
  grupoId: id.optional(), concedidaEm: esquemaRegistrarProgressao.shape.concedidaEm,
  itens: z.array(z.object({ pessoaId: id, nivelId: id, progressaoAtualId: id.nullable() }).strict()).min(1).max(50)
    .refine((v) => new Set(v.map((i) => i.pessoaId.toLowerCase())).size === v.length, 'Não repita pessoas no lote.'),
}).strict()
export const esquemaHistoricoGraduacao = z.object({ pagina: z.coerce.number().int().min(0).max(10000).default(0) })
export const esquemaIdGraduacao = z.object({ id })
const naoEncontrado = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Registro não encontrado neste espaço.' } as const
const conflito = (message: string) => ({ ok: false, status: 409, code: 'CONFLICT', message } as const)
const negado = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Somente o dono pode registrar graduações nesta etapa.' } as const

export async function hojeNoEspaco(tx: TransacaoNodePg, contexto: ContextoSessao, agora: Date) {
  const [linha] = await tx.select({ hoje: sql<string>`(${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date::text` }).from(espacos).where(eq(espacos.id, contexto.espacoId)).limit(1)
  if (!linha) throw new Error('CONTEXTO_INVALIDO')
  return linha.hoje
}
const executorNaTransacao = (tx: TransacaoNodePg): ExecutorTransacaoNiveis => (_ctx, fn) => fn(tx)

// A trava é na chave lógica: progressoes é imutável e a equipe não pode atualizar pessoas.
export async function travarPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${contexto.espacoId}:${pessoaId.toLowerCase()}`}, 0))`)
}

export async function prepararGraduacao(executar: ExecutorTransacaoNiveis, contexto: ContextoSessao, filtros: z.infer<typeof esquemaPreparacaoGraduacao>, agora = new Date()): Promise<ResultadoServicoNiveis<PreparacaoGraduacaoDto>> {
  return executar(contexto, async (tx) => {
    const executarTx = executorNaTransacao(tx)
    const grupos = await listarGruposImportacao(tx, contexto.espacoId)
    if (filtros.grupoId && !grupos.some((g) => g.id === filtros.grupoId)) return naoEncontrado
    const catalogo = await listarNiveis(executarTx, contexto)
    let pessoas: Array<{ pessoaId: string; nome: string }> = []
    if (filtros.pessoaId) {
      const pessoa = await obter(executarTx, contexto, filtros.pessoaId)
      if (!pessoa.ok) return naoEncontrado
      pessoas = [{ pessoaId: pessoa.dados.id, nome: pessoa.dados.nome }]
    } else if (filtros.grupoId) {
      const ativos = await listarAtivos(executarTx, contexto, { grupoId: filtros.grupoId, agora: () => agora })
      if (!ativos.ok) return naoEncontrado
      pessoas = ativos.dados
      if (pessoas.length > 1000) return conflito('Use grupos com até 1.000 pessoas para registrar graduações.')
    }
    const proximaPagina = pessoas.length > (filtros.pagina + 1) * 50 ? filtros.pagina + 1 : null
    pessoas = pessoas.slice(filtros.pagina * 50, (filtros.pagina + 1) * 50)
    // A versão inclui correções para recusar formulários anteriores ao desfazer.
    const versoes = pessoas.length ? await tx.selectDistinctOn([progressoes.pessoaId], { pessoaId: progressoes.pessoaId, id: progressoes.id })
      .from(progressoes).where(and(eq(progressoes.espacoId, contexto.espacoId), inArray(progressoes.pessoaId, pessoas.map((p) => p.pessoaId))))
      .orderBy(progressoes.pessoaId, desc(progressoes.concedidaEm), desc(progressoes.criadoEm), desc(progressoes.id)) : []
    const ultimas = pessoas.length ? await tx.selectDistinctOn([progressoes.pessoaId], { pessoaId: progressoes.pessoaId, id: progressoes.id, concedidaEm: progressoes.concedidaEm, nivel: { id: niveis.id, escala: niveis.escala, nome: niveis.nome, ordem: niveis.ordem, cor: niveis.cor, ativo: niveis.ativo }, meses: sql<number>`greatest(0, extract(year from age((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, ${progressoes.concedidaEm})) * 12 + extract(month from age((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, ${progressoes.concedidaEm})))::integer` }).from(progressoes).innerJoin(niveis, and(eq(niveis.espacoId, progressoes.espacoId), eq(niveis.id, progressoes.nivelId))).innerJoin(espacos, eq(espacos.id, progressoes.espacoId)).where(and(eq(progressoes.espacoId, contexto.espacoId), inArray(progressoes.pessoaId, pessoas.map((p) => p.pessoaId)), progressaoVigenteSql('progressoes'))).orderBy(progressoes.pessoaId, desc(progressoes.concedidaEm), desc(progressoes.criadoEm), desc(progressoes.id)) : []
    const candidatos: PreparacaoGraduacaoDto['candidatos'] = []
    for (const pessoa of pessoas) {
      const ultima = ultimas.find((p) => p.pessoaId === pessoa.pessoaId)
      const atual = ultima ? { nivel: ultima.nivel, concedidaEm: ultima.concedidaEm, meses: ultima.meses } : null
      // Escalas distintas não são atravessadas automaticamente.
      const escalas = new Set(catalogo.map((n) => n.escala))
      const proximo = catalogo.find((n) => atual ? n.escala === atual.nivel.escala && n.ordem > atual.nivel.ordem : escalas.size === 1)
      candidatos.push({ pessoaId: pessoa.pessoaId, nome: pessoa.nome, atual, progressaoAtualId: versoes.find((v) => v.pessoaId === pessoa.pessoaId)?.id ?? null, proximoNivelId: proximo?.id ?? null })
    }
    return { ok: true, dados: { hoje: await hojeNoEspaco(tx, contexto, agora), grupos, niveis: catalogo, candidatos, proximaPagina } }
  })
}

export async function historicoGraduacao(executar: ExecutorTransacaoNiveis, contexto: ContextoSessao, pessoaId: string, pagina = 0, agora = new Date()): Promise<ResultadoServicoNiveis<HistoricoGraduacaoDto>> {
  return executar(contexto, async (tx) => {
    const executarTx = executorNaTransacao(tx)
    if (!(await obter(executarTx, contexto, pessoaId)).ok) return naoEncontrado
    const hoje = await hojeNoEspaco(tx, contexto, agora)
    const linhas = await listarProgressoes(executarTx, contexto, pessoaId, { limite: 21, deslocamento: pagina * 20 })
    const [ultima] = await tx.select({ id: progressoes.id, criadoEm: progressoes.criadoEm }).from(progressoes)
      .where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.pessoaId, pessoaId)))
      .orderBy(desc(progressoes.concedidaEm), desc(progressoes.criadoEm), desc(progressoes.id)).limit(1)
    const atual = await nivelAtual(executarTx, contexto, pessoaId, { agora })
    const registradoHoje = ultima ? await tx.execute<{ sim: boolean }>(sql`select (${ultima.criadoEm.toISOString()}::timestamptz at time zone e.fuso)::date = ${hoje}::date as sim from public.espacos e where e.id = ${contexto.espacoId}::uuid`) : null
    return { ok: true, dados: { atual, hoje, proximaPagina: linhas.length > 20 ? pagina + 1 : null, historico: linhas.slice(0, 20).map((p, i) => ({
      id: p.id, nivel: p.nivel, concedidaEm: p.concedidaEm, origem: p.origem,
      podeDesfazer: contexto.papel !== 'equipe' && pagina === 0 && i === 0 && p.id === ultima?.id && p.origem !== 'correcao' && p.concedidaEm === hoje && registradoHoje?.rows[0]?.sim === true && linhas.length > 1,
    })) } }
  })
}

class FalhaLote extends Error {
  readonly resultado: ResultadoServicoNiveis<never>
  constructor(resultado: ResultadoServicoNiveis<never>) {
    super('GRADUACAO_RECUSADA')
    this.resultado = resultado
  }
}
export async function registrarGraduacaoLote(executar: ExecutorTransacaoNiveis, contexto: ContextoSessao, entrada: EntradaLoteGraduacao, agora = new Date()) {
  if (contexto.papel === 'equipe') return negado
  const validado = esquemaLoteGraduacao.safeParse(entrada)
  if (!validado.success) return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Verifique a seleção e a data.', details: Object.fromEntries(validado.error.issues.map((i) => [i.path.join('.'), [i.message]])) } as const
  const dados = validado.data
  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoNiveis<{ ids: string[] }>> => {
      const executarTx = executorNaTransacao(tx)
      const hoje = await hojeNoEspaco(tx, contexto, agora)
      if (dados.concedidaEm > hoje) return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'A data não pode ser futura.', details: { concedidaEm: ['A data não pode ser futura.'] } }
      if (dados.grupoId) {
        const grupos = await listarGruposImportacao(tx, contexto.espacoId)
        if (!grupos.some((g) => g.id === dados.grupoId)) return naoEncontrado
        const ativos = await listarAtivos(executarTx, contexto, { grupoId: dados.grupoId, agora: () => agora })
        if (!ativos.ok || dados.itens.some((i) => !ativos.dados.some((p) => p.pessoaId === i.pessoaId))) return conflito('A composição do grupo mudou. Recarregue a seleção.')
      }
      const ids: string[] = []
      for (const item of [...dados.itens].sort((a, b) => a.pessoaId.localeCompare(b.pessoaId))) {
        await travarPessoa(tx, contexto, item.pessoaId)
        if (!(await obter(executarTx, contexto, item.pessoaId)).ok) throw new FalhaLote(naoEncontrado)
        const [atual] = await tx.select({ id: progressoes.id, concedidaEm: progressoes.concedidaEm }).from(progressoes)
          .where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.pessoaId, item.pessoaId)))
          .orderBy(desc(progressoes.concedidaEm), desc(progressoes.criadoEm), desc(progressoes.id)).limit(1)
        if ((atual?.id ?? null) !== item.progressaoAtualId) throw new FalhaLote(conflito('O histórico mudou. Recarregue antes de registrar novamente.'))
        if (atual && dados.concedidaEm < atual.concedidaEm) throw new FalhaLote(conflito('A data deve ser igual ou posterior à última graduação.'))
        // A última linha pode ser uma correção: o nível a comparar é o vigente (EVT.4).
        if ((await nivelAtual(executarTx, contexto, item.pessoaId, { agora }))?.nivel.id === item.nivelId) throw new FalhaLote(conflito('Escolha um nível diferente do atual.'))
        const resultado = await registrarProgressao(executarTx, contexto, { pessoaId: item.pessoaId, nivelId: item.nivelId, concedidaEm: dados.concedidaEm, origem: 'exame' }, { agora })
        if (!resultado.ok) throw new FalhaLote(resultado)
        ids.push(resultado.dados.id)
      }
      return { ok: true, dados: { ids } }
    })
  } catch (erro) {
    if (erro instanceof FalhaLote) return erro.resultado
    throw erro
  }
}

export async function desfazerGraduacao(executar: ExecutorTransacaoNiveis, contexto: ContextoSessao, progressaoId: string, agora = new Date()) {
  if (contexto.papel === 'equipe') return negado
  return executar(contexto, async (tx): Promise<ResultadoServicoNiveis<{ id: string }>> => {
    const [alvo] = await tx.select({ pessoaId: progressoes.pessoaId }).from(progressoes).where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.id, progressaoId))).limit(1)
    if (!alvo) return naoEncontrado
    await travarPessoa(tx, contexto, alvo.pessoaId)
    const anteriores = await tx.select().from(progressoes).where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.pessoaId, alvo.pessoaId)))
      .orderBy(desc(progressoes.concedidaEm), desc(progressoes.criadoEm), desc(progressoes.id)).limit(2)
    const [ultima, anterior] = anteriores
    const hoje = await hojeNoEspaco(tx, contexto, agora)
    if (!ultima || ultima.id !== progressaoId || !anterior || ultima.origem === 'correcao' || ultima.concedidaEm !== hoje) return conflito('Só é possível desfazer a última graduação no mesmo dia, com um nível anterior registrado.')
    const registradoHoje = await tx.execute<{ sim: boolean }>(sql`select (${ultima.criadoEm.toISOString()}::timestamptz at time zone e.fuso)::date = ${hoje}::date as sim from public.espacos e where e.id = ${contexto.espacoId}::uuid`)
    if (!registradoHoje.rows[0]?.sim) return conflito('O prazo para desfazer esta graduação terminou.')
    const novoId = gerarId()
    await tx.insert(progressoes).values({ id: novoId, espacoId: contexto.espacoId, pessoaId: alvo.pessoaId, nivelId: anterior.nivelId, concedidaEm: hoje, concedidaPor: contexto.usuarioId, origem: 'correcao', corrigeId: ultima.id, criadoEm: agora })
    await registrarEvento(tx, contexto, { tipo: TIPO_EVENTO_PROGRESSAO_REGISTRADA, pessoaId: alvo.pessoaId, alvoTipo: 'progressao', alvoId: novoId, dados: { nivelId: anterior.nivelId, origem: 'correcao', corrigeId: ultima.id } })
    return { ok: true, dados: { id: novoId } }
  })
}
