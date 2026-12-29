import { sql } from 'drizzle-orm'
import type { Indicador } from '../../indicadores/tipos.ts'
import { calcularPercentualInteiro } from '../../lib/indicadores.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { listarTelefonesNaoInteressadosAtivosNoBanco } from '../vendas/index.ts'

const VINTE_QUATRO_HORAS_MS = 24 * 60 * 60 * 1000

// Indicador de velocidade de atendimento humano (ATD.4).
// Limitação conhecida herdada do ATD.1: respondido_humano_em guarda apenas a última resposta
// quando a pessoa volta a escrever dentro das 4 horas e o dono responde de novo.
export const INDICADORES_ATENDIMENTO: readonly Indicador[] = [
  {
    id: 'atendimento.respostas_em_24h',
    bloco: 'nucleo',
    nome: () => 'Contatos com resposta humana em até 24 horas',
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const agoraMs = contexto.agora.getTime()
      const res = await contexto.tx.execute<{
        telefone: string
        recebido_em: string
        ultima_mensagem_em: string
        respondido_humano_em: string | null
        resolvido_em: string | null
      }>(sql`
        select
          cr.telefone,
          to_char(cr.recebido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as recebido_em,
          to_char(cr.ultima_mensagem_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultima_mensagem_em,
          to_char(cr.respondido_humano_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as respondido_humano_em,
          to_char(cr.resolvido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as resolvido_em
        from public.contatos_recebidos cr
        where cr.espaco_id = ${contexto.espacoId}::uuid
          and cr.recebido_em >= (${periodo.inicio}::timestamp at time zone ${contexto.fuso})
          and cr.recebido_em < (${periodo.proximoMes}::timestamp at time zone ${contexto.fuso})
          and cr.recebido_em <= ${contexto.agora.toISOString()}::timestamptz
      `)

      if (res.rows.length === 0) return null

      const telefones = res.rows.map((linha) => linha.telefone)
      const naoInteressados = await listarTelefonesNaoInteressadosAtivosNoBanco(
        contexto.tx,
        contexto.espacoId,
        telefones,
      )

      let numerador = 0
      let denominador = 0

      for (const linha of res.rows) {
        if (naoInteressados.has(telefoneWhatsappCanonico(linha.telefone))) continue

        const recebidoMs = Date.parse(linha.recebido_em)
        const ultimaMsgMs = Date.parse(linha.ultima_mensagem_em)
        const respondidoMs = linha.respondido_humano_em ? Date.parse(linha.respondido_humano_em) : null
        const resolvidoMs = linha.resolvido_em ? Date.parse(linha.resolvido_em) : null

        if (respondidoMs !== null) {
          denominador += 1
          if (respondidoMs - recebidoMs <= VINTE_QUATRO_HORAS_MS) {
            numerador += 1
          }
          continue
        }

        // Resolvido sem resposta humana fica fora da conta.
        if (resolvidoMs !== null && resolvidoMs >= ultimaMsgMs) {
          continue
        }

        // Sem resposta: entra na base apenas depois de 24 horas completas.
        if (agoraMs - recebidoMs >= VINTE_QUATRO_HORAS_MS) {
          denominador += 1
        }
      }

      return calcularPercentualInteiro(numerador, denominador)
    },
  },
]
