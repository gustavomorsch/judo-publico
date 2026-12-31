import { desc, eq, sql } from 'drizzle-orm'
import { dadosDaPessoa as dadosNucleo, apagarDadosDaPessoa as apagarNucleo, pedidosTitular, lerExibicaoEspacoNoBanco } from '../blocos/nucleo/index.ts'
import { dadosDaPessoa as dadosPessoas, apagarDadosDaPessoa as apagarPessoas } from '../blocos/pessoas/index.ts'
import { dadosDaPessoa as dadosPresenca, apagarDadosDaPessoa as apagarPresenca } from '../blocos/presenca/index.ts'
import { dadosDaPessoa as dadosNiveis, apagarDadosDaPessoa as apagarNiveis } from '../blocos/niveis/index.ts'
import { dadosDaPessoa as dadosDocumentos, apagarDadosDaPessoa as apagarDocumentos } from '../blocos/documentos/index.ts'
import { dadosDaPessoa as dadosEquipe, apagarDadosDaPessoa as apagarEquipe } from '../blocos/equipe/index.ts'
import { dadosDaPessoa as dadosDinheiro, apagarDadosDaPessoa as apagarDinheiro } from '../blocos/dinheiro/index.ts'
import { dadosDaPessoa as dadosComunicacao, apagarDadosDaPessoa as apagarComunicacao } from '../blocos/comunicacao/index.ts'
import { listarIdsExecucoesDaPessoaNoBanco } from '../blocos/automacoes/index.ts'
import { dadosDaPessoa as dadosRetencao, apagarDadosDaPessoa as apagarRetencao } from '../blocos/retencao/index.ts'
import { dadosDaPessoa as dadosReputacao, apagarDadosDaPessoa as apagarReputacao } from '../blocos/reputacao/index.ts'
import { dadosDaPessoa as dadosEventos, apagarDadosDaPessoa as apagarEventos, impedimentoDaExclusao } from '../blocos/eventos/index.ts'
import { dadosDaPessoa as dadosAtendimento, apagarDadosDaPessoa as apagarAtendimento } from '../blocos/atendimento/index.ts'
import { dadosDaPessoa as dadosVendas, apagarDadosDaPessoa as apagarVendas } from '../blocos/vendas/index.ts'
import type { ColecoesTitular, ExportacaoTitular, PreviaTitular } from '../lib/dados-titular.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from './transacao.ts'

// Reputação antes de núcleo (links de avaliação) e pessoas por último: as demais referências são removidas antes da entidade raiz.
const BLOCOS_TITULAR = {
  reputacao: { dadosDaPessoa: dadosReputacao, apagarDadosDaPessoa: apagarReputacao },
  nucleo: { dadosDaPessoa: dadosNucleo, apagarDadosDaPessoa: apagarNucleo },
  comunicacao: { dadosDaPessoa: dadosComunicacao, apagarDadosDaPessoa: apagarComunicacao },
  retencao: { dadosDaPessoa: dadosRetencao, apagarDadosDaPessoa: apagarRetencao },
  vendas: { dadosDaPessoa: dadosVendas, apagarDadosDaPessoa: apagarVendas },
  documentos: { dadosDaPessoa: dadosDocumentos, apagarDadosDaPessoa: apagarDocumentos },
  presenca: { dadosDaPessoa: dadosPresenca, apagarDadosDaPessoa: apagarPresenca },
  niveis: { dadosDaPessoa: dadosNiveis, apagarDadosDaPessoa: apagarNiveis },
  equipe: { dadosDaPessoa: dadosEquipe, apagarDadosDaPessoa: apagarEquipe },
  dinheiro: { dadosDaPessoa: dadosDinheiro, apagarDadosDaPessoa: apagarDinheiro },
  eventos: { dadosDaPessoa: dadosEventos, apagarDadosDaPessoa: apagarEventos },
  atendimento: { dadosDaPessoa: dadosAtendimento, apagarDadosDaPessoa: apagarAtendimento },
  pessoas: { dadosDaPessoa: dadosPessoas, apagarDadosDaPessoa: apagarPessoas },
} as const
export class ErroPedidoTitular extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, readonly code: string, mensagem: string) { super(mensagem) }
}

export async function previaTitular(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string, nome?: string): Promise<PreviaTitular> {
  if (contexto.papel !== 'dono') throw new ErroPedidoTitular(403, 'FORBIDDEN', 'Ação restrita ao dono.')
  const resultado = await tx.execute<{ previa: PreviaTitular | { erro: string } | null }>(sql`select privado.previa_titular(${pessoaId}::uuid, ${nome ?? null}::text) as previa`)
  const previa = resultado.rows[0]?.previa
  if (!previa) throw new ErroPedidoTitular(404, 'NOT_FOUND', 'Cadastro não encontrado neste espaço.')
  if ('erro' in previa) throw new ErroPedidoTitular(400, 'VALIDATION_FAILED', 'Digite o nome exatamente como aparece no cadastro.')
  return { ...previa, impedimento: previa.impedimento ?? (await impedimentoDaExclusao(tx, contexto, pessoaId)) }
}

