import { eq, sql } from 'drizzle-orm'
import { ENCAIXES_AUTOMACOES } from '../blocos/automacoes/index.ts'
import { ENCAIXES_AGENDA } from '../blocos/agenda/index.ts'
import { ENCAIXES_DINHEIRO } from '../blocos/dinheiro/index.ts'
import { ENCAIXES_DOCUMENTOS } from '../blocos/documentos/index.ts'
import {
  blocoLigado,
  criarTradutorDoEspaco,
  ENCAIXES_NUCLEO,
  espacos,
  papelAtendeMinimo,
  sanitizarTrocasDicionario,
  type EspacoDoUsuario,
} from '../blocos/nucleo/index.ts'
import { ENCAIXES_PESSOAS } from '../blocos/pessoas/index.ts'
import { ENCAIXES_PRESENCA } from '../blocos/presenca/index.ts'
import { ENCAIXES_RETENCAO } from '../blocos/retencao/index.ts'
import { ENCAIXES_VENDAS } from '../blocos/vendas/index.ts'
import { criarEncaixeImplantacao } from '../implantacao/index.ts'
import { criarEncaixeHojePendentes } from '../pendentes/index.ts'
import {
  MENSAGEM_ERRO_ENCAIXE,
  ordenarCartoes,
  type RespostaHoje,
} from '../lib/hoje.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'
import type { Cartao, ContextoEncaixe, Encaixe } from './tipos.ts'

export type {
  AcaoCartao,
  Cartao,
  ConteudoCartao,
  ContextoEncaixe,
  Encaixe,
  ItemCartao,
  ParametrosEncaixe,
  TelaEncaixe,
} from './tipos.ts'
export type { ContextoDescricao, DescritorEventos, EventoParaDescrever } from './tipos.ts'
export { DESCRITORES_EVENTOS_PRODUCAO, FRASE_EVENTO_GENERICA, montarFicha } from './ficha.ts'

// Registro de produção: apenas encaixes declarados pelos blocos (nunca inclui encaixes de teste).
export const ENCAIXES_PRODUCAO: readonly Encaixe[] = [
  criarEncaixeImplantacao(),
  criarEncaixeHojePendentes(),
  ...ENCAIXES_NUCLEO,
  ...ENCAIXES_AUTOMACOES,
  ...ENCAIXES_AGENDA,
  ...ENCAIXES_DINHEIRO,
  ...ENCAIXES_DOCUMENTOS,
  ...ENCAIXES_PESSOAS,
  ...ENCAIXES_PRESENCA,
  ...ENCAIXES_RETENCAO,
  ...ENCAIXES_VENDAS,
]

export interface OpcoesExecutarHoje {
  tx: TransacaoNodePg
  contexto: ContextoSessao
  espaco: Pick<EspacoDoUsuario, 'id' | 'nome' | 'pacoteId' | 'blocosLigados' | 'dicionario'>
  ambiente?: string
  agora: Date
  encaixes?: readonly Encaixe[]
  aoFalharEncaixe?: (encaixe: Encaixe, erro: unknown) => void
}

function criarCartaoErro(encaixe: Encaixe): Cartao {
  return {
    id: `erro:${encaixe.id}`,
    encaixeId: encaixe.id,
    bloco: encaixe.bloco,
    prioridade: encaixe.prioridade,
    titulo: 'Parte indisponível',
    conteudo: {
      tipo: 'erro',
      mensagem: MENSAGEM_ERRO_ENCAIXE,
    },
    erro: true,
  }
}

export async function executarEncaixesHoje(opcoes: OpcoesExecutarHoje): Promise<RespostaHoje> {
  const { tx, contexto, espaco, agora, aoFalharEncaixe } = opcoes
  const listaEncaixes = opcoes.encaixes ?? ENCAIXES_PRODUCAO
  const agoraIso = agora.toISOString()

  const linhasEspaco = await tx
    .select({
      nome: espacos.nome,
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      dicionario: espacos.dicionario,
      dataHoje: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, contexto.espacoId))
    .limit(1)

  const dadosEspaco = linhasEspaco[0]
  if (!dadosEspaco) {
    throw new Error('CONTEXTO_INVALIDO')
  }

  const t = criarTradutorDoEspaco({
    pacoteId: dadosEspaco.pacoteId,
    dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
  })

  // Filtro prévio por tela, bloco ligado, papelMinimo e papeisExcluidos: encaixes filtrados não executam consulta nenhuma.
  const elegiveis = listaEncaixes.filter(
    (encaixe) =>
      encaixe.tela === 'hoje' &&
      blocoLigado(espaco, encaixe.bloco) &&
      papelAtendeMinimo(contexto.papel, encaixe.papelMinimo) &&
      !encaixe.papeisExcluidos?.includes(contexto.papel),
  )

  const blocosLigados = espaco.blocosLigados ?? []
  const cartoes: Cartao[] = []
  let implantacaoConcluidaPendente = false

  // Execução sequencial com savepoint por encaixe na mesma transação somente leitura.
  for (const encaixe of elegiveis) {
    try {
      const gerados = await tx.transaction(async (subTx) => {
        const contextoEncaixe: ContextoEncaixe = {
          permiteTeste: opcoes.ambiente === 'teste' || opcoes.ambiente === 'desenvolvimento',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          papel: contexto.papel,
          fuso: dadosEspaco.fuso,
          dataHoje: dadosEspaco.dataHoje,
          blocosLigados,
          t,
          tx: subTx as unknown as TransacaoNodePg,
          sinalizarImplantacaoConcluidaPendente: () => {
            implantacaoConcluidaPendente = true
          },
        }
        return encaixe.carregar(contextoEncaixe, { agora })
      })
      cartoes.push(...gerados)
    } catch (erro) {
      aoFalharEncaixe?.(encaixe, erro)
      cartoes.push(criarCartaoErro(encaixe))
    }
  }

  return {
    data: dadosEspaco.dataHoje,
    fuso: dadosEspaco.fuso,
    espacoNome: dadosEspaco.nome,
    cartoes: ordenarCartoes(cartoes),
    ...(implantacaoConcluidaPendente ? { implantacaoConcluidaPendente: true } : {}),
  }
}
