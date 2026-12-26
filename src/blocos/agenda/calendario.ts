import { and, asc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm'
import type { CalendarioDto, EfeitoCriarExcecaoDto, ExcecaoLocalDto, FeriadoDiaDto } from '../../lib/calendario.ts'
import { deslocarDataIso, MOTIVO_RECESSO, TIPO_EVENTO_COMPROMISSO_CANCELADO } from '../../lib/agenda.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  definirLocalizacaoEspacoNoBanco,
  lerConfiguracaoEspacoNoBanco,
  lerLocalizacaoEspacoNoBanco,
  registrarEvento,
  registrarEventosEmLote,
  type LocalizacaoEspaco,
} from '../nucleo/index.ts'
import {
  apagarPrevistosEmFeriadosNoBanco,
  cancelarPorExcecaoNoBanco,
  soltarDaExcecaoNoBanco,
  travarAgendaNoBanco,
} from './aplicar-calendario.ts'
import { gerarCompromissosNoBanco } from './compromissos.ts'
import { excecoesLocal, feriados, feriadosIgnorados, locais } from './esquema.ts'
import { obterLocalNoBanco, type ExecutorTransacaoAgenda, type ResultadoServicoAgenda } from './servico.ts'
import type { DadosCriarExcecaoLocal, DadosLocalizacaoEspaco } from './validacao.ts'

export const TIPOS_EVENTO_CALENDARIO = {
  excecaoCriada: 'agenda.excecao_local_criada',
  excecaoApagada: 'agenda.excecao_local_apagada',
  feriadoIgnorado: 'agenda.feriado_ignorado',
  feriadoRespeitado: 'agenda.feriado_respeitado',
  localizacaoAlterada: 'agenda.localizacao_alterada',
} as const

interface Intervalo {
  inicio: string
  fim: string
}

export type MotivoDiaFechado =
  | { tipo: 'feriado'; nomes: string[] }
  | { tipo: 'excecao'; excecaoId: string; descricao: string }

export interface DiaFechado {
  data: string
  motivos: MotivoDiaFechado[]
}

function filtroAbrangencia({ uf, municipioIbge }: LocalizacaoEspaco) {
  return or(
    eq(feriados.abrangencia, 'nacional'),
    uf ? and(eq(feriados.abrangencia, 'estadual'), eq(feriados.uf, uf)) : undefined,
    municipioIbge
      ? and(eq(feriados.abrangencia, 'municipal'), eq(feriados.municipioIbge, municipioIbge))
      : undefined,
  )
}

// Feriados que valem para o espaço, um item por data, com os ignorados marcados.
async function listarFeriadosDoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  localizacao: LocalizacaoEspaco,
  { inicio, fim }: Intervalo,
): Promise<FeriadoDiaDto[]> {
  const linhas = await tx
    .select({
      data: feriados.data,
      nome: feriados.nome,
      abrangencia: feriados.abrangencia,
      ignorado: sql<boolean>`${feriadosIgnorados.id} is not null`,
    })
    .from(feriados)
    .leftJoin(
      feriadosIgnorados,
      and(eq(feriadosIgnorados.espacoId, espacoId), eq(feriadosIgnorados.data, feriados.data)),
    )
    .where(and(gte(feriados.data, inicio), lte(feriados.data, fim), filtroAbrangencia(localizacao)))
    .orderBy(
      asc(feriados.data),
      sql`case ${feriados.abrangencia} when 'nacional' then 1 when 'estadual' then 2 else 3 end`,
      asc(feriados.nome),
    )

  const porData = new Map<string, FeriadoDiaDto>()
  for (const { data, nome, abrangencia, ignorado } of linhas) {
    const dia = porData.get(data) ?? { data, itens: [], ignorado }
    dia.itens.push({ nome, abrangencia })
    porData.set(data, dia)
  }
  return [...porData.values()]
}

export async function obterCalendario(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  opcoes: { ano?: number; agora: Date },
): Promise<CalendarioDto> {
  const { espacoId } = contexto
  return executar(contexto, async (tx) => {
    const ano = opcoes.ano ?? (await anoAtualNoFuso(tx, espacoId, opcoes.agora))
    const intervalo = { inicio: `${ano}-01-01`, fim: `${ano}-12-31` }
    const localizacao = await lerLocalizacaoEspacoNoBanco(tx, espacoId)
    const listaFeriados = await listarFeriadosDoEspacoNoBanco(tx, espacoId, localizacao, intervalo)
    const excecoes = await tx
      .select({
        id: excecoesLocal.id,
        localId: excecoesLocal.localId,
        localNome: locais.nome,
        inicio: excecoesLocal.inicio,
        fim: excecoesLocal.fim,
        tipo: excecoesLocal.tipo,
        descricao: excecoesLocal.descricao,
      })
      .from(excecoesLocal)
      .leftJoin(locais, and(eq(locais.espacoId, excecoesLocal.espacoId), eq(locais.id, excecoesLocal.localId)))
      .where(
        and(
          eq(excecoesLocal.espacoId, espacoId),
          lte(excecoesLocal.inicio, intervalo.fim),
          gte(excecoesLocal.fim, intervalo.inicio),
        ),
      )
      .orderBy(asc(excecoesLocal.inicio), asc(excecoesLocal.fim), asc(excecoesLocal.id))
    return { ano, localizacao, feriados: listaFeriados, excecoes }
  })
}

