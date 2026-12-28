import type { EventoComInscricoesDto, EventoEspacoDto, EventoResumoDto, InscricaoComNomeDto, InscritoPresencaDto, ListaEventosDto, OpcoesEventoDto, PresencaEventoDto } from '../../src/lib/eventos'

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`
const NOME_LONGO = 'Exame de encerramento do ano do Centro Educacional Professora Maria Aparecida dos Santos Albuquerque de Oliveira'

const EVENTO_BASE = {
  id: id(100),
  tipo: 'exame_faixa',
  nome: NOME_LONGO,
  data: '2026-12-15',
  hora: '10:00',
  localId: null,
  localTexto: 'Ginásio',
  publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-15' },
  prazoInscricao: '2026-12-10',
  termoExigidoId: id(90),
  camposInscricao: [],
  situacao: 'aberto',
  ofertaTaxaId: id(91),
} satisfies EventoEspacoDto

export const EVENTO_RESUMO: EventoResumoDto = {
  ...EVENTO_BASE,
  painel: { convidados: 1_022, inscritos: 15, confirmados: 12 },
  devolucoes: 2,
}

export const LISTA_EVENTOS: ListaEventosDto = {
  proximos: [EVENTO_RESUMO],
  // Tipo que saiu do pacote, uma palavra sem espaço, sem horário e evento cancelado.
  passados: [
    { ...EVENTO_RESUMO, id: id(101), tipo: 'tipo_antigo', nome: 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwaren', data: '2026-10-01', hora: null, situacao: 'cancelado', painel: { convidados: 1, inscritos: 1, confirmados: 1 }, devolucoes: 0 },
  ],
  haMaisPassados: true,
}

function inscricao(n: number, nome: string, dados: Partial<InscricaoComNomeDto> = {}): InscricaoComNomeDto {
  return { id: id(n), eventoId: EVENTO_RESUMO.id, pessoaId: id(n + 1_000), situacao: 'inscrito', resultado: null, camposExtras: {}, nome, pendencias: [], ...dados }
}

export const EVENTO_PIOR_CASO: EventoComInscricoesDto = {
  ...EVENTO_BASE,
  localNome: 'Ginásio Municipal Desembargador Wolfeschlegelsteinhausenbergerdorff da Silva',
  inscricoesAbertas: true,
  painel: { convidados: 22, inscritos: 15, confirmados: 12, semAutorizacao: 3, semPagamento: 1, recebidoCentavos: 180_000 },
  inscricoes: [
    inscricao(1, 'Ana Exemplo'),
    inscricao(2, 'Maria Aparecida dos Santos Albuquerque de Oliveira', { pendencias: ['autorizacao', 'pagamento'], podeIsentar: true }),
    // Inscrição sem cobrança: falta pagar, mas não há taxa em aberto para isentar.
    inscricao(7, 'Eva Exemplo', { pendencias: ['pagamento'] }),
    inscricao(3, 'Bruno Exemplo', { situacao: 'confirmado' }),
    inscricao(4, 'Carla Exemplo', { situacao: 'convidado' }),
    inscricao(5, 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwaren', { situacao: 'cancelado', devolucao: { cobrancaId: id(500), recebidoCentavos: 1_234_567 } }),
    inscricao(6, 'Davi Exemplo', { situacao: 'compareceu' }),
  ],
}

export const OPCOES_EVENTO: OpcoesEventoDto = {
  hoje: '2026-12-01',
  tipos: [{ chave: 'exame_faixa', rotulo: 'Exame de faixa' }, { chave: 'festa', rotulo: 'Festa' }],
  locais: [{ id: id(80), nome: 'Sede' }],
  grupos: [{ id: id(81), nome: 'Infantil' }],
  segmentos: [],
  listasAvaliacao: [{ dataAvaliacao: '2026-12-15', incluidos: 22 }, { dataAvaliacao: '2026-12-20', incluidos: 0 }],
  taxas: [{ id: id(91), nome: 'Taxa de exame', precoCentavos: 9_000 }, { id: id(92), nome: 'Taxa sem preço', precoCentavos: null }],
  termos: [{ id: id(90), titulo: 'Autorização de evento' }],
}

// Presença e resultado no dia (EVT.4): cada estado do nível, nome longo com e sem espaço, e nível de nome longo.
const naLista = (n: number, nome: string, dados: Partial<InscritoPresencaDto> = {}): InscritoPresencaDto => ({
  inscricaoId: id(n), nome, situacao: 'confirmado', resultado: null, marcadoEm: null, nivel: { situacao: 'novo', nome: 'Amarela' }, ...dados,
})
export const PRESENCA_PIOR_CASO: PresencaEventoDto = {
  eventoId: EVENTO_RESUMO.id,
  nome: NOME_LONGO,
  data: '2026-12-15',
  hora: '10:00',
  cancelado: false,
  chegouODia: true,
  temResultado: true,
  semConfirmacao: 1_003,
  inscritos: [
    naLista(1, 'Ana Exemplo'),
    naLista(2, 'Maria Aparecida dos Santos Albuquerque de Oliveira', { nivel: { situacao: 'novo', nome: 'Laranja com ponta verde e identificação da federação estadual' } }),
    naLista(3, 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwaren', { nivel: { situacao: 'ja_tem', nome: 'Amarela' } }),
    naLista(4, 'Bruno Exemplo', { nivel: { situacao: 'ultimo', nome: null } }),
    naLista(5, 'Carla Exemplo', { nivel: { situacao: 'indefinido', nome: null } }),
    naLista(6, 'Davi Exemplo', { situacao: 'compareceu', resultado: 'aprovado', marcadoEm: '2026-12-15T13:00:00.000Z', nivel: { situacao: 'registrado', nome: 'Amarela' } }),
    naLista(7, 'Eva Exemplo', { situacao: 'compareceu', resultado: 'aprovado', marcadoEm: '2026-12-15T13:00:00.000Z', nivel: { situacao: 'sem_registro', nome: null } }),
    naLista(8, 'Fábio Exemplo', { situacao: 'ausente', marcadoEm: '2026-12-15T13:00:00.000Z', nivel: null }),
  ],
}
