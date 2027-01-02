import { metas, toquesAcao } from '../../src/blocos/gestao/index.ts'
import { obterDiaIsoNoFuso, somarDiasIso, subtrairDiasIso } from '../../src/lib/dinheiro.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Metas e toques de ação de demonstração nos dois espaços (GES.4 e GES.5):
// No espaço A: meta abaixo do ritmo (pessoas.clientes_ativos), meta no ritmo (dinheiro.em_atraso),
// meta de atendimento (atendimento.respostas_em_24h) e dois toques de ação do dono.
// No espaço B: meta ativa e toque de ação para validação do isolamento entre espaços.
export const seedGestao: SeedBloco = {
  nome: 'gestao',
  async semear(tx, { agora }) {
    const hoje = obterDiaIsoNoFuso(agora, 'America/Sao_Paulo')
    const inicio = subtrairDiasIso(hoje, 30)
    const fim = somarDiasIso(hoje, 90)
    // As metas existem desde o início, para aparecerem no resumo das semanas passadas (GES.6).
    const criadoEm = new Date(agora.getTime() - 30 * 24 * 60 * 60 * 1000)
    const toqueHa2Dias = new Date(agora.getTime() - 2 * 24 * 60 * 60 * 1000)
    const toqueOntem = new Date(agora.getTime() - 24 * 60 * 60 * 1000)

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
          criadoEm,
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
          criadoEm,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: DEMO_IDS.metaRespostas24hA,
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'atendimento.respostas_em_24h',
          inicio,
          fim,
          valorInicial: 75,
          valorAlvo: 90,
          ativa: true,
          criadoEm,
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
          criadoEm,
          criadoPor: DEMO_IDS.donoB,
        },
      ])
      .onConflictDoNothing()

    await tx
      .insert(toquesAcao)
      .values([
        {
          id: DEMO_IDS.toqueAcaoAtrasoA,
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'dinheiro.em_atraso',
          membroId: DEMO_IDS.donoA,
          tocadoEm: toqueHa2Dias,
        },
        {
          id: DEMO_IDS.toqueAcaoFrequenciaA,
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'presenca.frequencia_media',
          membroId: DEMO_IDS.donoA,
          tocadoEm: toqueOntem,
        },
        {
          id: DEMO_IDS.toqueAcaoAtrasoB,
          espacoId: DEMO_IDS.espacoB,
          indicadorId: 'dinheiro.em_atraso',
          membroId: DEMO_IDS.donoB,
          tocadoEm: toqueOntem,
        },
      ])
      .onConflictDoNothing()
  },
}
