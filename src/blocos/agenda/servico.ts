import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { criarTradutor, resolverDicionario } from '../../lib/dicionario.ts'
import { formatarHoraCurta } from '../../lib/grupos.ts'
import type { OrganizacaoOpcaoLocal, TipoLocal } from '../../lib/locais.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, registrarEvento } from '../nucleo/index.ts'
import {
  contarVinculosAtivosPorGrupo,
  listarOrganizacoesNoBanco,
  organizacoes,
  vinculos,
} from '../pessoas/index.ts'
import { travarAgendaNoBanco } from './aplicar-calendario.ts'
import {
  apagarCompromissosPrevistosFuturosNoBanco,
  gerarCompromissosNoBanco,
} from './compromissos.ts'
import { grupos, locais } from './esquema.ts'
import {
  esquemaAtualizarLocal,
  esquemaCriarGrupo,
  esquemaCriarLocal,
  esquemaEditarGrupo,
  esquemaEncerrarGrupo,
  esquemaParametroIdGrupo,
  esquemaParametroIdLocal,
  MENSAGEM_ESCOLHA_UM_DIA,
  type EntradaAtualizarLocal,
  type EntradaCriarGrupo,
  type EntradaCriarLocal,
  type EntradaEditarGrupo,
} from './validacao.ts'

export type ExecutorTransacaoAgenda = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export const TIPOS_EVENTO_GRUPO = {
  criado: 'agenda.grupo_criado',
  alterado: 'agenda.grupo_alterado',
  encerrado: 'agenda.grupo_encerrado',
} as const

export interface LocalComOrganizacao {
  id: string
  espacoId: string
  nome: string
  tipo: TipoLocal
  endereco: string | null
  organizacaoId: string | null
  organizacaoNome: string | null
  ativo: boolean
  gruposAtivos: number
  criadoEm: Date
  atualizadoEm: Date
}

export interface GrupoComLocal {
  id: string
  espacoId: string
  localId: string
  localNome: string
  nome: string
  diasSemana: number[]
  horaInicio: string
  duracaoMin: number
  idadeMin: number | null
  idadeMax: number | null
  capacidade: number | null
  inicioEm: string
  fimEm: string | null
  ativa: boolean
  criadoEm: Date
  atualizadoEm: Date
}

export type ResultadoServicoAgenda<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 404 | 409
      code: 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

const COLUNAS_LOCAL = {
  id: locais.id,
  espacoId: locais.espacoId,
  nome: locais.nome,
  tipo: locais.tipo,
  endereco: locais.endereco,
  organizacaoId: locais.organizacaoId,
  ativo: locais.ativo,
  criadoEm: locais.criadoEm,
  atualizadoEm: locais.atualizadoEm,
} as const

const COLUNAS_GRUPO = {
  id: grupos.id,
  espacoId: grupos.espacoId,
  localId: grupos.localId,
  nome: grupos.nome,
  diasSemana: grupos.diasSemana,
  horaInicio: grupos.horaInicio,
  duracaoMin: grupos.duracaoMin,
  idadeMin: grupos.idadeMin,
  idadeMax: grupos.idadeMax,
  capacidade: grupos.capacidade,
  inicioEm: grupos.inicioEm,
  fimEm: grupos.fimEm,
  criadoEm: grupos.criadoEm,
  atualizadoEm: grupos.atualizadoEm,
} as const

function formatarErrosZod(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function mensagemErroValidacaoGrupo(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  const erroDias = issues.find((issue) => issue.message === MENSAGEM_ESCOLHA_UM_DIA)
  if (erroDias) return MENSAGEM_ESCOLHA_UM_DIA
  return issues[0]?.message || 'Verifique os dados informados.'
}

function expressaoHojeNoFuso(agoraIso: string) {
  return sql<string>`(${agoraIso}::timestamptz at time zone ${espacos.fuso})::date`
}

async function buscarNomeOrganizacaoNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  organizacaoId: string | null,
): Promise<string | null> {
  if (!organizacaoId) return null
  const linhas = await tx
    .select({ nome: organizacoes.nome })
    .from(organizacoes)
    .where(and(eq(organizacoes.espacoId, espacoId), eq(organizacoes.id, organizacaoId)))
    .limit(1)
  return linhas[0]?.nome ?? null
}