async function anoAtualNoFuso(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<number> {
  const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: fuso, year: 'numeric' }).format(agora))
}

// Depois de mudar quais feriados valem, a grade dos próximos dias acompanha sem esperar a rotina diária.
async function refazerGradeNosFeriados(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<void> {
  await travarAgendaNoBanco(tx, espacoId)
  await apagarPrevistosEmFeriadosNoBanco(tx, { espacoId, agora })
  await gerarCompromissosNoBanco(tx, { espacoId, agora, somenteHorarioFuturoHoje: true })
}

export async function definirLocalizacao(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  dados: DadosLocalizacaoEspaco,
  opcoes: { agora?: Date } = {},
): Promise<LocalizacaoEspaco> {
  return executar(contexto, async (tx) => {
    const atual = await lerLocalizacaoEspacoNoBanco(tx, contexto.espacoId)
    if (atual.uf === dados.uf && atual.municipioIbge === dados.municipioIbge) return dados
    await definirLocalizacaoEspacoNoBanco(tx, dados)
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_CALENDARIO.localizacaoAlterada,
      alvoTipo: 'espaco',
      alvoId: contexto.espacoId,
      dados: { uf: dados.uf, municipioIbge: dados.municipioIbge },
    })
    await refazerGradeNosFeriados(tx, contexto.espacoId, opcoes.agora ?? new Date())
    return dados
  })
}

// Cadastra o período e, se for "sem aula", cancela na mesma transação os compromissos previstos que caem nele (AGD.9).
export async function criarExcecaoLocal(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  dados: DadosCriarExcecaoLocal,
): Promise<ResultadoServicoAgenda<{ excecao: ExcecaoLocalDto; compromissos: EfeitoCriarExcecaoDto }>> {
  return executar(contexto, async (tx) => {
    await travarAgendaNoBanco(tx, contexto.espacoId)
    const local = dados.localId ? await obterLocalNoBanco(tx, contexto.espacoId, dados.localId) : null
    if (dados.localId && !local) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Local não encontrado neste espaço.' }
    }
    // Períodos sobrepostos são aceitos. Só a repetição exata (mesmo alcance, início e fim) é recusada, pela UNIQUE.
    const [criada] = await tx
      .insert(excecoesLocal)
      .values({ ...dados, espacoId: contexto.espacoId })
      .onConflictDoNothing()
      .returning({ id: excecoesLocal.id })
    if (!criada) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe um período igual, com as mesmas datas e o mesmo local.',
      }
    }
    // A descrição é texto livre e fica fora do evento.
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_CALENDARIO.excecaoCriada,
      alvoTipo: 'excecao_local',
      alvoId: criada.id,
      dados: { localId: dados.localId, inicio: dados.inicio, fim: dados.fim, tipo: dados.tipo },
    })

    const { cancelados, comPresenca } =
      dados.tipo === 'sem_aula'
        ? await cancelarPorExcecaoNoBanco(tx, { ...dados, espacoId: contexto.espacoId, excecaoId: criada.id })
        : { cancelados: [], comPresenca: 0 }
    await registrarEventosEmLote(
      tx,
      contexto,
      cancelados.map((alvoId) => ({
        tipo: TIPO_EVENTO_COMPROMISSO_CANCELADO,
        alvoTipo: 'compromisso',
        alvoId,
        dados: { motivo: MOTIVO_RECESSO, excecaoId: criada.id },
      })),
    )
    return {
      ok: true,
      dados: {
        excecao: { ...dados, id: criada.id, localNome: local?.nome ?? null },
        compromissos: { cancelados: cancelados.length, comPresenca },
      },
    }
  })
}

// Apaga o período e devolve à agenda os compromissos futuros que ele cancelou (AGD.9). A geração em seguida cria os
// que a rotina deixou de criar por causa dele.
export async function apagarExcecaoLocal(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  id: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<{ id: string; devolvidos: number }>> {
  const agora = opcoes.agora ?? new Date()
  const { espacoId } = contexto
  return executar(contexto, async (tx) => {
    await travarAgendaNoBanco(tx, espacoId)
    const soltos = await soltarDaExcecaoNoBanco(tx, { espacoId, excecaoId: id, agora })
    const [apagada] = await tx
      .delete(excecoesLocal)
      .where(and(eq(excecoesLocal.espacoId, contexto.espacoId), eq(excecoesLocal.id, id)))
      .returning()
    if (!apagada) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Período não encontrado neste espaço.' }
    }
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_CALENDARIO.excecaoApagada,
      alvoTipo: 'excecao_local',
      alvoId: apagada.id,
      dados: { localId: apagada.localId, inicio: apagada.inicio, fim: apagada.fim, tipo: apagada.tipo },
    })
    const criados =
      apagada.tipo === 'sem_aula'
        ? await gerarCompromissosNoBanco(tx, { espacoId, agora, somenteHorarioFuturoHoje: true })
        : 0
    return { ok: true, dados: { id: apagada.id, devolvidos: soltos + criados } }
  })
}

