// Registro central e agregador de pendentes por bloco (ATD.4), fora de src/blocos/ para evitar ciclos.
import { eq, sql } from 'drizzle-orm'
import { FONTE_PENDENTES_ATENDIMENTO_COM_CUIDADO } from './cuidado.ts'
import {
  blocoLigado,
  criarTradutorDoEspaco,
  espacos,
  papelAtendeMinimo,
  sanitizarTrocasDicionario,
  type EspacoDoUsuario,
} from '../blocos/nucleo/index.ts'
import type { Cartao, ContextoEncaixe, Encaixe } from '../encaixes/tipos.ts'
import {
  rotuloContagemPendentes,
  type ItemPendenteDto,
  type RespostaListaPendentesDto,
} from '../lib/pendentes.ts'
import { extrairCodigoErroBanco } from '../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'
import type {
  ContextoPendentes,
  FontePendentes,
  ResultadoResolverPendente,
} from './tipos.ts'

export type {
  ContextoPendentes,
  FontePendentes,
  ItemPendenteBruto,
  ResultadoResolverPendente,
} from './tipos.ts'

export function montarFontesPendentes(
  fontes: readonly FontePendentes[],
): readonly FontePendentes[] {
  const idsVistos = new Set<string>()
  for (const fonte of fontes) {
    if (idsVistos.has(fonte.id)) {
      throw new Error(`Fonte de pendentes duplicada: ${fonte.id}`)
    }
    idsVistos.add(fonte.id)
  }
  return Object.freeze([...fontes])
}

// Registro de produção: atendimento (enriquecido com respostas ao cuidado, RET.1); REP.3 entrará em card próprio.
// Fontes de teste nunca entram aqui.
export const FONTES_PENDENTES_PRODUCAO: readonly FontePendentes[] = montarFontesPendentes([
  FONTE_PENDENTES_ATENDIMENTO_COM_CUIDADO,
])

export interface OpcoesPendentesBase {
  tx: TransacaoNodePg
  contexto: ContextoSessao
  espaco: Pick<EspacoDoUsuario, 'id' | 'blocosLigados'>
  agora: Date
  fontes?: readonly FontePendentes[]
  aoFalharFonte?: (fonte: FontePendentes, erro: unknown) => void
}

