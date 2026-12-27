import { executarRodadaAgendadorNoBanco, type GatilhoAgendador } from '../../servidor/agendador.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { BancoTeste } from '../../../tests/banco/preparar.ts'

export async function criarRodadaAgendador(
  banco: BancoTeste,
  opcoes: {
    gatilho: GatilhoAgendador
    agora: Date
    appUrl?: string
  },
) {
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-agendador-rep4-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_rep4',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    ...(opcoes.appUrl ? { APP_URL: opcoes.appUrl } : {}),
  }
  return executarRodadaAgendadorNoBanco(banco.db, {
    gatilho: opcoes.gatilho,
    agora: opcoes.agora,
    env,
  })
}
