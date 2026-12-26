import { and, eq, inArray, sql } from 'drizzle-orm'
import type {
  AvisoCapacidadeVinculo,
  OndeComecouDto,
  PessoaAtivaDto,
  VinculoComContextoDto,
} from '../../lib/vinculos.ts'
import { obterMotivosSaidaPacote, obterPacote } from '../../pacotes/index.ts'
import type { MotivoSaidaVinculo } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { linhaDoTempo, registrarEvento, type Evento } from '../nucleo/index.ts'
import { pessoas, vinculos } from './esquema.ts'
import { TIPOS_EVENTO_VINCULO } from './eventos.ts'
import type {
  ExecutorTransacaoPessoas,
  OpcoesServicoPessoas,
  ResultadoServicoPessoas,
} from './servico.ts'
import {
  esquemaAbrirVinculo,
  esquemaEncerrarVinculo,
  esquemaListarAtivos,
  esquemaParametroIdPessoa,
  esquemaParametroVinculo,
  esquemaTrocarGrupo,
  MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO,
  type DadosAbrirVinculo,
  type EntradaAbrirVinculo,
  type EntradaEncerrarVinculo,
  type EntradaTrocarGrupo,
} from './validacao.ts'

export interface ResultadoAberturaVinculo {
  vinculo: VinculoComContextoDto
  avisoCapacidade: AvisoCapacidadeVinculo
}

export interface ResultadoTrocaGrupo {
  vinculoAnterior: VinculoComContextoDto
  vinculoNovo: VinculoComContextoDto
  avisoCapacidade: AvisoCapacidadeVinculo
}

export interface ResultadoDemoLinhaDoTempoVinculos {
  pessoaId: string
  vinculos: VinculoComContextoDto[]
  ondeComecou: OndeComecouDto | null
  linhaDoTempo: Evento[]
}

const COLUNAS_VINCULO = {
  id: vinculos.id,
  espacoId: vinculos.espacoId,
  pessoaId: vinculos.pessoaId,
  grupoId: vinculos.grupoId,
  localId: vinculos.localId,
  inicioEm: vinculos.inicioEm,
  fimEm: vinculos.fimEm,
  motivoSaida: vinculos.motivoSaida,
  observacaoSaida: vinculos.observacaoSaida,
  criadoEm: vinculos.criadoEm,
  atualizadoEm: vinculos.atualizadoEm,
} as const

interface GrupoParaVinculo {
  id: string
  nome: string
  localId: string
  localNome: string
  capacidade: number | null
  inicioEm: string
  fimEm: string | null
}

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function extrairMensagemValidacaoVinculo(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  const erroMotivo = issues.find((issue) => issue.message === MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO)
  if (erroMotivo) return MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO
  return issues[0]?.message || 'Verifique os dados informados.'
}

function estaAtivoNoDia(inicioEm: string, fimEm: string | null, hojeEspaco: string): boolean {
  return inicioEm <= hojeEspaco && (fimEm === null || fimEm > hojeEspaco)
}

function montarVinculoComContexto(
  registro: {
    id: string
    espacoId: string
    pessoaId: string
    grupoId: string
    localId: string
    inicioEm: string
    fimEm: string | null
    motivoSaida: MotivoSaidaVinculo | null
    observacaoSaida: string | null
    criadoEm: Date
    atualizadoEm: Date
  },
  grupoNome: string,
  localNome: string,
  hojeEspaco: string,
): VinculoComContextoDto {
  return {
    ...registro,
    grupoNome,
    localNome,
    ativo: estaAtivoNoDia(registro.inicioEm, registro.fimEm, hojeEspaco),
  }
}

async function obterHojeNoFuso(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<string | null> {
  const res = await tx.execute<{ hoje_local: string }>(sql`
    select to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local
    from public.espacos e
    where e.id = ${espacoId}::uuid
    limit 1
  `)
  return res.rows[0]?.hoje_local ?? null
}

async function travarPessoaNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    select p.id::text as id
    from public.pessoas p
    where p.espaco_id = ${espacoId}::uuid
      and p.id = ${pessoaId}::uuid
    for update
  `)
  return res.rows.length > 0
}

// Sem trava explícita no grupo: a chave estrangeira composta de vinculos já trava a chave do grupo
// (FOR KEY SHARE implícito) ao inserir. Uma trava aqui aplicaria a política de UPDATE de grupos,
// que só aceita dono e rahz, e o grupo sumiria para a equipe, que abre matrícula desde o PES.4.
async function buscarGrupoNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  grupoId: string,
): Promise<GrupoParaVinculo | null> {
  const res = await tx.execute<{
    id: string
    nome: string
    local_id: string
    local_nome: string
    capacidade: number | null
    inicio_em: string
    fim_em: string | null
  }>(sql`
    select
      g.id::text as id,
      g.nome,
      g.local_id::text as local_id,
      l.nome as local_nome,
      g.capacidade,
      to_char(g.inicio_em, 'YYYY-MM-DD') as inicio_em,
      to_char(g.fim_em, 'YYYY-MM-DD') as fim_em
    from public.grupos g
    inner join public.locais l
      on l.espaco_id = g.espaco_id
     and l.id = g.local_id
    where g.espaco_id = ${espacoId}::uuid
      and g.id = ${grupoId}::uuid
    limit 1
  `)
  const linha = res.rows[0]
  if (!linha) return null
  return {
    id: linha.id,
    nome: linha.nome,
    localId: linha.local_id,
    localNome: linha.local_nome,
    capacidade: linha.capacidade === null ? null : Number(linha.capacidade),
    inicioEm: linha.inicio_em,
    fimEm: linha.fim_em,
  }
}

async function calcularAvisoCapacidade(
  tx: TransacaoNodePg,
  espacoId: string,
  grupoId: string,
  capacidade: number | null,
  hojeEspaco: string,
): Promise<AvisoCapacidadeVinculo> {
  const res = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total
    from public.vinculos v
    where v.espaco_id = ${espacoId}::uuid
      and v.grupo_id = ${grupoId}::uuid
      and v.inicio_em <= ${hojeEspaco}::date
      and (v.fim_em is null or v.fim_em > ${hojeEspaco}::date)
  `)
  const ativos = Number(res.rows[0]?.total ?? 0)
  return {
    atingida: capacidade !== null && ativos >= capacidade,
    ativos,
    capacidade,
  }
}

