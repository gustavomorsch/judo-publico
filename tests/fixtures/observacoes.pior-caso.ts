import type { ObservacaoDto, PaginaObservacoesDto } from '../../src/lib/observacoes'

const relato = 'Participou das atividades propostas, respeitou o tempo de descanso e pediu ajuda quando necessário. '
export const TEXTO_LIMITE_OBSERVACAO = (relato.repeat(10) + 'Retomar a conversa no próximo encontro com a família.').slice(0, 1000).padEnd(1000, '.')
const registro: ObservacaoDto = {
  id: '019a0000-0000-7000-8000-000000001701',
  texto: TEXTO_LIMITE_OBSERVACAO,
  saude: false,
  autorNome: 'Maria Aparecida dos Santos Albuquerque de Oliveira',
  criadoEm: '2027-01-01T02:30:00.000Z',
}
const base: PaginaObservacoesDto = { observacoes: [], total: 0, restritas: 0, proximaPagina: null, fuso: 'America/Sao_Paulo' }
export const OBSERVACOES_PIOR_CASO = {
  vazio: base,
  um: { ...base, observacoes: [registro], total: 1 },
  pior: { ...base, observacoes: [registro, { ...registro, id: 'segunda', autorNome: 'Lu', texto: 'Consulta de referência: https://documentacao-de-demonstracao.example/orientacoes/atividades-adaptadas-para-o-proximo-encontro', saude: true }], total: 2 },
  // 1.000 registros no servidor, só uma página no navegador.
  muitos: { ...base, total: 1000, restritas: 1284, proximaPagina: 1, observacoes: Array.from({ length: 20 }, (_, i) => ({ ...registro, id: `registro-${i}` })) },
} satisfies Record<string, PaginaObservacoesDto>
