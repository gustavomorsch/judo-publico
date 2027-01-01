import type { PapelMembro } from '../blocos/nucleo/index.ts'
import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export type TelaEncaixe = 'hoje' | 'ficha' | 'painel'

export interface AcaoCartao {
  rotulo: string
  destino: string
  // Nome lido por leitor de tela quando o rótulo sozinho não diz de quem é a ação.
  rotuloAcessivel?: string
}

export interface ItemCartao {
  id: string
  titulo: string
  detalhe?: string
  etiqueta?: string
  acao?: AcaoCartao
}

export type ConteudoCartao =
  | { tipo: 'texto'; mensagem: string }
  | { tipo: 'lista'; itens: ItemCartao[]; vazio?: string }
  | { tipo: 'indicador'; valor: string; descricao: string }
  | { tipo: 'erro'; mensagem: string }

export interface Cartao {
  id: string
  encaixeId: string
  bloco: BlocoId
  horario?: string
  prioridade: number
  titulo: string
  subtitulo?: string
  conteudo: ConteudoCartao
  acao?: AcaoCartao
  erro?: boolean
}

export interface ContextoEncaixe {
  espacoId: string
  usuarioId: string
  papel: PapelMembro
  fuso: string
  permiteTeste?: boolean
  dataHoje: string
  blocosLigados: readonly BlocoId[]
  t: FuncaoTradutorTermos
  tx: TransacaoNodePg
  sinalizarImplantacaoConcluidaPendente?: () => void
}

export interface ParametrosEncaixe {
  agora: Date
  pessoaId?: string
}

export interface Encaixe {
  id: string
  tela: TelaEncaixe
  bloco: BlocoId
  prioridade: number
  papelMinimo: PapelMembro
  papeisExcluidos?: readonly PapelMembro[]
  carregar(contexto: ContextoEncaixe, parametros: ParametrosEncaixe): Promise<Cartao[]>
}

// Linha do tempo da ficha (PES.6): cada bloco transforma os eventos dos tipos dele em frases legíveis.
export interface EventoParaDescrever {
  id: string
  tipo: string
  alvoId: string
  dados: Record<string, unknown>
}

export interface ContextoDescricao {
  espacoId: string
  t: FuncaoTradutorTermos
  tx: TransacaoNodePg
}

export interface DescritorEventos {
  bloco: BlocoId
  tipos: readonly string[]
  // Frase de cada evento pelo id; null esconde o evento (por exemplo, a metade repetida de uma troca).
  descrever(contexto: ContextoDescricao, eventos: readonly EventoParaDescrever[]): Promise<Map<string, string | null>>
}
