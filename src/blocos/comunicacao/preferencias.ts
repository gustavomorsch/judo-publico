import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  TIPOS_PREFERENCIA_ENVIO,
  type CanalPreferenciaEnvio,
  type PreferenciaEnvioDto,
  type RespostaPreferenciasEnvioDto,
  type TipoPreferenciaEnvio,
} from '../../lib/preferencias-envio.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEvento } from '../nucleo/index.ts'
import {
  obterContatoPessoaNoBanco,
  reconhecerPessoasPorTelefoneSistemaNoBanco,
} from '../pessoas/index.ts'
import { enviarPelaApiNoBanco } from './envio-api.ts'
import { preferenciasEnvio } from './esquema.ts'
import { travarEnvioPessoa } from './regras-envio.ts'
import { lerConfiguracaoEspacoNoBanco, type ExecutorTransacaoComunicacao } from './servico.ts'
import {
  esquemaAtualizarPreferenciaEnvio,
  esquemaIdPessoaPreferencia,
  type EntradaAtualizarPreferenciaEnvio,
} from './validacao.ts'

export const TIPO_EVENTO_PREFERENCIA_ALTERADA = 'comunicacao.preferencia_envio_alterada'
const TELEFONE_CANONICO_VALIDO = /^\+[0-9]{8,20}$/

export type ResultadoServicoPreferencias<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404
      code: string
      message: string
    }

export interface ResultadoAtualizarPreferenciaEnvio {
  pessoaId: string
  preferencia: PreferenciaEnvioDto
  preferencias: PreferenciaEnvioDto[]
}

export async function listarPreferenciasEnvioNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<PreferenciaEnvioDto[]> {
  const linhas = await tx
    .select({
      tipo: preferenciasEnvio.tipo,
      recebe: preferenciasEnvio.recebe,
      alteradoEm: preferenciasEnvio.alteradoEm,
      canal: preferenciasEnvio.canal,
    })
    .from(preferenciasEnvio)
    .where(and(eq(preferenciasEnvio.espacoId, espacoId), eq(preferenciasEnvio.pessoaId, pessoaId)))

  const porTipo = new Map(linhas.map((linha) => [linha.tipo, linha]))
  return TIPOS_PREFERENCIA_ENVIO.map((tipo) => {
    const salva = porTipo.get(tipo)
    if (!salva) {
      return { tipo, recebe: true, alteradoEm: null, canal: null }
    }
    return {
      tipo,
      recebe: salva.recebe,
      alteradoEm: salva.alteradoEm.toISOString(),
      canal: salva.canal,
    }
  })
}

export async function listarPreferenciasEnvio(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
): Promise<ResultadoServicoPreferencias<RespostaPreferenciasEnvioDto>> {
  const idValidado = esquemaIdPessoaPreferencia.safeParse(pessoaIdBruto)
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
    }
  }
  const pessoaId = idValidado.data

  return executar(contexto, async (tx) => {
    const pessoa = await obterContatoPessoaNoBanco(tx, contexto.espacoId, pessoaId)
    if (!pessoa) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Pessoa não encontrada neste espaço.',
      }
    }
    const preferencias = await listarPreferenciasEnvioNoBanco(tx, contexto.espacoId, pessoaId)
    return { ok: true, dados: { pessoaId, preferencias } }
  })
}

// Contrato único de gravação de preferência por tipo (COM.7): serve tanto à rota do dono
// quanto à futura página do contato relacionado (COM.10), recebendo o canal de quem chama.
export async function atualizarPreferenciaEnvioNoBanco(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'> & Partial<Pick<ContextoSessao, 'usuarioId' | 'papel'>>,
  entrada: {
    pessoaId: string
    tipo: TipoPreferenciaEnvio
    recebe: boolean
    canal: CanalPreferenciaEnvio
    agora?: Date
    verificarPessoa?: boolean
  },
): Promise<ResultadoServicoPreferencias<ResultadoAtualizarPreferenciaEnvio>> {
  const { espacoId } = contexto
  const { pessoaId, tipo, recebe, canal } = entrada
  const agora = entrada.agora ?? new Date()

  if (entrada.verificarPessoa !== false) {
    const pessoa = await obterContatoPessoaNoBanco(tx, espacoId, pessoaId)
    if (!pessoa) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Pessoa não encontrada neste espaço.',
      }
    }
  }

  await travarEnvioPessoa(tx, espacoId, pessoaId)

  const [salva] = await tx
    .insert(preferenciasEnvio)
    .values({
      espacoId,
      pessoaId,
      tipo,
      recebe,
      alteradoEm: agora,
      canal,
    })
    .onConflictDoUpdate({
      target: [preferenciasEnvio.espacoId, preferenciasEnvio.pessoaId, preferenciasEnvio.tipo],
      set: {
        recebe,
        alteradoEm: agora,
        canal,
      },
    })
    .returning({
      id: preferenciasEnvio.id,
      tipo: preferenciasEnvio.tipo,
      recebe: preferenciasEnvio.recebe,
      alteradoEm: preferenciasEnvio.alteradoEm,
      canal: preferenciasEnvio.canal,
    })

  await registrarEvento(tx, contexto, {
    tipo: TIPO_EVENTO_PREFERENCIA_ALTERADA,
    pessoaId,
    alvoTipo: 'preferencia_envio',
    alvoId: salva!.id,
    dados: { tipo, recebe, canal },
  })

  const preferencias = await listarPreferenciasEnvioNoBanco(tx, espacoId, pessoaId)
  return {
    ok: true,
    dados: {
      pessoaId,
      preferencia: {
        tipo: salva!.tipo,
        recebe: salva!.recebe,
        alteradoEm: salva!.alteradoEm.toISOString(),
        canal: salva!.canal,
      },
      preferencias,
    },
  }
}

