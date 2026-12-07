import { sql } from 'drizzle-orm'
import { PASSOS_IMPLANTACAO_AGENDA } from '../blocos/agenda/index.ts'
import { PASSOS_IMPLANTACAO_DOCUMENTOS } from '../blocos/documentos/index.ts'
import { PASSOS_IMPLANTACAO_EQUIPE } from '../blocos/equipe/index.ts'
import {
  blocoLigado,
  criarTradutorDoEspaco,
  PASSOS_IMPLANTACAO_NUCLEO,
  registrarEventoIdempotente,
  sanitizarTrocasDicionario,
} from '../blocos/nucleo/index.ts'
import { PASSOS_IMPLANTACAO_PESSOAS } from '../blocos/pessoas/index.ts'
import { PASSOS_IMPLANTACAO_PRESENCA } from '../blocos/presenca/index.ts'
import type { Encaixe } from '../encaixes/tipos.ts'
import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import {
  flexaoGenero,
  ROTULOS_EVENTO_NUCLEO,
  TIPO_EVENTO_IMPLANTACAO_CONCLUIDA,
  type PassoImplantacaoResposta,
  type RespostaConcluirImplantacao,
  type RespostaImplantacao,
} from '../lib/implantacao.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'
import type { PassoImplantacao } from './tipos.ts'

export type {
  ContextoPassoImplantacao,
  ContextoPassoSql,
  PassoImplantacao,
} from './tipos.ts'
export { criarAvaliadorPasso } from './tipos.ts'

// Agregação fora de src/blocos/ para manter zero ciclo entre blocos.
export const PASSOS_IMPLANTACAO_PRODUCAO: readonly PassoImplantacao[] = [
  ...PASSOS_IMPLANTACAO_AGENDA,
  ...PASSOS_IMPLANTACAO_DOCUMENTOS,
  ...PASSOS_IMPLANTACAO_EQUIPE,
  ...PASSOS_IMPLANTACAO_PESSOAS,
  ...PASSOS_IMPLANTACAO_NUCLEO,
  ...PASSOS_IMPLANTACAO_PRESENCA,
].sort((a, b) => (a.ordem !== b.ordem ? a.ordem - b.ordem : a.id.localeCompare(b.id, 'en')))

export interface OpcoesAvaliarImplantacao {
  espacoId: string
  blocosLigados: readonly BlocoId[]
  agora: Date
  t?: FuncaoTradutorTermos
  dataHoje?: string
  passos?: readonly PassoImplantacao[]
}

export async function avaliarImplantacao(
  tx: TransacaoNodePg,
  opcoes: OpcoesAvaliarImplantacao,
): Promise<RespostaImplantacao> {
  const lista = opcoes.passos ?? PASSOS_IMPLANTACAO_PRODUCAO
  const espacoFiltro = { blocosLigados: [...opcoes.blocosLigados] }
  const elegiveis = lista.filter((passo) => blocoLigado(espacoFiltro, passo.bloco))

  if (elegiveis.length === 0) {
    return {
      passos: [],
      concluidos: 0,
      total: 0,
      concluida: false,
      concluidaRegistrada: false,
      concluidaEm: null,
      rotuloConclusao: ROTULOS_EVENTO_NUCLEO[TIPO_EVENTO_IMPLANTACAO_CONCLUIDA],
    }
  }

  const hojeLocalSql = sql.raw('base.hoje_local')
  const projecoesPassos = elegiveis.map((passo, indice) => {
    const condicao = passo.condicaoSql({ espacoId: opcoes.espacoId, hojeLocalSql })
    return sql`(${condicao}) as ${sql.raw(`p_${indice}`)}`
  })
  const consultaPassos = sql.join(projecoesPassos, sql`, `)

  const subconsultaConclusao = sql`(
    select to_char(ev.ocorrido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from public.eventos ev
    where ev.espaco_id = ${opcoes.espacoId}::uuid
      and ev.tipo = ${TIPO_EVENTO_IMPLANTACAO_CONCLUIDA}
    limit 1
  ) as concluida_em`

  const usarEspacoNoSql = !opcoes.t || !opcoes.dataHoje
  const agoraIso = opcoes.agora.toISOString()

  const consultaSql = usarEspacoNoSql
    ? sql`
        with base as (
          select
            e.pacote_id,
            e.dicionario,
            (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
          from public.espacos e
          where e.id = ${opcoes.espacoId}::uuid
        )
        select
          base.pacote_id,
          base.dicionario,
          ${consultaPassos},
          ${subconsultaConclusao}
        from base
      `
    : sql`
        with base as (
          select ${opcoes.dataHoje}::date as hoje_local
        )
        select
          ${consultaPassos},
          ${subconsultaConclusao}
        from base
      `

  const resultado = await tx.execute<Record<string, unknown>>(consultaSql)
  const linha = resultado.rows[0]
  if (!linha) {
    throw new Error('CONTEXTO_INVALIDO')
  }

  const t =
    opcoes.t ??
    criarTradutorDoEspaco({
      pacoteId: typeof linha.pacote_id === 'string' ? linha.pacote_id : undefined,
      dicionario: sanitizarTrocasDicionario(linha.dicionario),
    })

  const passos: PassoImplantacaoResposta[] = elegiveis.map((passo, indice) => {
    const item: PassoImplantacaoResposta = {
      id: passo.id,
      bloco: passo.bloco,
      texto: passo.texto(t),
      motivo: passo.motivo(t),
      concluido: Boolean(linha[`p_${indice}`]),
      link: passo.link,
    }
    if (passo.linkDemo) item.linkDemo = true
    if (passo.orientacao) item.orientacao = passo.orientacao(t)
    return item
  })

  const total = passos.length
  const concluidos = passos.filter((passo) => passo.concluido).length
  const concluida = total > 0 && concluidos === total
  const concluidaEm = typeof linha.concluida_em === 'string' ? linha.concluida_em : null

  return {
    passos,
    concluidos,
    total,
    concluida,
    concluidaRegistrada: concluidaEm !== null,
    concluidaEm,
    rotuloConclusao: ROTULOS_EVENTO_NUCLEO[TIPO_EVENTO_IMPLANTACAO_CONCLUIDA],
  }
}

