import { and, eq, inArray } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEventosEmLote } from '../nucleo/index.ts'
import { pessoas, relacoes, vinculos } from './esquema.ts'

export async function consultarContatosImportacao(tx: TransacaoNodePg, espacoId: string, telefones: string[]) {
  if (!telefones.length) return []
  const encontrados = await tx.select({ id: pessoas.id, nome: pessoas.nome, telefone: pessoas.telefone }).from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), inArray(pessoas.telefone, telefones))).limit(1001)
  if (encontrados.length > 1000) throw new Error('IMPORTACAO_MUITOS_CONTATOS')
  return encontrados.flatMap((p) => p.telefone ? [{ ...p, telefone: p.telefone }] : [])
}


export async function gravarPessoasImportacao(tx: TransacaoNodePg, contexto: ContextoSessao, dados: {
  cadastros: (typeof pessoas.$inferInsert)[];
  relacoes: (typeof relacoes.$inferInsert)[];
  vinculos: (typeof vinculos.$inferInsert)[];
}) {
  if (dados.cadastros.length) await tx.insert(pessoas).values(dados.cadastros)
  await tx.insert(relacoes).values(dados.relacoes)
  await tx.insert(vinculos).values(dados.vinculos)
  await registrarEventosEmLote(tx, contexto, [
    ...dados.cadastros.map((p) => ({ tipo: 'pessoa.criada', pessoaId: p.id!, alvoTipo: 'pessoa', alvoId: p.id!, dados: { camposAlterados: ['nome', 'origem'] } })),
    ...dados.vinculos.map((v) => ({ tipo: 'pessoas.vinculo_aberto', pessoaId: v.pessoaId, alvoTipo: 'vinculo', alvoId: v.id!, dados: { grupoId: v.grupoId, localId: v.localId, inicioEm: v.inicioEm } })),
    ...dados.relacoes.map((rel) => ({ tipo: 'pessoas.relacao_criada', pessoaId: rel.pessoaId, alvoTipo: 'relacao', alvoId: rel.id!, dados: { relacionadaId: rel.relacionadaId, tipo: rel.tipo, contatoPrincipal: true, financeiro: false, podeBuscar: false } })),
  ])
}
