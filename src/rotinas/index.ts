import { EXECUTORES_DOCUMENTOS, ROTINAS_DOCUMENTOS } from '../blocos/documentos/index.ts'
// Registro central de rotinas agendadas por bloco (AGD.4), fora de src/blocos/ para evitar ciclos.
import { EXECUTORES_AGENDA, ROTINAS_AGENDA } from '../blocos/agenda/index.ts'
import { EXECUTORES_ATENDIMENTO } from '../blocos/atendimento/index.ts'
import { criarExecutoresReceitas, ROTINAS_AUTOMACOES } from '../blocos/automacoes/index.ts'
import { EXECUTORES_DINHEIRO, ROTINAS_DINHEIRO } from '../blocos/dinheiro/index.ts'
import { ROTINAS_GESTAO } from '../blocos/gestao/index.ts'
import {
  EXECUTORES_NUCLEO,
  ROTINAS_NUCLEO,
  type ExecutorTarefa,
  type RotinaAgendada,
} from '../blocos/nucleo/index.ts'
import { EXECUTORES_REPUTACAO, ROTINAS_REPUTACAO } from '../blocos/reputacao/index.ts'
import { EXECUTORES_RETENCAO, ROTINAS_RETENCAO } from '../blocos/retencao/index.ts'
import { EXECUTORES_VENDAS, ROTINAS_VENDAS } from '../blocos/vendas/index.ts'
import { RECEITAS_PRODUCAO } from '../receitas/index.ts'

export const ROTINAS_PRODUCAO: ReadonlyArray<RotinaAgendada> = [
  ...ROTINAS_NUCLEO,
  ...ROTINAS_AGENDA,
  ...ROTINAS_DINHEIRO,
  ...ROTINAS_RETENCAO,
  ...ROTINAS_REPUTACAO,
  ...ROTINAS_DOCUMENTOS,
  ...ROTINAS_VENDAS,
  ...ROTINAS_AUTOMACOES,
  // Os executores precisam do canal de envio do ambiente e entram no agendador (GES.6).
  ...ROTINAS_GESTAO,
]

export const EXECUTORES_PRODUCAO: Readonly<Record<string, ExecutorTarefa>> = {
  ...EXECUTORES_NUCLEO,
  ...EXECUTORES_AGENDA,
  ...EXECUTORES_DINHEIRO,
  ...EXECUTORES_RETENCAO,
  ...EXECUTORES_REPUTACAO,
  ...EXECUTORES_DOCUMENTOS,
  ...EXECUTORES_ATENDIMENTO,
  ...EXECUTORES_VENDAS,
  ...criarExecutoresReceitas(RECEITAS_PRODUCAO),
}
