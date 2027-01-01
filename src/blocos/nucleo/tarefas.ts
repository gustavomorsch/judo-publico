import { z } from 'zod'
import type { BlocoId } from '../../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { tarefas, type Tarefa } from './esquema.ts'

export const FREQUENCIAS_ROTINA = ['hora', 'diaria', 'segunda', 'dia1'] as const
export type FrequenciaRotina = (typeof FREQUENCIAS_ROTINA)[number]

export interface ContextoMomentoLocal {
  espacoId: string
  fuso: string
  agora: Date
  dataLocal: string
  horaLocal: number
  horaLocalTexto: string
  diaSemanaLocal: string
  diaMesLocal: number
}

export interface DefinicaoTarefaNova {
  tipo: string
  chaveIdempotencia: string
  dados?: Record<string, unknown>
  proximaTentativaEm?: Date
}

export interface RotinaAgendada {
  nome: string
  bloco?: BlocoId
  quando: FrequenciaRotina
  // O que a tela Automações mostra, quando `quando` é só o disparo usado para acertar a hora local.
  frequenciaNaTela?: FrequenciaRotina
  criarTarefas: (ctx: ContextoMomentoLocal) => DefinicaoTarefaNova[] | Promise<DefinicaoTarefaNova[]>
}

// Pedido externo que não pode se repetir. O agendador faz o commit do que o executor gravou, com a tarefa ainda
// rodando, só então faz o pedido, e grava o resultado e a conclusão em outra transação. Se o Worker cair no meio, a tarefa
// volta a ser executada: o executor precisa reconhecer a tentativa já gravada e não pedir de novo (COM.4).
export type AcaoAposCommit = () => Promise<(tx: TransacaoNodePg) => Promise<void>>

export type ExecutorTarefa = (ctx: {
  tx: TransacaoNodePg
  tarefa: Tarefa
  agora: Date
  origemUrl?: string
}) => Promise<void | AcaoAposCommit> | void

export interface ResultadoEnfileirarTarefa {
  criada: boolean
  id?: string
  espacoId?: string
}

const LIMITE_BYTES_DADOS_TAREFA = 8_192
const PADRAO_CODIGO_ERRO = /^[A-Z0-9_.:-]{1,120}$/

const CHAVES_PROIBIDAS_DADOS = new Set([
  'nome',
  'email',
  'e_mail',
  'telefone',
  'celular',
  'whatsapp',
  'cpf',
  'cnpj',
  'documento',
  'observacao',
  'observacoes',
  'mensagem',
  'texto',
  'senha',
  'password',
  'token',
  'secret',
  'segredo',
  'authorization',
  'cookie',
])

function contemChaveProibida(valor: unknown, profundidade = 0): boolean {
  if (profundidade > 6) return true
  if (Array.isArray(valor)) {
    return valor.some((item) => contemChaveProibida(item, profundidade + 1))
  }
  if (typeof valor === 'object' && valor !== null) {
    for (const [chave, filho] of Object.entries(valor)) {
      const normalizada = chave.toLowerCase().replace(/[^a-z0-9_]/g, '')
      if (CHAVES_PROIBIDAS_DADOS.has(normalizada)) {
        return true
      }
      if (contemChaveProibida(filho, profundidade + 1)) {
        return true
      }
    }
  }
  return false
}

export const esquemaNovaTarefa = z.object({
  tipo: z.string().trim().min(1).max(120),
  chaveIdempotencia: z.string().trim().min(1).max(200),
  dados: z
    .record(z.string(), z.unknown())
    .default({})
    .refine((obj) => !contemChaveProibida(obj), {
      message: 'Dados da tarefa não podem conter chaves de dado pessoal ou segredo.',
    })
    .refine((obj) => JSON.stringify(obj).length <= LIMITE_BYTES_DADOS_TAREFA, {
      message: 'Dados da tarefa excedem o limite técnico.',
    }),
  proximaTentativaEm: z.date().optional(),
})

export class ErroTarefaCodigo extends Error {
  readonly code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'ErroTarefaCodigo'
    this.code = code
  }
}

export function sanitizarCodigoErroTarefa(erro: unknown, profundidade = 0): string {
  if (profundidade > 3 || typeof erro !== 'object' || erro === null) {
    return 'ERRO_DESCONHECIDO'
  }
  if ('code' in erro) {
    const bruto = (erro as { code?: unknown }).code
    if (typeof bruto === 'string') {
      const normalizado = bruto.trim().toUpperCase()
      if (PADRAO_CODIGO_ERRO.test(normalizado)) {
        return normalizado
      }
    }
  }
  if ('cause' in erro) {
    return sanitizarCodigoErroTarefa((erro as { cause?: unknown }).cause, profundidade + 1)
  }
  return 'ERRO_DESCONHECIDO'
}

export async function enfileirarTarefaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  entrada: DefinicaoTarefaNova,
  agora: Date = new Date(),
): Promise<ResultadoEnfileirarTarefa> {
  const validada = esquemaNovaTarefa.safeParse({
    tipo: entrada.tipo,
    chaveIdempotencia: entrada.chaveIdempotencia,
    dados: entrada.dados ?? {},
    proximaTentativaEm: entrada.proximaTentativaEm,
  })
  if (!validada.success) {
    throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
  }

  const inseridas = await tx
    .insert(tarefas)
    .values({
      espacoId,
      tipo: validada.data.tipo,
      chaveIdempotencia: validada.data.chaveIdempotencia,
      dados: validada.data.dados,
      situacao: 'pendente',
      tentativas: 0,
      proximaTentativaEm: validada.data.proximaTentativaEm ?? agora,
      criadoEm: agora,
      atualizadoEm: agora,
    })
    .onConflictDoNothing({
      target: [tarefas.espacoId, tarefas.chaveIdempotencia],
    })
    .returning({ id: tarefas.id, espacoId: tarefas.espacoId })

  const primeira = inseridas[0]
  if (!primeira) {
    return { criada: false }
  }
  return { criada: true, id: primeira.id, espacoId: primeira.espacoId }
}
