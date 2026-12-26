export const ABRANGENCIAS_FERIADO = ['nacional', 'estadual', 'municipal'] as const
export type AbrangenciaFeriado = (typeof ABRANGENCIAS_FERIADO)[number]

export const TIPOS_EXCECAO_LOCAL = ['sem_aula', 'horario_especial'] as const
export type TipoExcecaoLocal = (typeof TIPOS_EXCECAO_LOCAL)[number]

export const LIMITE_DESCRICAO_EXCECAO = 120
export const LIMITE_DIAS_EXCECAO = 366
export const ANO_MIN_CALENDARIO = 2020
export const ANO_MAX_CALENDARIO = 2100

export const UFS = [
  'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
  'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO',
] as const
export type Uf = (typeof UFS)[number]

// Lugares com feriados carregados. Estado ou cidade nova entra aqui junto com a migration dos feriados.
export const UFS_COM_FERIADOS: readonly Uf[] = ['RJ']
export const MUNICIPIOS_COM_FERIADOS: readonly { ibge: string; uf: Uf; nome: string }[] = [
  { ibge: '3304557', uf: 'RJ', nome: 'Rio de Janeiro' },
]

export interface FeriadoDiaDto {
  data: string
  // Mais de um item quando feriados diferentes caem no mesmo dia (23/04 é estadual e municipal no Rio).
  itens: { nome: string; abrangencia: AbrangenciaFeriado }[]
  ignorado: boolean
}

export interface ExcecaoLocalDto {
  id: string
  localId: string | null
  localNome: string | null
  inicio: string
  fim: string
  tipo: TipoExcecaoLocal
  descricao: string
}

export interface CalendarioDto {
  ano: number
  localizacao: { uf: string | null; municipioIbge: string | null }
  feriados: FeriadoDiaDto[]
  excecoes: ExcecaoLocalDto[]
}

// O que cadastrar um período fez com os compromissos já marcados (AGD.9).
export interface EfeitoCriarExcecaoDto {
  cancelados: number
  // Já tinham presença registrada: nunca são cancelados.
  comPresenca: number
}

// O calendário de um local tem os períodos dele e os que valem em todos os locais.
export function excecoesDoLocal(
  excecoes: readonly ExcecaoLocalDto[],
  localId: string,
): ExcecaoLocalDto[] {
  return excecoes.filter((item) => item.localId === null || item.localId === localId)
}

// Sobreposição é permitida (férias do colégio dentro do recesso geral); a tela só avisa.
export function excecoesSobrepostas(
  excecao: ExcecaoLocalDto,
  excecoes: readonly ExcecaoLocalDto[],
): ExcecaoLocalDto[] {
  return excecoes.filter(
    (outra) =>
      outra.id !== excecao.id &&
      (outra.localId === null || excecao.localId === null || outra.localId === excecao.localId) &&
      outra.inicio <= excecao.fim &&
      excecao.inicio <= outra.fim,
  )
}
