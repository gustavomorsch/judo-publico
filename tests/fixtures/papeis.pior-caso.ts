import type { RespostaEspacoAtivo } from '../../src/web/espacos-api'

export const NOME_ESPACO_LONGO = 'Associação de Educação e Esporte Maria Aparecida dos Santos Albuquerque de Oliveira, Unidade Metropolitana'
const nomes = [
  'Maria Aparecida dos Santos Albuquerque de Oliveira',
  'AssociaçãoBrasileiraDeEducaçãoEsportivaInfantojuvenilDaRegiãoMetropolitana',
  'Lu', 'Íris Ávila', 'Nguyễn Thị Lan',
]
const espaco = { id: '019a0000-0000-7000-8000-000000000001', nome: NOME_ESPACO_LONGO, papel: 'equipe' as const }

export const CENARIOS_PAPEIS: Record<string, RespostaEspacoAtivo> = {
  pior: { espaco, membros: nomes.map((nome) => ({ nome, papel: 'equipe' })) },
  vazio: { espaco, membros: [] },
  um: { espaco, membros: [{ nome: nomes[0]!, papel: 'equipe' }] },
  muitos: { espaco, membros: Array.from({ length: 200 }, (_, i) => ({ nome: `${nomes[i % nomes.length]} (${i + 1})`, papel: 'equipe' })) },
}
