import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { IDADE_MAXIMA_FILTRO, IDADE_MINIMA_FILTRO } from '../../lib/pessoas-busca.ts'
import {
  LIMITE_NOME_SEGMENTO,
  type FiltrosSegmento,
  type ProblemaSegmentoDto,
  type SegmentoDto,
} from '../../lib/segmentos.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import { segmentos } from './esquema.ts'
import { TIPOS_EVENTO_SEGMENTO } from './eventos.ts'
import {
  montarCondicoesPessoas,
  type FiltroExternoAplicado,
  type FiltrosBasePessoas,
  type OpcoesListaPessoas,
} from './lista.ts'
import type { ExecutorTransacaoPessoas, ResultadoServicoPessoas } from './servico.ts'

export type OpcoesSegmentos = OpcoesListaPessoas

export interface MembroSegmento {
  id: string
  nome: string
}

export interface MembrosSegmento {
  segmento: { id: string; nome: string }
  membros: MembroSegmento[]
}

const idade = z.number().int().min(IDADE_MINIMA_FILTRO).max(IDADE_MAXIMA_FILTRO)

// A busca por nome fica de fora de propósito: guardaria nome de pessoa dentro da lista.
const esquemaFiltrosBase = z
  .strictObject({
    grupo: z.uuid().toLowerCase().optional(),
    local: z.uuid().toLowerCase().optional(),
    situacao: z.enum(['ativos', 'inativos']).optional(),
    idadeMin: idade.optional(),
    idadeMax: idade.optional(),
  })
  .refine((f) => f.idadeMin === undefined || f.idadeMax === undefined || f.idadeMin <= f.idadeMax, {
    path: ['idadeMin'],
  })

const esquemaCriarSegmento = z.strictObject({
  nome: z.string().trim().min(1).max(LIMITE_NOME_SEGMENTO),
  filtros: z.record(z.string(), z.unknown()),
})

const esquemaId = z.uuid()

interface FiltrosAnalisados {
  base: FiltrosBasePessoas
  externos: FiltroExternoAplicado[]
  normalizados: FiltrosSegmento
}

type ResultadoAnalise = { ok: true; dados: FiltrosAnalisados } | { ok: false; campos: string[] }

// A mesma validação vale ao gravar e ao ler: campo desconhecido ou valor fora do formato recusa a lista inteira.
function analisarFiltros(
  bruto: unknown,
  filtrosExternos: OpcoesSegmentos['filtrosExternos'] = [],
): ResultadoAnalise {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) {
    return { ok: false, campos: ['filtros'] }
  }
  const restantes: Record<string, unknown> = { ...bruto }
  const invalidos: string[] = []
  const externos: FiltroExternoAplicado[] = []
  for (const filtro of filtrosExternos) {
    if (!Object.hasOwn(restantes, filtro.parametroUrl)) continue
    const valorBruto = restantes[filtro.parametroUrl]
    delete restantes[filtro.parametroUrl]
    const valor = typeof valorBruto === 'string' ? filtro.validarValor(valorBruto) : null
    if (valor === null) invalidos.push(filtro.parametroUrl)
    else externos.push({ filtro, valor })
  }

  const base = esquemaFiltrosBase.safeParse(restantes)
  if (!base.success) {
    for (const issue of base.error.issues) {
      if (issue.code === 'unrecognized_keys') invalidos.push(...issue.keys)
      else invalidos.push(String(issue.path[0] ?? 'filtros'))
    }
  }
  if (!base.success || invalidos.length > 0) return { ok: false, campos: invalidos }

  const normalizados: FiltrosSegmento = {}
  for (const [campo, valor] of Object.entries(base.data)) {
    if (valor !== undefined) normalizados[campo] = valor
  }
  for (const { filtro, valor } of externos) normalizados[filtro.parametroUrl] = valor
  if (Object.keys(normalizados).length === 0) return { ok: false, campos: ['filtros'] }

  return {
    ok: true,
    dados: { base: { ...base.data, situacao: base.data.situacao ?? 'todos' }, externos, normalizados },
  }
}

interface ConferenciaValor {
  indice: number
  filtro: string
  bloco: BlocoId
  disponivelSql: SQL
}