export async function atualizarPreferenciaEnvio(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  entradaBruta: EntradaAtualizarPreferenciaEnvio,
  opcoes?: { canal?: CanalPreferenciaEnvio; agora?: () => Date },
): Promise<ResultadoServicoPreferencias<ResultadoAtualizarPreferenciaEnvio>> {
  if (contexto.papel !== 'dono') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Só o dono altera as preferências de envio.',
    }
  }

  const idValidado = esquemaIdPessoaPreferencia.safeParse(pessoaIdBruto)
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
    }
  }

  const validado = esquemaAtualizarPreferenciaEnvio.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
    }
  }

  const agora = (opcoes?.agora ?? (() => new Date()))()
  const canal = opcoes?.canal ?? 'dono'

  return executar(contexto, (tx) =>
    atualizarPreferenciaEnvioNoBanco(tx, contexto, {
      pessoaId: idValidado.data,
      tipo: validado.data.tipo,
      recebe: validado.data.recebe,
      canal,
      agora,
    }),
  )
}

export interface EntradaSaidaWhatsapp {
  tx: TransacaoNodePg
  espacoId: string
  avisoId?: string
  telefone: string
  enviadaEm: Date | null
  recebidaEm: Date
}

export interface ResultadoSaidaWhatsapp {
  pessoasAtualizadas: string[]
  confirmacaoEnfileirada: boolean
  mensagemConfirmacaoId: string | null
  tarefaConfirmacaoId: string | null
}