async function contarGruposAtivosDoLocal(
  tx: TransacaoNodePg,
  espacoId: string,
  localId: string,
  agoraIso: string,
): Promise<number> {
  const hoje = expressaoHojeNoFuso(agoraIso)
  const linhas = await tx
    .select({ total: sql<number>`count(${grupos.id})::int` })
    .from(espacos)
    .leftJoin(
      grupos,
      and(
        eq(grupos.espacoId, espacos.id),
        eq(grupos.localId, localId),
        sql`(${grupos.fimEm} is null or ${grupos.fimEm} > ${hoje})`,
      ),
    )
    .where(eq(espacos.id, espacoId))
  return Number(linhas[0]?.total ?? 0)
}

export async function listarLocais(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  opcoes: { incluirInativos?: boolean; organizacaoId?: string; agora?: Date } = {},
): Promise<LocalComOrganizacao[]> {
  const incluirInativos = opcoes.incluirInativos === true
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const condicoes = [eq(locais.espacoId, contexto.espacoId)]
  if (!incluirInativos) condicoes.push(eq(locais.ativo, true))
  if (opcoes.organizacaoId) condicoes.push(eq(locais.organizacaoId, opcoes.organizacaoId))
  const filtro = and(...condicoes)

  const linhas = await executar(contexto, async (tx) =>
    tx
      .select({
        ...COLUNAS_LOCAL,
        organizacaoNome: organizacoes.nome,
        gruposAtivos: sql<number>`(
          select count(*)::int
          from public.grupos g
          where g.espaco_id = ${locais.espacoId}
            and g.local_id = ${locais.id}
            and (g.fim_em is null or g.fim_em > (${agoraIso}::timestamptz at time zone ${espacos.fuso})::date)
        )`,
      })
      .from(locais)
      .innerJoin(espacos, eq(espacos.id, locais.espacoId))
      .leftJoin(
        organizacoes,
        and(eq(organizacoes.id, locais.organizacaoId), eq(organizacoes.espacoId, locais.espacoId)),
      )
      .where(filtro)
      .orderBy(asc(locais.nome), asc(locais.id)),
  )

  return linhas.map((linha) => ({
    ...linha,
    tipo: linha.tipo as TipoLocal,
    organizacaoNome: linha.organizacaoNome ?? null,
    gruposAtivos: Number(linha.gruposAtivos ?? 0),
  }))
}

export async function obterLocalNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  localId: string,
): Promise<{ id: string; nome: string; ativo: boolean } | null> {
  const linhas = await tx
    .select({ id: locais.id, nome: locais.nome, ativo: locais.ativo })
    .from(locais)
    .where(and(eq(locais.espacoId, espacoId), eq(locais.id, localId)))
    .limit(1)
  return linhas[0] ?? null
}

export async function listarNomesLocaisNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  localIds: readonly string[],
): Promise<Map<string, string>> {
  const unicos = [...new Set(localIds)]
  if (unicos.length === 0) return new Map()
  const linhas = await tx
    .select({ id: locais.id, nome: locais.nome })
    .from(locais)
    .where(and(eq(locais.espacoId, espacoId), inArray(locais.id, unicos)))
  return new Map(linhas.map((linha) => [linha.id, linha.nome]))
}

export async function listarOrganizacoesParaLocais(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
): Promise<OrganizacaoOpcaoLocal[]> {
  return executar(contexto, (tx) => listarOrganizacoesNoBanco(tx, contexto.espacoId))
}

export async function criarLocal(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  entrada: EntradaCriarLocal,
): Promise<ResultadoServicoAgenda<LocalComOrganizacao>> {
  const validado = esquemaCriarLocal.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    const criado = await executar(contexto, async (tx) => {
      const inseridos = await tx
        .insert(locais)
        .values({
          espacoId: contexto.espacoId,
          nome: validado.data.nome,
          tipo: validado.data.tipo,
          endereco: validado.data.endereco ?? null,
          organizacaoId: validado.data.organizacaoId ?? null,
          ativo: true,
        })
        .returning(COLUNAS_LOCAL)
      const local = inseridos[0]!
      const organizacaoNome = await buscarNomeOrganizacaoNoEspaco(tx, contexto.espacoId, local.organizacaoId)
      return {
        ...local,
        tipo: local.tipo as TipoLocal,
        organizacaoNome,
        gruposAtivos: 0,
      }
    })

    return { ok: true, dados: criado }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Organização não encontrada neste espaço.',
      }
    }
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

