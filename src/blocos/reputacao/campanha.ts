import { eq, sql } from 'drizzle-orm'
import { montarVariaveisModelo } from '../../lib/comunicacao.ts'
import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import {
  RITMO_SEMANAL_CAMPANHA_AVALIACOES,
  type AvaliacoesPorSemanaDto,
  type ResumoCampanhaAvaliacoesDto,
} from '../../lib/reputacao.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  contarMensagensPorOrigemModeloNoBanco,
  contarMensagensPorPrefixoNaDataNoBanco,
  prepararMensagemNoBanco,
} from '../comunicacao/index.ts'
import { espacos, lerConfiguracaoEspacoNoBanco } from '../nucleo/index.ts'
import { diaNoFuso, normalizarTelefoneE164 } from '../pessoas/index.ts'
import { obterConfiguracaoReputacaoNoBanco } from './servico.ts'

export const CHAVE_CAMPANHA_AVALIACAO_PREFIXO = 'reputacao.campanha_avaliacao'
export const MODELO_CAMPANHA_AVALIACAO = 'campanha_avaliacao'
export const LIMITE_SEMANAL_CAMPANHA_AVALIACOES = RITMO_SEMANAL_CAMPANHA_AVALIACOES
const LIMITE_SEMANAS_RESUMO_CAMPANHA = 26

export function chaveIdempotenciaCampanhaAvaliacao(pessoaId: string): string {
  return `${CHAVE_CAMPANHA_AVALIACAO_PREFIXO}:${pessoaId}`
}

export interface ResumoPreparoCampanhaAvaliacoes {
  dataReferencia: string
  candidatosAvaliados: number
  jaPreparadasNaData: number
  mensagensCriadas: number
  mensagensJaExistentes: number
  ignoradasSemTelefone: number
  ignoradasSemTelefoneDestinatariosIds: string[]
  ignoradoSemApelido: boolean
  ignoradoSemEnderecoPublico: boolean
}

type CandidatoCampanhaLinha = {
  destinatario_id: string
  destinatario_nome: string
  destinatario_telefone: string | null
  ultima_saida: string
}

function normalizarOrigemUrl(origemBruta: string | undefined): string | null {
  if (!origemBruta) return null
  const limpa = origemBruta.trim().replace(/\/+$/g, '')
  if (!limpa) return null
  try {
    const parsed = new URL(limpa)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password || !parsed.host) return null
    return parsed.origin
  } catch {
    return null
  }
}

function registrarAvisoCampanha(
  codigo: string,
  espacoId: string,
  destinatarioId?: string,
): void {
  const payload: Record<string, string> = {
    rota: 'agendador',
    codigo,
    espacoId,
  }
  if (destinatarioId) payload.destinatarioId = destinatarioId
  console.warn(JSON.stringify(payload))
}