function conferenciasDe(
  indice: number,
  { base, externos }: FiltrosAnalisados,
  espacoId: string,
  agoraIso: string,
): ConferenciaValor[] {
  const conferencias: ConferenciaValor[] = []
  if (base.grupo) {
    conferencias.push({
      indice,
      filtro: 'grupo',
      bloco: 'agenda',
      disponivelSql: sql`exists (
        select 1 from public.grupos g
        inner join public.espacos e on e.id = g.espaco_id
        where g.espaco_id = ${espacoId}::uuid and g.id = ${base.grupo}::uuid
          and (g.fim_em is null or g.fim_em > (${agoraIso}::timestamptz at time zone e.fuso)::date)
      )`,
    })
  }
  if (base.local) {
    conferencias.push({
      indice,
      filtro: 'local',
      bloco: 'agenda',
      disponivelSql: sql`exists (
        select 1 from public.locais l
        where l.espaco_id = ${espacoId}::uuid and l.id = ${base.local}::uuid and l.ativo
      )`,
    })
  }
  for (const { filtro, valor } of externos) {
    conferencias.push({
      indice,
      filtro: filtro.parametroUrl,
      bloco: filtro.bloco,
      disponivelSql: filtro.valorDisponivelSql({ espacoId, valor }),
    })
  }
  return conferencias
}

// Diz, para cada conjunto de filtros, o que deixou de valer. Uma consulta só, para todas as listas.
async function conferirFiltros(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  analises: readonly ResultadoAnalise[],
  opcoes: OpcoesSegmentos,
): Promise<ProblemaSegmentoDto[][]> {
  const blocosLigados = new Set<BlocoId>(opcoes.blocosLigados ?? [])
  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  const problemas: ProblemaSegmentoDto[][] = analises.map(() => [])
  const aConsultar: ConferenciaValor[] = []

  analises.forEach((analise, indice) => {
    if (!analise.ok) {
      problemas[indice]!.push(
        ...analise.campos.map((filtro) => ({ filtro, motivo: 'filtro_invalido' as const })),
      )
      return
    }
    for (const conferencia of conferenciasDe(indice, analise.dados, contexto.espacoId, agoraIso)) {
      if (blocosLigados.has(conferencia.bloco)) aConsultar.push(conferencia)
      else problemas[indice]!.push({ filtro: conferencia.filtro, motivo: 'bloco_desligado' })
    }
  })

  if (aConsultar.length > 0) {
    const resultado = await tx.execute<{ posicao: number; disponivel: boolean }>(
      sql.join(
        aConsultar.map(
          (c, posicao) => sql`select ${posicao}::int as posicao, ${c.disponivelSql} as disponivel`,
        ),
        sql` union all `,
      ),
    )
    const disponiveis = new Set(resultado.rows.filter((l) => l.disponivel).map((l) => Number(l.posicao)))
    aConsultar.forEach((c, posicao) => {
      if (!disponiveis.has(posicao)) {
        problemas[c.indice]!.push({ filtro: c.filtro, motivo: 'valor_indisponivel' })
      }
    })
  }
  return problemas
}

const SEM_PERMISSAO = {
  ok: false,
  status: 403,
  code: 'FORBIDDEN',
  message: 'Você não tem permissão para esta ação.',
} as const

const NAO_ENCONTRADA = {
  ok: false,
  status: 404,
  code: 'NOT_FOUND',
  message: 'Lista não encontrada.',
} as const

export async function listarSegmentos(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  opcoes: OpcoesSegmentos = {},
): Promise<SegmentoDto[]> {
  return executar(contexto, async (tx) => {
    const linhas = await tx
      .select({ id: segmentos.id, nome: segmentos.nome, filtros: segmentos.filtros })
      .from(segmentos)
      .where(eq(segmentos.espacoId, contexto.espacoId))
      .orderBy(asc(sql`lower(${segmentos.nome})`), asc(segmentos.id))
    const analises = linhas.map((linha) => analisarFiltros(linha.filtros, opcoes.filtrosExternos))
    const problemas = await conferirFiltros(tx, contexto, analises, opcoes)
    return linhas.map((linha, indice) => {
      const analise = analises[indice]!
      return {
        id: linha.id,
        nome: linha.nome,
        filtros: analise.ok ? analise.dados.normalizados : {},
        problemas: problemas[indice]!,
      }
    })
  })
}

