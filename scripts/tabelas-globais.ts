export interface TabelaGlobal {
  nome: string
  motivo: string
}

// Tabelas do schema public dispensadas de espaco_id e RLS (AGENTS.md, seção 3).
export const tabelasGlobais: readonly TabelaGlobal[] = [
  { nome: 'feriados', motivo: 'Feriados oficiais (AGD.8): dado de referência, só leitura, igual para todos os espaços.' },
]
