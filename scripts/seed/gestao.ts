import { metas } from '../../src/blocos/gestao/index.ts'
import { obterDiaIsoNoFuso, somarDiasIso, subtrairDiasIso } from '../../src/lib/dinheiro.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Metas de demonstração nos dois espaços (GES.4):
// No espaço A: 1 meta abaixo do ritmo (pessoas.clientes_ativos, sentido subir)
// e 1 meta no ritmo (dinheiro.em_atraso, sentido descer).
// No espaço B: 1 meta ativa para validação do isolamento entre espaços.
export const seedGestao: SeedBloco = {
  nome: 'gestao',
  async semear(tx, { agora }) {
    const hoje = obterDiaIsoNoFuso(agora, 'America/Sao_Paulo')
    const inicio = subtrairDiasIso(hoje, 30)
    const fim = somarDiasIso(hoje, 90)

    await tx
      .insert(metas)
      .values([
        {
          id: DEMO_IDS.metaAbaixoA,
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'pessoas.clientes_ativos',
          inicio,
          fim,
          valorInicial: 3,
          valorAlvo: 22,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: DEMO_IDS.metaNoRitmoA,
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'dinheiro.em_atraso',
          inicio,
          fim,
          valorInicial: 150_000,
          valorAlvo: 20_000,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: DEMO_IDS.metaB,
          espacoId: DEMO_IDS.espacoB,
          indicadorId: 'pessoas.clientes_ativos',
          inicio,
          fim,
          valorInicial: 1,
          valorAlvo: 10,
          ativa: true,
          criadoPor: DEMO_IDS.donoB,
        },
      ])
      .onConflictDoNothing()
  },
}
