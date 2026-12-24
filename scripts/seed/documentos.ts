import { aceites, lerConfiguracaoDocumentosPacote, montarTermosDoPacote, termos, termoVersoes } from '../../src/blocos/documentos/index.ts'
import { vinculos } from '../../src/blocos/pessoas/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Termo de consentimento do pacote nos dois espaços de demonstração, com IDs fixos (o seed roda de novo sem duplicar).
// Clara já aceitou a versão 1 por Gabriel (Davi segue pendente); Carla tem dois filhos pendentes (Ana e Bento);
// no espaço B, Pedro aceitou por Sofia.
export const seedDocumentos: SeedBloco = {
  nome: 'documentos',

  async semear(db) {
    const configuracao = lerConfiguracaoDocumentosPacote(PACOTE_ARTES_MARCIAIS)
    if (!configuracao || configuracao.termos.length !== 4) {
      throw new Error('O seed de documentos espera quatro termos no pacote.')
    }
    const idsA: Record<string, string> = { 'termo:0': DEMO_IDS.termoA, 'versao:0': DEMO_IDS.termoVersaoA1 }
    const idsB: Record<string, string> = { 'termo:0': DEMO_IDS.termoB, 'versao:0': DEMO_IDS.termoVersaoB1 }
    const linhasA = montarTermosDoPacote(DEMO_IDS.espacoA, configuracao, (chave) => idsA[chave] ?? `019a0000-0000-7000-8000-${String(8100 + Number(chave.split(':')[1]) * 2 + (chave.startsWith('versao') ? 1 : 0)).padStart(12, '0')}`)
    const linhasB = montarTermosDoPacote(DEMO_IDS.espacoB, configuracao, (chave) => idsB[chave] ?? `019a0000-0000-7000-8000-${String(8200 + Number(chave.split(':')[1]) * 2 + (chave.startsWith('versao') ? 1 : 0)).padStart(12, '0')}`)

    await db.insert(termos).values([...linhasA.termos, ...linhasB.termos]).onConflictDoNothing()
    await db.insert(termoVersoes).values([...linhasA.versoes, ...linhasB.versoes]).onConflictDoNothing()
    await db
      .insert(aceites)
      .values([
        {
          id: DEMO_IDS.aceiteA1,
          espacoId: DEMO_IDS.espacoA,
          termoVersaoId: DEMO_IDS.termoVersaoA1,
          aceitoPor: DEMO_IDS.maeA,
          emNomeDe: DEMO_IDS.filhoA1,
          canal: 'link',
        },
        {
          id: DEMO_IDS.aceiteB1,
          espacoId: DEMO_IDS.espacoB,
          termoVersaoId: DEMO_IDS.termoVersaoB1,
          aceitoPor: DEMO_IDS.pessoaB1,
          emNomeDe: DEMO_IDS.filhoB1,
          canal: 'link',
        },
      ])
      .onConflictDoNothing()
  },

  async semearDepois(db) {
    // Ana e Bento (filhos de Carla Souza) ficam ativos em grupoHojeSemEquipe para não alterar a ocupação/frequência de grupoA.
    await db
      .insert(vinculos)
      .values([
        {
          id: DEMO_IDS.vinculoA3,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.anaA,
          grupoId: DEMO_IDS.grupoHojeSemEquipe,
          localId: DEMO_IDS.localA,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        },
        {
          id: DEMO_IDS.vinculoA4,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.bentoA,
          grupoId: DEMO_IDS.grupoHojeSemEquipe,
          localId: DEMO_IDS.localA,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        },
      ])
      .onConflictDoNothing()
  },
}
