import { eventosEspaco, inscricoes } from '../../src/blocos/eventos/index.ts'
import { diaNoFuso } from '../../src/blocos/pessoas/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

const DIA_MS = 86_400_000

// Um exame com taxa e autorização no espaço A (um convidado e dois inscritos) e uma festa sem taxa no espaço B.
// Ninguém fica confirmado: o termo de viagem ainda não aceita confirmação (COM.12). Estas inscrições entram direto no banco,
// sem a cobrança que o serviço cria (DIN.18), para não mudar os totais de cobranças da demonstração.
export const seedEventos: SeedBloco = {
  nome: 'eventos',

  async semear() {},

  async semearDepois(db, { agora }) {
    const dia = (dias: number) => diaNoFuso(new Date(agora.getTime() + dias * DIA_MS), 'America/Sao_Paulo')
    await db
      .insert(eventosEspaco)
      .values([
        {
          id: DEMO_IDS.eventoEspacoA,
          espacoId: DEMO_IDS.espacoA,
          tipo: 'exame_faixa',
          nome: 'Exame de faixa de demonstração',
          data: dia(30),
          hora: '10:00',
          localId: DEMO_IDS.localA,
          publico: { tipo: 'segmento', segmentoId: DEMO_IDS.segmentoFaixasAmarelasA },
          prazoInscricao: dia(20),
          ofertaTaxaId: DEMO_IDS.ofertaAvulsaA,
          termoExigidoId: DEMO_IDS.termoViagemA,
          camposInscricao: ['peso'],
        },
        {
          id: DEMO_IDS.eventoEspacoB,
          espacoId: DEMO_IDS.espacoB,
          tipo: 'festa',
          nome: 'Festa de demonstração',
          data: dia(30),
          localTexto: 'Salão da comunidade',
          publico: { tipo: 'grupo', grupoId: DEMO_IDS.grupoB },
          prazoInscricao: dia(30),
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(inscricoes)
      .values([
        {
          id: DEMO_IDS.inscricaoA1,
          espacoId: DEMO_IDS.espacoA,
          eventoId: DEMO_IDS.eventoEspacoA,
          pessoaId: DEMO_IDS.pessoaA1,
          situacao: 'convidado',
        },
        {
          id: DEMO_IDS.inscricaoA2,
          espacoId: DEMO_IDS.espacoA,
          eventoId: DEMO_IDS.eventoEspacoA,
          pessoaId: DEMO_IDS.anaA,
          situacao: 'inscrito',
          camposExtras: { peso: 28.5 },
        },
        {
          id: DEMO_IDS.inscricaoA3,
          espacoId: DEMO_IDS.espacoA,
          eventoId: DEMO_IDS.eventoEspacoA,
          pessoaId: DEMO_IDS.bentoA,
          situacao: 'inscrito',
        },
        {
          id: DEMO_IDS.inscricaoB1,
          espacoId: DEMO_IDS.espacoB,
          eventoId: DEMO_IDS.eventoEspacoB,
          pessoaId: DEMO_IDS.filhoB1,
          situacao: 'inscrito',
        },
      ])
      .onConflictDoNothing()
  },
}