// "Temos aula neste feriado": vale para a data inteira, mesmo com mais de um feriado no dia.
export async function ignorarFeriado(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  data: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<{ data: string }>> {
  const { espacoId } = contexto
  return executar(contexto, async (tx) => {
    const localizacao = await lerLocalizacaoEspacoNoBanco(tx, espacoId)
    const doDia = await listarFeriadosDoEspacoNoBanco(tx, espacoId, localizacao, { inicio: data, fim: data })
    if (doDia.length === 0) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Não há feriado nesta data para este espaço.' }
    }
    const [criado] = await tx
      .insert(feriadosIgnorados)
      .values({ espacoId, data })
      .onConflictDoNothing()
      .returning({ id: feriadosIgnorados.id })
    if (criado) {
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_CALENDARIO.feriadoIgnorado,
        alvoTipo: 'feriado_ignorado',
        alvoId: criado.id,
        dados: { data },
      })
      await refazerGradeNosFeriados(tx, espacoId, opcoes.agora ?? new Date())
    }
    return { ok: true, dados: { data } }
  })
}

export async function respeitarFeriado(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  data: string,
  opcoes: { agora?: Date } = {},
): Promise<{ data: string }> {
  return executar(contexto, async (tx) => {
    const [apagado] = await tx
      .delete(feriadosIgnorados)
      .where(and(eq(feriadosIgnorados.espacoId, contexto.espacoId), eq(feriadosIgnorados.data, data)))
      .returning({ id: feriadosIgnorados.id })
    if (apagado) {
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_CALENDARIO.feriadoRespeitado,
        alvoTipo: 'feriado_ignorado',
        alvoId: apagado.id,
        dados: { data },
      })
      await refazerGradeNosFeriados(tx, contexto.espacoId, opcoes.agora ?? new Date())
    }
    return { data }
  })
}

/**
 * Dias sem atividade de um local no intervalo (pontas incluídas). A geração aplica a mesma regra em SQL (AGD.9).
 * Fecham o dia: feriado que vale para o espaço e não foi ignorado, e período "sem aula" do local
 * ou de todos os locais. "Horário especial" não fecha. Ignorar o feriado não anula o período.
 */
export async function listarDiasFechadosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  { localId, inicio, fim }: Intervalo & { localId: string },
): Promise<DiaFechado[]> {
  const localizacao = await lerLocalizacaoEspacoNoBanco(tx, espacoId)
  const listaFeriados = await listarFeriadosDoEspacoNoBanco(tx, espacoId, localizacao, { inicio, fim })
  const periodos = await tx
    .select({
      id: excecoesLocal.id,
      inicio: excecoesLocal.inicio,
      fim: excecoesLocal.fim,
      descricao: excecoesLocal.descricao,
    })
    .from(excecoesLocal)
    .where(
      and(
        eq(excecoesLocal.espacoId, espacoId),
        eq(excecoesLocal.tipo, 'sem_aula'),
        or(isNull(excecoesLocal.localId), eq(excecoesLocal.localId, localId)),
        lte(excecoesLocal.inicio, fim),
        gte(excecoesLocal.fim, inicio),
      ),
    )
    .orderBy(asc(excecoesLocal.inicio), asc(excecoesLocal.fim), asc(excecoesLocal.id))

  const motivosPorData = new Map<string, MotivoDiaFechado[]>()
  const acrescentar = (data: string, motivo: MotivoDiaFechado) =>
    motivosPorData.set(data, [...(motivosPorData.get(data) ?? []), motivo])

  for (const feriado of listaFeriados) {
    if (!feriado.ignorado) {
      acrescentar(feriado.data, { tipo: 'feriado', nomes: feriado.itens.map((item) => item.nome) })
    }
  }
  for (const periodo of periodos) {
    const ultimo = periodo.fim < fim ? periodo.fim : fim
    for (let dia = periodo.inicio > inicio ? periodo.inicio : inicio; dia <= ultimo; dia = deslocarDataIso(dia, 1)) {
      acrescentar(dia, { tipo: 'excecao', excecaoId: periodo.id, descricao: periodo.descricao })
    }
  }
  return [...motivosPorData]
    .map(([data, motivos]) => ({ data, motivos }))
    .sort((a, b) => a.data.localeCompare(b.data))
}
