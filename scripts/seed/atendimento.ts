import { contatosRecebidos } from '../../src/blocos/atendimento/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Exemplos dos quatro tipos de reconhecimento em Judô Exemplo (ATD.1) e dois em Judô Filial Demo para isolamento.
// Usa somente horários fixos derivados de ctx.momentoSeed, sem depender do dia de hoje.
export const seedAtendimento: SeedBloco = {
  nome: 'atendimento',

  async semear() {},

  // Roda em semearDepois porque usa DEMO_IDS.exAlunoA e DEMO_IDS.exAlunoB criados em seedRetencao.semearDepois.
  async semearDepois(db, ctx) {
    const base = ctx.momentoSeed.getTime()
    const hora = (horasDepois: number) => new Date(base + horasDepois * 60 * 60 * 1000)

    await db
      .insert(contatosRecebidos)
      .values([
        {
          id: DEMO_IDS.contatoRecebidoResponsavelA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990020',
          pessoaId: DEMO_IDS.carlaA,
          tipoReconhecido: 'contato_relacionado',
          recebidoEm: hora(1),
          ultimaMensagemEm: hora(1.5),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          situacao: 'pendente',
        },
        {
          id: DEMO_IDS.contatoRecebidoExClienteA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990091',
          pessoaId: DEMO_IDS.exAlunoA,
          tipoReconhecido: 'ex_cliente',
          recebidoEm: hora(2),
          ultimaMensagemEm: hora(2),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(2.25),
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoClienteA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990011',
          pessoaId: DEMO_IDS.filhoA1,
          tipoReconhecido: 'cliente',
          recebidoEm: hora(3),
          ultimaMensagemEm: hora(3),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(3.5),
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoCadastroA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990001',
          pessoaId: DEMO_IDS.pessoaA1,
          tipoReconhecido: 'cadastro',
          recebidoEm: hora(3.25),
          ultimaMensagemEm: hora(3.25),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(3.75),
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoDesconhecidoA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990991',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: hora(4),
          ultimaMensagemEm: hora(4),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          situacao: 'pendente',
        },
        {
          id: DEMO_IDS.contatoRecebidoResponsavelB,
          espacoId: DEMO_IDS.espacoB,
          canal: 'whatsapp',
          telefone: '+5511999990002',
          pessoaId: DEMO_IDS.pessoaB1,
          tipoReconhecido: 'contato_relacionado',
          recebidoEm: hora(1),
          ultimaMensagemEm: hora(1),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          situacao: 'pendente',
        },
        {
          id: DEMO_IDS.contatoRecebidoDesconhecidoB,
          espacoId: DEMO_IDS.espacoB,
          canal: 'whatsapp',
          telefone: '+5511999990992',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: hora(2),
          ultimaMensagemEm: hora(2),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(2.5),
          situacao: 'respondido',
        },
      ])
      .onConflictDoNothing()
  },
}