export async function exportarTitular(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string, ligados: readonly BlocoId[]): Promise<ExportacaoTitular> {
  await previaTitular(tx, contexto, pessoaId)
  const blocos: Record<string, ColecoesTitular> = {}
  const resumo: Record<string, number> = {}
  for (const [nome, bloco] of Object.entries(BLOCOS_TITULAR)) {
    // Blocos fora de blocos_ligados acompanham o bloco que os alimenta.
    // Em retencao: riscos acompanham presenca, e respostas_saida acompanha pessoas.
    if (nome === 'retencao') {
      const incluirRiscos = ligados.includes('presenca')
      const incluirRespostasSaida = ligados.includes('pessoas')
      if (!incluirRiscos && !incluirRespostasSaida) continue
      const dados = await dadosRetencao(tx, contexto, pessoaId, { incluirRiscos, incluirRespostasSaida })
      blocos[nome] = dados
      for (const [tipo, linhas] of Object.entries(dados)) resumo[tipo] = linhas.length
      continue
    }
    if (nome === 'comunicacao') {
      if (!ligados.includes('nucleo')) continue
      const origensAutomacoesIds = await listarIdsExecucoesDaPessoaNoBanco(tx, contexto.espacoId, pessoaId)
      const dados = await dadosComunicacao(tx, contexto, pessoaId, { origensAutomacoesIds })
      blocos[nome] = dados
      for (const [tipo, linhas] of Object.entries(dados)) resumo[tipo] = linhas.length
      continue
    }
    const blocoDono = nome === 'reputacao' || nome === 'eventos' || nome === 'atendimento' ? 'nucleo' : nome === 'vendas' ? 'pessoas' : nome
    if (!ligados.includes(blocoDono as BlocoId)) continue
    const dados = await bloco.dadosDaPessoa(tx, contexto, pessoaId)
    blocos[nome] = dados
    for (const [tipo, linhas] of Object.entries(dados)) resumo[tipo] = linhas.length
  }
  const [pedido] = await tx.insert(pedidosTitular).values({ espacoId: contexto.espacoId, tipo: 'exportacao', feitoPor: contexto.usuarioId, resumo }).returning()
  return { pedidoId: pedido!.id, exportadoEm: pedido!.feitoEm.toISOString(), blocos }
}

export async function apagarTitular(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string, nome: string): Promise<{ pedidoId: string }> {
  const previa = await previaTitular(tx, contexto, pessoaId, nome)
  if (previa.impedimento) throw new ErroPedidoTitular(409, 'CONFLICT', previa.impedimento)
  const [pedido] = await tx.insert(pedidosTitular).values({ espacoId: contexto.espacoId, tipo: 'exclusao', feitoPor: contexto.usuarioId, resumo: previa.contagens }).returning()
  // Inclui blocos desligados: desligar uma tela não pode preservar dados de um pedido de exclusão.
  for (const bloco of Object.values(BLOCOS_TITULAR)) await bloco.apagarDadosDaPessoa(tx, pessoaId, pedido!.id)
  return { pedidoId: pedido!.id }
}

export async function listarPedidosTitular(tx: TransacaoNodePg, contexto: ContextoSessao, pagina: number) {
  if (contexto.papel !== 'dono') throw new ErroPedidoTitular(403, 'FORBIDDEN', 'Ação restrita ao dono.')
  const linhas = await tx.select({ id: pedidosTitular.id, tipo: pedidosTitular.tipo, feitoEm: pedidosTitular.feitoEm, feitoPor: pedidosTitular.feitoPor, resumo: pedidosTitular.resumo }).from(pedidosTitular)
    .where(eq(pedidosTitular.espacoId, contexto.espacoId)).orderBy(desc(pedidosTitular.feitoEm), desc(pedidosTitular.id)).limit(21).offset(pagina * 20)
  const exibicao = await lerExibicaoEspacoNoBanco(tx, contexto.espacoId, linhas.map((l) => l.feitoPor))
  return { pedidos: linhas.slice(0, 20).map((l) => ({ ...l, feitoEm: l.feitoEm.toISOString(), autor: exibicao.nomes.get(l.feitoPor) ?? 'Autor não disponível' })), proximaPagina: linhas.length > 20 ? pagina + 1 : null, fuso: exibicao.fuso }
}