export async function registrarConclusaoImplantacao(
  tx: TransacaoNodePg,
  opcoes: OpcoesAvaliarImplantacao,
): Promise<RespostaConcluirImplantacao> {
  const avaliacao = await avaliarImplantacao(tx, opcoes)
  if (!avaliacao.concluida) {
    return {
      concluida: false,
      registradaAgora: false,
      jaExistia: avaliacao.concluidaRegistrada,
    }
  }
  if (avaliacao.concluidaRegistrada) {
    return {
      concluida: true,
      registradaAgora: false,
      jaExistia: true,
    }
  }

  const { inserido } = await registrarEventoIdempotente(
    tx,
    { espacoId: opcoes.espacoId },
    {
      tipo: TIPO_EVENTO_IMPLANTACAO_CONCLUIDA,
      pessoaId: null,
      alvoTipo: 'espaco',
      alvoId: opcoes.espacoId,
      dados: {
        totalPassos: avaliacao.total,
        passos: avaliacao.passos.map((passo) => passo.id),
      },
    },
  )

  return {
    concluida: true,
    registradaAgora: inserido,
    jaExistia: !inserido,
  }
}

export function criarEncaixeImplantacao(
  passos: readonly PassoImplantacao[] = PASSOS_IMPLANTACAO_PRODUCAO,
): Encaixe {
  return {
    id: 'nucleo.implantacao',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 10,
    papelMinimo: 'dono',
    async carregar(contexto, parametros) {
      const avaliacao = await avaliarImplantacao(contexto.tx, {
        espacoId: contexto.espacoId,
        blocosLigados: contexto.blocosLigados,
        agora: parametros.agora,
        t: contexto.t,
        dataHoje: contexto.dataHoje,
        passos,
      })

      if (avaliacao.total === 0) return []
      if (avaliacao.concluida) {
        if (!avaliacao.concluidaRegistrada) {
          contexto.sinalizarImplantacaoConcluidaPendente?.()
        }
        return []
      }

      const faltam = avaliacao.total - avaliacao.concluidos
      const espacoComArtigo = contexto.t('espaco', { artigo: true })
      const pronta = flexaoGenero(contexto.t, 'espaco', 'pronto', 'pronta')
      const mensagem =
        faltam === 1
          ? `Falta 1 passo para deixar ${espacoComArtigo} ${pronta} para usar.`
          : `Faltam ${faltam} passos para deixar ${espacoComArtigo} ${pronta} para usar.`

      return [
        {
          id: 'nucleo.implantacao',
          encaixeId: 'nucleo.implantacao',
          bloco: 'nucleo',
          prioridade: 10,
          titulo: `Implantação: ${avaliacao.concluidos} de ${avaliacao.total}`,
          conteudo: {
            tipo: 'texto',
            mensagem,
          },
          acao: {
            rotulo: 'Ver passos da implantação',
            destino: '/implantacao',
          },
        },
      ]
    },
  }
}