export async function atualizarLocal(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaAtualizarLocal,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<LocalComOrganizacao>> {
  const param = esquemaParametroIdLocal.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de local inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarLocal.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const atualizacoes: Partial<typeof locais.$inferInsert> = {}
  if (validado.data.nome !== undefined) atualizacoes.nome = validado.data.nome
  if (validado.data.tipo !== undefined) atualizacoes.tipo = validado.data.tipo
  if (validado.data.endereco !== undefined) atualizacoes.endereco = validado.data.endereco
  if (validado.data.organizacaoId !== undefined) atualizacoes.organizacaoId = validado.data.organizacaoId
  if (validado.data.ativo !== undefined) atualizacoes.ativo = validado.data.ativo

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  try {
    const atualizado = await executar(contexto, async (tx) => {
      const linhas = await tx
        .update(locais)
        .set(atualizacoes)
        .where(and(eq(locais.espacoId, contexto.espacoId), eq(locais.id, param.data.id)))
        .returning(COLUNAS_LOCAL)
      const local = linhas[0]
      if (!local) return null
      const [organizacaoNome, gruposAtivos] = await Promise.all([
        buscarNomeOrganizacaoNoEspaco(tx, contexto.espacoId, local.organizacaoId),
        contarGruposAtivosDoLocal(tx, contexto.espacoId, local.id, agoraIso),
      ])
      return {
        ...local,
        tipo: local.tipo as TipoLocal,
        organizacaoNome,
        gruposAtivos,
      }
    })

    if (!atualizado) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Local não encontrado neste espaço.',
      }
    }

    return { ok: true, dados: atualizado }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Organização não encontrada neste espaço.',
      }
    }
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

export interface GrupoComOcupacao extends GrupoComLocal {
  // Vínculos ativos hoje no fuso do espaço (AGD.3).
  ativos: number
}

export async function listarGrupos(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  opcoes: { incluirEncerrados?: boolean; agora?: Date } = {},
): Promise<GrupoComOcupacao[]> {
  const incluirEncerrados = opcoes.incluirEncerrados === true
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const hoje = expressaoHojeNoFuso(agoraIso)
  const condicaoAtiva = sql<boolean>`(${grupos.fimEm} is null or ${grupos.fimEm} > ${hoje})`

  const filtro = incluirEncerrados
    ? eq(grupos.espacoId, contexto.espacoId)
    : and(eq(grupos.espacoId, contexto.espacoId), condicaoAtiva)

  const { linhas, ocupacao } = await executar(contexto, async (tx) => {
    const lista = await tx
      .select({
        ...COLUNAS_GRUPO,
        localNome: locais.nome,
        podeGerir: sql<boolean>`privado.pode_acessar_grupo(${grupos.id},true)`,
        ativa: condicaoAtiva,
      })
      .from(grupos)
      .innerJoin(espacos, eq(espacos.id, grupos.espacoId))
      .innerJoin(locais, and(eq(locais.espacoId, grupos.espacoId), eq(locais.id, grupos.localId)))
      .where(and(filtro, sql`privado.pode_acessar_grupo(${grupos.id})`))
      .orderBy(asc(grupos.nome), asc(grupos.id))
    // Uma consulta agregada para todos os grupos, nunca uma por grupo.
    const contagem = await contarVinculosAtivosPorGrupo(tx, contexto.espacoId, agoraIso)
    return { linhas: lista, ocupacao: contagem }
  })

  return linhas.map((linha) => ({
    ...linha,
    horaInicio: formatarHoraCurta(linha.horaInicio),
    ativa: Boolean(linha.ativa),
    ativos: ocupacao.get(linha.id) ?? 0,
  }))
}

