import { sql } from 'drizzle-orm'
import type { ContextoIndicador, Indicador } from '../../indicadores/tipos.ts'
import type { TipoReconhecidoContato } from '../../lib/atendimento.ts'
import { calcularPercentualInteiro, type PeriodoIndicador } from '../../lib/indicadores.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { listarTelefonesNaoInteressadosAtivosNoBanco } from '../vendas/index.ts'

const VINTE_QUATRO_HORAS_MS = 24 * 60 * 60 * 1000

// Indicador de velocidade de atendimento humano (ATD.4).
// Usa a primeira resposta humana (primeira_resposta_humana_em, com fallback em respondido_humano_em
// para compatibilidade com registros gravados pelo Worker anterior).
// Com `congelar`, resposta, resolução e marca de "Não é interessado" feitas mais de 24 horas depois do último dia do
// período são ignoradas, para o resumo de uma semana passada não mudar (GES.6).
export async function calcularRespostasEm24hNoBanco(
  contexto: ContextoIndicador,
  periodo: PeriodoIndicador,
  { congelar = false }: { congelar?: boolean } = {},
): Promise<number | null> {
  const corte = congelar
    ? sql`((${periodo.proximoMes}::timestamp at time zone ${contexto.fuso}) + interval '24 hours')`
    : sql`null::timestamptz`
  const res = await contexto.tx.execute<{
    telefone: string
    tipo_reconhecido: TipoReconhecidoContato
    recebido_em: string
    ultima_mensagem_em: string
    primeira_resposta_em: string | null
    resolvido_ate: string | null
    resolvido_em: string | null
    corte: string | null
  }>(sql`
    select
      cr.telefone,
      cr.tipo_reconhecido,
      to_char(cr.recebido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as recebido_em,
      to_char(cr.ultima_mensagem_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultima_mensagem_em,
      to_char(
        least(cr.primeira_resposta_humana_em, cr.respondido_humano_em) at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      ) as primeira_resposta_em,
      to_char(cr.resolvido_ate at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as resolvido_ate,
      to_char(cr.resolvido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as resolvido_em,
      to_char(${corte} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as corte
    from public.contatos_recebidos cr
    where cr.espaco_id = ${contexto.espacoId}::uuid
      and cr.recebido_em >= (${periodo.inicio}::timestamp at time zone ${contexto.fuso})
      and cr.recebido_em < (${periodo.proximoMes}::timestamp at time zone ${contexto.fuso})
      and cr.recebido_em <= ${contexto.agora.toISOString()}::timestamptz
  `)

  if (res.rows.length === 0) return null

  const corteMs = res.rows[0]!.corte ? Date.parse(res.rows[0]!.corte) : null
  const agoraMs = Math.min(contexto.agora.getTime(), corteMs ?? Infinity)
  // O que aconteceu depois do corte ainda não tinha acontecido.
  const lerMomento = (valor: string | null) => {
    const ms = valor ? Date.parse(valor) : null
    return ms !== null && corteMs !== null && ms > corteMs ? null : ms
  }

  const telefonesDesconhecidos = res.rows
    .filter((linha) => linha.tipo_reconhecido === 'desconhecido')
    .map((linha) => linha.telefone)
  const naoInteressados =
    telefonesDesconhecidos.length > 0
      ? await listarTelefonesNaoInteressadosAtivosNoBanco(
          contexto.tx,
          contexto.espacoId,
          telefonesDesconhecidos,
          corteMs === null ? undefined : new Date(corteMs),
        )
      : new Set<string>()

  let numerador = 0
  let denominador = 0

  for (const linha of res.rows) {
    if (
      linha.tipo_reconhecido === 'desconhecido' &&
      naoInteressados.has(telefoneWhatsappCanonico(linha.telefone))
    ) {
      continue
    }

    const recebidoMs = Date.parse(linha.recebido_em)
    const ultimaMsgMs = Date.parse(linha.ultima_mensagem_em)
    const primeiraRespostaMs = lerMomento(linha.primeira_resposta_em)
    const resolvidoAteMs =
      linha.resolvido_ate && lerMomento(linha.resolvido_em) !== null ? Date.parse(linha.resolvido_ate) : null

    if (primeiraRespostaMs !== null) {
      denominador += 1
      if (primeiraRespostaMs - recebidoMs <= VINTE_QUATRO_HORAS_MS) {
        numerador += 1
      }
      continue
    }

    // Resolvido sem resposta humana fica fora da conta enquanto resolvido_ate cobrir ultima_mensagem_em.
    if (resolvidoAteMs !== null && resolvidoAteMs >= ultimaMsgMs) {
      continue
    }

    // Sem resposta: entra na base apenas depois de 24 horas completas.
    if (agoraMs - recebidoMs >= VINTE_QUATRO_HORAS_MS) {
      denominador += 1
    }
  }

  return calcularPercentualInteiro(numerador, denominador)
}

export const INDICADORES_ATENDIMENTO: readonly Indicador[] = [
  {
    id: 'atendimento.respostas_em_24h',
    bloco: 'nucleo',
    nome: () => 'Contatos com resposta humana em até 24 horas',
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    calcular: (contexto, periodo) => calcularRespostasEm24hNoBanco(contexto, periodo),
  },
]
