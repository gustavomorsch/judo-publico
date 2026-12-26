import { eq, sql } from 'drizzle-orm'
import { DESCRITOR_EVENTOS_EQUIPE } from '../blocos/equipe/index.ts'
import { DESCRITOR_EVENTOS_EVENTOS } from '../blocos/eventos/index.ts'
import { DESCRITOR_EVENTOS_NIVEIS } from '../blocos/niveis/index.ts'
import {
  blocoLigado,
  criarTradutorDoEspaco,
  espacos,
  linhaDoTempo,
  papelAtendeMinimo,
  sanitizarTrocasDicionario,
  type EspacoDoUsuario,
} from '../blocos/nucleo/index.ts'
import { DESCRITOR_EVENTOS_PESSOAS, familia, idade, listarVinculosPessoa, obter } from '../blocos/pessoas/index.ts'
import { DESCRITOR_EVENTOS_PRESENCA } from '../blocos/presenca/index.ts'
import { calcularSituacaoFicha, type FichaDto, type ItemLinhaDoTempoDto } from '../lib/ficha.ts'
import { MENSAGEM_ERRO_ENCAIXE } from '../lib/hoje.ts'
import { obterCamposExtrasPessoaPacote, obterPacote } from '../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'
import type { Cartao, ContextoEncaixe, DescritorEventos, Encaixe } from './tipos.ts'

// Registro de produção dos descritores da linha do tempo, um por bloco que grava eventos de pessoa.
export const DESCRITORES_EVENTOS_PRODUCAO: readonly DescritorEventos[] = [
  DESCRITOR_EVENTOS_PESSOAS,
  DESCRITOR_EVENTOS_NIVEIS,
  DESCRITOR_EVENTOS_PRESENCA,
  DESCRITOR_EVENTOS_EQUIPE,
  DESCRITOR_EVENTOS_EVENTOS,
]

// Frase de um tipo que nenhum bloco descreve (ou cujo descritor falhou): a linha aparece, sem detalhe.
export const FRASE_EVENTO_GENERICA = 'Registro no histórico'

export interface OpcoesMontarFicha {
  tx: TransacaoNodePg
  contexto: ContextoSessao
  espaco: Pick<EspacoDoUsuario, 'id' | 'blocosLigados'>
  pessoaId: string
  agora: Date
  encaixes: readonly Encaixe[]
  descritores?: readonly DescritorEventos[]
  aoFalhar?: (origem: { tipo: 'encaixe' | 'descritor'; id: string; bloco: string }, erro: unknown) => void
}

function cartaoErro(encaixe: Encaixe): Cartao {
  return {
    id: `erro:${encaixe.id}`,
    encaixeId: encaixe.id,
    bloco: encaixe.bloco,
    prioridade: encaixe.prioridade,
    titulo: 'Parte indisponível',
    conteudo: { tipo: 'erro', mensagem: MENSAGEM_ERRO_ENCAIXE },
    erro: true,
  }
}

