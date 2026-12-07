import type { PreparacaoGraduacaoDto } from '../../src/lib/niveis'
const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`
export const GRADUACAO_PIOR_CASO: PreparacaoGraduacaoDto = {
  hoje: '2026-11-30', grupos: [{ id: id(1), nome: 'Centro Educacional Professora Maria Aparecida dos Santos Albuquerque de Oliveira' }],
  niveis: [
    { id: id(2), nome: 'Branca', escala: 'infantil', ordem: 1, cor: null, ativo: true },
    { id: id(3), nome: 'Amarela ponta laranja', escala: 'infantil', ordem: 2, cor: '#facc15', ativo: true },
  ],
  candidatos: [{ pessoaId: id(4), nome: 'Maria Aparecida dos Santos Albuquerque de Oliveira', atual: null, progressaoAtualId: null, proximoNivelId: id(2) }],
  proximaPagina: null,
}
export const GRADUACAO_MUITOS: PreparacaoGraduacaoDto = { ...GRADUACAO_PIOR_CASO, candidatos: Array.from({ length: 50 }, (_, i) => ({ ...GRADUACAO_PIOR_CASO.candidatos[0]!, pessoaId: id(100 + i), nome: i === 0 ? GRADUACAO_PIOR_CASO.candidatos[0]!.nome : `Pessoa sintética ${i}` })), proximaPagina: 1 }
