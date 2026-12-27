import { sql } from 'drizzle-orm'
import { alertaPessoaSql } from '../../servidor/preparo-dia.ts'
import { z } from 'zod'
import type { SituacaoCompromisso, TipoCompromisso } from '../../lib/agenda.ts'
import { RecusaItemFila } from '../../lib/fila-recusa.ts'
import {
  MENSAGEM_AULA_CANCELADA,
  MENSAGEM_AULA_FUTURA,
  MENSAGEM_PRAZO_ENCERRADO,
  MENSAGEM_SEM_VINCULO,
  obterPadraoPresencaPacote,
  SITUACOES_AUSENCIA,
  SITUACOES_PRESENCA,
  TIPO_EVENTO_AUSENCIA_REGISTRADA,
  TIPO_EVENTO_EXPERIMENTAL_REGISTRADA,
  TIPO_EVENTO_REGISTRO_DA_AULA,
  type ExperimentalListaPresencaDto,
  type ListaPresencaCompromissoDto,
  type PessoaListaPresencaDto,
  type PresencaAtualDto,
  type SituacaoPresenca,
  type VisitanteListaPresencaDto,
} from '../../lib/presencas.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEvento, registrarEventoIdempotente } from '../nucleo/index.ts'
import { presencas } from './esquema.ts'

// Códigos lançados pelo gatilho privado.conferir_presenca (migration 0051).
const CODIGO_BANCO_PRAZO_ENCERRADO = 'PRE01'
const CODIGO_BANCO_SEM_VINCULO = 'PRE02'
const CODIGO_BANCO_CANCELADO = 'PRE03'
const CODIGO_BANCO_FUTURO = 'PRE04'
const PADRAO_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const esquemaDadosPresenca = z
  .object({
    compromissoId: z.string().uuid('Identificador da aula inválido.'),
    // Interessado com experimental marcada (VND.1): "experimental" veio, "falta" não veio.
    oportunidadeId: z.string().uuid('Identificador do interessado inválido.').optional(),
    pessoaId: z.union([z.null(), z.string().uuid('Identificador da pessoa inválido.')]),
    nomeVisitante: z.union([z.null(), z.string().trim().min(1).max(120)]).optional(),
    situacao: z.enum(SITUACOES_PRESENCA),
    marcadoEm: z.string().datetime({ offset: true, message: 'Horário da marcação inválido.' }),
  })
  .strict()
  .refine(
    (dados) => {
      const temNome = typeof dados.nomeVisitante === 'string'
      const semNome = dados.nomeVisitante === undefined || dados.nomeVisitante === null
      if (dados.oportunidadeId) {
        return dados.pessoaId === null && temNome && (dados.situacao === 'experimental' || dados.situacao === 'falta')
      }
      if (dados.situacao === 'visitante') {
        return dados.pessoaId === null && temNome
      }
      if (dados.situacao === 'experimental') {
        return (dados.pessoaId === null && temNome) || (dados.pessoaId !== null && semNome)
      }
      return dados.pessoaId !== null && semNome
    },
    { message: 'Visitante ou experimental sem pessoa leva só o nome; demais situações levam a pessoa.' },
  )
export type DadosPresenca = z.infer<typeof esquemaDadosPresenca>

export type ExecutorTransacaoPresenca = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoPresenca<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 404
      code: 'VALIDATION_FAILED' | 'NOT_FOUND'
      message: string
    }