export async function criarGrupo(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  entrada: EntradaCriarGrupo,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<GrupoComLocal>> {
  const validado = esquemaCriarGrupo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemErroValidacaoGrupo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraRef = opcoes.agora ?? new Date()
  const agoraIso = agoraRef.toISOString()
  const hoje = expressaoHojeNoFuso(agoraIso)

  try {
    return await executar(contexto, async (tx) => {
      const contextoLocal = await tx
        .select({
          hojeEspaco: sql<string>`to_char(${hoje}, 'YYYY-MM-DD')`,
          localId: locais.id,
          localNome: locais.nome,
          localAtivo: locais.ativo,
        })
        .from(espacos)
        .leftJoin(
          locais,
          and(eq(locais.espacoId, espacos.id), eq(locais.id, validado.data.localId)),
        )
        .where(eq(espacos.id, contexto.espacoId))
        .limit(1)

      const linha = contextoLocal[0]
      if (!linha || !linha.localId || !linha.localNome) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Local não encontrado neste espaço.',
        }
      }

      if (!linha.localAtivo) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'Não é possível vincular a um local inativo.',
        }
      }

      const inicioEm = validado.data.inicioEm ?? linha.hojeEspaco
      const inseridos = await tx
        .insert(grupos)
        .values({
          espacoId: contexto.espacoId,
          localId: validado.data.localId,
          nome: validado.data.nome,
          diasSemana: validado.data.diasSemana,
          horaInicio: validado.data.horaInicio,
          duracaoMin: validado.data.duracaoMin,
          idadeMin: validado.data.idadeMin ?? null,
          idadeMax: validado.data.idadeMax ?? null,
          capacidade: validado.data.capacidade ?? null,
          inicioEm,
          fimEm: null,
        })
        .returning(COLUNAS_GRUPO)

      const criado = inseridos[0]!
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_GRUPO.criado,
        pessoaId: null,
        alvoTipo: 'grupo',
        alvoId: criado.id,
        dados: {
          localId: criado.localId,
          diasSemana: criado.diasSemana,
          duracaoMin: criado.duracaoMin,
        },
      })

      await gerarCompromissosNoBanco(tx, {
        espacoId: contexto.espacoId,
        agora: agoraRef,
        grupoId: criado.id,
        somenteHorarioFuturoHoje: true,
      })

      return {
        ok: true as const,
        dados: {
          ...criado,
          localNome: linha.localNome,
          horaInicio: formatarHoraCurta(criado.horaInicio),
          ativa: true,
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Local não encontrado neste espaço.',
      }
    }
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

