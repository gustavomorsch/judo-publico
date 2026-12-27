import { and, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DetalheVisitantePresencaDto, SituacaoVisitantePresenca } from '../../lib/presencas.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, papelAtendeMinimo } from '../nucleo/index.ts'
import { presencas, presencasLigacoes } from './esquema.ts'
import type { ExecutorTransacaoPresenca, ResultadoServicoPresenca } from './servico.ts'

const esquemaUuid = z.string().uuid()
const LIMITE_VISITANTES_PENDENTES_HOJE = 50

export interface VisitantePendenteBanco {
  id: string
  nome: string
  situacao: SituacaoVisitantePresenca
  dia: string
  compromissoId: string
  grupoId: string | null
  grupoNome: string | null
}

export type ResultadoLigacaoVisitante =
  | { ok: true; ligacaoId: string }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
    }

// Visitantes e experimentais sem pessoa_id que ainda não tiveram o cadastro completado (PRE.4).
// Consulta única sob RLS na transação do Hoje; o dia já é armazenado no fuso do espaço em compromissos.
export async function listarVisitantesPendentesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<VisitantePendenteBanco[]> {
  const res = await tx.execute<{
    id: string
    nome: string
    situacao: SituacaoVisitantePresenca
    dia: string
    compromisso_id: string
    grupo_id: string | null
    grupo_nome: string | null
  }>(sql`
    select
      p.id::text as id,
      p.nome_visitante as nome,
      p.situacao,
      to_char(c.dia, 'YYYY-MM-DD') as dia,
      p.compromisso_id::text as compromisso_id,
      c.grupo_id::text as grupo_id,
      g.nome as grupo_nome
    from public.presencas p
    inner join public.compromissos c
      on c.espaco_id = p.espaco_id
     and c.id = p.compromisso_id
    left join public.grupos g
      on g.espaco_id = c.espaco_id
     and g.id = c.grupo_id
    where p.espaco_id = ${espacoId}::uuid
      and p.pessoa_id is null
      and p.nome_visitante is not null
      -- Interessado (VND.1) tem a própria tela e o próprio cartão.
      and p.oportunidade_id is null
      and not exists (
        select 1
        from public.presencas_ligacoes pl
        where pl.espaco_id = p.espaco_id
          and pl.presenca_id = p.id
      )
    order by c.dia desc, p.marcado_em desc, p.id desc
    limit ${LIMITE_VISITANTES_PENDENTES_HOJE}
  `)

  return res.rows.map((linha) => ({
    id: linha.id,
    nome: linha.nome,
    situacao: linha.situacao,
    dia: linha.dia,
    compromissoId: linha.compromisso_id,
    grupoId: linha.grupo_id,
    grupoNome: linha.grupo_nome,
  }))
}

// Detalhe de uma marcação de visitante ou experimental para pré-preencher o cadastro rápido sem nome na URL.
export async function obterVisitantePresenca(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  presencaId: string,
): Promise<ResultadoServicoPresenca<DetalheVisitantePresencaDto>> {
  if (!esquemaUuid.safeParse(presencaId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador da presença inválido.',
    }
  }

  const linha = await executar(contexto, async (tx) => {
    const res = await tx.execute<{
      id: string
      nome: string
      situacao: SituacaoVisitantePresenca
      dia: string
      compromisso_id: string
      grupo_id: string | null
      grupo_nome: string | null
      ja_ligada: boolean
    }>(sql`
      select
        p.id::text as id,
        p.nome_visitante as nome,
        p.situacao,
        to_char(c.dia, 'YYYY-MM-DD') as dia,
        p.compromisso_id::text as compromisso_id,
        c.grupo_id::text as grupo_id,
        g.nome as grupo_nome,
        exists (
          select 1
          from public.presencas_ligacoes pl
          where pl.espaco_id = p.espaco_id
            and pl.presenca_id = p.id
        ) as ja_ligada
      from public.presencas p
      inner join public.compromissos c
        on c.espaco_id = p.espaco_id
       and c.id = p.compromisso_id
      left join public.grupos g
        on g.espaco_id = c.espaco_id
       and g.id = c.grupo_id
      where p.espaco_id = ${contexto.espacoId}::uuid
        and p.id = ${presencaId}::uuid
        and p.pessoa_id is null
        and p.nome_visitante is not null
        and p.oportunidade_id is null
      limit 1
    `)
    return res.rows[0] ?? null
  })

  if (!linha) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Registro de visitante não encontrado neste espaço.',
    }
  }

  return {
    ok: true,
    dados: {
      id: linha.id,
      nome: linha.nome,
      situacao: linha.situacao,
      dia: linha.dia,
      compromissoId: linha.compromisso_id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome,
      jaLigada: Boolean(linha.ja_ligada),
    },
  }
}

// Liga uma marcação sem pessoa à pessoa recém-cadastrada, dentro da mesma transação do cadastro rápido (PRE.4).
// Não usa UPDATE em public.presencas; grava em public.presencas_ligacoes (papel mínimo dono).
export async function ligarPresencaVisitanteNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  presencaId: string,
  pessoaId: string,
): Promise<ResultadoLigacaoVisitante> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Apenas o dono pode completar o cadastro de visitantes.',
    }
  }

  if (!esquemaUuid.safeParse(presencaId).success || !esquemaUuid.safeParse(pessoaId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador inválido para ligação de presença.',
    }
  }

  const [existente] = await tx
    .select({
      id: presencas.id,
      pessoaId: presencas.pessoaId,
    })
    .from(presencas)
    .where(and(eq(presencas.espacoId, contexto.espacoId), eq(presencas.id, presencaId), isNull(presencas.oportunidadeId)))
    .limit(1)

  if (!existente) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Registro de visitante não encontrado neste espaço.',
    }
  }

  if (existente.pessoaId !== null) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta presença já pertence a um cadastro.',
    }
  }

  const ligacaoId = gerarId()
  try {
    await tx.insert(presencasLigacoes).values({
      id: ligacaoId,
      espacoId: contexto.espacoId,
      presencaId,
      pessoaId,
      ligadoPor: contexto.usuarioId,
    })
    return { ok: true, ligacaoId }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Este visitante já teve o cadastro completado.',
      }
    }
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Apenas o dono pode completar o cadastro de visitantes.',
      }
    }
    throw erro
  }
}

// Interessado que virou cadastro (VND.1): todas as marcações da experimental passam a ser da pessoa, inclusive a "não veio",
// para que a mais recente continue valendo. Quem chama já conferiu o papel e travou o interessado.
export async function ligarPresencasDaOportunidadeNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  oportunidadeId: string,
  pessoaId: string,
): Promise<void> {
  await tx.execute(sql`
    insert into public.presencas_ligacoes (espaco_id, presenca_id, pessoa_id, ligado_por)
    select p.espaco_id, p.id, ${pessoaId}::uuid, ${contexto.usuarioId}::uuid
    from public.presencas p
    where p.espaco_id = ${contexto.espacoId}::uuid and p.oportunidade_id = ${oportunidadeId}::uuid
    on conflict (espaco_id, presenca_id) do nothing
  `)
}
