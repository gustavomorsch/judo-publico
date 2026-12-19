import { Hono, type ExecutionContext } from 'hono'
import { z } from 'zod'
import type { Bindings } from '../../servidor/bindings.ts'
import { gerarId } from '../nucleo/index.ts'
import {
  assinarAvisoPagamentoFalso,
  CABECALHO_ASSINATURA_PAGAMENTO_FALSO,
  montarAvisoPagamentoFalso,
  PROVEDOR_PAGAMENTO_FALSO,
  type ProvedorPagamentoFalso,
} from './pagamento/falso.ts'
import { FORMAS_PAGAMENTO_PROVEDOR } from './pagamento/porta.ts'
import { NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO } from './pagamento/webhook.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_ID_EXTERNO = /^[A-Za-z0-9._-]{1,120}$/
const PADRAO_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/

const esquemaCriarCobrancaTeste = z.object({
  espacoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de espaço inválido.'),
  cobrancaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de cobrança inválido.').optional(),
  clienteIdExterno: z.string().trim().regex(PADRAO_ID_EXTERNO, 'Identificador externo do pagador inválido.').optional(),
  valorCentavos: z.number().int().min(1).max(1_000_000_000).default(18_000),
  vencimento: z.string().trim().regex(PADRAO_DATA_ISO, 'Informe o vencimento no formato AAAA-MM-DD.').optional(),
  descricao: z.string().trim().min(1).max(200).default('Cobrança de teste do provedor falso'),
}).strict()

const esquemaPagarCobrancaTeste = z.object({
  espacoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de espaço inválido.'),
  valorRecebidoCentavos: z.number().int().min(1).max(1_000_000_000).default(18_000),
  taxaCentavos: z.number().int().min(0).max(100_000_000).default(0),
  forma: z.enum(FORMAS_PAGAMENTO_PROVEDOR).default('pix'),
  estado: z.enum(['confirmada', 'recebida', 'estornada']).default('recebida'),
  idEvento: z.string().trim().regex(PADRAO_ID_EXTERNO, 'Identificador de evento inválido.').optional(),
  idPagamentoExterno: z
    .string()
    .trim()
    .regex(PADRAO_ID_EXTERNO, 'Identificador externo de pagamento inválido.')
    .optional(),
  data: z.iso.datetime({ offset: true }).optional(),
}).strict()

export type VariaveisRotasRahzTesteIntegracoes = {
  sessao: { usuario: { id: string } }
}

export type DespachanteWebhookInterno = (
  requisicao: Request,
  env: Bindings | undefined,
  executionCtx?: ExecutionContext,
) => Promise<Response>

function ehAmbienteDesenvolvimentoOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

