import { and, eq, sql } from 'drizzle-orm'
import {
  MENSAGEM_PESSOA_SAIU_ASSISTIDO,
  resolverTipoPreferenciaEnvio,
} from '../../lib/preferencias-envio.ts'
import type { DecisaoEnvio } from '../../lib/regras-mensagens.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { lerRegrasMensagensNoBanco } from '../nucleo/index.ts'
import { preferenciasEnvio } from './esquema.ts'

export interface OpcoesPodeEnviar {
  agora: Date
  canal: 'api' | 'whatsapp_assistido'
  urgente?: boolean
  aprovadoPeloDono?: boolean
  quantidadeDestinatarios?: number
  confirmarSaida?: boolean
  // Exceção interna estreita para a confirmação do pedido de saída no WhatsApp (COM.7).
  confirmacaoSaida?: boolean
}

// Deve compartilhar a transação com a reserva do envio. A trava permanece até o commit, inclusive se outro bloco envia.
export async function travarEnvioPessoa(tx: TransacaoNodePg, espacoId: string, pessoaId: string) {
  await tx.execute(sql`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${`mensagens:${espacoId}:${pessoaId}`}, 0))`)
}

export async function podeEnviar(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'> & Partial<Pick<ContextoSessao, 'papel'>>,
  pessoaId: string,
  tipo: string,
  opcoes: OpcoesPodeEnviar,
): Promise<DecisaoEnvio> {
  if (!tipo.trim()) return { decisao: 'bloqueado', motivo: 'Informe o tipo de mensagem.' }
  const aprovado = opcoes.aprovadoPeloDono === true && contexto.papel === 'dono'
  if ((opcoes.quantidadeDestinatarios ?? 1) > 10 && !aprovado) {
    return { decisao: 'bloqueado', motivo: 'Mais de 10 destinatários: exige aprovação do dono.' }
  }
  const config = await lerRegrasMensagensNoBanco(tx, contexto.espacoId)
  if (!config) return { decisao: 'bloqueado', motivo: 'Espaço não encontrado.' }
  // A confirmação do pedido de saída dispensa saída, aceite, silêncio e limite, mas ainda exige a janela de 24h na API.
  if (opcoes.canal === 'api' && opcoes.confirmacaoSaida === true) {
    return { decisao: 'pode', excedeuLimite: false }
  }
  // Conferida antes do aceite: quem saiu recebe bloqueio na API, nunca mensagem preparada por falta de aceite.
  const tipoPreferencia = resolverTipoPreferenciaEnvio(tipo)
  const [preferencia] = await tx
    .select({ recebe: preferenciasEnvio.recebe })
    .from(preferenciasEnvio)
    .where(
      and(
        eq(preferenciasEnvio.espacoId, contexto.espacoId),
        eq(preferenciasEnvio.pessoaId, pessoaId),
        eq(preferenciasEnvio.tipo, tipoPreferencia),
      ),
    )
    .limit(1)
  if (preferencia?.recebe === false) {
    if (opcoes.canal === 'api') {
      return { decisao: 'bloqueado', codigo: 'PESSOA_SAIU', motivo: 'pessoa saiu' }
    }
    const saidaConfirmada = opcoes.confirmarSaida === true && contexto.papel === 'dono'
    if (!saidaConfirmada) {
      return {
        decisao: 'bloqueado',
        codigo: 'PESSOA_SAIU',
        motivo: `${MENSAGEM_PESSOA_SAIU_ASSISTIDO}. Confirme se deseja enviar mesmo assim.`,
      }
    }
  }
  // Sem aceite, a mensagem permanece disponível ao dono, sem acionar a API.
  // Contrato SQL estreito de documentos. Evita o ciclo, pois documentos já usa os modelos de comunicação.
  const aceite = opcoes.canal === 'api'
    ? await tx.execute<{ tem: boolean }>(sql`select privado.tem_aceite_mensagens(${pessoaId}::uuid) as tem`) : null
  if (opcoes.canal === 'api' && !aceite?.rows[0]?.tem) {
    return { decisao: 'so_assistido', motivo: 'Sem aceite para mensagens: só assistido.' }
  }
  const tempo = await tx.execute<{ para: string | null }>(sql`
    with local as (select ${opcoes.agora.toISOString()}::timestamptz at time zone ${config.fuso} as hora),
    minuto as (select hora, extract(hour from hora)::int * 60 + extract(minute from hora)::int as m from local)
    select case when
      (${config.silencioInicio}::int > ${config.silencioFim}::int and (m >= ${config.silencioInicio}::int or m < ${config.silencioFim}::int))
      or (${config.silencioInicio}::int < ${config.silencioFim}::int and m >= ${config.silencioInicio}::int and m < ${config.silencioFim}::int)
    then ((hora::date + case when ${config.silencioInicio}::int > ${config.silencioFim}::int and m >= ${config.silencioInicio}::int
      then 1 else 0 end + ${config.silencioFim}::int * interval '1 minute') at time zone ${config.fuso})::text
    else null end as para from minuto
  `)
  const para = tempo.rows[0]?.para
  if (para) return { decisao: 'agendar', para: new Date(para).toISOString(), motivo: 'Horário de silêncio.' }
  const contagem = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total from public.mensagens
    where espaco_id = ${contexto.espacoId}::uuid and pessoa_id = ${pessoaId}::uuid
      and (enviada_em is not null or situacao in ('enviando', 'sem_confirmacao'))
      and coalesce(enviada_em, tentativa_em) >= (date_trunc('week', ${opcoes.agora.toISOString()}::timestamptz at time zone ${config.fuso}) at time zone ${config.fuso})
      and coalesce(enviada_em, tentativa_em) < ((date_trunc('week', ${opcoes.agora.toISOString()}::timestamptz at time zone ${config.fuso}) + interval '1 week') at time zone ${config.fuso})
  `)
  const excedeuLimite = Number(contagem.rows[0]?.total ?? 0) >= config.limiteSemanalMensagens
  if (excedeuLimite && !(opcoes.urgente && aprovado)) {
    return { decisao: 'bloqueado', codigo: 'LIMITE_SEMANAL', motivo: 'Limite semanal de mensagens atingido.' }
  }
  return { decisao: 'pode', excedeuLimite }
}
