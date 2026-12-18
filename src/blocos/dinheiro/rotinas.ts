import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { gerarContasPagarNoBanco } from './contas-pagar.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { inicializarCategoriasNoBanco } from './config.ts'
import { lerConfiguracaoEspacoNoBanco, type ExecutorTarefa, type RotinaAgendada } from '../nucleo/index.ts'
import { sincronizarAssinaturasPorEventosVinculoNoBanco } from './assinaturas.ts'
import { gerarCobrancasDoEspacoNoBanco } from './geracao-cobrancas.ts'
import { prepararLembretesPagamentoDoEspacoNoBanco } from './lembretes-pagamento.ts'

export const TIPO_TAREFA_SINCRONIZAR_ASSINATURAS_VINCULOS =
  'dinheiro.sincronizar_assinaturas_vinculos'

export const TIPO_TAREFA_GERAR_COBRANCAS = 'dinheiro.gerar_cobrancas'

// Rotina horária (DIN.4): escuta eventos de encerramento e troca de grupo em vínculos e atualiza assinaturas.
export const rotinaSincronizarAssinaturasVinculos: RotinaAgendada = {
  nome: TIPO_TAREFA_SINCRONIZAR_ASSINATURAS_VINCULOS,
  bloco: 'dinheiro',
  quando: 'hora',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_SINCRONIZAR_ASSINATURAS_VINCULOS,
      chaveIdempotencia: `${TIPO_TAREFA_SINCRONIZAR_ASSINATURAS_VINCULOS}:${ctx.dataLocal}T${ctx.horaLocalTexto}`,
      dados: {
        dataLocal: ctx.dataLocal,
        horaLocal: ctx.horaLocalTexto,
      },
    },
  ],
}

// Rotina diária (DIN.7): gera cobranças da competência para assinaturas ativas com o espaço como recebedor.
export const rotinaGerarCobrancas: RotinaAgendada = {
  nome: TIPO_TAREFA_GERAR_COBRANCAS,
  bloco: 'dinheiro',
  quando: 'diaria',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_GERAR_COBRANCAS,
      chaveIdempotencia: `${TIPO_TAREFA_GERAR_COBRANCAS}:${ctx.dataLocal}`,
      dados: {
        dataLocal: ctx.dataLocal,
      },
    },
  ],
}

export const executarSincronizarAssinaturasVinculos: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await sincronizarAssinaturasPorEventosVinculoNoBanco(tx, tarefa.espacoId, { agora })
}

export const executarGerarCobrancas: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await gerarCobrancasDoEspacoNoBanco(tx, tarefa.espacoId, { agora })
}

export const TIPO_TAREFA_INICIALIZAR_CATEGORIAS = 'dinheiro.inicializar_categorias'
export const rotinaInicializarCategorias: RotinaAgendada = {
  nome: TIPO_TAREFA_INICIALIZAR_CATEGORIAS,
  bloco: 'dinheiro',
  quando: 'diaria',
  criarTarefas: () => [{ tipo: TIPO_TAREFA_INICIALIZAR_CATEGORIAS, chaveIdempotencia: `${TIPO_TAREFA_INICIALIZAR_CATEGORIAS}:v1`, dados: {} }],
}
export const executarInicializarCategorias: ExecutorTarefa = async ({ tx, tarefa }) => {
  const { pacoteId } = await lerConfiguracaoEspacoNoBanco(tx, tarefa.espacoId)
  const pacote = obterPacote(pacoteId)
  if (!pacote) throw new Error('Pacote não encontrado para inicialização das categorias.')
  await inicializarCategoriasNoBanco(tx, tarefa.espacoId, pacote)
}

export const TIPO_TAREFA_GERAR_CONTAS_PAGAR = 'dinheiro.gerar_contas_pagar'
export const rotinaGerarContasPagar: RotinaAgendada = {
  nome: TIPO_TAREFA_GERAR_CONTAS_PAGAR, bloco: 'dinheiro', quando: 'diaria',
  criarTarefas: (ctx) => [{ tipo: TIPO_TAREFA_GERAR_CONTAS_PAGAR, chaveIdempotencia: `${TIPO_TAREFA_GERAR_CONTAS_PAGAR}:${ctx.dataLocal}`, dados: { dataLocal: ctx.dataLocal } }],
}
export const executarGerarContasPagar: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await gerarContasPagarNoBanco(tx, tarefa.espacoId, { agora })
}

export const TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO = 'dinheiro.preparar_lembretes_pagamento'

// Rotina diária (DIN.15): prepara lembretes de pagamento (3 dias antes e 1 dia depois do vencimento) no envio assistido.
export const rotinaPrepararLembretesPagamento: RotinaAgendada = {
  nome: TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO,
  bloco: 'dinheiro',
  quando: 'diaria',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO,
      chaveIdempotencia: `${TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO}:${ctx.dataLocal}`,
      dados: {
        dataLocal: ctx.dataLocal,
      },
    },
  ],
}

export const executarPrepararLembretesPagamento: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  const dataLocal =
    typeof tarefa.dados?.dataLocal === 'string' && ehDataIsoValida(tarefa.dados.dataLocal)
      ? tarefa.dados.dataLocal
      : undefined
  await prepararLembretesPagamentoDoEspacoNoBanco(tx, tarefa.espacoId, {
    agora,
    dataReferencia: dataLocal,
  })
}

export const ROTINAS_DINHEIRO: ReadonlyArray<RotinaAgendada> = [
  rotinaSincronizarAssinaturasVinculos,
  rotinaGerarCobrancas,
  rotinaInicializarCategorias,
  rotinaGerarContasPagar,
  rotinaPrepararLembretesPagamento,
]

export const EXECUTORES_DINHEIRO: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_SINCRONIZAR_ASSINATURAS_VINCULOS]: executarSincronizarAssinaturasVinculos,
  [TIPO_TAREFA_GERAR_COBRANCAS]: executarGerarCobrancas,
  [TIPO_TAREFA_GERAR_CONTAS_PAGAR]: executarGerarContasPagar,
  [TIPO_TAREFA_INICIALIZAR_CATEGORIAS]: executarInicializarCategorias,
  [TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO]: executarPrepararLembretesPagamento,
}
