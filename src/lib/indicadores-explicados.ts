// Contratos puros e formatadores dos cartões de indicadores explicados (GES.5).
import type { DestinoAcaoIndicador, PainelCartoesIndicador } from '../pacotes/tipos.ts'
import type { SentidoBomIndicador, UnidadeIndicador } from './indicadores.ts'
import {
  classificarTipoRitmoIndicador,
  formatarValorIndicadorMeta,
  type SituacaoMeta,
} from './metas.ts'
import { formatarRotuloMesAnterior } from './painel-financeiro.ts'

export type EstadoComparacaoCartao =
  | 'melhorou'
  | 'piorou'
  | 'estavel'
  | 'em_andamento'
  | 'sem_base'
  | 'sem_historico'

export interface HistoricoCartaoIndicadorDto {
  mes: string
  valor: number | null
  confiavel: boolean
}

export interface MetaResumoCartaoIndicadorDto {
  metaId: string
  valorAlvo: number
  fim: string
  situacao: SituacaoMeta
}

export interface CartaoIndicadorDto {
  indicadorId: string
  painel: PainelCartoesIndicador
  titulo: string
  unidade: UnidadeIndicador
  sentidoBom: SentidoBomIndicador
  valorAtual: number | null
  meta: MetaResumoCartaoIndicadorDto | null
  anterior: HistoricoCartaoIndicadorDto
  oQueE: string
  alavancas: string[]
  proximaAcao: {
    rotulo: string
    destino: DestinoAcaoIndicador
  }
}

export interface IndicadorFalhaCartaoDto {
  indicadorId: string
  titulo: string
}

export interface RespostaCartoesIndicadorDto {
  painel: PainelCartoesIndicador
  periodo: string
  mesAnterior: string
  hoje: string
  fuso: string
  cartoes: CartaoIndicadorDto[]
  indicadoresComFalha: IndicadorFalhaCartaoDto[]
}

export interface RespostaRegistrarToqueAcaoDto {
  registrado: boolean
  id: string | null
  indicadorId: string
  tocadoEm: string | null
}

export interface ToqueAcaoDemoDto {
  id: string
  indicadorId: string
  membroId: string
  tocadoEm: string
}

export interface RespostaListaToquesDemoDto {
  toques: ToqueAcaoDemoDto[]
}

export interface AvaliacaoComparacaoCartao {
  estado: EstadoComparacaoCartao
  rotuloCurto: string
  texto: string
}

export function formatarValorCartaoIndicador(
  valor: number | null | undefined,
  unidade: UnidadeIndicador,
  opcoes: { maiusculaSemDados?: boolean } = {},
): string {
  if (valor === null || valor === undefined || !Number.isFinite(valor)) {
    return opcoes.maiusculaSemDados ? 'Sem dados' : 'sem dados'
  }
  return formatarValorIndicadorMeta(valor, unidade)
}

function formatarDiferencaValor(diferencaAbsoluta: number, unidade: UnidadeIndicador): string {
  if (unidade === 'centavos') {
    return formatarValorIndicadorMeta(Math.round(diferencaAbsoluta), 'centavos')
  }
  const inteiro = Math.round(diferencaAbsoluta)
  const formatado = new Intl.NumberFormat('pt-BR').format(inteiro)
  if (unidade === 'percentual') {
    return `${formatado} p.p.`
  }
  return formatado
}

export function formatarLinhaComoEsta(
  cartao: Pick<CartaoIndicadorDto, 'valorAtual' | 'unidade' | 'meta' | 'anterior'>,
  mesAtual: string,
): string {
  const atualTexto = formatarValorCartaoIndicador(cartao.valorAtual, cartao.unidade)
  const metaTexto = cartao.meta
    ? `meta ${formatarValorIndicadorMeta(cartao.meta.valorAlvo, cartao.unidade)}`
    : 'sem meta'
  const rotuloAnterior = formatarRotuloMesAnterior(mesAtual, cartao.anterior.mes)

  let anteriorTexto: string
  if (!cartao.anterior.confiavel) {
    anteriorTexto = `${rotuloAnterior} sem histórico`
  } else if (cartao.anterior.valor === null) {
    anteriorTexto = `${rotuloAnterior} sem dados`
  } else {
    anteriorTexto = `${rotuloAnterior} ${formatarValorIndicadorMeta(cartao.anterior.valor, cartao.unidade)}`
  }

  return `${atualTexto} · ${metaTexto} · ${anteriorTexto}`
}

