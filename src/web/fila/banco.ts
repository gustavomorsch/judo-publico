import type { PreparoDia } from '@/lib/preparo-dia'
import { diaNoFuso } from '@/lib/preparo-dia'
import Dexie, { type Table } from 'dexie'
import type { PapelMembro } from '@/blocos/nucleo'
import type { BlocoId, TrocasDicionarioEspaco } from '@/pacotes/tipos'

export const NOME_BANCO_LOCAL = 'rahz-escola-local'
const CHAVE_CONTEXTO_LOCAL = 'contexto_local'

export type SituacaoItemFilaLocal = 'pendente' | 'recusado'

export interface ItemFilaLocal {
  id: string
  tipo: string
  espacoId: string
  usuarioId: string
  dados: Record<string, unknown>
  criadoEm: number
  tentativas: number
  proximaTentativaEm: number
  situacao: SituacaoItemFilaLocal
  codigoRecusa?: string
  mensagemRecusa?: string
}

export interface EspacoAtivoLocal {
  id: string
  nome: string
  papel: PapelMembro
  pacoteId?: string
  pacoteVersao?: string
  blocosLigados?: readonly BlocoId[]
  dicionario?: TrocasDicionarioEspaco
}

export interface ContextoLocalSalvo {
  usuarioId: string
  nome: string
  espacoAtivo: EspacoAtivoLocal | null
  demoBlocos?: boolean
}

interface RegistroMetaLocal {
  chave: string
  valor: unknown
}

export type DiaLocal = PreparoDia

class BancoLocalRahz extends Dexie {
  dias!: Table<DiaLocal, [string, string]>
  fila!: Table<ItemFilaLocal, string>
  meta!: Table<RegistroMetaLocal, string>

  constructor() {
    super(NOME_BANCO_LOCAL)
    // Versão 1 explícita: cards seguintes acrescentam tabelas em version(2) preservando a fila.
    this.version(1).stores({
      fila: 'id, [espacoId+usuarioId+situacao], [usuarioId+situacao], situacao, criadoEm, proximaTentativaEm',
      meta: 'chave',
    })
    this.version(2).stores({ dias: '[usuarioId+espacoId]' })
  }
}

export interface ArmazenamentoFila {
  lerDia(usuarioId: string, espacoId: string): Promise<DiaLocal | null>
  gravarDia(dia: DiaLocal): Promise<void>
  limparDias(): Promise<void>
  inserirItem(item: ItemFilaLocal): Promise<void>
  atualizarItem(id: string, mudancas: Partial<ItemFilaLocal>): Promise<void>
  removerItens(ids: string[]): Promise<void>
  listarItensPorUsuario(usuarioId: string): Promise<ItemFilaLocal[]>
  listarTodosItens(): Promise<ItemFilaLocal[]>
  lerMeta<T>(chave: string): Promise<T | null>
  gravarMeta(chave: string, valor: unknown): Promise<void>
  removerMeta(chave: string): Promise<void>
  fechar(): Promise<void>
}

function criarArmazenamentoMemoria(): ArmazenamentoFila {
  const itens = new Map<string, ItemFilaLocal>()
  const metas = new Map<string, unknown>()
  const dias = new Map<string, DiaLocal>()
  return {
    async lerDia(usuarioId, espacoId) { return dias.get(`${usuarioId}:${espacoId}`) ?? null },
    async gravarDia(dia) {
      const ctx = metas.get(CHAVE_CONTEXTO_LOCAL) as ContextoLocalSalvo | undefined
      if (ctx?.usuarioId === dia.usuarioId && ctx.espacoAtivo?.id === dia.espacoId) dias.set(`${dia.usuarioId}:${dia.espacoId}`, dia)
    },
    async limparDias() { dias.clear() },
    async inserirItem(item) {
      itens.set(item.id, { ...item })
    },
    async atualizarItem(id, mudancas) {
      const atual = itens.get(id)
      if (atual) {
        itens.set(id, { ...atual, ...mudancas })
      }
    },
    async removerItens(ids) {
      for (const id of ids) itens.delete(id)
    },
    async listarItensPorUsuario(usuarioId) {
      return [...itens.values()]
        .filter((item) => item.usuarioId === usuarioId)
        .sort((a, b) => a.criadoEm - b.criadoEm || a.id.localeCompare(b.id))
    },
    async listarTodosItens() {
      return [...itens.values()].sort((a, b) => a.criadoEm - b.criadoEm || a.id.localeCompare(b.id))
    },
    async lerMeta<T>(chave: string) {
      return metas.has(chave) ? (metas.get(chave) as T) : null
    },
    async gravarMeta(chave, valor) {
      if (chave === CHAVE_CONTEXTO_LOCAL) {
        const antes = metas.get(chave) as ContextoLocalSalvo | undefined
        const depois = valor as ContextoLocalSalvo
        if (antes?.usuarioId !== depois.usuarioId || antes?.espacoAtivo?.id !== depois.espacoAtivo?.id) dias.clear()
      }
      metas.set(chave, valor)
    },
    async removerMeta(chave) {
      if (chave === CHAVE_CONTEXTO_LOCAL) dias.clear()
      metas.delete(chave)
    },
    async fechar() {
      itens.clear()
      metas.clear()
      dias.clear()
    },
  }
}

