import type { TipoRelacao } from '../pacotes/tipos.ts'

// Tipos e textos compartilhados dos interessados (VND.1), usados pelo servidor e pela tela.

// Etapas fixas até a VND.2 trazer o funil configurável.
export const ETAPAS_OPORTUNIDADE = [
  'novo',
  'experimental_marcada',
  'compareceu',
  'nao_compareceu',
  'matriculado',
  'perdido',
] as const
export type EtapaOportunidade = (typeof ETAPAS_OPORTUNIDADE)[number]

export const ETAPAS_ENCERRADAS: readonly EtapaOportunidade[] = ['matriculado', 'perdido']
// Etapas em que o dono pode marcar (ou remarcar) a experimental.
export const ETAPAS_QUE_MARCAM: readonly EtapaOportunidade[] = [
  'novo',
  'experimental_marcada',
  'nao_compareceu',
  'perdido',
]

export const ROTULOS_ETAPA_OPORTUNIDADE: Readonly<Record<EtapaOportunidade, string>> = {
  novo: 'Novo',
  experimental_marcada: 'Experimental marcada',
  compareceu: 'Compareceu',
  nao_compareceu: 'Não compareceu',
  matriculado: 'Matriculado',
  perdido: 'Perdido',
}

export const PROXIMAS_ACOES_OPORTUNIDADE = ['responder', 'marcar_experimental', 'perguntar_como_foi', 'remarcar'] as const
export type ProximaAcaoOportunidade = (typeof PROXIMAS_ACOES_OPORTUNIDADE)[number]

export const ROTULOS_PROXIMA_ACAO: Readonly<Record<ProximaAcaoOportunidade, string>> = {
  responder: 'Responder',
  marcar_experimental: 'Marcar experimental',
  perguntar_como_foi: 'Perguntar como foi',
  remarcar: 'Remarcar',
}

export const ORIGENS_SUGERIDAS = ['Indicação', 'Instagram', 'WhatsApp', 'Passou na porta', 'Site'] as const

export interface ExperimentalInteressadoDto {
  compromissoId: string
  grupoId: string | null
  grupoNome: string | null
  dia: string
  horaInicio: string
  // Dia que já passou e ainda sem resposta sobre a criança: o dono confere na lista de presença.
  semRegistro: boolean
}

export const SITUACOES_LISTA_INTERESSADOS = ['abertos', 'encerrados', 'nao_interessados'] as const
export type SituacaoListaInteressados = (typeof SITUACOES_LISTA_INTERESSADOS)[number]

export interface InteressadoDto {
  id: string
  etapa: EtapaOportunidade
  responsavelNome: string | null
  responsavelNomeAConfirmar: boolean
  telefone: string
  tipoRelacao: TipoRelacao | null
  criancaNome: string | null
  criancaIdade: number | null
  origem: string
  proximaAcao: ProximaAcaoOportunidade | null
  proximaAcaoEm: string | null
  // Vazio quando não foi marcada, ou quando a aula marcada foi cancelada ou saiu da agenda.
  experimental: ExperimentalInteressadoDto | null
  pessoaId: string | null
  naoInteressadoEm: string | null
  criadoEm: string
}

export interface ContagensInteressadosDto {
  abertos: number
  encerrados: number
  naoInteressados: number
}

export interface ListaInteressadosDto {
  hojeLocal: string
  fuso: string
  itens: InteressadoDto[]
  // Há mais interessados do que a lista mostra.
  temMais: boolean
  contagens: ContagensInteressadosDto
}

// Regra de negócio (ATD.8): só contato do WhatsApp, ainda em etapa "novo" e sem nome da criança pode ser marcado.
export function podeMarcarNaoInteressado(
  interessado: Pick<InteressadoDto, 'origem' | 'etapa' | 'criancaNome' | 'naoInteressadoEm'>,
): boolean {
  return (
    interessado.naoInteressadoEm === null &&
    interessado.origem === 'WhatsApp' &&
    interessado.etapa === 'novo' &&
    interessado.criancaNome === null
  )
}

export interface AulaDisponivelDto {
  compromissoId: string
  grupoId: string
  grupoNome: string
  dia: string
  horaInicio: string
}

// Nomes cuja terminação engana ("Luca", "Isabel"): ficam sem artigo.
const NOMES_SEM_ARTIGO = new Set([
  'luca', 'nikita', 'josua', 'joshua', 'noa', 'andrea', 'sasha', 'isabel', 'izabel', 'raquel', 'rachel', 'mabel',
  'maribel', 'anabel', 'leonor', 'eleonor', 'consuelo', 'socorro', 'amparo', 'rosario',
])

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? ''
}

function semAcento(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

export function mesmoPrimeiroNome(a: string, b: string): boolean {
  return semAcento(primeiroNome(a)) !== '' && semAcento(primeiroNome(a)) === semAcento(primeiroNome(b))
}

type Artigo = 'o' | 'a' | null

// O artigo só aparece quando a terminação deixa claro; na dúvida a frase fica neutra ("aula de Noah").
function artigoDoNome(nome: string): Artigo {
  const base = semAcento(primeiroNome(nome))
  if (NOMES_SEM_ARTIGO.has(base)) return null
  if (/a$/.test(base)) return 'a'
  if (/(o|os|as|el|or|ur|us)$/.test(base)) return 'o'
  return null
}

const ARTIGO_RELACAO: Partial<Record<TipoRelacao, Artigo>> = { mae: 'a', avo_f: 'a', pai: 'o', avo_m: 'o' }

// "Perguntar à Marina como foi a aula do Lucas"
export function frasePerguntarComoFoi(interessado: {
  responsavelNome: string | null
  tipoRelacao: TipoRelacao | null
  criancaNome: string | null
  // Aula com artigo e responsável no vocabulário do espaço, por exemplo "a aula" e "responsável".
  aula: string
  responsavel: string
}): string {
  const { responsavelNome, tipoRelacao, criancaNome } = interessado
  let quem = `a ${interessado.responsavel}`
  if (responsavelNome) {
    const artigo = (tipoRelacao && ARTIGO_RELACAO[tipoRelacao]) ?? artigoDoNome(responsavelNome)
    quem = `${artigo === 'a' ? 'à' : artigo === 'o' ? 'ao' : 'a'} ${primeiroNome(responsavelNome)}`
  }
  const artigoCrianca = criancaNome ? artigoDoNome(criancaNome) : null
  const deQuem = criancaNome
    ? ` ${artigoCrianca === 'a' ? 'da' : artigoCrianca === 'o' ? 'do' : 'de'} ${primeiroNome(criancaNome)}`
    : ''
  return `Perguntar ${quem} como foi ${interessado.aula}${deQuem}`
}
