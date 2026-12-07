export const COR_PRINCIPAL_PADRAO = '#1D4ED8'
export const FUSO_PADRAO = 'America/Sao_Paulo'
export const NOME_DONO_PADRAO = 'Dono'

export interface OpcaoFuso {
  readonly valor: string
  readonly rotulo: string
}

export const FUSOS_DISPONIVEIS: ReadonlyArray<OpcaoFuso> = [
  { valor: 'America/Sao_Paulo', rotulo: 'Brasília / São Paulo (America/Sao_Paulo)' },
  { valor: 'America/Fortaleza', rotulo: 'Nordeste (America/Fortaleza)' },
  { valor: 'America/Recife', rotulo: 'Recife (America/Recife)' },
  { valor: 'America/Bahia', rotulo: 'Salvador (America/Bahia)' },
  { valor: 'America/Belem', rotulo: 'Belém (America/Belem)' },
  { valor: 'America/Manaus', rotulo: 'Manaus (America/Manaus)' },
  { valor: 'America/Cuiaba', rotulo: 'Cuiabá (America/Cuiaba)' },
  { valor: 'America/Campo_Grande', rotulo: 'Campo Grande (America/Campo_Grande)' },
  { valor: 'America/Porto_Velho', rotulo: 'Porto Velho (America/Porto_Velho)' },
  { valor: 'America/Boa_Vista', rotulo: 'Boa Vista (America/Boa_Vista)' },
  { valor: 'America/Rio_Branco', rotulo: 'Rio Branco (America/Rio_Branco)' },
  { valor: 'America/Noronha', rotulo: 'Fernando de Noronha (America/Noronha)' },
  { valor: 'UTC', rotulo: 'UTC' },
]

export interface EspacoListaRahz {
  id: string
  nome: string
  pacoteId: string
  pacoteVersao: string
  fuso: string
  criadoEm: string
}

export interface EntradaCriarEspacoRahz {
  nome: string
  pacoteId: string
  corPrincipal?: string
  telefone?: string | null
  donoEmail: string
  donoNome?: string | null
  fuso?: string
}

export interface RespostaCriarEspacoRahz {
  espaco: EspacoListaRahz
  donoCriado: boolean
}
