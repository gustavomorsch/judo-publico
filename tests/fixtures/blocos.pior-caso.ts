import { BLOCOS } from '@/pacotes/tipos'
import type { RespostaEspacoAtivo } from '@/web/espacos-api'

// Nomes de espaço não têm limite no schema atual. Texto plausível, sem inventar limite.
const espaco = {
  id: 'espaco-pior-caso',
  nome: 'Associação de Artes Marciais Maria Aparecida dos Santos Albuquerque de Oliveira',
  papel: 'rahz' as const,
  pacoteId: 'artes-marciais', pacoteVersao: '1.0.0',
}

// O domínio é fechado em sete blocos, não há lista com mil itens neste controle.
export const CENARIOS_BLOCOS = {
  legado: { espaco, membros: [], demoBlocos: true },
  vazio: { espaco: { ...espaco, blocosLigados: [] }, membros: [], demoBlocos: true },
  um: { espaco: { ...espaco, blocosLigados: ['nucleo'] }, membros: [], demoBlocos: true },
  muitos: { espaco: { ...espaco, blocosLigados: [...BLOCOS] }, membros: [], demoBlocos: true },
} satisfies Record<string, RespostaEspacoAtivo>
