import { uuidv7 } from 'uuidv7'
import { TIPO_FILA_OBSERVACAO } from '@/lib/observacoes'
import {
  lerUltimoEnvioLocal,
  limparContextoLocal,
  obterArmazenamentoFila,
  pedirArmazenamentoPersistente,
  salvarUltimoEnvioLocal,
  type ItemFilaLocal,
} from './banco'

export const LIMITE_LOTE_ENVIO = 50
export const LIMITE_ITEM_PARADO_MS = 24 * 60 * 60 * 1000
const ATRASO_INICIAL_BACKOFF_MS = 5_000
const ATRASO_MAXIMO_BACKOFF_MS = 5 * 60 * 1000
const NOME_TRAVA_ENVIO = 'rahz-fila-envio'

export interface ResumoFila {
  pendentesEspaco: number
  pendentesOutroEspaco: number
  recusadosEspaco: number
  recusadosOutroEspaco: number
  totalNaoEnviadosUsuario: number
  temItemMaisDe24h: boolean
  ultimoEnvioEm: number | null
  proximaTentativaEm: number | null
}

export interface ResultadoEnvioFila {
  aceitos: number
  repetidos: number
  recusados: number
  erroRede: boolean
  sessaoInvalida: boolean
  espacoDivergente: boolean
  semPermissao: boolean
  puladoPorTrava: boolean
}

interface RespostaLoteServidor {
  resultados?: Array<{
    id: string
    situacao: 'aceito' | 'repetido' | 'recusado'
    codigo?: string
    mensagem?: string
  }>
}

let travaEmMemoriaAtiva = false
let fimTravaMemoria: Promise<void> = Promise.resolve()

export function calcularAtrasoBackoffMs(tentativasAposFalha: number): number {
  const expoente = Math.max(0, Math.min(tentativasAposFalha - 1, 10))
  return Math.min(ATRASO_INICIAL_BACKOFF_MS * 2 ** expoente, ATRASO_MAXIMO_BACKOFF_MS)
}

async function executarComTravaExclusiva<T>(
  fn: () => Promise<T>,
  quandoOcupado: () => T,
  aguardar = false,
): Promise<T> {
  if (
    typeof navigator !== 'undefined' &&
    'locks' in navigator &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request(
      NOME_TRAVA_ENVIO,
      { ifAvailable: !aguardar },
      async (lock) => {
        if (!lock) return quandoOcupado()
        return fn()
      },
    )
  }

  while (travaEmMemoriaAtiva) {
    if (!aguardar) return quandoOcupado()
    await fimTravaMemoria
  }
  travaEmMemoriaAtiva = true
  let liberar!: () => void
  fimTravaMemoria = new Promise<void>(resolve => { liberar = resolve })
  try {
    return await fn()
  } finally {
    travaEmMemoriaAtiva = false
    liberar()
  }
}

export async function adicionarNaFila(entrada: {
  tipo: string
  espacoId: string
  usuarioId: string
  dados: Record<string, unknown>
  agora?: number
}): Promise<ItemFilaLocal> {
  void pedirArmazenamentoPersistente()
  const agora = entrada.agora ?? Date.now()
  const item: ItemFilaLocal = {
    id: uuidv7(),
    tipo: entrada.tipo,
    espacoId: entrada.espacoId,
    usuarioId: entrada.usuarioId,
    dados: entrada.dados,
    criadoEm: agora,
    tentativas: 0,
    proximaTentativaEm: agora,
    situacao: 'pendente',
  }
  await obterArmazenamentoFila().inserirItem(item)
  return item
}

export async function resumirFilaLocal(parametros: {
  usuarioId: string
  espacoId: string | null
  agora?: number
}): Promise<{ resumo: ResumoFila; itensEspaco: ItemFilaLocal[] }> {
  const agora = parametros.agora ?? Date.now()
  const itensUsuario = await obterArmazenamentoFila().listarItensPorUsuario(parametros.usuarioId)

  let pendentesEspaco = 0
  let pendentesOutroEspaco = 0
  let recusadosEspaco = 0
  let recusadosOutroEspaco = 0
  let temItemMaisDe24h = false
  let proximaTentativaEm: number | null = null
  const itensEspaco: ItemFilaLocal[] = []

  for (const item of itensUsuario) {
    const mesmoEspaco = parametros.espacoId !== null && item.espacoId === parametros.espacoId
    if (mesmoEspaco) {
      itensEspaco.push(item)
    }

    if (item.situacao === 'pendente') {
      if (agora - item.criadoEm > LIMITE_ITEM_PARADO_MS) {
        temItemMaisDe24h = true
      }
      if (mesmoEspaco) {
        pendentesEspaco += 1
        if (proximaTentativaEm === null || item.proximaTentativaEm < proximaTentativaEm) {
          proximaTentativaEm = item.proximaTentativaEm
        }
      } else {
        pendentesOutroEspaco += 1
      }
    } else if (mesmoEspaco) {
      recusadosEspaco += 1
    } else {
      recusadosOutroEspaco += 1
    }
  }

  const ultimoEnvioEm = parametros.espacoId ? await lerUltimoEnvioLocal(parametros.espacoId) : null

  return {
    resumo: {
      pendentesEspaco,
      pendentesOutroEspaco,
      recusadosEspaco,
      recusadosOutroEspaco,
      totalNaoEnviadosUsuario:
        pendentesEspaco + pendentesOutroEspaco + recusadosEspaco + recusadosOutroEspaco,
      temItemMaisDe24h,
      ultimoEnvioEm,
      proximaTentativaEm,
    },
    itensEspaco,
  }
}

