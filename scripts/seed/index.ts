import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { seedAgenda } from './agenda.ts'
import { seedAtendimento } from './atendimento.ts'
import { seedAutomacoes, semearFalhasAutomacoes } from './automacoes.ts'
import { seedComunicacao } from './comunicacao.ts'
import { seedDinheiro } from './dinheiro.ts'
import { seedDocumentos } from './documentos.ts'
import { seedEquipe } from './equipe.ts'
import { seedEventos } from './eventos.ts'
import { seedGestao } from './gestao.ts'
import { seedIntegracoes } from './integracoes.ts'
import { seedNiveis } from './niveis.ts'
import { seedNucleo } from './nucleo.ts'
import { seedPessoas } from './pessoas.ts'
import { seedPresenca } from './presenca.ts'
import { seedReputacao } from './reputacao.ts'
import { seedRetencao } from './retencao.ts'
import { seedVendas } from './vendas.ts'
import {
  DEMO_EMAILS,
  DEMO_IDS,
  MENSAGEM_SEED_BLOQUEADO,
  type ContextoSeedDemo,
  type DbInsercao,
  type OpcoesSeedDemo,
  type SeedBloco,
} from './tipos.ts'

export {
  DEMO_EMAILS,
  DEMO_IDS,
  MENSAGEM_SEED_BLOQUEADO,
  type ContextoSeedDemo,
  type DbInsercao,
  type OpcoesSeedDemo,
  type SeedBloco,
}

// Ordem declarada dos blocos no seed. Um bloco novo entra com 1 arquivo em scripts/seed/ e 1 linha aqui.
export const SEEDS_BLOCOS: readonly SeedBloco[] = [
  seedNucleo,
  seedPessoas,
  seedAgenda,
  seedPresenca,
  seedNiveis,
  seedEquipe,
  seedDocumentos,
  seedComunicacao,
  seedDinheiro,
  seedIntegracoes,
  seedRetencao,
  seedAutomacoes,
  seedGestao,
  seedReputacao,
  seedEventos,
  seedAtendimento,
  seedVendas,
]

export function conferirAmbienteSeed(opcoes: Pick<OpcoesSeedDemo, 'ambiente'> = {}): void {
  if (process.env.NODE_ENV === 'production' || process.env.AMBIENTE === 'producao') {
    throw new Error(MENSAGEM_SEED_BLOQUEADO)
  }
  if ((opcoes.ambiente ?? process.env.AMBIENTE) !== 'teste' && process.env.NODE_ENV !== 'test') {
    throw new Error(MENSAGEM_SEED_BLOQUEADO)
  }
}

export async function semearEspacosDemo(db: DbInsercao, opcoes: OpcoesSeedDemo = {}): Promise<void> {
  conferirAmbienteSeed(opcoes)
  // Fora dos testes sintéticos, esta identificação vem exclusivamente de SEED_EMAIL_OPERADOR,
  // configurada por Gustavo. Não há descoberta nem concessão em escolas reais.
  const emailOperador = opcoes.emailOperador?.trim().toLowerCase() || DEMO_EMAILS.membroAmbos
  if (!z.email().max(254).safeParse(emailOperador).success) {
    throw new Error('Operador de demonstração inválido.')
  }
  const usuarios = [
    { id: DEMO_IDS.donoA, email: DEMO_EMAILS.donoA, nome: 'Mestre Exemplo' },
    { id: DEMO_IDS.equipeA, email: DEMO_EMAILS.equipeA, nome: 'Rodolfo' },
    { id: DEMO_IDS.donoB, email: DEMO_EMAILS.donoB, nome: 'Mestre Filial' },
    { id: DEMO_IDS.equipeB, email: DEMO_EMAILS.equipeB, nome: 'Carlos Filial' },
    { id: DEMO_IDS.membroAmbos, email: emailOperador, nome: 'Operador Rahz' },
    { id: DEMO_IDS.operadorSuporte, email: DEMO_EMAILS.operadorSuporte, nome: 'Suporte Rahz' },
  ]
  if (new Set(usuarios.map((u) => u.email)).size !== usuarios.length) {
    throw new Error('Recusado: colisão de operador.')
  }

  const blocos = opcoes.blocosExtras?.length
    ? [...SEEDS_BLOCOS, ...opcoes.blocosExtras]
    : SEEDS_BLOCOS
  const contexto: ContextoSeedDemo = {
    emailOperador,
    agora: opcoes.agora ?? new Date(),
    momentoSeed: new Date('2026-11-20T12:00:00.000Z'),
  }

  await db.transaction(async (tx) => {
    // Serializa a carga administrativa para a conferência não disputar com outra gravação.
    await tx.execute(sql`lock table auth."user", public.espacos, public.membros in share row exclusive mode`)
    const existentes = await tx.execute<{ id: string; email: string; name: string }>(sql`
      select id, email, name from auth."user" where id in
      (${DEMO_IDS.donoA}::uuid, ${DEMO_IDS.equipeA}::uuid, ${DEMO_IDS.donoB}::uuid, ${DEMO_IDS.equipeB}::uuid, ${DEMO_IDS.membroAmbos}::uuid, ${DEMO_IDS.operadorSuporte}::uuid)
      or email = ${emailOperador}
    `)
    for (const existente of existentes.rows) {
      const esperado = usuarios.find((u) => u.id === existente.id)
      if (!esperado || esperado.email !== existente.email || esperado.nome !== existente.name) {
        throw new Error('Recusado: colisão de identidade de demonstração.')
      }
    }

    const escolas = await tx.execute<{ id: string; nome: string; fuso: string }>(sql`
      select id, nome, fuso from public.espacos where id in (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoB}::uuid)
    `)
    for (const escola of escolas.rows) {
      if (
        escola.nome !== (escola.id === DEMO_IDS.espacoA ? 'Judô Exemplo' : 'Judô Filial Demo') ||
        escola.fuso !== 'America/Sao_Paulo'
      ) {
        throw new Error('Recusado: colisão com espaço não demonstrativo.')
      }
    }

    const rahzAlheio = await tx.execute(sql`
      select usuario_id from public.membros where espaco_id in (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoB}::uuid)
      and papel = 'rahz' and not somente_suporte and usuario_id <> ${DEMO_IDS.membroAmbos}::uuid limit 1
    `)
    if (rahzAlheio.rows.length) {
      throw new Error('Recusado: colisão de vínculo de demonstração.')
    }

    const txInsercao = tx as unknown as DbInsercao
    for (const bloco of blocos) {
      await bloco.semear(txInsercao, contexto)
    }
    for (const bloco of blocos) {
      if (bloco.semearDepois) {
        await bloco.semearDepois(txInsercao, contexto)
      }
    }
    if (opcoes.falhasAutomacoes) await semearFalhasAutomacoes(txInsercao, contexto.agora)
  })
}