function formatarDetalhesValidacao(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function formatarDataIsoUtc(data: Date): string {
  const ano = String(data.getUTCFullYear()).padStart(4, '0')
  const mes = String(data.getUTCMonth() + 1).padStart(2, '0')
  const dia = String(data.getUTCDate()).padStart(2, '0')
  return `${ano}-${mes}-${dia}`
}

export function criarRotasRahzTesteIntegracoes(dependencias: {
  entregarWebhook: DespachanteWebhookInterno
  provedorFalso?: ProvedorPagamentoFalso
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasRahzTesteIntegracoes }>()
  const provedor = dependencias.provedorFalso ?? PROVEDOR_PAGAMENTO_FALSO
  const agora = dependencias.agora ?? (() => new Date())

  // Operador global da Rahz, somente desenvolvimento e teste; 404 em produção.
  rotas.post('/cobrancas', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    if (!c.get('sessao')?.usuario?.id) {
      return c.json({ error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' } }, 401)
    }

    const corpoBruto = await c.req.json().catch(() => null)
    const validado = esquemaCriarCobrancaTeste.safeParse(corpoBruto)
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Verifique os dados informados.',
            details: formatarDetalhesValidacao(validado.error.issues),
          },
        },
        400,
      )
    }

    const momento = agora()
    const cobrancaId = validado.data.cobrancaId ?? gerarId()
    const vencimento = validado.data.vencimento ?? formatarDataIsoUtc(momento)
    const cobranca = await provedor.criarCobranca({
      espacoId: validado.data.espacoId,
      cobrancaId,
      clienteIdExterno: validado.data.clienteIdExterno ?? `falso_cli_${cobrancaId.slice(0, 8)}`,
      valorCentavos: validado.data.valorCentavos,
      vencimento,
      descricao: validado.data.descricao,
      chaveIdempotencia: cobrancaId,
    })

    return c.json({ cobranca }, 201)
  })

  // Operador global da Rahz, somente desenvolvimento e teste; 404 em produção.
  // Assina o aviso e entrega pelo mesmo pipeline de POST /webhooks/pagamento-falso (FUN.9).
  rotas.post('/pagar/:id', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!ehAmbienteDesenvolvimentoOuTeste(c.env?.AMBIENTE)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    if (!c.get('sessao')?.usuario?.id) {
      return c.json({ error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' } }, 401)
    }

    const idExterno = c.req.param('id').trim()
    if (!PADRAO_ID_EXTERNO.test(idExterno)) {
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Identificador externo de cobrança inválido.' } },
        400,
      )
    }

    const corpoBruto = await c.req.json().catch(() => null)
    const validado = esquemaPagarCobrancaTeste.safeParse(corpoBruto)
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Verifique os dados informados.',
            details: formatarDetalhesValidacao(validado.error.issues),
          },
        },
        400,
      )
    }

    const segredo = c.env?.WEBHOOK_TESTE_SEGREDO?.trim()
    if (!segredo) {
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Segredo do webhook de teste não configurado.' } },
        503,
      )
    }

    const momento = validado.data.data ? new Date(validado.data.data) : agora()
    const idEventoExterno = validado.data.idEvento ?? `evt_falso_${idExterno}_${validado.data.estado}`
    const aviso = montarAvisoPagamentoFalso({
      idEvento: idEventoExterno,
      idExterno,
      ...(validado.data.idPagamentoExterno !== undefined
        ? { idPagamentoExterno: validado.data.idPagamentoExterno }
        : {}),
      espacoId: validado.data.espacoId,
      estado: validado.data.estado,
      valorRecebidoCentavos: validado.data.valorRecebidoCentavos,
      taxaCentavos: validado.data.taxaCentavos,
      data: momento,
      forma: validado.data.forma,
    })

    const assinado = await assinarAvisoPagamentoFalso(segredo, aviso)
    const ipOrigem = c.req.raw.headers.get('CF-Connecting-IP')?.trim() || 'local'
    const requisicaoWebhook = new Request(
      `https://webhook.interno/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': ipOrigem,
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado.assinatura,
        },
        body: assinado.corpoTexto,
      },
    )

    let executionCtx: ExecutionContext | undefined
    try {
      executionCtx = c.executionCtx
    } catch {
      executionCtx = undefined
    }

    const respostaWebhook = await dependencias.entregarWebhook(requisicaoWebhook, c.env, executionCtx)
    if (respostaWebhook.status !== 200) {
      const statusRetorno =
        respostaWebhook.status === 400 ||
        respostaWebhook.status === 401 ||
        respostaWebhook.status === 413 ||
        respostaWebhook.status === 429 ||
        respostaWebhook.status === 503
          ? respostaWebhook.status
          : 503
      return c.json(
        {
          error: {
            code: statusRetorno === 429 ? 'RATE_LIMITED' : 'SERVICO_INDISPONIVEL',
            message: 'Não foi possível entregar o aviso ao webhook de pagamento.',
          },
        },
        statusRetorno,
      )
    }

    return c.json(
      {
        ok: true,
        origem: NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
        idEventoExterno,
        idExterno,
        estado: validado.data.estado,
        webhookStatus: respostaWebhook.status,
      },
      200,
    )
  })

  return rotas
}
