import type { CandidatoElegibilidadeDto, ListaElegibilidadeDto } from '../../src/lib/elegibilidade'

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`
const GRUPO = 'Centro Educacional Professora Maria Aparecida dos Santos Albuquerque de Oliveira'
const nivel = { id: id(1), nome: 'Amarela', cor: '#facc15' }
const proximoNivel = { id: id(2), nome: 'Amarela ponta laranja', cor: null }
const requisitos = {
  tempo: { atende: true, minimoMeses: 6, meses: 11, completaEm: '2026-07-10' },
  frequencia: { atende: true, minimo: 70, inicio: '2026-09-01', fim: '2026-12-01', presencas: 14, realizadas: 20 },
  idade: { atende: true, minima: 10, anos: 11 },
}

function candidato(n: number, nome: string, dados: Partial<CandidatoElegibilidadeDto> = {}): CandidatoElegibilidadeDto {
  return { pessoaId: id(n), nome, grupos: [GRUPO], situacao: 'apto', motivoSemAvaliacao: null, nivel, proximoNivel, requisitos, ...dados }
}

const semAvaliacao = { situacao: 'sem_avaliacao', requisitos: null, proximoNivel: null } as const

export const ELEGIBILIDADE_PIOR_CASO: ListaElegibilidadeDto = {
  dataAvaliacao: '2026-12-15',
  fuso: 'America/Sao_Paulo',
  versao: 'a'.repeat(64),
  criteriosIniciais: true,
  candidatos: [
    candidato(10, 'Maria Aparecida dos Santos Albuquerque de Oliveira', { grupos: [GRUPO, 'Grupo da noite'] }),
    candidato(11, 'Bruno Exemplo'),
    candidato(12, 'Carla Exemplo', {
      situacao: 'quase_apto',
      requisitos: { ...requisitos, frequencia: { ...requisitos.frequencia, atende: false, presencas: 11 } },
    }),
    candidato(13, 'Wolfeschlegelsteinhausenbergerdorff', {
      situacao: 'quase_apto',
      requisitos: {
        tempo: { atende: false, minimoMeses: 6, meses: 5, completaEm: '2026-12-29' },
        frequencia: { ...requisitos.frequencia, atende: false, presencas: 0, realizadas: 0 },
        idade: { atende: false, minima: 10, anos: null },
      },
    }),
    candidato(14, 'Sem nível', { ...semAvaliacao, motivoSemAvaliacao: 'sem_nivel', nivel: null }),
    candidato(15, 'Último nível', { ...semAvaliacao, motivoSemAvaliacao: 'ultimo_nivel' }),
    candidato(16, 'Sem critério', { ...semAvaliacao, motivoSemAvaliacao: 'sem_criterio', proximoNivel }),
  ],
  ultimaConfirmacao: null,
}

export const ELEGIBILIDADE_MUITOS: ListaElegibilidadeDto = {
  ...ELEGIBILIDADE_PIOR_CASO,
  candidatos: Array.from({ length: 200 }, (_, i) => candidato(100 + i, `Pessoa sintética ${i}`)),
}
