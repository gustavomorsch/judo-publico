import { eq, sql } from 'drizzle-orm'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { compromissos, grupos } from '../../src/blocos/agenda/index.ts'
import {
  acordos,
  assinaturas,
  cobrancaItens,
  cobrancas,
  pausas,
  recebimentos,
} from '../../src/blocos/dinheiro/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../../src/blocos/pessoas/index.ts'
import { presencas } from '../../src/blocos/presenca/index.ts'
import type { SituacaoPresenca } from '../../src/lib/presencas.ts'
import type { MotivoSaidaVinculo } from '../../src/pacotes/tipos.ts'
import type { BancoTeste } from '../banco/preparar.ts'

export const HOJE_PAINEL = '2026-11-15'
export const AGORA_PAINEL = new Date('2026-11-15T15:00:00.000Z')

// Espaço A sem vínculo, grupo ativo nem risco do seed: cada teste monta os números de que precisa.
export async function esvaziarEspacoA(banco: BancoTeste) {
  const espacoId = DEMO_IDS.espacoA
  await banco.db.transaction(async (tx) => {
    await tx.delete(acordos).where(eq(acordos.espacoId, espacoId))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, espacoId))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, espacoId))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, espacoId))
    await tx.delete(pausas).where(eq(pausas.espacoId, espacoId))
    await tx.delete(assinaturas).where(eq(assinaturas.espacoId, espacoId))
    await tx.delete(vinculos).where(eq(vinculos.espacoId, espacoId))
    await tx.execute(sql`update public.grupos set fim_em = inicio_em where espaco_id = ${espacoId}::uuid`)
    await tx.execute(sql`delete from public.riscos_financeiros where espaco_id = ${espacoId}::uuid`)
    await tx.execute(sql`delete from public.riscos where espaco_id = ${espacoId}::uuid`)
  })
}

export async function criarGrupo(
  banco: BancoTeste,
  dados: { nome: string; capacidade?: number | null; localId?: string },
) {
  const grupo = { id: gerarId(), localId: dados.localId ?? DEMO_IDS.localA }
  await banco.db.insert(grupos).values({
    ...grupo,
    espacoId: DEMO_IDS.espacoA,
    nome: dados.nome,
    capacidade: dados.capacidade ?? null,
    diasSemana: [1, 3],
    horaInicio: '18:00',
    duracaoMin: 60,
    inicioEm: '2026-01-05',
  })
  return grupo
}
export type GrupoCriado = Awaited<ReturnType<typeof criarGrupo>>

export interface VinculoCriado {
  grupo: GrupoCriado
  de: string
  ate?: string
  motivo?: MotivoSaidaVinculo
}

// Uma pessoa por item, com os vínculos na ordem dada. Devolve os IDs na mesma ordem.
export async function criarPessoas(
  banco: BancoTeste,
  lista: ReadonlyArray<{ nome: string; vinculos: readonly VinculoCriado[] }>,
) {
  const criadas = lista.map((item) => ({ ...item, id: gerarId() }))
  await banco.db.insert(pessoas).values(criadas.map(({ id, nome }) => ({ id, nome, espacoId: DEMO_IDS.espacoA })))
  const linhas = criadas.flatMap((pessoa) =>
    pessoa.vinculos.map((v) => ({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: pessoa.id,
      grupoId: v.grupo.id,
      localId: v.grupo.localId,
      inicioEm: v.de,
      fimEm: v.ate ?? null,
      motivoSaida: v.ate ? (v.motivo ?? 'horario') : null,
    })),
  )
  if (linhas.length > 0) await banco.db.insert(vinculos).values(linhas)
  return criadas.map((pessoa) => pessoa.id)
}

export async function gravarRisco(
  banco: BancoTeste,
  pessoaId: string,
  dados: { frequencia: number; pagamento?: number; calculadoEm?: string },
) {
  const calculadoEm = dados.calculadoEm ?? AGORA_PAINEL.toISOString()
  const sinais = dados.frequencia > 0 ? [{ tipo: 'faltas_seguidas', pontos: dados.frequencia, quantidade: 3 }] : []
  const financeiros = dados.pagamento ? [{ tipo: 'atraso_pagamento', pontos: dados.pagamento, dias: 20 }] : []
  for (const [tabela, pontos, lista] of [
    ['riscos', dados.frequencia, sinais],
    ['riscos_financeiros', dados.pagamento ?? 0, financeiros],
  ] as const) {
    await banco.db.execute(sql`
      insert into public.${sql.identifier(tabela)} (id, espaco_id, pessoa_id, calculado_em, pontos, sinais)
      values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${pessoaId}::uuid, ${calculadoEm}::timestamptz,
        ${pontos}, ${JSON.stringify(lista)}::jsonb)
    `)
  }
}

export async function lancarAula(
  banco: BancoTeste,
  grupo: GrupoCriado,
  dia: string,
  marcas: ReadonlyArray<readonly [pessoaId: string, situacao: SituacaoPresenca]>,
) {
  const compromissoId = gerarId()
  await banco.db.insert(compromissos).values({
    id: compromissoId,
    espacoId: DEMO_IDS.espacoA,
    grupoId: grupo.id,
    localId: grupo.localId,
    dia,
    horaInicio: '10:00',
    duracaoMin: 60,
    tipo: 'extra',
  })
  await banco.db.insert(presencas).values(
    marcas.map(([pessoaId, situacao]) => ({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      compromissoId,
      pessoaId,
      situacao,
      marcadoEm: new Date(`${dia}T14:00:00.000Z`),
    })),
  )
}
