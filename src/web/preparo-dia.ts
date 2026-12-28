import type { PreparoDia } from '@/lib/preparo-dia'
import { AVISO_BAIXAR_DIA } from '@/lib/preparo-dia'
import {
  ehSituacaoVisitantePresenca,
  type ExperimentalListaPresencaDto,
  type ListaPresencaCompromissoDto,
  type VisitanteListaPresencaDto,
} from '@/lib/presencas'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import { lerContextoLocal, lerDiaLocal, limparContextoLocal, obterArmazenamentoFila, salvarDiaLocal } from './fila/banco'

export async function baixarDia(espacoId: string, signal?: AbortSignal): Promise<PreparoDia> {
  const contexto = await lerContextoLocal()
  const resposta = await fetch('/api/presencas/preparo-dia', { credentials: 'same-origin', signal })
  if (resposta.status === 401) await limparContextoLocal()
  if (!resposta.ok) throw new ErroApiAuth(resposta.status, 'PREPARO_INDISPONIVEL', 'Não foi possível baixar as listas do dia.')
  const dia = await resposta.json() as PreparoDia
  if (dia.espacoId !== espacoId || dia.usuarioId !== contexto?.usuarioId) throw new ErroApiAuth(409, 'CONTEXTO_ALTERADO', 'O contexto mudou. Abra o Hoje novamente.')
  // Eventos que já estavam no celular continuam valendo se só eles não vieram agora (EVT.4).
  if (dia.eventosIndisponiveis) dia.eventos = (await lerDiaLocal(espacoId))?.eventos
  if (contexto?.espacoAtivo?.id === espacoId) await salvarDiaLocal(espacoId, contexto.usuarioId, dia)
  return dia
}

export async function listaLocal(espacoId: string, compromissoId: string): Promise<ListaPresencaCompromissoDto> {
  const dia = await lerDiaLocal(espacoId)
  const lista = dia?.listas.find(l => l.compromisso.id === compromissoId)
  if (!dia || !lista) throw new ErroSemRede(AVISO_BAIXAR_DIA)
  const itens = await obterArmazenamentoFila().listarItensPorUsuario(dia.usuarioId)
  const registros = new Map(lista.registros.map(r => [r.pessoaId, r]))
  const visitantes = new Map<string, VisitanteListaPresencaDto>(
    (lista.visitantes ?? []).map((v) => [v.id, { ...v, pessoaId: null }]),
  )
  const experimentais = new Map<string, ExperimentalListaPresencaDto>(
    (lista.experimentais ?? []).map((e) => [e.oportunidadeId, e]),
  )
  // Reabrir offline mantém as escolhas e visitantes enfileirados, inclusive após fechar o app.
  for (const item of itens) {
    if (item.espacoId !== espacoId || item.tipo !== 'presenca' || item.dados.compromissoId !== compromissoId || item.situacao !== 'pendente') continue
    const d = item.dados
    if (typeof d.oportunidadeId === 'string') {
      // Experimental marcada (VND.1): a marcação da fila vale sobre a baixada, sem virar outro visitante.
      const anterior = experimentais.get(d.oportunidadeId)
      if (typeof d.marcadoEm === 'string' && (!anterior?.marcadoEm || d.marcadoEm > anterior.marcadoEm)) {
        experimentais.set(d.oportunidadeId, {
          oportunidadeId: d.oportunidadeId,
          nome: anterior?.nome ?? String(d.nomeVisitante),
          veio: d.situacao === 'experimental',
          marcadoEm: d.marcadoEm,
        })
      }
    } else if (typeof d.pessoaId === 'string' && typeof d.marcadoEm === 'string') {
      const anterior = registros.get(d.pessoaId)
      if (!anterior || d.marcadoEm > anterior.marcadoEm) registros.set(d.pessoaId, { pessoaId: d.pessoaId, situacao: d.situacao as 'presente' | 'falta' | 'falta_justificada', marcadoEm: d.marcadoEm })
    } else if (
      d.pessoaId === null &&
      typeof d.nomeVisitante === 'string' &&
      ehSituacaoVisitantePresenca(d.situacao) &&
      typeof d.marcadoEm === 'string'
    ) {
      visitantes.set(item.id, {
        id: item.id,
        nome: d.nomeVisitante,
        situacao: d.situacao,
        marcadoEm: d.marcadoEm,
        pessoaId: null,
      })
    }
  }
  return {
    compromisso: lista.compromisso, hojeLocal: dia.dia, aulaFutura: false, prazoEquipeEncerrado: false,
    jaRegistrada:
      registros.size > 0 || visitantes.size > 0 || [...experimentais.values()].some((e) => e.marcadoEm !== null),
    padraoSituacao: lista.padraoSituacao,
    pessoas: lista.pessoas.map(p => ({ ...p, situacaoAtual: registros.get(p.pessoaId)?.situacao ?? null, marcadoEm: registros.get(p.pessoaId)?.marcadoEm ?? null })),
    visitantes: [...visitantes.values()].sort(
      (a, b) => a.marcadoEm.localeCompare(b.marcadoEm) || a.id.localeCompare(b.id),
    ),
    experimentais: [...experimentais.values()],
  }
}
