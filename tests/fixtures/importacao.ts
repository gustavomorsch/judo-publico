import type { LinhaImportacao, ReferenciasImportacao } from '../../src/lib/importacao'
const base: LinhaImportacao = { id: '1', nome: 'Maria Aparecida dos Santos Albuquerque de Oliveira', dataNascimento: '15/03/2018', grupo: 'Infantil 1', nivel: '', responsavel: 'Carla Souza', relacao: 'mae', telefone: '', email: '', veioDe: '' }
export const REFERENCIAS_IMPORTACAO: ReferenciasImportacao = { grupos: [{ id: 'g1', nome: 'Infantil 1' }], niveis: [], existentes: [{ id: 'p1', nome: 'Carla Souza', telefone: '+5521998765432' }] }
export const IMPORTACAO_50 = Array.from({ length: 50 }, (_, i) => ({ ...base, id: String(i + 1), nome: `Pessoa de demonstração ${i + 1}` }))
export const IMPORTACAO_PIOR: LinhaImportacao[] = [
  { ...base, telefone: '(21) 99876-5432', email: 'maria.aparecida.albuquerque@distribuidora-irmaos-albuquerque.example' },
  { ...base, id: '2', nome: 'Lu', telefone: '+5521998765432', grupo: 'Infantil 3' },
  { ...base, id: '3', nome: 'Íris Ávila', dataNascimento: '31/02/2018' },
]
export const IMPORTACAO_MUITOS = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: String(i + 1) }))
