// Fonte de exemplo usada exclusivamente em testes (ATD.4): nunca entra em FONTES_PENDENTES_PRODUCAO.
import { sql } from 'drizzle-orm'
import type { FontePendentes, ItemPendenteBruto } from './tipos.ts'

export interface ItemFontePendentesExemplo {
  id: string
  titulo: string
  tipo: string
  esperandoDesde: Date
  vistoAte?: Date
  linkConversa?: string | null
}

export function criarFontePendentesExemplo(
  itensIniciais: readonly ItemFontePendentesExemplo[],
  opcoes: { id?: string; aoResolver?: (itemId: string) => void } = {},
): FontePendentes {
  const resolvidos = new Set<string>()
  const idFonte = opcoes.id ?? 'exemplo_teste'

  const ativos = (): ItemPendenteBruto[] =>
    itensIniciais
      .filter((item) => !resolvidos.has(item.id))
      .map((item) => ({
        id: item.id,
        titulo: item.titulo,
        tipo: item.tipo,
        esperandoDesde: item.esperandoDesde,
        vistoAte: item.vistoAte ?? item.esperandoDesde,
        linkConversa: item.linkConversa ?? null,
      }))
      .sort(
        (a, b) =>
          a.esperandoDesde.getTime() - b.esperandoDesde.getTime() ||
          a.id.localeCompare(b.id, 'en'),
      )

  return {
    id: idFonte,
    bloco: 'nucleo',
    papelMinimo: 'dono',
    async listar(contexto, parametros) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return ativos().slice(0, parametros.limite)
    },
    async contar(contexto) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return ativos().length
    },
    async resolver(contexto, entrada) {
      if (contexto.papel !== 'dono') {
        return {
          ok: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'Apenas o dono pode resolver pendentes.',
        }
      }
      const existe = itensIniciais.some((item) => item.id === entrada.itemId)
      if (!existe) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Item pendente não encontrado.',
        }
      }
      if (resolvidos.has(entrada.itemId)) {
        return { ok: true, jaResolvido: true }
      }
      resolvidos.add(entrada.itemId)
      opcoes.aoResolver?.(entrada.itemId)
      return { ok: true, jaResolvido: false }
    },
  }
}

export function criarFontePendentesComFalhaSql(id = 'exemplo_falha_sql'): FontePendentes {
  return {
    id,
    bloco: 'nucleo',
    papelMinimo: 'dono',
    async listar(contexto) {
      await contexto.tx.execute(sql`select 1 from public.tabela_inexistente_prova_pendentes`)
      return []
    },
    async contar(contexto) {
      await contexto.tx.execute(sql`select 1 from public.tabela_inexistente_prova_pendentes`)
      return 0
    },
    async resolver() {
      throw new Error('Falha controlada na fonte de teste.')
    },
  }
}
