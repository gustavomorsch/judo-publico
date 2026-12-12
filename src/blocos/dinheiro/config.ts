import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { GanchoAoCriarEspaco } from '../../ganchos/tipos.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEvento } from '../nucleo/index.ts'
import { categorias } from './esquema.ts'

const esquemaCategoriasPacote = z.array(z.object({
  chave: z.string().min(1).max(80), nome: z.string().trim().min(1).max(80), tipo: z.enum(['receita', 'despesa']),
}).strict()).max(100)

export function categoriasDoPacote(pacote: Pacote) {
  return esquemaCategoriasPacote.parse(pacote.configuracao.dinheiro?.categorias ?? [])
}

export async function inicializarCategoriasNoBanco(tx: TransacaoNodePg, espacoId: string, pacote: Pacote) {
  const iniciais = categoriasDoPacote(pacote)
  if (!iniciais.length) return
  const inseridas = await tx.insert(categorias).values(iniciais.map((c) => ({
    espacoId, nome: c.nome, tipo: c.tipo, chavePacote: c.chave,
  }))).onConflictDoNothing().returning({ id: categorias.id, tipo: categorias.tipo })
  for (const c of inseridas) {
    await registrarEvento(tx, { espacoId }, {
      tipo: 'dinheiro.categoria_criada', alvoTipo: 'categoria', alvoId: c.id, dados: { tipo: c.tipo },
    })
  }
}

export const aoCriarEspacoDinheiro: GanchoAoCriarEspaco = async (tx, pacote) => {
  const atual = await tx.execute<{ espaco_id: string }>(sql`select current_setting('app.espaco_id') as espaco_id`)
  const espacoId = atual.rows[0]?.espaco_id
  if (!espacoId) throw new Error('Espaço ativo ausente ao gravar as categorias do pacote.')
  await inicializarCategoriasNoBanco(tx, espacoId, pacote)
}