// Registra o pedido de saída vindo do webhook do WhatsApp (COM.7) para todas as pessoas do espaço
// com aquele telefone (com e sem nono dígito), respeitando alterações mais novas e enviando uma só
// confirmação isolada em savepoint quando houve desligamento efetivo.
export async function registrarSaidaPorWhatsappNoBanco(
  entrada: EntradaSaidaWhatsapp,
): Promise<ResultadoSaidaWhatsapp> {
  const { tx, espacoId, recebidaEm } = entrada
  if (Number.isNaN(recebidaEm.getTime())) {
    return {
      pessoasAtualizadas: [],
      confirmacaoEnfileirada: false,
      mensagemConfirmacaoId: null,
      tarefaConfirmacaoId: null,
    }
  }

  const telefoneCanonico = telefoneWhatsappCanonico(entrada.telefone)
  if (!TELEFONE_CANONICO_VALIDO.test(telefoneCanonico)) {
    return {
      pessoasAtualizadas: [],
      confirmacaoEnfileirada: false,
      mensagemConfirmacaoId: null,
      tarefaConfirmacaoId: null,
    }
  }

  const horaEscritaValida =
    entrada.enviadaEm !== null &&
    !Number.isNaN(entrada.enviadaEm.getTime()) &&
    entrada.enviadaEm.getTime() > 0
  const momentoPedido = horaEscritaValida
    ? new Date(Math.min(entrada.enviadaEm!.getTime(), recebidaEm.getTime()))
    : recebidaEm

  const candidatos = await reconhecerPessoasPorTelefoneSistemaNoBanco(tx, telefoneCanonico, recebidaEm)
  const pessoasIds = [...new Set(candidatos.map((c) => c.pessoaId))].sort((a, b) => a.localeCompare(b))
  if (pessoasIds.length === 0) {
    return {
      pessoasAtualizadas: [],
      confirmacaoEnfileirada: false,
      mensagemConfirmacaoId: null,
      tarefaConfirmacaoId: null,
    }
  }

  // Adquire as travas sempre em ordem fixa de pessoa_id para evitar corrida com envios e deadlock.
  for (const pessoaId of pessoasIds) {
    await travarEnvioPessoa(tx, espacoId, pessoaId)
  }

  const existentes = await tx
    .select({
      pessoaId: preferenciasEnvio.pessoaId,
      tipo: preferenciasEnvio.tipo,
      recebe: preferenciasEnvio.recebe,
      alteradoEm: preferenciasEnvio.alteradoEm,
    })
    .from(preferenciasEnvio)
    .where(and(eq(preferenciasEnvio.espacoId, espacoId), inArray(preferenciasEnvio.pessoaId, pessoasIds)))

  const mapaExistentes = new Map<string, { recebe: boolean; alteradoEm: Date }>()
  for (const linha of existentes) {
    mapaExistentes.set(`${linha.pessoaId}:${linha.tipo}`, {
      recebe: linha.recebe,
      alteradoEm: linha.alteradoEm,
    })
  }

  const pessoasAtualizadas: string[] = []

  for (const pessoaId of pessoasIds) {
    const tiposDesligados: TipoPreferenciaEnvio[] = []

    for (const tipo of TIPOS_PREFERENCIA_ENVIO) {
      const atual = mapaExistentes.get(`${pessoaId}:${tipo}`)
      // Aviso repetido ou atrasado nunca sobrescreve mudança igual ou mais nova; tipo já desligado não reescreve.
      if (atual && (!atual.recebe || atual.alteradoEm.getTime() >= momentoPedido.getTime())) {
        continue
      }

      const gravadas = await tx
        .insert(preferenciasEnvio)
        .values({
          espacoId,
          pessoaId,
          tipo,
          recebe: false,
          alteradoEm: momentoPedido,
          canal: 'whatsapp',
        })
        .onConflictDoUpdate({
          target: [preferenciasEnvio.espacoId, preferenciasEnvio.pessoaId, preferenciasEnvio.tipo],
          set: {
            recebe: false,
            alteradoEm: momentoPedido,
            canal: 'whatsapp',
          },
          where: sql`${preferenciasEnvio.alteradoEm} < excluded.alterado_em`,
        })
        .returning({ tipo: preferenciasEnvio.tipo })

      if (gravadas.length > 0) {
        tiposDesligados.push(tipo)
      }
    }

    if (tiposDesligados.length > 0) {
      pessoasAtualizadas.push(pessoaId)
      // Evento sem texto da mensagem, nome ou telefone: só IDs, tipos alterados e canal.
      await registrarEvento(tx, { espacoId }, {
        tipo: TIPO_EVENTO_PREFERENCIA_ALTERADA,
        pessoaId,
        alvoTipo: 'pessoa',
        alvoId: pessoaId,
        dados: { tipos: tiposDesligados, recebe: false, canal: 'whatsapp' },
      })
    }
  }

  if (pessoasAtualizadas.length === 0) {
    return {
      pessoasAtualizadas,
      confirmacaoEnfileirada: false,
      mensagemConfirmacaoId: null,
      tarefaConfirmacaoId: null,
    }
  }

  const pessoaConfirmacaoId = pessoasAtualizadas[0]!
  const chaveConfirmacao = entrada.avisoId
    ? `comunicacao:confirmacao_saida:${entrada.avisoId}`
    : `comunicacao:confirmacao_saida:${telefoneCanonico}:${momentoPedido.getTime()}`

  let confirmacaoEnfileirada = false
  let mensagemConfirmacaoId: string | null = null
  let tarefaConfirmacaoId: string | null = null

  // Savepoint isola a confirmação: falha ao enfileirar nunca desfaz a saída já gravada.
  await tx.execute(sql`savepoint com7_confirmacao_saida`)
  try {
    const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
    if (configEspaco) {
      const textoConfirmacao = `Pronto, você não vai mais receber mensagens automáticas da ${configEspaco.nome}.`
      const envio = await enviarPelaApiNoBanco(
        tx,
        { espacoId },
        {
          pessoaId: pessoaConfirmacaoId,
          texto: textoConfirmacao,
          origem: { bloco: 'comunicacao' },
          chave: chaveConfirmacao,
        },
        { agora: recebidaEm, confirmacaoSaida: true },
      )
      if (envio.ok) {
        confirmacaoEnfileirada = true
        mensagemConfirmacaoId = envio.dados.mensagemId
        tarefaConfirmacaoId = envio.dados.tarefaId
      } else {
        console.error(
          JSON.stringify({
            rota: 'comunicacao.confirmacao_saida',
            codigo: envio.code,
            espacoId,
            pessoaId: pessoaConfirmacaoId,
            ...(entrada.avisoId ? { avisoId: entrada.avisoId } : {}),
          }),
        )
      }
    }
    await tx.execute(sql`release savepoint com7_confirmacao_saida`)
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint com7_confirmacao_saida`)
    await tx.execute(sql`release savepoint com7_confirmacao_saida`)
    console.error(
      JSON.stringify({
        rota: 'comunicacao.confirmacao_saida',
        codigo: extrairCodigoErroBanco(erro),
        espacoId,
        pessoaId: pessoaConfirmacaoId,
        ...(entrada.avisoId ? { avisoId: entrada.avisoId } : {}),
      }),
    )
  }

  return {
    pessoasAtualizadas,
    confirmacaoEnfileirada,
    mensagemConfirmacaoId,
    tarefaConfirmacaoId,
  }
}