export async function criarSegmento(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  entrada: unknown,
  opcoes: OpcoesSegmentos = {},
): Promise<ResultadoServicoPessoas<SegmentoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const validado = esquemaCriarSegmento.safeParse(entrada)
  if (!validado.success) {
    const nomeInvalido = validado.error.issues.some((issue) => issue.path[0] === 'nome')
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: nomeInvalido
        ? `Dê um nome de até ${LIMITE_NOME_SEGMENTO} caracteres para a lista.`
        : 'Verifique os dados informados.',
    }
  }
  const { nome, filtros } = validado.data
  const analise = analisarFiltros(filtros, opcoes.filtrosExternos)
  if (!analise.ok) return erroFiltros(analise.campos)

  try {
    return await executar(contexto, async (tx) => {
      const [problemas] = await conferirFiltros(tx, contexto, [analise], opcoes)
      if (problemas!.length > 0) return erroFiltros(problemas!.map((p) => p.filtro))

      const [criado] = await tx
        .insert(segmentos)
        .values({
          espacoId: contexto.espacoId,
          nome,
          filtros: analise.dados.normalizados,
          criadoPor: contexto.usuarioId,
        })
        .returning({ id: segmentos.id })
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_SEGMENTO.criado,
        alvoTipo: 'segmento',
        alvoId: criado!.id,
        dados: { filtros: Object.keys(analise.dados.normalizados) },
      })
      return {
        ok: true as const,
        dados: { id: criado!.id, nome, filtros: analise.dados.normalizados, problemas: [] },
      }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) !== '23505') throw erro
    return { ok: false, status: 409, code: 'CONFLICT', message: 'Já existe uma lista com esse nome.' }
  }
}

function erroFiltros(campos: string[]): Extract<ResultadoServicoPessoas<never>, { ok: false }> {
  return {
    ok: false,
    status: 400,
    code: 'VALIDATION_FAILED',
    message: 'Os filtros escolhidos não podem ser salvos como lista. Confira os filtros e tente de novo.',
    details: { filtros: campos },
  }
}

export async function apagarSegmento(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  segmentoId: string,
): Promise<ResultadoServicoPessoas<{ id: string }>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  if (!esquemaId.safeParse(segmentoId).success) return NAO_ENCONTRADA
  return executar(contexto, async (tx) => {
    const [apagado] = await tx
      .delete(segmentos)
      .where(and(eq(segmentos.espacoId, contexto.espacoId), eq(segmentos.id, segmentoId)))
      .returning({ id: segmentos.id })
    if (!apagado) return NAO_ENCONTRADA
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_SEGMENTO.apagado,
      alvoTipo: 'segmento',
      alvoId: apagado.id,
    })
    return { ok: true as const, dados: apagado }
  })
}

// Todos os membros de hoje, sem página, para avisos (COM.8), reativação (VND.10) e eventos (EVT.2).
// Só para o dono: a equipe enxerga parte das pessoas e receberia um público incompleto sem saber.
export async function membrosDoSegmento(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  segmentoId: string,
  opcoes: OpcoesSegmentos = {},
): Promise<ResultadoServicoPessoas<MembrosSegmento>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  if (!esquemaId.safeParse(segmentoId).success) return NAO_ENCONTRADA
  // Um relógio só para a conferência e para a consulta, mesmo na virada do dia.
  const agora = (opcoes.agora ?? (() => new Date()))()
  return executar(contexto, async (tx) => {
    const [linha] = await tx
      .select({ id: segmentos.id, nome: segmentos.nome, filtros: segmentos.filtros })
      .from(segmentos)
      .where(and(eq(segmentos.espacoId, contexto.espacoId), eq(segmentos.id, segmentoId)))
    if (!linha) return NAO_ENCONTRADA

    const analise = analisarFiltros(linha.filtros, opcoes.filtrosExternos)
    const [problemas] = await conferirFiltros(tx, contexto, [analise], { ...opcoes, agora: () => agora })
    if (!analise.ok || problemas!.length > 0) {
      return {
        ok: false as const,
        status: 409 as const,
        code: 'CONFLICT' as const,
        message: 'Esta lista usa um filtro que não está mais disponível. Apague a lista e salve outra.',
        details: { filtros: problemas!.map((p) => p.filtro) },
      }
    }

    const condicoes = montarCondicoesPessoas(contexto, analise.dados.base, analise.dados.externos)
    const resultado = await tx.execute<{ id: string; nome: string }>(sql`
      with base as (
        select (${agora.toISOString()}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
      )
      select p.id::text as id, p.nome
      from public.pessoas p
      cross join base b
      where ${sql.join(condicoes, sql` and `)}
      order by p.nome_busca asc, p.id asc
    `)
    return {
      ok: true as const,
      dados: { segmento: { id: linha.id, nome: linha.nome }, membros: resultado.rows },
    }
  })
}