// Rotina semanal de segunda-feira (REP.4), executada sob app_sistema no espaço ativo.
// Prepara até 15 mensagens no envio assistido (COM.2) com o link geral para ex-clientes com telefone,
// ordenados da saída mais recente para a mais antiga, sem duplicar por destinatário e sem passar de 15 na mesma segunda.
export async function prepararCampanhaAvaliacoesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    agora?: Date
    dataReferencia?: string
    origemUrl?: string
    limiteSemanal?: number
  } = {},
): Promise<ResumoPreparoCampanhaAvaliacoes> {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) {
    throw new RangeError('Data de referência inválida para campanha de avaliações.')
  }

  const agora = opcoes.agora ?? new Date()
  const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  const dataReferencia = opcoes.dataReferencia ?? diaNoFuso(agora, configEspaco.fuso)
  const limiteSemanal = Math.max(
    Math.trunc(opcoes.limiteSemanal ?? LIMITE_SEMANAL_CAMPANHA_AVALIACOES),
    1,
  )

  const resumo: ResumoPreparoCampanhaAvaliacoes = {
    dataReferencia,
    candidatosAvaliados: 0,
    jaPreparadasNaData: 0,
    mensagensCriadas: 0,
    mensagensJaExistentes: 0,
    ignoradasSemTelefone: 0,
    ignoradasSemTelefoneDestinatariosIds: [],
    ignoradoSemApelido: false,
    ignoradoSemEnderecoPublico: false,
  }

  if (!configEspaco.blocosLigados.includes('pessoas')) {
    return resumo
  }

  const configReputacao = await obterConfiguracaoReputacaoNoBanco(tx, espacoId)
  if (!configReputacao.caminhoLinkGeral) {
    resumo.ignoradoSemApelido = true
    registrarAvisoCampanha('CAMPANHA_AVALIACOES_SEM_APELIDO', espacoId)
    return resumo
  }

  const origemUrl = normalizarOrigemUrl(opcoes.origemUrl)
  if (!origemUrl) {
    resumo.ignoradoSemEnderecoPublico = true
    registrarAvisoCampanha('CAMPANHA_AVALIACOES_SEM_ENDERECO_PUBLICO', espacoId)
    return resumo
  }

  const limiteEfetivo = Math.min(limiteSemanal, LIMITE_SEMANAL_CAMPANHA_AVALIACOES)

  // A função SQL adquire trava transacional por espaço e já aplica o teto de 15 na data local.
  const consulta = await tx.execute<CandidatoCampanhaLinha>(sql`
    select
      destinatario_id::text as destinatario_id,
      destinatario_nome,
      destinatario_telefone,
      to_char(ultima_saida, 'YYYY-MM-DD') as ultima_saida
    from privado.ex_clientes_campanha_avaliacao_sistema(
      ${dataReferencia}::date,
      ${limiteEfetivo}::integer
    )
  `)

  const jaPreparadasNaData = await contarMensagensPorPrefixoNaDataNoBanco(tx, espacoId, {
    prefixoChave: `${CHAVE_CAMPANHA_AVALIACAO_PREFIXO}:`,
    dataLocal: dataReferencia,
    fuso: configEspaco.fuso,
  })
  resumo.jaPreparadasNaData = jaPreparadasNaData

  const vagasRestantes = Math.max(0, limiteEfetivo - jaPreparadasNaData)
  if (vagasRestantes === 0 || consulta.rows.length === 0) {
    return resumo
  }

  const urlLinkGeral = `${origemUrl}${configReputacao.caminhoLinkGeral}`

  for (const candidato of consulta.rows) {
    if (resumo.mensagensCriadas >= vagasRestantes) {
      break
    }

    resumo.candidatosAvaliados += 1
    const telefoneNormalizado = candidato.destinatario_telefone
      ? normalizarTelefoneE164(candidato.destinatario_telefone)
      : null

    if (!telefoneNormalizado || !gerarLinkWhatsApp(telefoneNormalizado)) {
      resumo.ignoradasSemTelefone += 1
      resumo.ignoradasSemTelefoneDestinatariosIds.push(candidato.destinatario_id)
      registrarAvisoCampanha(
        'CAMPANHA_AVALIACOES_SEM_TELEFONE',
        espacoId,
        candidato.destinatario_id,
      )
      continue
    }

    const resultado = await prepararMensagemNoBanco(
      tx,
      { espacoId },
      {
        pessoaId: candidato.destinatario_id,
        modelo: MODELO_CAMPANHA_AVALIACAO,
        variaveis: montarVariaveisModelo({
          contatoRelacionado: extrairPrimeiroNome(candidato.destinatario_nome),
          link: urlLinkGeral,
        }),
        origem: { bloco: 'reputacao', id: null },
        chave: chaveIdempotenciaCampanhaAvaliacao(candidato.destinatario_id),
      },
      { modo: 'sistema', agora: () => agora },
    )

    if (!resultado.ok) {
      if (resultado.code === 'SEM_TELEFONE') {
        resumo.ignoradasSemTelefone += 1
        resumo.ignoradasSemTelefoneDestinatariosIds.push(candidato.destinatario_id)
        registrarAvisoCampanha(
          'CAMPANHA_AVALIACOES_SEM_TELEFONE',
          espacoId,
          candidato.destinatario_id,
        )
      } else {
        registrarAvisoCampanha(
          `CAMPANHA_AVALIACOES_${resultado.code}`,
          espacoId,
          candidato.destinatario_id,
        )
      }
      continue
    }

    if (resultado.dados.criada) {
      resumo.mensagensCriadas += 1
    } else {
      resumo.mensagensJaExistentes += 1
    }
  }

  return resumo
}

// Resumo da tela "Campanha de avaliações" (REP.4): link geral, ritmo sugerido, fila assistida e avaliações por semana.
// Restrito a dono e rahz na rota e pela RLS de avaliacoes e mensagens.
export async function obterResumoCampanhaAvaliacoesNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
): Promise<ResumoCampanhaAvaliacoesDto> {
  const [espaco] = await tx
    .select({
      nome: espacos.nome,
      fuso: espacos.fuso,
      apelido: espacos.apelido,
      urlAvaliacaoGoogle: espacos.urlAvaliacaoGoogle,
    })
    .from(espacos)
    .where(eq(espacos.id, contexto.espacoId))
    .limit(1)

  if (!espaco) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }

  const [semanasRes, totalRes, filaAssistida] = await Promise.all([
    tx.execute<{ semana_inicio: string; semana_fim: string; total: number }>(sql`
      select
        to_char(date_trunc('week', a.respondido_em at time zone ${espaco.fuso})::date, 'YYYY-MM-DD') as semana_inicio,
        to_char((date_trunc('week', a.respondido_em at time zone ${espaco.fuso})::date + 6), 'YYYY-MM-DD') as semana_fim,
        count(*)::int as total
      from public.avaliacoes a
      where a.espaco_id = ${contexto.espacoId}::uuid
        and a.pedido_id is null
      group by 1, 2
      order by 1 desc
      limit ${LIMITE_SEMANAS_RESUMO_CAMPANHA}
    `),
    tx.execute<{ total: number }>(sql`
      select count(*)::int as total
      from public.avaliacoes a
      where a.espaco_id = ${contexto.espacoId}::uuid
        and a.pedido_id is null
    `),
    contarMensagensPorOrigemModeloNoBanco(tx, contexto.espacoId, {
      origemBloco: 'reputacao',
      modeloChave: MODELO_CAMPANHA_AVALIACAO,
    }),
  ])

  const avaliacoesPorSemana: AvaliacoesPorSemanaDto[] = semanasRes.rows.map((linha) => ({
    semanaInicio: linha.semana_inicio,
    semanaFim: linha.semana_fim,
    total: Number(linha.total ?? 0),
  }))

  return {
    fuso: espaco.fuso,
    escolaNome: espaco.nome,
    apelido: espaco.apelido,
    caminhoLinkGeral: espaco.apelido ? `/e/${espaco.apelido}/avaliar` : null,
    urlAvaliacaoGoogle: espaco.urlAvaliacaoGoogle,
    ritmoSemanalSugerido: LIMITE_SEMANAL_CAMPANHA_AVALIACOES,
    totalAvaliacoesLinkGeral: Number(totalRes.rows[0]?.total ?? 0),
    avaliacoesPorSemana,
    filaAssistida,
  }
}