export function avaliarComparacaoCartaoIndicador(
  cartao: Pick<CartaoIndicadorDto, 'indicadorId' | 'unidade' | 'sentidoBom' | 'valorAtual' | 'anterior'>,
  mesAtual: string,
): AvaliacaoComparacaoCartao {
  const rotuloAnterior = formatarRotuloMesAnterior(mesAtual, cartao.anterior.mes)

  if (cartao.valorAtual === null) {
    return {
      estado: 'sem_base',
      rotuloCurto: 'Sem dados até hoje',
      texto: 'Ainda não há dados suficientes neste mês até hoje para comparar.',
    }
  }

  if (!cartao.anterior.confiavel) {
    return {
      estado: 'sem_historico',
      rotuloCurto: 'Sem histórico',
      texto: `Valor até hoje no mês atual. Sem histórico confiável para comparar com ${rotuloAnterior}.`,
    }
  }

  if (cartao.anterior.valor === null) {
    return {
      estado: 'sem_base',
      rotuloCurto: 'Sem comparação',
      texto: `Valor até hoje no mês atual. Não houve dados em ${rotuloAnterior} para comparar.`,
    }
  }

  const diferenca = cartao.valorAtual - cartao.anterior.valor
  const diferencaAbs = Math.abs(diferenca)
  const diferencaTexto = formatarDiferencaValor(diferencaAbs, cartao.unidade)
  const ehFluxoMensal =
    classificarTipoRitmoIndicador(cartao.indicadorId, cartao.unidade) === 'fluxo_mensal'

  // Em Recebido (fluxo mensal acumulado), o mês atual ainda não terminou e o anterior está completo:
  // nunca concluir que piorou só porque o mês ainda está em andamento.
  if (ehFluxoMensal) {
    if (diferenca > 0) {
      return {
        estado: 'melhorou',
        rotuloCurto: 'Melhorou até hoje',
        texto: `Melhorou até hoje: já entrou ${diferencaTexto} a mais do que em todo o mês de ${rotuloAnterior}.`,
      }
    }
    if (diferenca === 0) {
      return {
        estado: 'estavel',
        rotuloCurto: 'Igual até hoje',
        texto: `Igual até hoje ao total de ${rotuloAnterior}, com o mês atual ainda em andamento.`,
      }
    }
    return {
      estado: 'em_andamento',
      rotuloCurto: 'Mês em andamento',
      texto: `Mês em andamento até hoje: faltam ${diferencaTexto} para alcançar o total de ${rotuloAnterior}.`,
    }
  }

  if (diferenca === 0) {
    return {
      estado: 'estavel',
      rotuloCurto: 'Estável até hoje',
      texto: `Estável até hoje em relação a ${rotuloAnterior}.`,
    }
  }

  const melhorou =
    cartao.sentidoBom === 'subir' ? diferenca > 0 : diferenca < 0

  if (melhorou) {
    const verbo = diferenca > 0 ? 'subiu' : 'caiu'
    return {
      estado: 'melhorou',
      rotuloCurto: 'Melhorou até hoje',
      texto: `Melhorou até hoje: ${verbo} ${diferencaTexto} em relação a ${rotuloAnterior}.`,
    }
  }

  const verbo = diferenca > 0 ? 'subiu' : 'caiu'
  return {
    estado: 'piorou',
    rotuloCurto: 'Piorou até hoje',
    texto: `Piorou até hoje: ${verbo} ${diferencaTexto} em relação a ${rotuloAnterior}.`,
  }
}