export async function atualizarGrupo(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaEditarGrupo,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<GrupoComLocal>> {
  const param = esquemaParametroIdGrupo.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de registro inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaEditarGrupo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemErroValidacaoGrupo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraRef = opcoes.agora ?? new Date()
  const agoraIso = agoraRef.toISOString()
  const hoje = expressaoHojeNoFuso(agoraIso)

  try {
    return await executar(contexto, async (tx) => {
      const encontrados = await tx
        .select({
          ...COLUNAS_GRUPO,
          hojeEspaco: sql<string>`to_char(${hoje}, 'YYYY-MM-DD')`,
          localNome: locais.nome,
        })
        .from(grupos)
        .innerJoin(espacos, eq(espacos.id, grupos.espacoId))
        .innerJoin(locais, and(eq(locais.espacoId, grupos.espacoId), eq(locais.id, grupos.localId)))
        .where(and(eq(grupos.espacoId, contexto.espacoId), eq(grupos.id, param.data.id)))
        .limit(1)

      const atual = encontrados[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Registro não encontrado neste espaço.',
        }
      }

      if (atual.fimEm !== null && atual.fimEm <= atual.hojeEspaco) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível editar um registro já encerrado.',
        }
      }

      const idadeMinFinal =
        validado.data.idadeMin !== undefined ? validado.data.idadeMin : atual.idadeMin
      const idadeMaxFinal =
        validado.data.idadeMax !== undefined ? validado.data.idadeMax : atual.idadeMax
      if (idadeMinFinal !== null && idadeMaxFinal !== null && idadeMinFinal > idadeMaxFinal) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A idade máxima deve ser maior ou igual à idade mínima.',
        }
      }

      const inicioEmFinal = validado.data.inicioEm ?? atual.inicioEm
      if (atual.fimEm !== null && inicioEmFinal > atual.fimEm) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de início não pode ser posterior à data de encerramento.',
        }
      }

      let localNomeFinal = atual.localNome
      const trocouLocal = validado.data.localId !== undefined && validado.data.localId !== atual.localId
      if (trocouLocal) {
        const novosLocais = await tx
          .select({ id: locais.id, nome: locais.nome, ativo: locais.ativo })
          .from(locais)
          .where(and(eq(locais.espacoId, contexto.espacoId), eq(locais.id, validado.data.localId!)))
          .limit(1)
        const novoLocal = novosLocais[0]
        if (!novoLocal) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Local não encontrado neste espaço.',
          }
        }
        if (!novoLocal.ativo) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: 'Não é possível mover para um local inativo.',
          }
        }
        localNomeFinal = novoLocal.nome
      }

      const atualizacoes: Partial<typeof grupos.$inferInsert> = {}
      const camposAlterados: string[] = []
      if (validado.data.localId !== undefined) {
        atualizacoes.localId = validado.data.localId
        camposAlterados.push('localId')
      }
      if (validado.data.nome !== undefined) {
        atualizacoes.nome = validado.data.nome
        camposAlterados.push('nome')
      }
      if (validado.data.diasSemana !== undefined) {
        atualizacoes.diasSemana = validado.data.diasSemana
        camposAlterados.push('diasSemana')
      }
      if (validado.data.horaInicio !== undefined) {
        atualizacoes.horaInicio = validado.data.horaInicio
        camposAlterados.push('horaInicio')
      }
      if (validado.data.duracaoMin !== undefined) {
        atualizacoes.duracaoMin = validado.data.duracaoMin
        camposAlterados.push('duracaoMin')
      }
      if (validado.data.idadeMin !== undefined) {
        atualizacoes.idadeMin = validado.data.idadeMin
        camposAlterados.push('idadeMin')
      }
      if (validado.data.idadeMax !== undefined) {
        atualizacoes.idadeMax = validado.data.idadeMax
        camposAlterados.push('idadeMax')
      }
      if (validado.data.capacidade !== undefined) {
        atualizacoes.capacidade = validado.data.capacidade
        camposAlterados.push('capacidade')
      }
      if (validado.data.inicioEm !== undefined) {
        atualizacoes.inicioEm = validado.data.inicioEm
        camposAlterados.push('inicioEm')
      }

      const [atualizado] = await tx
        .update(grupos)
        .set(atualizacoes)
        .where(and(eq(grupos.espacoId, contexto.espacoId), eq(grupos.id, atual.id)))
        .returning(COLUNAS_GRUPO)

      const alterouGrade =
        trocouLocal ||
        atualizado!.duracaoMin !== atual.duracaoMin ||
        atualizado!.inicioEm !== atual.inicioEm ||
        formatarHoraCurta(atualizado!.horaInicio) !== formatarHoraCurta(atual.horaInicio) ||
        [...atualizado!.diasSemana].sort((a, b) => a - b).join(',') !==
          [...atual.diasSemana].sort((a, b) => a - b).join(',')

      if (alterouGrade) {
        await apagarCompromissosPrevistosFuturosNoBanco(tx, {
          espacoId: contexto.espacoId,
          grupoId: atualizado!.id,
          agora: agoraRef,
        })
        await gerarCompromissosNoBanco(tx, {
          espacoId: contexto.espacoId,
          agora: agoraRef,
          grupoId: atualizado!.id,
          somenteHorarioFuturoHoje: true,
        })
      }

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_GRUPO.alterado,
        pessoaId: null,
        alvoTipo: 'grupo',
        alvoId: atualizado!.id,
        dados: {
          camposAlterados,
          ...(trocouLocal
            ? { localIdAnterior: atual.localId, localIdNovo: atualizado!.localId }
            : {}),
        },
      })

      return {
        ok: true as const,
        dados: {
          ...atualizado!,
          localNome: localNomeFinal,
          horaInicio: formatarHoraCurta(atualizado!.horaInicio),
          ativa: atualizado!.fimEm === null || atualizado!.fimEm > atual.hojeEspaco,
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Local não encontrado neste espaço.',
      }
    }
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