// Ocupação de todos os grupos do espaço numa única consulta agregada (vínculos ativos no dia local do espaço).
// Para a tela de grupos (AGD.3): a agenda chama esta função em vez de ler public.vinculos.
export async function contarVinculosAtivosPorGrupo(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<Map<string, number>> {
  const res = await tx.execute<{ grupo_id: string; total: number }>(sql`
    select v.grupo_id::text as grupo_id, count(*)::int as total
    from public.espacos e
    inner join public.vinculos v
      on v.espaco_id = e.id
     and v.inicio_em <= (${agoraIso}::timestamptz at time zone e.fuso)::date
     and (v.fim_em is null or v.fim_em > (${agoraIso}::timestamptz at time zone e.fuso)::date)
    where e.id = ${espacoId}::uuid
    group by v.grupo_id
  `)
  return new Map(res.rows.map((linha) => [linha.grupo_id, Number(linha.total)]))
}

function validarGrupoParaAbertura(
  grupo: GrupoParaVinculo,
  inicioEm: string,
  hojeEspaco: string,
): ResultadoServicoPessoas<never> | null {
  if (grupo.fimEm !== null && (grupo.fimEm <= hojeEspaco || grupo.fimEm <= inicioEm)) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível abrir vínculo em um grupo encerrado.',
    }
  }
  if (inicioEm < grupo.inicioEm) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A data de início do vínculo não pode ser anterior ao início do grupo.',
    }
  }
  return null
}

async function verificarConflitoPeriodoNoGrupo(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  grupoId: string,
  inicioEm: string,
): Promise<ResultadoServicoPessoas<never> | null> {
  const conflitos = await tx.execute<{ id: string; fim_em: string | null }>(sql`
    select v.id::text as id, to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
    from public.vinculos v
    where v.espaco_id = ${espacoId}::uuid
      and v.pessoa_id = ${pessoaId}::uuid
      and v.grupo_id = ${grupoId}::uuid
      and (v.fim_em is null or v.fim_em > ${inicioEm}::date)
    order by v.fim_em is null desc, v.fim_em desc
    limit 1
  `)
  const conflito = conflitos.rows[0]
  if (!conflito) return null
  if (conflito.fim_em === null) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta pessoa já possui vínculo aberto neste grupo.',
    }
  }
  return {
    ok: false,
    status: 409,
    code: 'CONFLICT',
    message: 'Já existe vínculo em vigor neste grupo para a data informada.',
  }
}

function extrairRestricaoErroBanco(erro: unknown, profundidade = 0): string | undefined {
  if (profundidade > 3 || typeof erro !== 'object' || erro === null) return undefined
  if ('constraint' in erro) {
    const restricao = (erro as { constraint?: unknown }).constraint
    if (typeof restricao === 'string' && restricao) return restricao
  }
  if ('cause' in erro) {
    return extrairRestricaoErroBanco((erro as { cause?: unknown }).cause, profundidade + 1)
  }
  return undefined
}

export function mapearErroVinculoBanco(erro: unknown): ResultadoServicoPessoas<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  const restricao = extrairRestricaoErroBanco(erro)

  if (codigo === '23505' && restricao === 'vinculos_espaco_pessoa_grupo_aberto_uidx') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta pessoa já possui vínculo aberto neste grupo.',
    }
  }
  if (codigo === '23503' && restricao?.startsWith('vinculos_')) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa ou grupo não encontrado neste espaço.',
    }
  }
  if (codigo === '23514' && restricao?.startsWith('vinculos_')) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
    }
  }
  return null
}

// Abre um vínculo dentro de uma transação já aberta (PES.3), para o cadastro rápido (PES.4) reaproveitar as mesmas regras.
// Devolve ok: false sem lançar; quem chama decide se desfaz a transação. Erros de banco sobem para mapearErroVinculoBanco.
export async function abrirVinculoNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
  dados: DadosAbrirVinculo,
  agoraIso: string,
  verificarReabertura = false,
): Promise<ResultadoServicoPessoas<ResultadoAberturaVinculo>> {
  const hojeEspaco = await obterHojeNoFuso(tx, contexto.espacoId, agoraIso)
  if (!hojeEspaco) {
    return {
      ok: false as const,
      status: 404 as const,
      code: 'NOT_FOUND' as const,
      message: 'Espaço não encontrado.',
    }
  }

  const pessoaExiste = await travarPessoaNoEspaco(tx, contexto.espacoId, pessoaId)
  if (!pessoaExiste) {
    return {
      ok: false as const,
      status: 404 as const,
      code: 'NOT_FOUND' as const,
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  const grupo = await buscarGrupoNoEspaco(tx, contexto.espacoId, dados.grupoId)
  if (!grupo) {
    return {
      ok: false as const,
      status: 404 as const,
      code: 'NOT_FOUND' as const,
      message: 'Grupo não encontrado neste espaço.',
    }
  }

  const inicioEm = dados.inicioEm ?? hojeEspaco
  const erroGrupo = validarGrupoParaAbertura(grupo, inicioEm, hojeEspaco)
  if (erroGrupo) return erroGrupo

  const conflito = await verificarConflitoPeriodoNoGrupo(
    tx,
    contexto.espacoId,
    pessoaId,
    grupo.id,
    inicioEm,
  )
  if (conflito) return conflito

  let ehReabertura = false
  if (verificarReabertura) {
    const anteriores = await tx.execute<{ id: string }>(sql`
      select v.id::text as id
      from public.vinculos v
      where v.espaco_id = ${contexto.espacoId}::uuid
        and v.pessoa_id = ${pessoaId}::uuid
        and v.grupo_id = ${grupo.id}::uuid
        and v.fim_em is not null
      limit 1
    `)
    ehReabertura = anteriores.rows.length > 0
  }

  const inseridos = await tx
    .insert(vinculos)
    .values({
      espacoId: contexto.espacoId,
      pessoaId: pessoaId,
      grupoId: grupo.id,
      localId: grupo.localId,
      inicioEm,
      fimEm: null,
      motivoSaida: null,
      observacaoSaida: null,
    })
    .returning(COLUNAS_VINCULO)

  const criado = inseridos[0]!
  const avisoCapacidade = await calcularAvisoCapacidade(
    tx,
    contexto.espacoId,
    grupo.id,
    grupo.capacidade,
    hojeEspaco,
  )

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_VINCULO.aberto,
    pessoaId: pessoaId,
    alvoTipo: 'vinculo',
    alvoId: criado.id,
    dados: {
      grupoId: criado.grupoId,
      localId: criado.localId,
      inicioEm: criado.inicioEm,
      ...(ehReabertura ? { reabertura: true } : {}),
    },
  })

  return {
    ok: true as const,
    dados: {
      vinculo: montarVinculoComContexto(criado, grupo.nome, grupo.localNome, hojeEspaco),
      avisoCapacidade,
    },
  }
}