// Gravação de um item do lote da fila (POST /api/fila/presenca). Reenvio do mesmo id vira "repetido".
// A janela de correção, o vínculo ativo, o autor e o relógio do celular são conferidos no banco.
export async function gravarPresencaFila(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  item: { id: string },
  dados: DadosPresenca,
): Promise<'aceito' | 'repetido'> {
  if (!PADRAO_UUID_V7.test(item.id)) {
    throw new RecusaItemFila('ID_INVALIDO', 'Identificador da marcação inválido.')
  }

  let inseridas: Array<{ id: string }>
  try {
    inseridas = await tx
      .insert(presencas)
      .values({
        id: item.id,
        espacoId: contexto.espacoId,
        compromissoId: dados.compromissoId,
        pessoaId: dados.pessoaId,
        nomeVisitante: dados.pessoaId === null ? (dados.nomeVisitante ?? null) : null,
        oportunidadeId: dados.oportunidadeId ?? null,
        situacao: dados.situacao,
        marcadoEm: new Date(dados.marcadoEm),
      })
      .onConflictDoNothing({ target: [presencas.espacoId, presencas.id] })
      .returning({ id: presencas.id })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') throw new RecusaItemFila('ITEM_RECUSADO', 'Item não pôde ser registrado.')
    if (codigo === CODIGO_BANCO_PRAZO_ENCERRADO) throw new RecusaItemFila('PRAZO_ENCERRADO', MENSAGEM_PRAZO_ENCERRADO)
    if (codigo === CODIGO_BANCO_SEM_VINCULO) throw new RecusaItemFila('SEM_VINCULO', MENSAGEM_SEM_VINCULO)
    if (codigo === CODIGO_BANCO_CANCELADO) throw new RecusaItemFila('CANCELADO', MENSAGEM_AULA_CANCELADA)
    if (codigo === CODIGO_BANCO_FUTURO) throw new RecusaItemFila('FUTURO', MENSAGEM_AULA_FUTURA)
    throw erro
  }

  if (inseridas.length === 0) return 'repetido'

  // Uma vez por aula (índice único parcial em eventos), mesmo com lotes simultâneos.
  await registrarEventoIdempotente(tx, contexto, {
    tipo: TIPO_EVENTO_REGISTRO_DA_AULA,
    pessoaId: null,
    alvoTipo: 'compromisso',
    alvoId: dados.compromissoId,
    dados: {},
  })

  if (dados.pessoaId && SITUACOES_AUSENCIA.includes(dados.situacao)) {
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_AUSENCIA_REGISTRADA,
      pessoaId: dados.pessoaId,
      alvoTipo: 'presenca',
      alvoId: item.id,
      dados: { compromissoId: dados.compromissoId, situacao: dados.situacao },
    })
  }

  if (dados.oportunidadeId) {
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_EXPERIMENTAL_REGISTRADA,
      pessoaId: null,
      alvoTipo: 'oportunidade',
      alvoId: dados.oportunidadeId,
      dados: { presencaId: item.id, compromissoId: dados.compromissoId, veio: dados.situacao === 'experimental' },
    })
  }

  return 'aceito'
}

// Situação atual de cada pessoa (e de cada visitante) numa aula: a marcação com marcado_em mais recente.
export async function listarPresencaAtual(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  compromissoId: string,
): Promise<PresencaAtualDto[]> {
  if (!z.string().uuid().safeParse(compromissoId).success) return []
  const linhas = await executar(contexto, async (tx) => {
    const res = await tx.execute<{
      id: string
      compromisso_id: string
      pessoa_id: string | null
      nome_visitante: string | null
      situacao: SituacaoPresenca
      marcado_em: string
      marcado_por: string | null
    }>(sql`
      select
        pa.id::text as id,
        pa.compromisso_id::text as compromisso_id,
        pa.pessoa_id::text as pessoa_id,
        pa.nome_visitante,
        pa.situacao,
        to_char(pa.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as marcado_em,
        pa.marcado_por::text as marcado_por
      from public.presenca_atual pa
      where pa.espaco_id = ${contexto.espacoId}::uuid
        and pa.compromisso_id = ${compromissoId}::uuid
      order by pa.marcado_em asc, pa.id asc
    `)
    return res.rows
  })
  return linhas.map((linha) => ({
    id: linha.id,
    compromissoId: linha.compromisso_id,
    pessoaId: linha.pessoa_id,
    nomeVisitante: linha.nome_visitante,
    situacao: linha.situacao,
    marcadoEm: linha.marcado_em,
    marcadoPor: linha.marcado_por,
  }))
}