export async function encerrarGrupo(
  executar: ExecutorTransacaoAgenda,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: { fimEm?: string } = {},
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAgenda<GrupoComLocal>> {
  const param = esquemaParametroIdGrupo.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de registro inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaEncerrarGrupo.safeParse({ encerrar: true, ...entrada })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagemErroValidacaoGrupo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraRef = opcoes.agora ?? new Date()
  const agoraIso = agoraRef.toISOString()
  const hoje = expressaoHojeNoFuso(agoraIso)

  try {
    return await executar(contexto, async (tx) => {
      // Antes de travar o grupo: a geração pega a trava da agenda e depois a do grupo (chave estrangeira).
      await travarAgendaNoBanco(tx, contexto.espacoId)
      const encontrados = await tx
        .select({
          ...COLUNAS_GRUPO,
          hojeEspaco: sql<string>`to_char(${hoje}, 'YYYY-MM-DD')`,
          localNome: locais.nome,
          espacoPacoteId: espacos.pacoteId,
          espacoDicionario: espacos.dicionario,
        })
        .from(grupos)
        .innerJoin(espacos, eq(espacos.id, grupos.espacoId))
        .innerJoin(locais, and(eq(locais.espacoId, grupos.espacoId), eq(locais.id, grupos.localId)))
        .where(and(eq(grupos.espacoId, contexto.espacoId), eq(grupos.id, param.data.id)))
        .limit(1)
        .for('update', { of: grupos })

      const atual = encontrados[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Registro não encontrado neste espaço.',
        }
      }

      if (atual.fimEm !== null && atual.fimEm <= atual.hojeEspaco) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Este registro já está encerrado.',
        }
      }

      const fimEmFinal = validado.data.fimEm ?? atual.hojeEspaco
      if (fimEmFinal < atual.hojeEspaco) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de encerramento não pode ser anterior a hoje.',
        }
      }

      if (fimEmFinal < atual.inicioEm) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de encerramento não pode ser anterior à data de início.',
        }
      }

      const contagemVinculos = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(vinculos)
        .where(
          and(
            eq(vinculos.espacoId, contexto.espacoId),
            eq(vinculos.grupoId, atual.id),
            isNull(vinculos.fimEm),
          ),
        )
      const vinculosAbertos = Number(contagemVinculos[0]?.total ?? 0)
      if (vinculosAbertos > 0) {
        const dic = resolverDicionario(atual.espacoPacoteId, atual.espacoDicionario)
        const t = criarTradutor(dic)
        const demonstrativo = dic.grupo.genero === 'f' ? 'Esta' : 'Este'
        const adjetivo =
          vinculosAbertos === 1
            ? dic.cliente.genero === 'f'
              ? 'ativa'
              : 'ativo'
            : dic.cliente.genero === 'f'
              ? 'ativas'
              : 'ativos'
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: `${demonstrativo} ${t('grupo')} tem ${vinculosAbertos} ${t('cliente', { plural: vinculosAbertos !== 1 })} ${adjetivo}`,
        }
      }

      const [atualizado] = await tx
        .update(grupos)
        .set({ fimEm: fimEmFinal })
        .where(and(eq(grupos.espacoId, contexto.espacoId), eq(grupos.id, atual.id)))
        .returning(COLUNAS_GRUPO)

      await apagarCompromissosPrevistosFuturosNoBanco(tx, {
        espacoId: contexto.espacoId,
        grupoId: atualizado!.id,
        agora: agoraRef,
        aPartirDe: fimEmFinal,
      })

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_GRUPO.encerrado,
        pessoaId: null,
        alvoTipo: 'grupo',
        alvoId: atualizado!.id,
        dados: { fimEm: fimEmFinal },
      })

      return {
        ok: true as const,
        dados: {
          ...atualizado!,
          localNome: atual.localNome,
          horaInicio: formatarHoraCurta(atualizado!.horaInicio),
          ativa: fimEmFinal > atual.hojeEspaco,
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}