async function carregarContextoBase(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  espaco: Pick<EspacoDoUsuario, 'id' | 'blocosLigados'>,
  agora: Date,
): Promise<Omit<ContextoPendentes, 'tx'>> {
  const [dadosEspaco] = await tx
    .select({
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      dicionario: espacos.dicionario,
      blocosLigados: espacos.blocosLigados,
      dataHoje: sql<string>`to_char((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, contexto.espacoId))
    .limit(1)

  if (!dadosEspaco) {
    throw new Error('CONTEXTO_INVALIDO')
  }

  const t = criarTradutorDoEspaco({
    pacoteId: dadosEspaco.pacoteId,
    dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
  })

  return {
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
    papel: contexto.papel,
    fuso: dadosEspaco.fuso,
    dataHoje: dadosEspaco.dataHoje,
    agora,
    blocosLigados: dadosEspaco.blocosLigados ?? espaco.blocosLigados ?? [],
    t,
  }
}

function filtrarFontesElegiveis(
  fontes: readonly FontePendentes[],
  espaco: Pick<EspacoDoUsuario, 'blocosLigados'>,
  papel: ContextoSessao['papel'],
): FontePendentes[] {
  return fontes.filter(
    (fonte) =>
      blocoLigado(espaco, fonte.bloco) &&
      papelAtendeMinimo(papel, fonte.papelMinimo),
  )
}

export async function contarPendentesComContexto(opcoes: {
  tx: TransacaoNodePg
  contextoBase: Omit<ContextoPendentes, 'tx'>
  fontes?: readonly FontePendentes[]
  aoFalharFonte?: (fonte: FontePendentes, erro: unknown) => void
}): Promise<{ total: number; fontesComFalha: string[] }> {
  const listaFontes = opcoes.fontes ?? FONTES_PENDENTES_PRODUCAO
  const elegiveis = filtrarFontesElegiveis(
    listaFontes,
    { blocosLigados: [...opcoes.contextoBase.blocosLigados] },
    opcoes.contextoBase.papel,
  )

  let total = 0
  const fontesComFalha: string[] = []

  // Savepoint por fonte: falha em uma fonte não interrompe nem apaga o resultado das outras.
  for (const fonte of elegiveis) {
    try {
      const subtotal = await opcoes.tx.transaction(async (subTx) =>
        fonte.contar({
          ...opcoes.contextoBase,
          tx: subTx as unknown as TransacaoNodePg,
        }),
      )
      total += Math.max(0, Math.trunc(subtotal))
    } catch (erro) {
      opcoes.aoFalharFonte?.(fonte, erro)
      fontesComFalha.push(fonte.id)
    }
  }

  return { total, fontesComFalha }
}

export async function contarPendentesAgregados(
  opcoes: OpcoesPendentesBase,
): Promise<{ total: number; fontesComFalha: string[] }> {
  const contextoBase = await carregarContextoBase(
    opcoes.tx,
    opcoes.contexto,
    opcoes.espaco,
    opcoes.agora,
  )
  return contarPendentesComContexto({
    tx: opcoes.tx,
    contextoBase,
    fontes: opcoes.fontes,
    aoFalharFonte: opcoes.aoFalharFonte,
  })
}

export async function listarPendentesAgregados(
  opcoes: OpcoesPendentesBase & { pagina: number; limite: number },
): Promise<RespostaListaPendentesDto> {
  const contextoBase = await carregarContextoBase(
    opcoes.tx,
    opcoes.contexto,
    opcoes.espaco,
    opcoes.agora,
  )
  const listaFontes = opcoes.fontes ?? FONTES_PENDENTES_PRODUCAO
  const elegiveis = filtrarFontesElegiveis(
    listaFontes,
    { blocosLigados: [...contextoBase.blocosLigados] },
    contextoBase.papel,
  )

  const deslocamento = opcoes.pagina * opcoes.limite
  const limitePorFonte = deslocamento + opcoes.limite + 1

  const todos: Array<{ fonte: string; esperandoMs: number; dto: ItemPendenteDto }> = []
  let total = 0
  const fontesComFalha: string[] = []

  // Savepoint por fonte: se uma fonte falhar, as demais seguem normalmente e a tela recebe o aviso.
  for (const fonte of elegiveis) {
    try {
      const resultadoFonte = await opcoes.tx.transaction(async (subTx) => {
        const ctxFonte: ContextoPendentes = {
          ...contextoBase,
          tx: subTx as unknown as TransacaoNodePg,
        }
        const [subtotal, itensFonte] = await Promise.all([
          fonte.contar(ctxFonte),
          fonte.listar(ctxFonte, { limite: limitePorFonte }),
        ])
        return { subtotal, itensFonte }
      })

      total += Math.max(0, Math.trunc(resultadoFonte.subtotal))
      for (const item of resultadoFonte.itensFonte) {
        todos.push({
          fonte: fonte.id,
          esperandoMs: item.esperandoDesde.getTime(),
          dto: {
            id: item.id,
            fonte: fonte.id,
            titulo: item.titulo,
            tipo: item.tipo,
            esperandoDesde: item.esperandoDesde.toISOString(),
            vistoAte: item.vistoAte.toISOString(),
            linkConversa: item.linkConversa,
          },
        })
      }
    } catch (erro) {
      opcoes.aoFalharFonte?.(fonte, erro)
      fontesComFalha.push(fonte.id)
    }
  }

  todos.sort(
    (a, b) =>
      a.esperandoMs - b.esperandoMs ||
      a.fonte.localeCompare(b.fonte, 'en') ||
      a.dto.id.localeCompare(b.dto.id, 'en'),
  )

  const fatia = todos.slice(deslocamento, deslocamento + opcoes.limite)
  const temMais = todos.length > deslocamento + opcoes.limite

  return {
    agora: opcoes.agora.toISOString(),
    fuso: contextoBase.fuso,
    total,
    itens: fatia.map((entrada) => entrada.dto),
    pagina: opcoes.pagina,
    limite: opcoes.limite,
    proximaPagina: temMais ? opcoes.pagina + 1 : null,
    fontesComFalha,
    podeResolver: opcoes.contexto.papel === 'dono',
  }
}

export async function resolverPendenteAgregado(
  opcoes: OpcoesPendentesBase & { fonteId: string; itemId: string; vistoAte: Date },
): Promise<ResultadoResolverPendente> {
  if (opcoes.contexto.papel !== 'dono') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Apenas o dono pode marcar um pendente como resolvido.',
    }
  }

  const contextoBase = await carregarContextoBase(
    opcoes.tx,
    opcoes.contexto,
    opcoes.espaco,
    opcoes.agora,
  )
  const listaFontes = opcoes.fontes ?? FONTES_PENDENTES_PRODUCAO
  const elegiveis = filtrarFontesElegiveis(
    listaFontes,
    { blocosLigados: [...contextoBase.blocosLigados] },
    contextoBase.papel,
  )

  const fonte = elegiveis.find((f) => f.id === opcoes.fonteId)
  if (!fonte) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Fonte de pendentes não encontrada.',
    }
  }

  return fonte.resolver(
    {
      ...contextoBase,
      tx: opcoes.tx,
    },
    { itemId: opcoes.itemId, vistoAte: opcoes.vistoAte },
  )
}

export const ID_ENCAIXE_HOJE_PENDENTES = 'pendentes.resumo'

// Encaixe do Hoje (ATD.4): usa exatamente a mesma contagem das fontes de pendentes.
// Só aparece para dono e Rahz; some quando há zero pendentes.
export function criarEncaixeHojePendentes(
  fontes: readonly FontePendentes[] = FONTES_PENDENTES_PRODUCAO,
  opcoes: { aoFalharFonte?: (fonte: FontePendentes, erro: unknown) => void } = {},
): Encaixe {
  return {
    id: ID_ENCAIXE_HOJE_PENDENTES,
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 11,
    papelMinimo: 'dono',
    async carregar(ctx: ContextoEncaixe, parametros): Promise<Cartao[]> {
      const { total, fontesComFalha } = await contarPendentesComContexto({
        tx: ctx.tx,
        contextoBase: {
          espacoId: ctx.espacoId,
          usuarioId: ctx.usuarioId,
          papel: ctx.papel,
          fuso: ctx.fuso,
          dataHoje: ctx.dataHoje,
          agora: parametros.agora,
          blocosLigados: ctx.blocosLigados,
          t: ctx.t,
        },
        fontes,
        aoFalharFonte: (fonte, erro) => {
          if (opcoes.aoFalharFonte) {
            opcoes.aoFalharFonte(fonte, erro)
            return
          }
          console.error(
            JSON.stringify({
              rota: '/api/hoje',
              encaixeId: ID_ENCAIXE_HOJE_PENDENTES,
              fonte: fonte.id,
              bloco: fonte.bloco,
              codigo: extrairCodigoErroBanco(erro),
              espacoId: ctx.espacoId,
              usuarioId: ctx.usuarioId,
            }),
          )
        },
      })

      // Erro nunca aparece como zero pendentes: se nenhuma fonte conseguiu carregar, o Hoje mostra cartão de erro.
      if (fontesComFalha.length > 0 && total === 0) {
        throw new Error('FONTES_PENDENTES_INDISPONIVEIS')
      }

      if (total === 0) return []

      return [
        {
          id: ID_ENCAIXE_HOJE_PENDENTES,
          encaixeId: ID_ENCAIXE_HOJE_PENDENTES,
          bloco: 'nucleo',
          prioridade: 11,
          titulo: rotuloContagemPendentes(total),
          conteudo: {
            tipo: 'texto',
            mensagem:
              fontesComFalha.length > 0
                ? 'Uma parte dos pendentes não carregou. Abra a lista para conferir.'
                : total === 1
                  ? 'Aguardando resposta humana.'
                  : 'Contatos aguardando resposta humana.',
          },
          acao: {
            rotulo: 'Abrir pendentes',
            destino: '/pendentes',
          },
        },
      ]
    },
  }
}