function criarArmazenamentoDexie(): ArmazenamentoFila {
  const db = new BancoLocalRahz()
  return {
    async lerDia(usuarioId, espacoId) { return (await db.dias.get([usuarioId, espacoId])) ?? null },
    async gravarDia(dia) {
      await db.transaction('rw', db.meta, db.dias, async () => {
        const ctx = (await db.meta.get(CHAVE_CONTEXTO_LOCAL))?.valor as ContextoLocalSalvo | undefined
        if (ctx?.usuarioId === dia.usuarioId && ctx.espacoAtivo?.id === dia.espacoId) await db.dias.put(dia)
      })
    },
    async limparDias() { await db.dias.clear() },
    async inserirItem(item) {
      await db.fila.put(item)
    },
    async atualizarItem(id, mudancas) {
      await db.fila.update(id, mudancas)
    },
    async removerItens(ids) {
      if (ids.length === 0) return
      await db.fila.bulkDelete(ids)
    },
    async listarItensPorUsuario(usuarioId) {
      const lista = await db.fila.where('[usuarioId+situacao]').between([usuarioId, Dexie.minKey], [usuarioId, Dexie.maxKey]).toArray()
      return lista.sort((a, b) => a.criadoEm - b.criadoEm || a.id.localeCompare(b.id))
    },
    async listarTodosItens() {
      const lista = await db.fila.toArray()
      return lista.sort((a, b) => a.criadoEm - b.criadoEm || a.id.localeCompare(b.id))
    },
    async lerMeta<T>(chave: string) {
      const registro = await db.meta.get(chave)
      return registro ? (registro.valor as T) : null
    },
    async gravarMeta(chave, valor) {
      await db.transaction('rw', db.meta, db.dias, async () => {
        if (chave === CHAVE_CONTEXTO_LOCAL) {
          const antes = (await db.meta.get(chave))?.valor as ContextoLocalSalvo | undefined
          const depois = valor as ContextoLocalSalvo
          if (antes?.usuarioId !== depois.usuarioId || antes?.espacoAtivo?.id !== depois.espacoAtivo?.id) await db.dias.clear()
        }
        await db.meta.put({ chave, valor })
      })
    },
    async removerMeta(chave) {
      await db.transaction('rw', db.meta, db.dias, async () => {
        if (chave === CHAVE_CONTEXTO_LOCAL) await db.dias.clear()
        await db.meta.delete(chave)
      })
    },
    async fechar() {
      db.close()
    },
  }
}

let armazenamentoAtivo: ArmazenamentoFila | null = null
let persistenciaSolicitada = false

export function obterArmazenamentoFila(): ArmazenamentoFila {
  if (!armazenamentoAtivo) {
    const temIndexedDbCompleto =
      typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function'
    armazenamentoAtivo = temIndexedDbCompleto
      ? criarArmazenamentoDexie()
      : criarArmazenamentoMemoria()
  }
  return armazenamentoAtivo
}

export function definirArmazenamentoFilaParaTeste(armazenamento: ArmazenamentoFila | null): void {
  armazenamentoAtivo = armazenamento
  persistenciaSolicitada = false
}

export async function fecharBancoLocal(): Promise<void> {
  if (armazenamentoAtivo) {
    const atual = armazenamentoAtivo
    armazenamentoAtivo = null
    try {
      await atual.fechar()
    } catch {
      // Ignora erro ao fechar conexão já encerrada.
    }
  }
  persistenciaSolicitada = false
}

export async function pedirArmazenamentoPersistente(): Promise<boolean> {
  if (persistenciaSolicitada) return false
  persistenciaSolicitada = true
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist()
    }
  } catch {
    // Alguns navegadores recusam ou restringem persist().
  }
  return false
}