export async function contarItensNaoEnviadosUsuario(usuarioId: string): Promise<number> {
  const itens = await obterArmazenamentoFila().listarItensPorUsuario(usuarioId)
  return itens.length
}

export async function descartarItensRecusadosEspaco(
  usuarioId: string,
  espacoId: string,
): Promise<number> {
  const itens = await obterArmazenamentoFila().listarItensPorUsuario(usuarioId)
  const ids = itens
    .filter((item) => item.espacoId === espacoId && item.situacao === 'recusado')
    .map((item) => item.id)
  await obterArmazenamentoFila().removerItens(ids)
  return ids.length
}

export async function enviarFilaEspaco(parametros: {
  usuarioId: string
  espacoId: string
  forcarAgora?: boolean
  aguardarTrava?: boolean
  agora?: number
  fetchImpl?: typeof fetch
}): Promise<ResultadoEnvioFila> {
  const resultadoVazio = (puladoPorTrava: boolean): ResultadoEnvioFila => ({
    aceitos: 0,
    repetidos: 0,
    recusados: 0,
    erroRede: false,
    sessaoInvalida: false,
    espacoDivergente: false,
    semPermissao: false,
    puladoPorTrava,
  })

  return executarComTravaExclusiva(
    async () => {
      const agora = parametros.agora ?? Date.now()
      const fetchFn = parametros.fetchImpl ?? fetch
      const armazenamento = obterArmazenamentoFila()
      const resultado = resultadoVazio(false)

      const todosUsuario = await armazenamento.listarItensPorUsuario(parametros.usuarioId)
      const elegiveis = todosUsuario.filter(
        (item) =>
          item.espacoId === parametros.espacoId &&
          item.situacao === 'pendente' &&
          (parametros.forcarAgora || item.proximaTentativaEm <= agora),
      )

      if (elegiveis.length === 0) {
        return resultado
      }

      // Agrupa por tipo para enviar em lotes de até LIMITE_LOTE_ENVIO.
      const porTipo = new Map<string, ItemFilaLocal[]>()
      for (const item of elegiveis) {
        const lista = porTipo.get(item.tipo) ?? []
        lista.push(item)
        porTipo.set(item.tipo, lista)
      }

      for (const [tipo, listaTipo] of porTipo.entries()) {
        for (let inicio = 0; inicio < listaTipo.length; inicio += LIMITE_LOTE_ENVIO) {
          const lote = listaTipo.slice(inicio, inicio + LIMITE_LOTE_ENVIO)
          let resposta: Response
          try {
            resposta = await fetchFn(`/api/fila/${encodeURIComponent(tipo)}`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({
                espacoId: parametros.espacoId,
                itens: lote.map((item) => ({
                  id: item.id,
                  criadoEm: new Date(item.criadoEm).toISOString(),
                  dados: item.dados,
                })),
              }),
            })
          } catch {
            // Falha de rede: aplica backoff exponencial sem descartar itens.
            resultado.erroRede = true
            for (const item of lote) {
              const novasTentativas = item.tentativas + 1
              await armazenamento.atualizarItem(item.id, {
                tentativas: novasTentativas,
                proximaTentativaEm: agora + calcularAtrasoBackoffMs(novasTentativas),
              })
            }
            return resultado
          }

          if (resposta.status === 401) {
            // Sessão vencida: apaga só o contexto local, preserva toda a tabela fila.
            await limparContextoLocal()
            resultado.sessaoInvalida = true
            return resultado
          }

          if (resposta.status === 409) {
            resultado.espacoDivergente = true
            return resultado
          }

          if (resposta.status === 403) {
            resultado.semPermissao = true
            return resultado
          }

          if (!resposta.ok) {
            resultado.erroRede = true
            for (const item of lote) {
              const novasTentativas = item.tentativas + 1
              await armazenamento.atualizarItem(item.id, {
                tentativas: novasTentativas,
                proximaTentativaEm: agora + calcularAtrasoBackoffMs(novasTentativas),
              })
            }
            return resultado
          }

          const corpo = (await resposta.json()) as RespostaLoteServidor
          const resultados = corpo.resultados ?? []
          const mapaResultados = new Map(resultados.map((r) => [r.id, r]))
          const idsRemover: string[] = []

          for (const item of lote) {
            const respItem = mapaResultados.get(item.id)
            if (!respItem) continue
            if (respItem.situacao === 'aceito') {
              idsRemover.push(item.id)
              resultado.aceitos += 1
            } else if (respItem.situacao === 'repetido') {
              idsRemover.push(item.id)
              resultado.repetidos += 1
            } else if (respItem.situacao === 'recusado') {
              resultado.recusados += 1
              // PRE.5: texto e marcação de saúde nunca permanecem no IndexedDB após resposta do servidor.
              const dadosAtualizados =
                item.tipo === TIPO_FILA_OBSERVACAO
                  ? {
                      ...(typeof item.dados.pessoaId === 'string' ? { pessoaId: item.dados.pessoaId } : {}),
                      ...(typeof item.dados.compromissoId === 'string'
                        ? { compromissoId: item.dados.compromissoId }
                        : {}),
                    }
                  : item.dados
              await armazenamento.atualizarItem(item.id, {
                situacao: 'recusado',
                dados: dadosAtualizados,
                codigoRecusa: respItem.codigo ?? 'ITEM_RECUSADO',
                mensagemRecusa: respItem.mensagem ?? 'Item não pôde ser registrado.',
              })
            }
          }

          if (idsRemover.length > 0) {
            await armazenamento.removerItens(idsRemover)
            await salvarUltimoEnvioLocal(parametros.espacoId, agora)
          }
        }
      }

      return resultado
    },
    () => resultadoVazio(true),
    parametros.aguardarTrava,
  )
}
