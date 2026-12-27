import type { MensagemDto, RespostaListaMensagensDto } from '../../src/lib/comunicacao'
import { gerarLinkWhatsApp } from '../../src/lib/organizacoes'

function criarLembrete(parcial: Partial<MensagemDto> & { id: string }): MensagemDto {
  const telefone = parcial.telefone ?? '+5521999990020'
  const textoFinal =
    parcial.textoFinal ??
    'Oi, Carla! Passando para lembrar que a mensalidade de Ana (R$ 180,00) vence dia 20/12/2026. Qualquer dúvida, fale com a Judô Exemplo.'
  return {
    pessoaId: '019a0000-0000-7000-8000-000000000208',
    destinatarioNome: 'Carla Souza',
    telefone,
    modeloChave: 'lembrete_antes',
    textoFinal,
    origemBloco: 'dinheiro',
    origemId: '019a0000-0000-7000-8000-00000000184b',
    canal: 'whatsapp_assistido',
    situacao: 'preparada',
    preparadaEm: '2026-12-17T09:00:00.000Z',
    enviadaEm: null,
    falhaCodigo: null,
    linkWhatsApp: gerarLinkWhatsApp(telefone, textoFinal) ?? '',
    ...parcial,
  }
}

const FUSO_FIXTURE = 'America/Sao_Paulo'

export const CENARIOS_LEMBRETES_PIOR_CASO: Readonly<
  Record<'vazio' | 'um' | 'pior' | 'muitos', RespostaListaMensagensDto>
> = {
  vazio: {
    mensagens: [],
    contagens: { preparadas: 0, enviadas: 0 },
    fuso: FUSO_FIXTURE,
  },
  um: {
    mensagens: [
      criarLembrete({
        id: 'lembrete-um-1',
        destinatarioNome: 'Carla Souza',
        telefone: '+5521999990020',
        textoFinal:
          'Oi, Carla! Passando para lembrar que a mensalidade de Ana (R$ 180,00) vence dia 20/12/2026. Qualquer dúvida, fale com a Judô Exemplo.\nLink para pagamento: https://pag.example/cobranca-carla-1',
      }),
    ],
    contagens: { preparadas: 1, enviadas: 1 },
    fuso: FUSO_FIXTURE,
  },
  pior: {
    mensagens: [
      criarLembrete({
        id: 'lembrete-pior-1',
        destinatarioNome: 'Maria Aparecida dos Santos Albuquerque de Oliveira',
        telefone: '+5521998765432',
        textoFinal:
          'Oi, Maria! Passando para lembrar que a mensalidade de José Carlos da Silva Filho e João Pedro de Souza Júnior (R$ 12.500.000,00) vence dia 01/01/2027. Qualquer dúvida, fale com a Academia Comércio de Materiais de Construção Irmãos Albuquerque Ltda. ME.\nLink para pagamento: https://pagamentos.empresa.example/cobrancas/2027/01/referencia-muito-longa-sem-espacos-019a0000-0000-7000-8000-00000000184b?origem=whatsapp&ref=pior-caso-sem-espacos',
      }),
      criarLembrete({
        id: 'lembrete-pior-2',
        destinatarioNome: 'Lu',
        telefone: '+5511999990002',
        modeloChave: 'lembrete_depois',
        textoFinal:
          'Oi, Lu! A mensalidade de Íris Ávila (R$ 150,00), com vencimento em 16/12/2026, ainda está em aberto. Se já pagou, pode desconsiderar. <script>alert(1)</script>.',
      }),
      criarLembrete({
        id: 'lembrete-pior-3',
        destinatarioNome: 'Nguyễn Thị Lan',
        telefone: '+5521999990010',
        textoFinal:
          'Oi, Nguyễn! Passando para lembrar que a mensalidade de Bento (R$ 180,00) vence dia 20/12/2026.',
      }),
    ],
    contagens: { preparadas: 3, enviadas: 1_284 },
    fuso: FUSO_FIXTURE,
  },
  muitos: {
    mensagens: Array.from({ length: 50 }, (_, indice) =>
      criarLembrete({
        id: `lembrete-muitos-${indice + 1}`,
        destinatarioNome: `Responsável ${indice + 1} de Albuquerque`,
        telefone: `+552199999${String(1000 + indice).slice(-4)}`,
        textoFinal: `Oi, Responsável ${indice + 1}! A mensalidade de Aluno ${indice + 1} (R$ 180,00) vence dia 20/12/2026.`,
      }),
    ),
    contagens: { preparadas: 1_284, enviadas: 2_500 },
    fuso: FUSO_FIXTURE,
  },
}