type LinhaListaPresencaCompromisso = {
  id: string
  grupo_id: string | null
  grupo_nome: string | null
  local_id: string
  local_nome: string
  dia: string
  hora_inicio: string
  duracao_min: number
  situacao: SituacaoCompromisso
  tipo: TipoCompromisso
  motivo_cancelamento: string | null
  pacote_id: string
  hoje_local: string
  aula_futura: boolean
  prazo_equipe_encerrado: boolean
  ja_registrada: boolean
  pessoas: unknown
  visitantes: unknown
  experimentais: unknown
}

function ordenarPessoasAlfabeticamente(lista: PessoaListaPresencaDto[]): PessoaListaPresencaDto[] {
  return [...lista].sort((a, b) => {
    const porNome = a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' })
    if (porNome !== 0) return porNome
    return a.pessoaId.localeCompare(b.pessoaId, 'en')
  })
}

// Consulta única agregada da lista de pessoas elegíveis para o registro de presença de um compromisso (PRE.2).
// Espelha o gatilho privado.conferir_presenca: vínculo ativo na data do compromisso, no grupo do compromisso.
export async function obterListaPresencaCompromisso(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  compromissoId: string,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoServicoPresenca<ListaPresencaCompromissoDto>> {
  if (!z.string().uuid().safeParse(compromissoId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador do compromisso inválido.',
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()

  const linha = await executar(contexto, async (tx) => {
    const res = await tx.execute<LinhaListaPresencaCompromisso>(sql`
      with compromisso_alvo as (
        select
          c.id,
          c.espaco_id,
          c.grupo_id,
          g.nome as grupo_nome,
          c.local_id,
          l.nome as local_nome,
          c.dia,
          to_char(c.dia, 'YYYY-MM-DD') as dia_iso,
          to_char(c.hora_inicio, 'HH24:MI') as hora_inicio,
          c.duracao_min,
          c.situacao,
          c.tipo,
          c.motivo_cancelamento,
          e.pacote_id,
          e.blocos_ligados,
          (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.compromissos c
        inner join public.espacos e on e.id = c.espaco_id
        inner join public.locais l
          on l.espaco_id = c.espaco_id
         and l.id = c.local_id
        left join public.grupos g
          on g.espaco_id = c.espaco_id
         and g.id = c.grupo_id
        where c.espaco_id = ${contexto.espacoId}::uuid
          and c.id = ${compromissoId}::uuid
        limit 1
      ),
      elegiveis as (
        select distinct on (p.id)
          p.id,
          p.espaco_id,
          p.nome
        from compromisso_alvo a
        inner join public.vinculos v
          on v.espaco_id = a.espaco_id
         and v.inicio_em <= a.dia
         and (v.fim_em is null or v.fim_em > a.dia)
         and (a.grupo_id is null or v.grupo_id = a.grupo_id)
        inner join public.pessoas p
          on p.espaco_id = v.espaco_id
         and p.id = v.pessoa_id
        order by p.id
      )
      select
        a.id::text as id,
        a.grupo_id::text as grupo_id,
        a.grupo_nome,
        a.local_id::text as local_id,
        a.local_nome,
        a.dia_iso as dia,
        a.hora_inicio,
        a.duracao_min,
        a.situacao,
        a.tipo,
        a.motivo_cancelamento,
        a.pacote_id,
        to_char(a.hoje_local, 'YYYY-MM-DD') as hoje_local,
        (a.dia > a.hoje_local) as aula_futura,
        (a.hoje_local > a.dia + 1) as prazo_equipe_encerrado,
        exists (
          select 1
          from public.presencas pr
          where pr.espaco_id = a.espaco_id
            and pr.compromisso_id = a.id
        ) as ja_registrada,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'pessoaId', el.id::text,
                'nome', el.nome,
                'temAlerta', ${alertaPessoaSql(sql`el.espaco_id`, sql`el.id`, sql`a.grupo_id`)},
                'nivel', case
                  when 'niveis' = any(a.blocos_ligados) then (
                    select jsonb_build_object(
                      'id', n.id::text,
                      'nome', n.nome,
                      'cor', n.cor
                    )
                    from public.progressoes pg
                    inner join public.niveis n
                      on n.espaco_id = pg.espaco_id
                     and n.id = pg.nivel_id
                    where pg.espaco_id = el.espaco_id
                      and pg.pessoa_id = el.id
                      and pg.origem <> 'correcao' and not exists (
                        select 1 from public.progressoes co
                        where co.espaco_id = pg.espaco_id and co.corrige_id = pg.id and co.origem = 'correcao'
                      )
                    order by pg.concedida_em desc, pg.criado_em desc, pg.id desc
                    limit 1
                  )
                  else null
                end,
                'situacaoAtual', (
                  select pa.situacao
                  from public.presenca_atual pa
                  where pa.espaco_id = a.espaco_id
                    and pa.compromisso_id = a.id
                    and pa.pessoa_id = el.id
                  limit 1
                ),
                'marcadoEm', (
                  select to_char(pa.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  from public.presenca_atual pa
                  where pa.espaco_id = a.espaco_id
                    and pa.compromisso_id = a.id
                    and pa.pessoa_id = el.id
                  limit 1
                )
              )
              order by lower(el.nome) asc, el.nome asc, el.id asc
            )
            from elegiveis el
          ),
          '[]'::jsonb
        ) as pessoas,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'id', pa.id::text,
                'nome', pa.nome_visitante,
                'situacao', pa.situacao,
                'marcadoEm', to_char(pa.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'pessoaId', pa.pessoa_id::text
              )
              order by pa.marcado_em asc, pa.id asc
            )
            from public.presenca_atual pa
            where pa.espaco_id = a.espaco_id
              and pa.compromisso_id = a.id
              and pa.nome_visitante is not null
              and not exists (
                select 1 from privado.experimentais_dos_compromissos(array[a.id]) ex
                where ex.oportunidade_id = pa.oportunidade_id
              )
              and (
                pa.pessoa_id is null
                or not exists (
                  select 1
                  from elegiveis el
                  where el.id = pa.pessoa_id
                )
              )
          ),
          '[]'::jsonb
        ) as visitantes,
        coalesce((
            select jsonb_agg(jsonb_build_object(
              'oportunidadeId', ex.oportunidade_id::text,
              'nome', ex.nome,
              'veio', ex.situacao = 'experimental',
              'marcadoEm', to_char(ex.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ) order by lower(ex.nome), ex.oportunidade_id)
            from privado.experimentais_dos_compromissos(array[a.id]) ex
          ), '[]'::jsonb) as experimentais
      from compromisso_alvo a
    `)
    return res.rows[0] ?? null
  })

  if (!linha) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Compromisso não encontrado neste espaço.',
    }
  }

  const pessoasBrutas = Array.isArray(linha.pessoas) ? (linha.pessoas as PessoaListaPresencaDto[]) : []
  const visitantesBrutos = Array.isArray(linha.visitantes)
    ? (linha.visitantes as VisitanteListaPresencaDto[])
    : []
  const padraoSituacao = obterPadraoPresencaPacote(obterPacote(linha.pacote_id))

  return {
    ok: true,
    dados: {
      compromisso: {
        id: linha.id,
        grupoId: linha.grupo_id,
        grupoNome: linha.grupo_nome,
        localId: linha.local_id,
        localNome: linha.local_nome,
        dia: linha.dia,
        horaInicio: linha.hora_inicio,
        duracaoMin: Number(linha.duracao_min),
        situacao: linha.situacao,
        tipo: linha.tipo,
        motivoCancelamento: linha.motivo_cancelamento,
      },
      hojeLocal: linha.hoje_local,
      aulaFutura: Boolean(linha.aula_futura),
      prazoEquipeEncerrado: Boolean(linha.prazo_equipe_encerrado),
      jaRegistrada: Boolean(linha.ja_registrada),
      padraoSituacao,
      pessoas: ordenarPessoasAlfabeticamente(pessoasBrutas),
      visitantes: visitantesBrutos,
      experimentais: Array.isArray(linha.experimentais) ? (linha.experimentais as ExperimentalListaPresencaDto[]) : [],
    },
  }
}
