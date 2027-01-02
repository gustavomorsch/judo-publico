import { sql } from 'drizzle-orm'
import type { CanalResumoSemana } from '../blocos/gestao/index.ts'
import { ErroTarefaCodigo, sanitizarCodigoErroTarefa } from '../blocos/nucleo/index.ts'
import type { Bindings } from './bindings.ts'
import { enviarResumoSemanaEmail, validarRemetente, type FetchEmail } from './email.ts'

function emailConfigurado(env: Bindings | undefined): boolean {
  try {
    validarRemetente(env?.EMAIL_REMETENTE)
    return Boolean(env?.RESEND_API_KEY?.trim())
  } catch {
    return false
  }
}

// Aviso do resumo da semana por e-mail (GES.6).
export function criarCanalEmailResumoSemana(
  env: Bindings | undefined,
  fetchImpl?: FetchEmail,
): CanalResumoSemana {
  return {
    configurado: emailConfigurado(env),
    async obterDestino(tx, usuarioId) {
      const { rows } = await tx.execute<{ email: string | null }>(
        sql`select privado.email_dono_resumo_semana_sistema(${usuarioId}::uuid) as email`,
      )
      return rows[0]?.email ?? null
    },
    async enviar(destino, aviso, chaveIdempotencia) {
      try {
        await enviarResumoSemanaEmail({
          env,
          destinatario: destino,
          chaveIdempotencia,
          ...aviso,
          simulacao: env?.AMBIENTE !== 'producao',
          fetchImpl,
        })
      } catch (erro) {
        // Só o código segue adiante: a mensagem de um erro de rede poderia trazer o endereço.
        const codigo = sanitizarCodigoErroTarefa(erro)
        throw new ErroTarefaCodigo(codigo === 'ERRO_DESCONHECIDO' ? 'RESEND_ERRO' : codigo)
      }
    },
  }
}
