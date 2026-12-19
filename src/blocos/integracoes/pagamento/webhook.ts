import type { Bindings } from '../../../servidor/bindings.ts'
import type {
  ContextoProcessamentoWebhook,
  DefinicaoOrigemWebhook,
} from '../../../servidor/webhooks.ts'
import { ErroTarefaCodigo } from '../../nucleo/index.ts'
import { PROVEDOR_PAGAMENTO_FALSO } from './falso.ts'
import type { AvisoPagamentoTraduzido, ProvedorPagamento } from './porta.ts'

export const NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO = 'pagamento-falso'
export const TIPO_TAREFA_WEBHOOK_PAGAMENTO_FALSO = `webhook.${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`

export interface ContextoAvisoPagamentoRecebido {
  webhook: ContextoProcessamentoWebhook
  traduzido: AvisoPagamentoTraduzido
}

export interface OpcoesOrigemWebhookPagamento {
  nomeOrigem: string
  provedor: ProvedorPagamento
  ativaNoAmbiente?: (ambiente: string | undefined) => boolean
  obterSegredo: (env: Bindings | undefined) => string | undefined
  // Na INT.1 o aviso é validado e traduzido sem baixar cobrança; a INT.3 liga o processamento financeiro aqui.
  aoTraduzirAviso?: (ctx: ContextoAvisoPagamentoRecebido) => Promise<void> | void
}

function ehAmbienteDesenvolvimentoOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export function criarOrigemWebhookPagamento(
  opcoes: OpcoesOrigemWebhookPagamento,
): DefinicaoOrigemWebhook {
  return {
    nome: opcoes.nomeOrigem,
    ativaNoAmbiente: opcoes.ativaNoAmbiente,
    obterSegredo: opcoes.obterSegredo,
    conferirAssinatura: ({ segredo, corpoBruto, headers }) =>
      opcoes.provedor.conferirAviso({ segredo, corpoBruto, headers }),
    idExterno: (corpo) => opcoes.provedor.traduzirAviso(corpo)?.idEventoExterno ?? null,
    identificarEspaco: (corpo) => opcoes.provedor.traduzirAviso(corpo)?.espacoId ?? null,
    processar: async (ctx) => {
      if (!ctx.aviso.corpo || typeof ctx.aviso.corpo !== 'object' || Array.isArray(ctx.aviso.corpo)) {
        throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')
      }
      const traduzido = opcoes.provedor.traduzirAviso(ctx.aviso.corpo)
      if (!traduzido) {
        throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')
      }
      if (opcoes.aoTraduzirAviso) {
        await opcoes.aoTraduzirAviso({ webhook: ctx, traduzido })
      }
    },
  }
}

export function criarOrigemWebhookPagamentoFalso(
  aoTraduzirAviso?: (ctx: ContextoAvisoPagamentoRecebido) => Promise<void> | void,
): DefinicaoOrigemWebhook {
  return criarOrigemWebhookPagamento({
    nomeOrigem: NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
    provedor: PROVEDOR_PAGAMENTO_FALSO,
    ativaNoAmbiente: ehAmbienteDesenvolvimentoOuTeste,
    obterSegredo: (env) => env?.WEBHOOK_TESTE_SEGREDO?.trim() || undefined,
    aoTraduzirAviso,
  })
}
