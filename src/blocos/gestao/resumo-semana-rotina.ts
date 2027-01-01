import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { interpretarSemana, montarCaminhoResumoSemana, obterSemanaAnterior } from '../../lib/resumo-semana.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  espacos,
  tarefas,
  type ExecutorTarefa,
  type RotinaAgendada,
  type Tarefa,
} from '../nucleo/index.ts'

export const TIPO_TAREFA_RESUMO_SEMANA = 'gestao.resumo_semana'
export const TIPO_TAREFA_ENVIAR_RESUMO_SEMANA = 'gestao.enviar_resumo_semana'

// O provedor de e-mail lembra a chave de idempotência por 24 horas. Passado o prazo, repetir poderia mandar em dobro.
const PRAZO_ENVIO_MS = 23 * 60 * 60 * 1000

// O que o aviso leva. Nunca números, nomes de pessoas nem dinheiro: eles ficam na página, atrás do login.
export interface AvisoResumoSemana {
  espacoNome: string
  inicio: string
  fim: string
  link: string
}

// Por onde o aviso sai. O WhatsApp da Rahz entra como outra implementação, sem mudar a rotina.
export interface CanalResumoSemana {
  configurado: boolean
  // Lido na hora do envio e nunca gravado em tarefa, evento ou log.
  obterDestino(tx: TransacaoNodePg, usuarioId: string): Promise<string | null>
  // Lança ErroTarefaCodigo para tentar de novo. Repetir a mesma chave não pode mandar outra vez.
  enviar(destino: string, aviso: AvisoResumoSemana, chaveIdempotencia: string): Promise<void>
}

export type MotivoResumoNaoEnviado =
  | 'CANAL_NAO_CONFIGURADO'
  | 'ESPACO_RECEM_CRIADO'
  | 'SEM_DONO'
  | 'SEM_DESTINO'
  | 'PRAZO_ENCERRADO'

export const ROTINAS_GESTAO: ReadonlyArray<RotinaAgendada> = [
  {
    nome: TIPO_TAREFA_RESUMO_SEMANA,
    // De hora em hora, e não "segunda": esse disparo é o das 9h UTC, 6h em São Paulo. A chave por semana faz a
    // primeira rodada da segunda (7h) criar a tarefa; as seguintes só criam se a das 7h não aconteceu.
    quando: 'hora',
    frequenciaNaTela: 'segunda',
    criarTarefas: ({ dataLocal, diaSemanaLocal }) => {
      if (diaSemanaLocal !== 'Mon') return []
      const { codigo } = obterSemanaAnterior(dataLocal)
      return [{
        tipo: TIPO_TAREFA_RESUMO_SEMANA,
        chaveIdempotencia: `${TIPO_TAREFA_RESUMO_SEMANA}:${codigo}`,
        dados: { semana: codigo },
      }]
    },
  },
]

const esquemaDadosResumo = z.object({ semana: z.string() })
const esquemaDadosEnvio = esquemaDadosResumo.extend({ usuarioId: z.uuid() })

function lerDados<T extends z.ZodType<{ semana: string }>>(esquema: T, tarefa: Tarefa) {
  const dados = esquema.safeParse(tarefa.dados)
  const semana = dados.success ? interpretarSemana(dados.data.semana) : null
  if (!dados.success || !semana) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
  return { ...dados.data, semana }
}

// A tarefa termina como feita, com o motivo gravado: não há o que tentar de novo.
async function encerrarSemEnvio(tx: TransacaoNodePg, tarefa: Tarefa, motivo: MotivoResumoNaoEnviado): Promise<void> {
  await tx
    .update(tarefas)
    .set({ dados: { ...tarefa.dados, motivo } })
    .where(and(eq(tarefas.espacoId, tarefa.espacoId), eq(tarefas.id, tarefa.id)))
  console.warn(JSON.stringify({ rota: 'agendador', tipo: tarefa.tipo, motivo, espacoId: tarefa.espacoId, tarefaId: tarefa.id }))
}

export function criarExecutoresResumoSemana({ canal }: {
  canal: CanalResumoSemana
}): Readonly<Record<string, ExecutorTarefa>> {
  return {
    [TIPO_TAREFA_RESUMO_SEMANA]: async ({ tx, tarefa, agora, origemUrl }) => {
      const { semana } = lerDados(esquemaDadosResumo, tarefa)
      if (!canal.configurado || !origemUrl) return encerrarSemEnvio(tx, tarefa, 'CANAL_NAO_CONFIGURADO')

      const [espaco] = await tx
        .select({
          existiaNaSemana: sql<boolean>`${espacos.criadoEm} < ((${semana.fim}::date + 1)::timestamp at time zone ${espacos.fuso})`,
        })
        .from(espacos)
        .where(eq(espacos.id, tarefa.espacoId))
      if (!espaco?.existiaNaSemana) return encerrarSemEnvio(tx, tarefa, 'ESPACO_RECEM_CRIADO')

      const { rows: donos } = await tx.execute<{ usuario_id: string }>(
        sql`select usuario_id::text from privado.donos_resumo_semana_sistema()`,
      )
      if (donos.length === 0) return encerrarSemEnvio(tx, tarefa, 'SEM_DONO')

      // Uma tarefa por dono: a falha de um não segura nem repete o aviso do outro.
      for (const { usuario_id: usuarioId } of donos) {
        await enfileirarTarefaNoBanco(tx, tarefa.espacoId, {
          tipo: TIPO_TAREFA_ENVIAR_RESUMO_SEMANA,
          chaveIdempotencia: `${TIPO_TAREFA_ENVIAR_RESUMO_SEMANA}:${semana.codigo}:${usuarioId}`,
          dados: { semana: semana.codigo, usuarioId },
        }, agora)
      }
    },

    [TIPO_TAREFA_ENVIAR_RESUMO_SEMANA]: async ({ tx, tarefa, agora, origemUrl }) => {
      const { semana, usuarioId } = lerDados(esquemaDadosEnvio, tarefa)
      if (!canal.configurado || !origemUrl) return encerrarSemEnvio(tx, tarefa, 'CANAL_NAO_CONFIGURADO')
      if (agora.getTime() - tarefa.criadoEm.getTime() >= PRAZO_ENVIO_MS) {
        return encerrarSemEnvio(tx, tarefa, 'PRAZO_ENCERRADO')
      }

      const destino = await canal.obterDestino(tx, usuarioId)
      const [espaco] = await tx
        .select({ nome: espacos.nome })
        .from(espacos)
        .where(eq(espacos.id, tarefa.espacoId))
      if (!destino || !espaco) return encerrarSemEnvio(tx, tarefa, 'SEM_DESTINO')

      const aviso: AvisoResumoSemana = {
        espacoNome: espaco.nome,
        inicio: semana.inicio,
        fim: semana.fim,
        link: new URL(montarCaminhoResumoSemana(semana.codigo, tarefa.espacoId), origemUrl).href,
      }
      const chave = `resumo-semana:${tarefa.espacoId}:${semana.codigo}:${usuarioId}`
      return async () => {
        await canal.enviar(destino, aviso, chave)
        return async () => undefined
      }
    },
  }
}