export async function lerContextoLocal(): Promise<ContextoLocalSalvo | null> {
  try {
    return await obterArmazenamentoFila().lerMeta<ContextoLocalSalvo>(CHAVE_CONTEXTO_LOCAL)
  } catch {
    return null
  }
}

export async function salvarSessaoLocal(usuario: { id: string; nome: string }): Promise<void> {
  try {
    const atual = await lerContextoLocal()
    const espacoAtivo = atual && atual.usuarioId === usuario.id ? atual.espacoAtivo : null
    await obterArmazenamentoFila().gravarMeta(CHAVE_CONTEXTO_LOCAL, {
      usuarioId: usuario.id,
      nome: usuario.nome,
      espacoAtivo,
      ...(atual?.usuarioId === usuario.id && atual.demoBlocos !== undefined ? { demoBlocos: atual.demoBlocos } : {}),
    } satisfies ContextoLocalSalvo)
  } catch {
    // Falha de armazenamento local não impede uso online.
  }
}

export async function salvarEspacoAtivoLocal(
  usuario: { id: string; nome: string },
  espaco: EspacoAtivoLocal | null,
  demoBlocos?: boolean,
): Promise<void> {
  try {
    await obterArmazenamentoFila().gravarMeta(CHAVE_CONTEXTO_LOCAL, {
      usuarioId: usuario.id,
      nome: usuario.nome,
      ...(demoBlocos !== undefined ? { demoBlocos: demoBlocos === true } : {}),
      espacoAtivo: espaco ? {
        id: espaco.id,
        nome: espaco.nome,
        papel: espaco.papel,
        ...(espaco.pacoteId !== undefined ? { pacoteId: espaco.pacoteId } : {}),
        ...(espaco.pacoteVersao !== undefined ? { pacoteVersao: espaco.pacoteVersao } : {}),
        ...(espaco.blocosLigados !== undefined ? { blocosLigados: [...espaco.blocosLigados] } : {}),
        ...(espaco.dicionario !== undefined ? { dicionario: { ...espaco.dicionario } } : {}),
      } : null,
    } satisfies ContextoLocalSalvo)
  } catch {
    // Falha de armazenamento local não impede uso online.
  }
}

// Sessão vencida (401) apaga apenas o contexto_local; a tabela fila permanece intacta.
export async function limparContextoLocal(): Promise<void> {
  try {
    await obterArmazenamentoFila().removerMeta(CHAVE_CONTEXTO_LOCAL)
  } catch {
    // Ignora falha de armazenamento local.
  }
}

export async function limparEspacoAtivoLocal(): Promise<void> {
  try {
    const atual = await lerContextoLocal()
    if (!atual) return
    await obterArmazenamentoFila().gravarMeta(CHAVE_CONTEXTO_LOCAL, {
      ...atual,
      espacoAtivo: null,
    } satisfies ContextoLocalSalvo)
  } catch {
    // Ignora falha de armazenamento local.
  }
}

export async function lerUltimoEnvioLocal(espacoId: string): Promise<number | null> {
  try {
    return await obterArmazenamentoFila().lerMeta<number>(`ultimo_envio:${espacoId}`)
  } catch {
    return null
  }
}

export async function salvarUltimoEnvioLocal(espacoId: string, momentoMs: number): Promise<void> {
  try {
    await obterArmazenamentoFila().gravarMeta(`ultimo_envio:${espacoId}`, momentoMs)
  } catch {
    // Ignora falha de armazenamento local.
  }
}

export function criarArmazenamentoFilaEmMemoriaParaTeste(): ArmazenamentoFila {
  return criarArmazenamentoMemoria()
}

// A expiração nunca toca na fila. A data civil sempre usa o fuso salvo do espaço.
export async function lerDiaLocal(espacoId: string, agora = new Date()): Promise<DiaLocal | null> {
  const armazenamento = obterArmazenamentoFila()
  const contexto = await lerContextoLocal()
  if (!contexto || contexto.espacoAtivo?.id !== espacoId) return null
  const dia = await armazenamento.lerDia(contexto.usuarioId, espacoId)
  if (!dia) return null
  if (dia.dia !== diaNoFuso(dia.fuso, agora)) {
    await armazenamento.limparDias()
    return null
  }
  return dia
}

export async function salvarDiaLocal(espacoId: string, usuarioId: string, dados: PreparoDia): Promise<void> {
  await obterArmazenamentoFila().gravarDia({ ...dados, usuarioId, espacoId })
}