// Ficha da pessoa (PES.6) numa transação só. Devolve null quando a pessoa não está no espaço ativo (404).
// Cada seção de bloco e cada descritor rodam em savepoint: a falha de um vira o aviso daquela parte e o resto aparece.
export async function montarFicha(opcoes: OpcoesMontarFicha): Promise<FichaDto | null> {
  const { tx, contexto, espaco, pessoaId, agora, aoFalhar } = opcoes
  const descritores = opcoes.descritores ?? DESCRITORES_EVENTOS_PRODUCAO
  const naMesmaTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)

  const pessoa = await obter(naMesmaTransacao, contexto, pessoaId)
  if (!pessoa.ok) return null

  const [dadosEspaco] = await tx
    .select({
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      dicionario: espacos.dicionario,
      dataHoje: sql<string>`to_char((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, contexto.espacoId))
    .limit(1)
  if (!dadosEspaco) throw new Error('CONTEXTO_INVALIDO')
  const t = criarTradutorDoEspaco({
    pacoteId: dadosEspaco.pacoteId,
    dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
  })

  const vinculos = await listarVinculosPessoa(naMesmaTransacao, contexto, pessoaId, { agora: () => agora })
  if (!vinculos.ok) return null
  const parentes = await familia(naMesmaTransacao, contexto, pessoaId)
  if (!parentes.ok) return null

  // Seções dos blocos ligados na tela ficha, filtradas por papel antes de consultar.
  const secoes: Cartao[] = []
  const elegiveis = opcoes.encaixes.filter(
    (encaixe) =>
      encaixe.tela === 'ficha' &&
      blocoLigado(espaco, encaixe.bloco) &&
      papelAtendeMinimo(contexto.papel, encaixe.papelMinimo) &&
      !encaixe.papeisExcluidos?.includes(contexto.papel),
  )
  for (const encaixe of elegiveis) {
    try {
      const gerados = await tx.transaction(async (subTx) => {
        const contextoEncaixe: ContextoEncaixe = {
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          papel: contexto.papel,
          fuso: dadosEspaco.fuso,
          dataHoje: dadosEspaco.dataHoje,
          blocosLigados: espaco.blocosLigados ?? [],
          t,
          tx: subTx as unknown as TransacaoNodePg,
        }
        return encaixe.carregar(contextoEncaixe, { agora, pessoaId: pessoa.dados.id })
      })
      secoes.push(...gerados)
    } catch (erro) {
      aoFalhar?.({ tipo: 'encaixe', id: encaixe.id, bloco: encaixe.bloco }, erro)
      secoes.push(cartaoErro(encaixe))
    }
  }
  secoes.sort((a, b) => a.prioridade - b.prioridade)

  // Linha do tempo: do mais novo ao mais antigo, com frase do bloco dono do tipo e o nome de quem fez.
  const pagina = await linhaDoTempo(pessoa.dados.id, naMesmaTransacao, contexto)
  const frases = new Map<string, string | null>()
  for (const descritor of descritores) {
    const doBloco = pagina.eventos.filter((evento) => descritor.tipos.includes(evento.tipo))
    if (doBloco.length === 0) continue
    try {
      const descritas = await tx.transaction((subTx) =>
        descritor.descrever(
          { espacoId: contexto.espacoId, t, tx: subTx as unknown as TransacaoNodePg },
          doBloco.map((evento) => ({ id: evento.id, tipo: evento.tipo, alvoId: evento.alvoId, dados: evento.dados })),
        ),
      )
      for (const [id, frase] of descritas) frases.set(id, frase)
    } catch (erro) {
      aoFalhar?.({ tipo: 'descritor', id: descritor.bloco, bloco: descritor.bloco }, erro)
    }
  }

  const atores = [...new Set(pagina.eventos.map((evento) => evento.atorId).filter((id): id is string => Boolean(id)))]
  const nomesAtores = new Map<string, string>()
  if (atores.length > 0) {
    const res = await tx.execute<{ usuario_id: string; nome: string }>(sql`
      select usuario_id::text as usuario_id, nome
      from public.membros
      where espaco_id = ${contexto.espacoId}::uuid
        and usuario_id = any(${`{${atores.join(',')}}`}::uuid[])
    `)
    for (const linha of res.rows) nomesAtores.set(linha.usuario_id, linha.nome)
  }

  const itensLinha: ItemLinhaDoTempoDto[] = []
  for (const evento of pagina.eventos) {
    const frase = frases.has(evento.id) ? frases.get(evento.id)! : FRASE_EVENTO_GENERICA
    if (frase === null) continue
    itensLinha.push({
      id: evento.id,
      ocorridoEm: evento.ocorridoEm,
      frase,
      autor: evento.atorId ? (nomesAtores.get(evento.atorId) ?? null) : null,
    })
  }

  const ativos = vinculos.dados.filter((vinculo) => vinculo.ativo)
  const ultimoEncerrado = vinculos.dados
    .filter((vinculo) => vinculo.fimEm !== null)
    .sort((a, b) => (b.fimEm ?? '').localeCompare(a.fimEm ?? '') || b.inicioEm.localeCompare(a.inicioEm))[0]
  const definicoesCamposExtras = obterCamposExtrasPessoaPacote(obterPacote(dadosEspaco.pacoteId))
  return {
    pessoa: {
      id: pessoa.dados.id,
      nome: pessoa.dados.nome,
      idade: idade({ dataNascimento: pessoa.dados.dataNascimento }, dadosEspaco.dataHoje),
      dataNascimento: pessoa.dados.dataNascimento ?? null,
      telefone: pessoa.dados.telefone ?? null,
    },
    situacao: calcularSituacaoFicha(vinculos.dados, dadosEspaco.dataHoje),
    vinculos: ativos.map((v) => ({ id: v.id, grupoId: v.grupoId, grupoNome: v.grupoNome, localNome: v.localNome, inicioEm: v.inicioEm })),
    ultimoGrupoId: ultimoEncerrado?.grupoId ?? null,
    responsaveis: parentes.dados.responsaveis.map((r) => ({
      pessoaId: r.pessoaId,
      nome: r.nome,
      tipo: r.tipo,
      telefone: r.telefone,
      contatoPrincipal: r.contatoPrincipal,
    })),
    camposExtras: {
      definicoes: definicoesCamposExtras,
      valores: pessoa.dados.camposExtras ?? {},
    },
    secoes,
    linhaDoTempo: itensLinha,
  }
}
