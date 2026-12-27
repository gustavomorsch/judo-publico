import type { Bindings } from '../../../servidor/bindings.ts'
import type {
  ContextoProcessamentoWebhook,
  DefinicaoOrigemWebhook,
} from '../../../servidor/webhooks.ts'
import { processarAvisoPagamentoProvedorNoBanco } from '../../dinheiro/index.ts'
import { OUVINTE_COBRANCA_EVENTOS } from '../../eventos/index.ts'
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
  // Por padrão aplica a baixa automática no bloco dinheiro (INT.3).
  // Adaptadores reais na INT.2 só precisam fornecer provedor.conferirAviso e provedor.traduzirAviso.
  aoTraduzirAviso?: (ctx: ContextoAvisoPagamentoRecebido) => Promise<void> | void
}

export async function processarAvisoPagamentoPadrao(
  ctx: ContextoAvisoPagamentoRecebido,
): Promise<void> {
  if (ctx.traduzido.espacoId !== ctx.webhook.espacoId) {
    throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')
  }
  const resultado = await processarAvisoPagamentoProvedorNoBanco(
    ctx.webhook.tx,
    {
      espacoId: ctx.webhook.espacoId,
      idEventoExterno: ctx.traduzido.idEventoExterno,
      idExterno: ctx.traduzido.idExterno,
      idPagamentoExterno: ctx.traduzido.idPagamentoExterno,
      estado: ctx.traduzido.estado,
      valorRecebidoCentavos: ctx.traduzido.valorRecebidoCentavos,
      taxaCentavos: ctx.traduzido.taxaCentavos,
      data: ctx.traduzido.data,
      forma: ctx.traduzido.forma,
    },
    { agora: ctx.webhook.agora },
  )
  // Taxa de evento paga confirma a inscrição na mesma transação da baixa (DIN.18).
  if (resultado.acao === 'pagamento_recebido' && resultado.situacao === 'paga') {
    await OUVINTE_COBRANCA_EVENTOS.aoPagar(ctx.webhook.tx, { espacoId: ctx.webhook.espacoId }, resultado.cobrancaId)
  }
}

function ehAmbienteDesenvolvimentoOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export function criarOrigemWebhookPagamento(
  opcoes: OpcoesOrigemWebhookPagamento,
): DefinicaoOrigemWebhook {
  const aoTraduzirAviso = opcoes.aoTraduzirAviso ?? processarAvisoPagamentoPadrao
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
      await aoTraduzirAviso({ webhook: ctx, traduzido })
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