async function abrirVinculoInterno(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  entrada: EntradaAbrirVinculo,
  opcoes: OpcoesServicoPessoas & { verificarReabertura?: boolean } = {},
): Promise<ResultadoServicoPessoas<ResultadoAberturaVinculo>> {
  const param = esquemaParametroIdPessoa.safeParse({ id: pessoaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAbrirVinculo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: extrairMensagemValidacaoVinculo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()

  try {
    return await executar(contexto, (tx) =>
      abrirVinculoNaTransacao(tx, contexto, param.data.id, validado.data, agoraIso, opcoes.verificarReabertura === true),
    )
  } catch (erro) {
    const mapeado = mapearErroVinculoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function abrirVinculo(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaId: string,
  entrada: EntradaAbrirVinculo,
  opcoes: OpcoesServicoPessoas = {},
): Promise<ResultadoServicoPessoas<ResultadoAberturaVinculo>> {
  return abrirVinculoInterno(executar, contexto, pessoaId, entrada, opcoes)
}

export async function reabrirVinculo(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaId: string,
  entrada: EntradaAbrirVinculo,
  opcoes: OpcoesServicoPessoas = {},
): Promise<ResultadoServicoPessoas<ResultadoAberturaVinculo>> {
  return abrirVinculoInterno(executar, contexto, pessoaId, entrada, {
    ...opcoes,
    verificarReabertura: true,
  })
}

export async function encerrarVinculo(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  vinculoIdBruto: string,
  entrada: EntradaEncerrarVinculo,
  opcoes: OpcoesServicoPessoas = {},
): Promise<ResultadoServicoPessoas<VinculoComContextoDto>> {
  const param = esquemaParametroVinculo.safeParse({
    id: pessoaIdBruto,
    vinculoId: vinculoIdBruto,
  })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaEncerrarVinculo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: extrairMensagemValidacaoVinculo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const motivosPermitidos = obterMotivosSaidaPacote(obterPacote(opcoes.pacoteId))
  if (!motivosPermitidos.includes(validado.data.motivoSaida)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Selecione um motivo de saída válido.',
      details: { motivoSaida: ['Selecione um motivo de saída válido.'] },
    }
  }

  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const hojeEspaco = await obterHojeNoFuso(tx, contexto.espacoId, agoraIso)
      if (!hojeEspaco) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Espaço não encontrado.',
        }
      }

      const pessoaExiste = await travarPessoaNoEspaco(tx, contexto.espacoId, param.data.id)
      if (!pessoaExiste) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Pessoa não encontrada neste espaço.',
        }
      }

      const encontrados = await tx.execute<{
        id: string
        grupo_id: string
        grupo_nome: string
        local_id: string
        local_nome: string
        inicio_em: string
        fim_em: string | null
      }>(sql`
        select
          v.id::text as id,
          v.grupo_id::text as grupo_id,
          g.nome as grupo_nome,
          v.local_id::text as local_id,
          l.nome as local_nome,
          to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
          to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
        from public.vinculos v
        inner join public.grupos g
          on g.espaco_id = v.espaco_id
         and g.id = v.grupo_id
        inner join public.locais l
          on l.espaco_id = v.espaco_id
         and l.id = v.local_id
        where v.espaco_id = ${contexto.espacoId}::uuid
          and v.pessoa_id = ${param.data.id}::uuid
          and v.id = ${param.data.vinculoId}::uuid
        limit 1
      `)

      const atual = encontrados.rows[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Vínculo não encontrado neste espaço.',
        }
      }

      if (atual.fim_em !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Este vínculo já está encerrado.',
        }
      }

      const fimEmFinal = validado.data.fimEm ?? hojeEspaco
      if (fimEmFinal < hojeEspaco) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de encerramento não pode ser anterior a hoje.',
        }
      }
      if (fimEmFinal < atual.inicio_em) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de encerramento não pode ser anterior à data de início.',
        }
      }

      const [atualizado] = await tx
        .update(vinculos)
        .set({
          fimEm: fimEmFinal,
          motivoSaida: validado.data.motivoSaida,
          observacaoSaida: validado.data.observacaoSaida ?? null,
        })
        .where(
          and(
            eq(vinculos.espacoId, contexto.espacoId),
            eq(vinculos.pessoaId, param.data.id),
            eq(vinculos.id, param.data.vinculoId),
          ),
        )
        .returning(COLUNAS_VINCULO)

      // Nunca grava observacaoSaida (texto livre) em eventos.
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_VINCULO.encerrado,
        pessoaId: param.data.id,
        alvoTipo: 'vinculo',
        alvoId: atualizado!.id,
        dados: {
          grupoId: atualizado!.grupoId,
          localId: atualizado!.localId,
          inicioEm: atualizado!.inicioEm,
          fimEm: fimEmFinal,
          motivoSaida: validado.data.motivoSaida,
        },
      })

      return {
        ok: true as const,
        dados: montarVinculoComContexto(atualizado!, atual.grupo_nome, atual.local_nome, hojeEspaco),
      }
    })
  } catch (erro) {
    const mapeado = mapearErroVinculoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function trocarGrupo(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  vinculoIdBruto: string,
  entrada: EntradaTrocarGrupo,
  opcoes: OpcoesServicoPessoas = {},
): Promise<ResultadoServicoPessoas<ResultadoTrocaGrupo>> {
  const param = esquemaParametroVinculo.safeParse({
    id: pessoaIdBruto,
    vinculoId: vinculoIdBruto,
  })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaTrocarGrupo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: extrairMensagemValidacaoVinculo(validado.error.issues),
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const motivosPermitidos = obterMotivosSaidaPacote(obterPacote(opcoes.pacoteId))
  if (!motivosPermitidos.includes('troca_de_grupo')) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A troca de grupo não está disponível neste pacote.',
    }
  }

  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const hojeEspaco = await obterHojeNoFuso(tx, contexto.espacoId, agoraIso)
      if (!hojeEspaco) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Espaço não encontrado.',
        }
      }

      const pessoaExiste = await travarPessoaNoEspaco(tx, contexto.espacoId, param.data.id)
      if (!pessoaExiste) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Pessoa não encontrada neste espaço.',
        }
      }

      const encontrados = await tx.execute<{
        id: string
        grupo_id: string
        grupo_nome: string
        local_id: string
        local_nome: string
        inicio_em: string
        fim_em: string | null
      }>(sql`
        select
          v.id::text as id,
          v.grupo_id::text as grupo_id,
          g.nome as grupo_nome,
          v.local_id::text as local_id,
          l.nome as local_nome,
          to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
          to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
        from public.vinculos v
        inner join public.grupos g
          on g.espaco_id = v.espaco_id
         and g.id = v.grupo_id
        inner join public.locais l
          on l.espaco_id = v.espaco_id
         and l.id = v.local_id
        where v.espaco_id = ${contexto.espacoId}::uuid
          and v.pessoa_id = ${param.data.id}::uuid
          and v.id = ${param.data.vinculoId}::uuid
        limit 1
      `)

      const atual = encontrados.rows[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Vínculo não encontrado neste espaço.',
        }
      }

      if (atual.fim_em !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Este vínculo já está encerrado.',
        }
      }

      if (validado.data.novoGrupoId === atual.grupo_id) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'Escolha um grupo diferente do atual.',
        }
      }

      const dataTroca = validado.data.data ?? hojeEspaco
      if (dataTroca < hojeEspaco) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data da troca não pode ser anterior a hoje.',
        }
      }
      if (dataTroca < atual.inicio_em) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data da troca não pode ser anterior ao início do vínculo atual.',
        }
      }

      const novoGrupo = await buscarGrupoNoEspaco(tx, contexto.espacoId, validado.data.novoGrupoId)
      if (!novoGrupo) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Grupo não encontrado neste espaço.',
        }
      }

      const erroGrupo = validarGrupoParaAbertura(novoGrupo, dataTroca, hojeEspaco)
      if (erroGrupo) return erroGrupo

      const conflito = await verificarConflitoPeriodoNoGrupo(
        tx,
        contexto.espacoId,
        param.data.id,
        novoGrupo.id,
        dataTroca,
      )
      if (conflito) return conflito

      const [encerrado] = await tx
        .update(vinculos)
        .set({
          fimEm: dataTroca,
          motivoSaida: 'troca_de_grupo',
          observacaoSaida: validado.data.observacaoSaida ?? null,
        })
        .where(
          and(
            eq(vinculos.espacoId, contexto.espacoId),
            eq(vinculos.pessoaId, param.data.id),
            eq(vinculos.id, param.data.vinculoId),
          ),
        )
        .returning(COLUNAS_VINCULO)

      const [criado] = await tx
        .insert(vinculos)
        .values({
          espacoId: contexto.espacoId,
          pessoaId: param.data.id,
          grupoId: novoGrupo.id,
          localId: novoGrupo.localId,
          inicioEm: dataTroca,
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        })
        .returning(COLUNAS_VINCULO)

      const avisoCapacidade = await calcularAvisoCapacidade(
        tx,
        contexto.espacoId,
        novoGrupo.id,
        novoGrupo.capacidade,
        hojeEspaco,
      )

      // Grava dois eventos: pessoas.grupo_trocado no vínculo antigo e pessoas.vinculo_aberto no novo (sem observação).
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_VINCULO.grupoTrocado,
        pessoaId: param.data.id,
        alvoTipo: 'vinculo',
        alvoId: encerrado!.id,
        dados: {
          vinculoNovoId: criado!.id,
          grupoAnteriorId: encerrado!.grupoId,
          grupoNovoId: criado!.grupoId,
          localAnteriorId: encerrado!.localId,
          localNovoId: criado!.localId,
          data: dataTroca,
          motivoSaida: 'troca_de_grupo',
        },
      })

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_VINCULO.aberto,
        pessoaId: param.data.id,
        alvoTipo: 'vinculo',
        alvoId: criado!.id,
        dados: {
          grupoId: criado!.grupoId,
          localId: criado!.localId,
          inicioEm: criado!.inicioEm,
          trocaDeVinculoId: encerrado!.id,
        },
      })

      return {
        ok: true as const,
        dados: {
          vinculoAnterior: montarVinculoComContexto(
            encerrado!,
            atual.grupo_nome,
            atual.local_nome,
            hojeEspaco,
          ),
          vinculoNovo: montarVinculoComContexto(
            criado!,
            novoGrupo.nome,
            novoGrupo.localNome,
            hojeEspaco,
          ),
          avisoCapacidade,
        },
      }
    })
  } catch (erro) {
    const mapeado = mapearErroVinculoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

// 1 única consulta SQL: devolve o local do primeiro vínculo da pessoa (copiado na abertura).
export async function ondeComecou(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
): Promise<ResultadoServicoPessoas<OndeComecouDto | null>> {
  const param = esquemaParametroIdPessoa.safeParse({ id: pessoaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const res = await executar(contexto, (tx) =>
    tx.execute<{
      pessoa_existe: boolean
      vinculo_id: string | null
      local_id: string | null
      local_nome: string | null
      inicio_em: string | null
    }>(sql`
      with alvo as (
        select p.id
        from public.pessoas p
        where p.espaco_id = ${contexto.espacoId}::uuid
          and p.id = ${param.data.id}::uuid
      ),
      primeiro as (
        select
          v.id::text as vinculo_id,
          v.local_id::text as local_id,
          l.nome as local_nome,
          to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em
        from public.vinculos v
        inner join public.locais l
          on l.espaco_id = v.espaco_id
         and l.id = v.local_id
        where v.espaco_id = ${contexto.espacoId}::uuid
          and v.pessoa_id = ${param.data.id}::uuid
        order by v.inicio_em asc, v.criado_em asc, v.id asc
        limit 1
      )
      select
        true as pessoa_existe,
        pr.vinculo_id,
        pr.local_id,
        pr.local_nome,
        pr.inicio_em
      from alvo a
      left join primeiro pr on true
    `),
  )

  const linha = res.rows[0]
  if (!linha) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  if (!linha.vinculo_id || !linha.local_id || !linha.local_nome || !linha.inicio_em) {
    return { ok: true, dados: null }
  }

  return {
    ok: true,
    dados: {
      vinculoId: linha.vinculo_id,
      localId: linha.local_id,
      localNome: linha.local_nome,
      inicioEm: linha.inicio_em,
    },
  }
}

// 1 única consulta SQL: devolve pessoas com ao menos um vínculo ativo no fuso do espaço, sem duplicar quem tem vários grupos.
export async function listarAtivos(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  opcoes: { grupoId?: string; agora?: () => Date } = {},
): Promise<ResultadoServicoPessoas<PessoaAtivaDto[]>> {
  const filtroValidado = esquemaListarAtivos.safeParse({ grupoId: opcoes.grupoId })
  if (!filtroValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os filtros informados.',
      details: formatarErrosZod(filtroValidado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()
  const filtroGrupo = filtroValidado.data.grupoId
    ? sql`and v.grupo_id = ${filtroValidado.data.grupoId}::uuid`
    : sql``

  const res = await executar(contexto, (tx) =>
    tx.execute<{
      pessoa_id: string
      pessoa_nome: string
      data_nascimento: string | null
      telefone: string | null
      email: string | null
      vinculo_id: string
      grupo_id: string
      grupo_nome: string
      local_id: string
      local_nome: string
      inicio_em: string
      fim_em: string | null
    }>(sql`
      with base as (
        select
          e.id as espaco_id,
          (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
      )
      select
        p.id::text as pessoa_id,
        p.nome as pessoa_nome,
        to_char(p.data_nascimento, 'YYYY-MM-DD') as data_nascimento,
        p.telefone,
        p.email,
        v.id::text as vinculo_id,
        v.grupo_id::text as grupo_id,
        g.nome as grupo_nome,
        v.local_id::text as local_id,
        l.nome as local_nome,
        to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
        to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
      from base b
      inner join public.vinculos v
        on v.espaco_id = b.espaco_id
       and v.inicio_em <= b.hoje_local
       and (v.fim_em is null or v.fim_em > b.hoje_local)
       ${filtroGrupo}
      inner join public.pessoas p
        on p.espaco_id = v.espaco_id
       and p.id = v.pessoa_id
      inner join public.grupos g
        on g.espaco_id = v.espaco_id
       and g.id = v.grupo_id
      inner join public.locais l
        on l.espaco_id = v.espaco_id
       and l.id = v.local_id
      order by p.nome asc, p.id asc, v.inicio_em asc, v.id asc
    `),
  )

  const porPessoa = new Map<string, PessoaAtivaDto>()
  for (const linha of res.rows) {
    let item = porPessoa.get(linha.pessoa_id)
    if (!item) {
      item = {
        pessoaId: linha.pessoa_id,
        nome: linha.pessoa_nome,
        dataNascimento: linha.data_nascimento,
        telefone: linha.telefone,
        email: linha.email,
        vinculos: [],
      }
      porPessoa.set(linha.pessoa_id, item)
    }
    item.vinculos.push({
      vinculoId: linha.vinculo_id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome,
      localId: linha.local_id,
      localNome: linha.local_nome,
      inicioEm: linha.inicio_em,
      fimEm: linha.fim_em,
    })
  }

  return { ok: true, dados: [...porPessoa.values()] }
}

// 1 única consulta SQL: devolve todos os vínculos da pessoa (abertos e encerrados) no espaço ativo.
export async function listarVinculosPessoa(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoServicoPessoas<VinculoComContextoDto[]>> {
  const param = esquemaParametroIdPessoa.safeParse({ id: pessoaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()
  const res = await executar(contexto, (tx) =>
    tx.execute<{
      hoje_local: string
      vinculo_id: string | null
      espaco_id: string | null
      pessoa_id: string | null
      grupo_id: string | null
      grupo_nome: string | null
      local_id: string | null
      local_nome: string | null
      inicio_em: string | null
      fim_em: string | null
      motivo_saida: MotivoSaidaVinculo | null
      observacao_saida: string | null
      criado_em: Date | string | null
      atualizado_em: Date | string | null
    }>(sql`
      with alvo as (
        select
          p.id,
          p.espaco_id,
          to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local
        from public.pessoas p
        inner join public.espacos e on e.id = p.espaco_id
        where p.espaco_id = ${contexto.espacoId}::uuid
          and p.id = ${param.data.id}::uuid
      )
      select
        a.hoje_local,
        v.id::text as vinculo_id,
        v.espaco_id::text as espaco_id,
        v.pessoa_id::text as pessoa_id,
        v.grupo_id::text as grupo_id,
        g.nome as grupo_nome,
        v.local_id::text as local_id,
        l.nome as local_nome,
        to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
        to_char(v.fim_em, 'YYYY-MM-DD') as fim_em,
        v.motivo_saida,
        v.observacao_saida,
        v.criado_em,
        v.atualizado_em
      from alvo a
      left join public.vinculos v
        on v.espaco_id = a.espaco_id
       and v.pessoa_id = a.id
      left join public.grupos g
        on g.espaco_id = v.espaco_id
       and g.id = v.grupo_id
      left join public.locais l
        on l.espaco_id = v.espaco_id
       and l.id = v.local_id
      order by (v.fim_em is null) desc, v.inicio_em desc, v.criado_em desc, v.id desc
    `),
  )

  if (res.rows.length === 0) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  const lista: VinculoComContextoDto[] = []
  for (const linha of res.rows) {
    if (!linha.vinculo_id || !linha.espaco_id || !linha.pessoa_id || !linha.grupo_id || !linha.local_id || !linha.inicio_em) {
      continue
    }
    lista.push({
      id: linha.vinculo_id,
      espacoId: linha.espaco_id,
      pessoaId: linha.pessoa_id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome ?? '',
      localId: linha.local_id,
      localNome: linha.local_nome ?? '',
      inicioEm: linha.inicio_em,
      fimEm: linha.fim_em,
      motivoSaida: linha.motivo_saida,
      observacaoSaida: linha.observacao_saida,
      ativo: estaAtivoNoDia(linha.inicio_em, linha.fim_em, linha.hoje_local),
      criadoEm: linha.criado_em ?? '',
      atualizadoEm: linha.atualizado_em ?? '',
    })
  }

  return { ok: true, dados: lista }
}

export async function consultarLinhaDoTempoVinculosDemo(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoServicoPessoas<ResultadoDemoLinhaDoTempoVinculos>> {
  const lista = await listarVinculosPessoa(executar, contexto, pessoaIdBruto, opcoes)
  if (!lista.ok) return lista

  const origem = await ondeComecou(executar, contexto, pessoaIdBruto)
  if (!origem.ok) return origem

  const historico = await linhaDoTempo(pessoaIdBruto, executar, contexto)

  return {
    ok: true,
    dados: {
      pessoaId: pessoaIdBruto,
      vinculos: lista.dados,
      ondeComecou: origem.dados,
      linhaDoTempo: historico.eventos,
    },
  }
}

export interface PeriodoVinculoPessoaBanco {
  pessoaId: string
  grupoId: string
  inicioEm: string
  fimEm: string | null
}

// Consulta somente os períodos de vínculo de uma pessoa sob RLS (PRE.7).
// Retorna null se a pessoa não existe ou não está visível para o usuário no espaço ativo.
export async function listarPeriodosVinculoPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<{ pessoaId: string; vinculos: Array<{ grupoId: string; inicioEm: string; fimEm: string | null }> } | null> {
  const res = await tx.execute<{
    pessoa_id: string
    grupo_id: string | null
    inicio_em: string | null
    fim_em: string | null
  }>(sql`
    select
      p.id::text as pessoa_id,
      v.grupo_id::text as grupo_id,
      to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
      to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
    from public.pessoas p
    left join public.vinculos v
      on v.espaco_id = p.espaco_id
     and v.pessoa_id = p.id
    where p.espaco_id = ${espacoId}::uuid
      and p.id = ${pessoaId}::uuid
    order by v.inicio_em asc nulls last, v.id asc nulls last
  `)

  if (res.rows.length === 0) return null

  const lista: Array<{ grupoId: string; inicioEm: string; fimEm: string | null }> = []
  for (const linha of res.rows) {
    if (linha.grupo_id && linha.inicio_em) {
      lista.push({
        grupoId: linha.grupo_id,
        inicioEm: linha.inicio_em,
        fimEm: linha.fim_em,
      })
    }
  }
  return { pessoaId, vinculos: lista }
}

// Consulta vínculos que sobrepõem o período [inicio, fim] nos grupos visíveis sob RLS (PRE.7).
export async function listarPeriodosVinculoGrupoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { grupoIds?: readonly string[]; inicio: string; fim: string },
): Promise<PeriodoVinculoPessoaBanco[]> {
  if (opcoes.grupoIds && opcoes.grupoIds.length === 0) return []
  const filtroGrupo = opcoes.grupoIds
    ? sql`and v.grupo_id in (${sql.join(
        opcoes.grupoIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql``

  const res = await tx.execute<{
    pessoa_id: string
    grupo_id: string
    inicio_em: string
    fim_em: string | null
  }>(sql`
    select
      v.pessoa_id::text as pessoa_id,
      v.grupo_id::text as grupo_id,
      to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
      to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
    from public.vinculos v
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${opcoes.fim}::date
      and (v.fim_em is null or v.fim_em > ${opcoes.inicio}::date)
      ${filtroGrupo}
    order by v.grupo_id asc, v.pessoa_id asc, v.inicio_em asc
  `)

  return res.rows.map((linha) => ({
    pessoaId: linha.pessoa_id,
    grupoId: linha.grupo_id,
    inicioEm: linha.inicio_em,
    fimEm: linha.fim_em,
  }))
}

export interface VinculoResumoBanco {
  id: string
  espacoId: string
  pessoaId: string
  grupoId: string
  localId: string
  inicioEm: string
  fimEm: string | null
}

// Consulta somente leitura de um vínculo no espaço ativo para consumo por outros blocos (DIN.4).
export async function obterVinculoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  vinculoId: string,
): Promise<VinculoResumoBanco | null> {
  const linhas = await tx
    .select({
      id: vinculos.id,
      espacoId: vinculos.espacoId,
      pessoaId: vinculos.pessoaId,
      grupoId: vinculos.grupoId,
      localId: vinculos.localId,
      inicioEm: vinculos.inicioEm,
      fimEm: vinculos.fimEm,
    })
    .from(vinculos)
    .where(and(eq(vinculos.espacoId, espacoId), eq(vinculos.id, vinculoId)))
    .limit(1)
  return linhas[0] ?? null
}

// Lista apenas os IDs dos vínculos da pessoa no espaço ativo (DIN.4 / dados do titular).
export async function listarIdsVinculosPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<string[]> {
  const linhas = await tx
    .select({ id: vinculos.id })
    .from(vinculos)
    .where(and(eq(vinculos.espacoId, espacoId), eq(vinculos.pessoaId, pessoaId)))
  return linhas.map((l) => l.id)
}

export interface PessoaDoVinculoResumoBanco {
  vinculoId: string
  pessoaId: string
  pessoaNome: string
}

// Consulta em lote o titular (id e nome) de uma lista de vínculos no espaço ativo (sem N+1).
export async function listarPessoasDosVinculosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  vinculosIds: readonly string[],
): Promise<Map<string, PessoaDoVinculoResumoBanco>> {
  const unicos = [...new Set(vinculosIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, PessoaDoVinculoResumoBanco>()
  if (unicos.length === 0) return resultado

  const linhas = await tx
    .select({
      vinculoId: vinculos.id,
      pessoaId: pessoas.id,
      pessoaNome: pessoas.nome,
    })
    .from(vinculos)
    .innerJoin(
      pessoas,
      and(eq(pessoas.espacoId, vinculos.espacoId), eq(pessoas.id, vinculos.pessoaId)),
    )
    .where(and(eq(vinculos.espacoId, espacoId), inArray(vinculos.id, unicos)))

  for (const linha of linhas) {
    resultado.set(linha.vinculoId, linha)
  }
  return resultado
}

export interface ContextoVinculoResumoBanco {
  vinculoId: string
  pessoaId: string
  pessoaNome: string
  grupoNome: string
  localNome: string
}

// Consulta em lote o titular, grupo e local de uma lista de vínculos no espaço ativo (sem N+1, DIN.11).
export async function listarContextoVinculosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  vinculosIds: readonly string[],
): Promise<Map<string, ContextoVinculoResumoBanco>> {
  const unicos = [...new Set(vinculosIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, ContextoVinculoResumoBanco>()
  if (unicos.length === 0) return resultado

  const idsSql = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{
    vinculo_id: string
    pessoa_id: string
    pessoa_nome: string
    grupo_nome: string
    local_nome: string
  }>(sql`
    select
      v.id::text as vinculo_id,
      p.id::text as pessoa_id,
      p.nome as pessoa_nome,
      g.nome as grupo_nome,
      l.nome as local_nome
    from public.vinculos v
    inner join public.pessoas p
      on p.espaco_id = v.espaco_id
     and p.id = v.pessoa_id
    inner join public.grupos g
      on g.espaco_id = v.espaco_id
     and g.id = v.grupo_id
    inner join public.locais l
      on l.espaco_id = v.espaco_id
     and l.id = v.local_id
    where v.espaco_id = ${espacoId}::uuid
      and v.id in (${idsSql})
  `)

  for (const linha of res.rows) {
    resultado.set(linha.vinculo_id, {
      vinculoId: linha.vinculo_id,
      pessoaId: linha.pessoa_id,
      pessoaNome: linha.pessoa_nome,
      grupoNome: linha.grupo_nome,
      localNome: linha.local_nome,
    })
  }
  return resultado
}

// Consulta em lote o local_id de vínculos do espaço ativo sob app_sistema pela função estreita
// privado.locais_dos_vinculos(uuid[]), sem conceder SELECT em public.vinculos para app_sistema (DIN.11).
export async function listarLocaisDosVinculosSistemaNoBanco(
  tx: TransacaoNodePg,
  vinculosIds: readonly string[],
): Promise<Map<string, string>> {
  const unicos = [...new Set(vinculosIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, string>()
  if (unicos.length === 0) return resultado

  const idsSql = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{ vinculo_id: string; local_id: string }>(sql`
    select vinculo_id::text as vinculo_id, local_id::text as local_id
    from privado.locais_dos_vinculos(array[${idsSql}]::uuid[])
  `)

  for (const linha of res.rows) {
    resultado.set(linha.vinculo_id, linha.local_id)
  }
  return resultado
}

// Consulta em lote o titular (pessoaId e nome) de vínculos do espaço ativo sob app_sistema
// pela função estreita privado.pessoas_dos_vinculos_sistema(uuid[]), sem conceder SELECT em vinculos/pessoas (DIN.15).
export async function listarPessoasDosVinculosSistemaNoBanco(
  tx: TransacaoNodePg,
  vinculosIds: readonly string[],
): Promise<Map<string, PessoaDoVinculoResumoBanco>> {
  const unicos = [...new Set(vinculosIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, PessoaDoVinculoResumoBanco>()
  if (unicos.length === 0) return resultado

  const idsSql = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{
    vinculo_id: string
    pessoa_id: string
    pessoa_nome: string
  }>(sql`
    select
      vinculo_id::text as vinculo_id,
      pessoa_id::text as pessoa_id,
      pessoa_nome
    from privado.pessoas_dos_vinculos_sistema(array[${idsSql}]::uuid[])
  `)

  for (const linha of res.rows) {
    resultado.set(linha.vinculo_id, {
      vinculoId: linha.vinculo_id,
      pessoaId: linha.pessoa_id,
      pessoaNome: linha.pessoa_nome,
    })
  }
  return resultado
}

export interface VinculoComContextoBanco {
  id: string
  grupoId: string
  grupoNome: string
  localId: string
  localNome: string
  inicioEm: string
  fimEm: string | null
  ativo: boolean
}

// 1 única consulta SQL: devolve o nome da pessoa e todos os vínculos dela no espaço ativo (DIN.5).
// Retorna null se a pessoa não existir ou não estiver visível para o usuário no espaço ativo.
export async function listarVinculosPessoaComContextoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  hojeEspaco: string,
): Promise<{ pessoaId: string; pessoaNome: string; vinculos: VinculoComContextoBanco[] } | null> {
  const res = await tx.execute<{
    pessoa_id: string
    pessoa_nome: string
    vinculo_id: string | null
    grupo_id: string | null
    grupo_nome: string | null
    local_id: string | null
    local_nome: string | null
    inicio_em: string | null
    fim_em: string | null
  }>(sql`
    select
      p.id::text as pessoa_id,
      p.nome as pessoa_nome,
      v.id::text as vinculo_id,
      v.grupo_id::text as grupo_id,
      g.nome as grupo_nome,
      v.local_id::text as local_id,
      l.nome as local_nome,
      to_char(v.inicio_em, 'YYYY-MM-DD') as inicio_em,
      to_char(v.fim_em, 'YYYY-MM-DD') as fim_em
    from public.pessoas p
    left join public.vinculos v
      on v.espaco_id = p.espaco_id
     and v.pessoa_id = p.id
    left join public.grupos g
      on g.espaco_id = v.espaco_id
     and g.id = v.grupo_id
    left join public.locais l
      on l.espaco_id = v.espaco_id
     and l.id = v.local_id
    where p.espaco_id = ${espacoId}::uuid
      and p.id = ${pessoaId}::uuid
    order by (v.fim_em is null) desc, v.inicio_em desc, v.criado_em desc, v.id desc
  `)

  const primeira = res.rows[0]
  if (!primeira) return null

  const lista: VinculoComContextoBanco[] = []
  for (const linha of res.rows) {
    if (!linha.vinculo_id || !linha.grupo_id || !linha.local_id || !linha.inicio_em) continue
    lista.push({
      id: linha.vinculo_id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome ?? '',
      localId: linha.local_id,
      localNome: linha.local_nome ?? '',
      inicioEm: linha.inicio_em,
      fimEm: linha.fim_em,
      ativo: estaAtivoNoDia(linha.inicio_em, linha.fim_em, hojeEspaco),
    })
  }

  return {
    pessoaId: primeira.pessoa_id,
    pessoaNome: primeira.pessoa_nome,
    vinculos: lista,
  }
}

// Conta pessoas distintas com ao menos um vínculo ativo na data de referência (SQL agregado, respeita RLS/EQP.2).
export async function contarPessoasAtivasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataReferencia: string,
): Promise<number> {
  const res = await tx.execute<{ total: number }>(sql`
    select count(distinct v.pessoa_id)::int as total
    from public.vinculos v
    inner join public.pessoas p
      on p.espaco_id = v.espaco_id
     and p.id = v.pessoa_id
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${dataReferencia}::date
      and (v.fim_em is null or v.fim_em > ${dataReferencia}::date)
  `)
  return Number(res.rows[0]?.total ?? 0)
}

// Conta pessoas ativas na data de referência excluindo quem esteja nos IDs de pessoa ou possua qualquer vínculo listado.
export async function contarPessoasAtivasExcluindoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataReferencia: string,
  excluir: {
    pessoasIds?: readonly string[]
    vinculosIds?: readonly string[]
  },
): Promise<number> {
  const pessoasIds = [...new Set((excluir.pessoasIds ?? []).filter(Boolean))]
  const vinculosIds = [...new Set((excluir.vinculosIds ?? []).filter(Boolean))]

  if (pessoasIds.length === 0 && vinculosIds.length === 0) {
    return contarPessoasAtivasNoBanco(tx, espacoId, dataReferencia)
  }

  const condicoesExclusao = []
  if (pessoasIds.length > 0) {
    const listaPessoas = sql.join(
      pessoasIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )
    condicoesExclusao.push(sql`v.pessoa_id in (${listaPessoas})`)
  }
  if (vinculosIds.length > 0) {
    const listaVinculos = sql.join(
      vinculosIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )
    condicoesExclusao.push(sql`exists (
      select 1
      from public.vinculos v_ex
      where v_ex.espaco_id = v.espaco_id
        and v_ex.pessoa_id = v.pessoa_id
        and v_ex.id in (${listaVinculos})
    )`)
  }

  const filtroExclusao = sql.join(condicoesExclusao, sql` or `)

  const res = await tx.execute<{ total: number }>(sql`
    select count(distinct v.pessoa_id)::int as total
    from public.vinculos v
    inner join public.pessoas p
      on p.espaco_id = v.espaco_id
     and p.id = v.pessoa_id
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${dataReferencia}::date
      and (v.fim_em is null or v.fim_em > ${dataReferencia}::date)
      and not (${filtroExclusao})
  `)
  return Number(res.rows[0]?.total ?? 0)
}

export interface PessoaVinculadaNaData {
  pessoaId: string
  nome: string
  dataNascimento: string | null
  grupos: string[]
}

// Pessoas com vínculo ativo hoje e também na data informada (NIV.3). A equipe só recebe quem é dos grupos em que é
// titular: o mesmo alcance das políticas das listas de elegibilidade. Busca uma linha além do limite para o chamador recusar.
export async function listarVinculadosNaDataNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  parametros: { hoje: string; data: string; limite: number },
): Promise<PessoaVinculadaNaData[]> {
  const res = await tx.execute<{ pessoa_id: string; nome: string; data_nascimento: string | null; grupos: string[] }>(sql`
    -- Cada tabela é lida uma vez só, e o alcance é conferido uma vez por vínculo. Na junção direta, com o banco ainda
    -- sem estatísticas (logo depois de uma importação), as funções de acesso rodavam para cada par de vínculo e pessoa.
    with lidos as materialized (
      select v.pessoa_id, v.grupo_id, v.inicio_em, v.fim_em, privado.pode_acessar_grupo(v.grupo_id, true) as ao_alcance
      from public.vinculos v
      where v.espaco_id = ${espacoId}::uuid
    ),
    cadastros as materialized (
      select id, nome, data_nascimento
      from public.pessoas
      where espaco_id = ${espacoId}::uuid
        and id = any (array(
          select pessoa_id from lidos
          where inicio_em <= ${parametros.data}::date and (fim_em is null or fim_em > ${parametros.data}::date)
        ))
    )
    select
      p.id::text as pessoa_id,
      p.nome,
      to_char(p.data_nascimento, 'YYYY-MM-DD') as data_nascimento,
      array_agg(distinct g.nome) as grupos
    from lidos v
    inner join cadastros p on p.id = v.pessoa_id
    inner join public.grupos g on g.espaco_id = ${espacoId}::uuid and g.id = v.grupo_id
    where v.inicio_em <= ${parametros.hoje}::date
      and (v.fim_em is null or v.fim_em > ${parametros.hoje}::date)
      and v.ao_alcance
    group by p.id, p.nome, p.data_nascimento
    order by p.nome, p.id
    limit ${parametros.limite + 1}
  `)
  return res.rows.map((l) => ({ pessoaId: l.pessoa_id, nome: l.nome, dataNascimento: l.data_nascimento, grupos: l.grupos }))
}
