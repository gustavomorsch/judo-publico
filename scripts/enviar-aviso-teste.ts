// Envia um aviso assinado (HMAC SHA-256) para POST /webhooks/teste (FUN.9).
// Lê WEBHOOK_TESTE_SEGREDO exclusivamente do ambiente e nunca imprime o segredo nem a assinatura.
//
// Uso:
//   WEBHOOK_TESTE_SEGREDO=... node scripts/enviar-aviso-teste.ts --url https://pr-<n>-rahz-escola-teste.mtdmanagement.workers.dev
//   WEBHOOK_TESTE_SEGREDO=... node scripts/enviar-aviso-teste.ts --url http://127.0.0.1:8787 --id aviso-1 --espaco 019a0000-0000-7000-8000-000000000001
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import {
  assinarCorpoHmacSha256,
  CABECALHO_ASSINATURA_WEBHOOK_TESTE,
} from '../src/servidor/webhooks.ts'
import { DEMO_IDS } from './seed-demo.ts'

const URL_PADRAO = 'http://127.0.0.1:8787/webhooks/teste'
const TIMEOUT_PADRAO_MS = 10_000
const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface OpcoesEnvioAvisoTeste {
  url: string
  segredo: string
  espacoId?: string
  idExterno?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface ResultadoEnvioAvisoTeste {
  url: string
  idExterno: string
  espacoId: string
  status: number
  duracaoMs: number
  ok: boolean
}

export function normalizarUrlWebhookTeste(entrada: string): string {
  const url = new URL(entrada.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('URL inválida: use http:// ou https://.')
  }
  const caminho = url.pathname.replace(/\/+$/, '')
  if (!caminho || caminho === '') {
    url.pathname = '/webhooks/teste'
  } else if (!caminho.endsWith('/webhooks/teste')) {
    url.pathname = `${caminho}/webhooks/teste`
  }
  return url.toString()
}

export async function enviarAvisoTeste(
  opcoes: OpcoesEnvioAvisoTeste,
): Promise<ResultadoEnvioAvisoTeste> {
  const segredo = opcoes.segredo.trim()
  if (!segredo) {
    throw new Error('Defina WEBHOOK_TESTE_SEGREDO no ambiente.')
  }

  const destino = normalizarUrlWebhookTeste(opcoes.url)
  const espacoId = (opcoes.espacoId ?? DEMO_IDS.espacoA).trim()
  if (!PADRAO_UUID.test(espacoId)) {
    throw new Error('Identificador de espaço inválido (esperado UUID).')
  }

  const idExterno = (opcoes.idExterno ?? gerarId()).trim()
  if (!idExterno || idExterno.length > 200) {
    throw new Error('Identificador externo inválido (1 a 200 caracteres).')
  }

  const timeoutMs = Math.max(100, Math.trunc(opcoes.timeoutMs ?? TIMEOUT_PADRAO_MS))
  const corpoTexto = JSON.stringify({
    id: idExterno,
    espacoId,
    tipo: 'teste.aviso',
    enviadoEm: new Date().toISOString(),
  })
  const corpoBytes = new TextEncoder().encode(corpoTexto)
  const assinatura = await assinarCorpoHmacSha256(segredo, corpoBytes)

  const inicio = performance.now()
  const fetchFn = opcoes.fetchImpl ?? fetch
  const resposta = await fetchFn(destino, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [CABECALHO_ASSINATURA_WEBHOOK_TESTE]: assinatura,
    },
    body: corpoTexto,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const duracaoMs = Math.round(performance.now() - inicio)

  return {
    url: destino,
    idExterno,
    espacoId,
    status: resposta.status,
    duracaoMs,
    ok: resposta.ok,
  }
}

function interpretarArgumentos(argv: ReadonlyArray<string>): {
  url: string
  espacoId?: string
  idExterno?: string
  timeoutMs?: number
} {
  let url = process.env.WEBHOOK_URL?.trim() || URL_PADRAO
  let espacoId: string | undefined
  let idExterno: string | undefined
  let timeoutMs: number | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const atual = argv[i]
    const proximo = argv[i + 1]
    if (atual === '--url' && proximo) {
      url = proximo
      i += 1
    } else if (atual === '--espaco' && proximo) {
      espacoId = proximo
      i += 1
    } else if (atual === '--id' && proximo) {
      idExterno = proximo
      i += 1
    } else if (atual === '--timeout-ms' && proximo) {
      timeoutMs = Number(proximo)
      i += 1
    } else if (atual && !atual.startsWith('--')) {
      url = atual
    }
  }

  return { url, espacoId, idExterno, timeoutMs }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const segredo = process.env.WEBHOOK_TESTE_SEGREDO?.trim() ?? ''
  if (!segredo) {
    process.stderr.write('Defina WEBHOOK_TESTE_SEGREDO no ambiente antes de enviar o aviso.\n')
    process.exit(1)
  }

  try {
    const args = interpretarArgumentos(process.argv.slice(2))
    const resultado = await enviarAvisoTeste({
      url: args.url,
      segredo,
      espacoId: args.espacoId,
      idExterno: args.idExterno,
      timeoutMs: args.timeoutMs,
    })
    process.stdout.write(
      `${JSON.stringify({
        url: resultado.url,
        idExterno: resultado.idExterno,
        espacoId: resultado.espacoId,
        status: resultado.status,
        duracaoMs: resultado.duracaoMs,
      })}\n`,
    )
    if (!resultado.ok) {
      process.exitCode = 1
    }
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : 'Falha ao enviar aviso de teste.'
    process.stderr.write(`Erro ao enviar aviso de teste: ${mensagem}\n`)
    process.exitCode = 1
  }
}
