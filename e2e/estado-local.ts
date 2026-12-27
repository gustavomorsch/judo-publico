import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, type Page } from '@playwright/test'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')

/** Caminho e SHA-256 de cada arquivo que o service worker do build guarda para abrir sem rede. */
async function lerArquivosDoApp(): Promise<Record<string, string>> {
  const sw = await readFile(resolve(PASTA_WEB, 'sw.js'), 'utf8')
  const urls = new Set([...sw.matchAll(/url:"([^"]+)"/g)].map((achado) => achado[1]!))
  const arquivos: Record<string, string> = {}
  for (const url of urls) {
    arquivos[`/${url}`] = createHash('sha256').update(await readFile(resolve(PASTA_WEB, url))).digest('hex')
  }
  return arquivos
}

/** Todo o conteúdo dos bancos IndexedDB da origem, em texto. */
export function lerBancosLocais(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const pedir = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolver, rejeitar) => {
        req.onsuccess = () => resolver(req.result)
        req.onerror = () => rejeitar(req.error)
      })
    const conteudo: unknown[] = []
    for (const { name } of await indexedDB.databases()) {
      const db = await pedir(indexedDB.open(name!))
      for (const tabela of db.objectStoreNames) {
        conteudo.push(name, tabela, await pedir(db.transaction(tabela).objectStore(tabela).getAll()))
      }
      db.close()
    }
    return JSON.stringify(conteudo)
  })
}

/**
 * Depois do Sair: nada no IndexedDB nem no armazenamento local, e só o cache de arquivos do app, conferido pelo conteúdo.
 * Com `completo: false`, a instalação ainda não terminou e o cache pode ter só parte dos arquivos.
 */
export async function conferirSoArquivosDoApp(page: Page, { completo }: { completo: boolean }): Promise<void> {
  const estado = await page.evaluate(async () => {
    const arquivos: Record<string, string> = {}
    const nomes = await caches.keys()
    for (const nome of nomes) {
      const cache = await caches.open(nome)
      for (const req of await cache.keys()) {
        const corpo = await (await cache.match(req))!.arrayBuffer()
        const resumo = new Uint8Array(await crypto.subtle.digest('SHA-256', corpo))
        arquivos[new URL(req.url).pathname] = [...resumo].map((b) => b.toString(16).padStart(2, '0')).join('')
      }
    }
    return {
      origem: location.origin,
      bancos: (await indexedDB.databases()).map((b) => b.name),
      local: { ...localStorage },
      sessao: { ...sessionStorage },
      nomes,
      arquivos,
    }
  })
  expect({ bancos: estado.bancos, local: estado.local, sessao: estado.sessao }).toEqual({ bancos: [], local: {}, sessao: {} })
  expect(estado.nomes).toEqual([`workbox-precache-v2-${estado.origem}/`])

  const esperados = await lerArquivosDoApp()
  if (completo) expect(estado.arquivos).toEqual(esperados)
  else expect(esperados).toMatchObject(estado.arquivos)
}
