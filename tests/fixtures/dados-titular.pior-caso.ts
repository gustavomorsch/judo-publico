import type { PreviaTitular } from '../../src/lib/dados-titular'
export const NOME_TITULAR_LONGO = 'Maria Aparecida dos Santos Albuquerque de Oliveira e Vasconcelos de São José de Alcântara de Assunção Carvalho de Almeida de Menezes Cavalcanti de Souza de Bragança de Figueiredo de Castro de Siqueira'
export const DADOS_TITULAR_PIOR_CASO: Record<string, PreviaTitular> = {
  pior: { nome: NOME_TITULAR_LONGO, contagens: { cadastro: 1, observacoes: 1284, presencas: 1000, links: 1 }, impedimento: null },
  um: { nome: 'Lu', contagens: { cadastro: 1 }, impedimento: null },
  impedido: { nome: NOME_TITULAR_LONGO, contagens: { cadastro: 1, relacoes: 2 }, impedimento: 'Primeiro troque o responsável dos filhos ou apague os filhos' },
}
