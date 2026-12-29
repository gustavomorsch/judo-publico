import { contatosRecebidos } from '../../src/blocos/atendimento/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Exemplos dos tipos de reconhecimento e de pendentes de idades diferentes (dias, horas e minutos)
// em Judô Exemplo (ATD.1/ATD.4) e registros em Judô Filial Demo para isolamento.
// Usa somente horários fixos derivados de ctx.momentoSeed e telefones sintéticos, sem depender do dia de hoje.
export const seedAtendimento: SeedBloco = {
  nome: 'atendimento',

  async semear() {},

  // Roda em semearDepois porque usa DEMO_IDS.exAlunoA e DEMO_IDS.exAlunoB criados em seedRetencao.semearDepois.
  async semearDepois(db, ctx) {
    const base = ctx.momentoSeed.getTime()
    const minuto = (minutosDeslocados: number) => new Date(base + minutosDeslocados * 60 * 1000)
    const hora = (horasDeslocadas: number) => new Date(base + horasDeslocadas * 60 * 60 * 1000)

    await db
      .insert(contatosRecebidos)
      .values([
        // Pendente mais antigo (2 dias antes da base): responsável conhecida.
        {
          id: DEMO_IDS.contatoRecebidoResponsavelA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990020',
          pessoaId: DEMO_IDS.carlaA,
          tipoReconhecido: 'contato_relacionado',
          recebidoEm: hora(-48),
          ultimaMensagemEm: hora(-47.5),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          primeiraRespostaHumanaEm: null,
          pendenteDesde: hora(-48),
          situacao: 'pendente',
        },
        // Pendente intermediário (3 horas antes da base): desconhecido.
        {
          id: DEMO_IDS.contatoRecebidoPendenteHorasA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990993',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: hora(-3),
          ultimaMensagemEm: hora(-3),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          primeiraRespostaHumanaEm: null,
          pendenteDesde: hora(-3),
          situacao: 'pendente',
        },
        // Pendente recente (25 minutos antes da base): desconhecido.
        {
          id: DEMO_IDS.contatoRecebidoDesconhecidoA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990991',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: minuto(-25),
          ultimaMensagemEm: minuto(-25),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          primeiraRespostaHumanaEm: null,
          pendenteDesde: minuto(-25),
          situacao: 'pendente',
        },
        // Contato já resolvido manualmente pelo dono (não aparece em Pendentes e fica fora do indicador).
        {
          id: DEMO_IDS.contatoRecebidoResolvidoA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990994',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: hora(-10),
          ultimaMensagemEm: hora(-10),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          primeiraRespostaHumanaEm: null,
          pendenteDesde: hora(-10),
          situacao: 'pendente',
          resolvidoPor: DEMO_IDS.donoA,
          resolvidoEm: hora(-9),
          resolvidoAte: hora(-10),
        },
        {
          id: DEMO_IDS.contatoRecebidoExClienteA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990091',
          pessoaId: DEMO_IDS.exAlunoA,
          tipoReconhecido: 'ex_cliente',
          recebidoEm: hora(-24),
          ultimaMensagemEm: hora(-24),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(-23.75),
          primeiraRespostaHumanaEm: hora(-23.75),
          pendenteDesde: null,
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoClienteA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990011',
          pessoaId: DEMO_IDS.filhoA1,
          tipoReconhecido: 'cliente',
          recebidoEm: hora(-20),
          ultimaMensagemEm: hora(-20),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(-19.5),
          primeiraRespostaHumanaEm: hora(-19.5),
          pendenteDesde: null,
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoCadastroA,
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp',
          telefone: '+5521999990001',
          pessoaId: DEMO_IDS.pessoaA1,
          tipoReconhecido: 'cadastro',
          recebidoEm: hora(-18),
          ultimaMensagemEm: hora(-18),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(-17.5),
          primeiraRespostaHumanaEm: hora(-17.5),
          pendenteDesde: null,
          situacao: 'respondido',
        },
        {
          id: DEMO_IDS.contatoRecebidoResponsavelB,
          espacoId: DEMO_IDS.espacoB,
          canal: 'whatsapp',
          telefone: '+5511999990002',
          pessoaId: DEMO_IDS.pessoaB1,
          tipoReconhecido: 'contato_relacionado',
          recebidoEm: hora(-4),
          ultimaMensagemEm: hora(-4),
          respondidoAutoEm: null,
          respondidoHumanoEm: null,
          primeiraRespostaHumanaEm: null,
          pendenteDesde: hora(-4),
          situacao: 'pendente',
        },
        {
          id: DEMO_IDS.contatoRecebidoDesconhecidoB,
          espacoId: DEMO_IDS.espacoB,
          canal: 'whatsapp',
          telefone: '+5511999990992',
          pessoaId: null,
          tipoReconhecido: 'desconhecido',
          recebidoEm: hora(-2),
          ultimaMensagemEm: hora(-2),
          respondidoAutoEm: null,
          respondidoHumanoEm: hora(-1.5),
          primeiraRespostaHumanaEm: hora(-1.5),
          pendenteDesde: null,
          situacao: 'respondido',
        },
      ])
      .onConflictDoNothing()
  },
}
