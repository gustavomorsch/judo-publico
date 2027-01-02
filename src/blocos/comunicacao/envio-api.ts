import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { LIMITE_TEXTO_MENSAGEM, MODELO_TEXTO_LIVRE, type SituacaoMensagem } from '../../lib/comunicacao.ts'
import { normalizarTelefoneE164, telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { MODELO_HELLO_WORLD, type AberturaEnvioWhatsapp, type ConteudoEnvioMeta } from '../../lib/whatsapp.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  gerarId,
  registrarEvento,
  tarefas,
  type ExecutorTarefa,
} from '../nucleo/index.ts'
import { obterContatoPessoaNoBanco, obterContatoPessoaSistemaNoBanco } from '../pessoas/index.ts'
import { janelasWhatsapp, mensagens } from './esquema.ts'
import { TIPO_EVENTO_MENSAGEM_PREPARADA, type ResultadoServicoMensagens } from './mensagens.ts'
import { podeEnviar, travarEnvioPessoa } from './regras-envio.ts'
import { esquemaChaveModelo, esquemaPrepararMensagem } from './validacao.ts'

export const TIPO_TAREFA_ENVIAR_API = 'comunicacao.enviar_api'
export const MENSAGEM_FORA_DA_JANELA = 'Fora da janela: use um modelo aprovado'
const DURACAO_JANELA_MS = 24 * 60 * 60 * 1000

// Provisório até o COM.5, que traz os modelos aprovados de cada espaço: só o modelo que toda conta da Meta já tem.
const MODELOS_APROVADOS: Readonly<Record<string, { conteudo: ConteudoEnvioMeta; textoFinal: string }>> = {
  hello_world: { conteudo: MODELO_HELLO_WORLD, textoFinal: 'Modelo de teste da Meta (hello_world).' },
}

function obterModeloAprovado(chave: string) {
  return Object.hasOwn(MODELOS_APROVADOS, chave) ? MODELOS_APROVADOS[chave] : undefined
}

const esquemaEnviarPelaApi = esquemaPrepararMensagem
  .pick({ pessoaId: true, origem: true, chave: true })
  .extend({
    modelo: esquemaChaveModelo.optional(),
    texto: z
      .string()
      .trim()
      .min(1, 'Escreva o texto da mensagem.')
      .max(LIMITE_TEXTO_MENSAGEM, `O texto pode ter no máximo ${LIMITE_TEXTO_MENSAGEM} caracteres.`)
      .optional(),
  })
  .strict()
  .refine((dados) => (dados.modelo === undefined) !== (dados.texto === undefined), {
    message: 'Informe um modelo ou um texto, nunca os dois.',
  })

export type EntradaEnviarPelaApi = z.input<typeof esquemaEnviarPelaApi>

export interface ResultadoEnviarPelaApi {
  mensagemId: string
  // Nulo quando a chave já existia ou o pedido voltou ao envio assistido, sem tarefa externa.
  tarefaId: string | null
  regra?: import('../../lib/regras-mensagens.ts').DecisaoEnvio
}

async function janelaEstaAberta(tx: TransacaoNodePg, espacoId: string, telefone: string, agora: Date): Promise<boolean> {
  const [janela] = await tx
    .select({ id: janelasWhatsapp.id })
    .from(janelasWhatsapp)
    .where(
      and(
        eq(janelasWhatsapp.espacoId, espacoId),
        eq(janelasWhatsapp.telefone, telefoneWhatsappCanonico(telefone)),
        gt(janelasWhatsapp.abertaAte, agora),
      ),
    )
    .limit(1)
  return janela !== undefined
}

/**
 * Põe uma mensagem na fila do envio pela API oficial (COM.4). Roda em transação de app_sistema: a mensagem e a
 * tarefa entram juntas ou não entram. Repetir a chave devolve a mensagem que já existe, sem outra tarefa.
 */
export async function enviarPelaApiNoBanco(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'> & Partial<Pick<ContextoSessao, 'papel' | 'usuarioId'>>,
  entrada: EntradaEnviarPelaApi,
  opcoes: {
    agora: Date
    urgente?: boolean
    aprovadoPeloDono?: boolean
    quantidadeDestinatarios?: number
    // Uso interno exclusivo da confirmação do pedido de saída (COM.7); nunca aceito em rotas HTTP.
    confirmacaoSaida?: boolean
  },
): Promise<ResultadoServicoMensagens<ResultadoEnviarPelaApi>> {
  const validado = esquemaEnviarPelaApi.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados da mensagem.',
    }
  }
  const { espacoId } = contexto
  const { pessoaId, modelo, texto, origem, chave } = validado.data

  const buscarPelaChave = async (): Promise<ResultadoServicoMensagens<ResultadoEnviarPelaApi> | null> => {
    const [existente] = await tx
      .select({ id: mensagens.id, canal: mensagens.canal, modeloChave: mensagens.modeloChave })
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, espacoId), eq(mensagens.chaveIdempotencia, chave)))
      .limit(1)
    if (!existente) return null
    if (existente.canal !== 'api' && existente.modeloChave !== MODELO_TEXTO_LIVRE && !obterModeloAprovado(existente.modeloChave)) {
      return { ok: false, status: 409, code: 'CONFLICT', message: 'Esta chave já foi usada em outra mensagem.' }
    }
    return { ok: true, dados: { mensagemId: existente.id, tarefaId: null } }
  }

  // Antes de qualquer outra conferência: repetir um envio já aceito não pode virar erro porque a janela fechou.
  const repetida = await buscarPelaChave()
  if (repetida) return repetida

  const aprovado = modelo === undefined ? undefined : obterModeloAprovado(modelo)
  if (modelo !== undefined && !aprovado) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Este modelo não está aprovado na Meta.' }
  }

  const pessoa = await obterContatoPessoaSistemaNoBanco(tx, pessoaId)
  if (!pessoa) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada neste espaço.' }
  }
  const telefone = pessoa.telefone ? normalizarTelefoneE164(pessoa.telefone) : null
  if (!telefone) {
    return { ok: false, status: 400, code: 'SEM_TELEFONE', message: 'Pessoa sem telefone válido.' }
  }

  const ehConfirmacaoSaida =
    opcoes.confirmacaoSaida === true &&
    texto !== undefined &&
    modelo === undefined &&
    origem.bloco === 'comunicacao'

  await travarEnvioPessoa(tx, espacoId, pessoaId)
  const regra = await podeEnviar(tx, contexto, pessoaId, modelo ?? MODELO_TEXTO_LIVRE, {
    ...opcoes,
    canal: 'api',
    confirmacaoSaida: ehConfirmacaoSaida,
    // No pedido do webhook, a tarefa nasce pronta para a tentativa imediata; se sobrar para o agendador, o silêncio vale lá.
    dispensarSilencioConfirmacao: ehConfirmacaoSaida,
  })
  if (regra.decisao === 'bloqueado') return { ok: false, status: 409, code: 'REGRA_ENVIO', message: regra.motivo }

  // Texto livre precisa continuar autorizado quando o silêncio terminar, sem ocupar a fila até uma falha previsível.
  const horarioEnvio = regra.decisao === 'agendar' ? new Date(regra.para) : opcoes.agora
  if (regra.decisao !== 'so_assistido' && texto !== undefined && !(await janelaEstaAberta(tx, espacoId, telefone, horarioEnvio))) {
    return { ok: false, status: 409, code: 'FORA_DA_JANELA', message: MENSAGEM_FORA_DA_JANELA }
  }

  const modeloChave = modelo ?? MODELO_TEXTO_LIVRE
  const [inserida] = await tx
    .insert(mensagens)
    .values({
      espacoId,
      pessoaId: pessoa.id,
      telefone,
      modeloChave,
      textoFinal: texto ?? aprovado!.textoFinal,
      origemBloco: origem.bloco,
      origemId: origem.id ?? null,
      canal: regra.decisao === 'so_assistido' ? 'whatsapp_assistido' : 'api',
      situacao: regra.decisao === 'so_assistido' ? 'preparada' : 'na_fila',
      motivoRegra: regra.decisao === 'pode' ? null : regra.motivo,
      agendadaPara: regra.decisao === 'agendar' ? new Date(regra.para) : null,
      urgenteAprovada: !ehConfirmacaoSaida && opcoes.urgente === true && opcoes.aprovadoPeloDono === true && contexto.papel === 'dono',
      confirmacaoSaida: ehConfirmacaoSaida,
      chaveIdempotencia: chave,
      preparadaEm: opcoes.agora,
    })
    .onConflictDoNothing({ target: [mensagens.espacoId, mensagens.chaveIdempotencia] })
    .returning({ id: mensagens.id })
  // Dois pedidos ao mesmo tempo com a mesma chave: vale o que gravou primeiro.
  if (!inserida) {
    return (
      (await buscarPelaChave()) ?? {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Não foi possível localizar a mensagem já registrada.',
      }
    )
  }

  // Só IDs e metadados neutros no evento e na tarefa: nada de telefone, nome ou texto.
  await registrarEvento(tx, contexto, {
    tipo: TIPO_EVENTO_MENSAGEM_PREPARADA,
    pessoaId: pessoa.id,
    alvoTipo: 'mensagem',
    alvoId: inserida.id,
    dados: { modeloChave, origemBloco: origem.bloco, canal: regra.decisao === 'so_assistido' ? 'whatsapp_assistido' : 'api', urgenteAprovada: opcoes.urgente === true && opcoes.aprovadoPeloDono === true && contexto.papel === 'dono' },
  })
  if (regra.decisao === 'so_assistido') return { ok: true, dados: { mensagemId: inserida.id, tarefaId: null, regra } }
  const tarefa = await enfileirarTarefaNoBanco(
    tx,
    espacoId,
    {
      tipo: TIPO_TAREFA_ENVIAR_API,
      chaveIdempotencia: `comunicacao:enviar_api:${inserida.id}`,
      dados: { mensagemId: inserida.id },
      proximaTentativaEm: regra.decisao === 'agendar' ? new Date(regra.para) : opcoes.agora,
    },
    opcoes.agora,
  )
  return { ok: true, dados: { mensagemId: inserida.id, tarefaId: tarefa.id ?? null, regra } }
}

export async function consultarEnvioApiNoBanco(tx: TransacaoNodePg, espacoId: string, mensagemId: string) {
  const [linha] = await tx
    .select({ id: mensagens.id, situacao: mensagens.situacao, falhaCodigo: mensagens.falhaCodigo, motivoRegra: mensagens.motivoRegra, agendadaPara: mensagens.agendadaPara })
    .from(mensagens)
    .where(and(eq(mensagens.espacoId, espacoId), eq(mensagens.id, mensagemId)))
    .limit(1)
  return linha ?? null
}

// Abre a conexão do espaço dentro da transação e devolve a função que faz o envio. Quem liga é src/servidor.
export type AbrirEnvioWhatsapp = (tx: TransacaoNodePg, espacoId: string) => Promise<AberturaEnvioWhatsapp>

interface PreviaRetomada { destinatarioId: string; destino: string; texto: string }

// O reenvio usa a mensagem gravada. Se o contato ou o texto de hoje são outros, ela não sai.
function mudancaDesdeTentativa(
  item: { pessoaId: string; telefone: string; textoFinal: string }, telefoneAtual: string | null, previa?: PreviaRetomada,
): 'CONTATO_ALTERADO' | 'TEXTO_ALTERADO' | null {
  if (!telefoneAtual || normalizarTelefoneE164(telefoneAtual) !== item.telefone) return 'CONTATO_ALTERADO'
  if (previa && (previa.destinatarioId !== item.pessoaId || normalizarTelefoneE164(previa.destino) !== item.telefone)) return 'CONTATO_ALTERADO'
  return previa && previa.texto !== item.textoFinal ? 'TEXTO_ALTERADO' : null
}

// Somente leitura, para avisar no clique e antes de pedir uma aprovação que não levaria a nada.
export async function conferirMudancaEnvioNoBanco(
  tx: TransacaoNodePg, espacoId: string, mensagemId: string, opcoes: { sistema: boolean; previa?: PreviaRetomada },
): Promise<'DADOS_REMOVIDOS' | 'CONTATO_ALTERADO' | 'TEXTO_ALTERADO' | null> {
  const [item] = await tx.select({ pessoaId: mensagens.pessoaId, telefone: mensagens.telefone, textoFinal: mensagens.textoFinal })
    .from(mensagens).where(and(eq(mensagens.espacoId, espacoId), eq(mensagens.id, mensagemId)))
  const contato = item && (opcoes.sistema
    ? await obterContatoPessoaSistemaNoBanco(tx, item.pessoaId)
    : await obterContatoPessoaNoBanco(tx, espacoId, item.pessoaId))
  return item && contato ? mudancaDesdeTentativa(item, contato.telefone, opcoes.previa) : 'DADOS_REMOVIDOS'
}

// AUT.6: a recusa síncrona não tem identificador externo. Uma resposta incerta,
// uma aceitação ou um aviso de falha após o aceite não permitem zerar a tentativa.
export async function retomarEnvioRecusado(
  tx: TransacaoNodePg, espacoId: string, mensagemId: string, agora: Date,
  previa?: PreviaRetomada,
): Promise<string | null> {
  const daMensagem = and(eq(mensagens.espacoId, espacoId), eq(mensagens.id, mensagemId))
  const [alvo] = await tx.select({ pessoaId: mensagens.pessoaId }).from(mensagens).where(daMensagem)
  if (!alvo) return 'DADOS_REMOVIDOS'
  await travarEnvioPessoa(tx, espacoId, alvo.pessoaId)
  const [item] = await tx.select().from(mensagens).where(daMensagem).for('update')
  if (!item) return 'DADOS_REMOVIDOS'
  const filaInterrompida = item.situacao === 'na_fila' && !item.tentativaEm
  if (item.canal !== 'api' || item.resumoExterno || item.enviadaEm ||
      (item.situacao !== 'falhou' && !filaInterrompida)) return 'ENVIO_REGISTRADO'
  const contato = await obterContatoPessoaSistemaNoBanco(tx, item.pessoaId)
  if (!contato) return 'DADOS_REMOVIDOS'
  const mudanca = mudancaDesdeTentativa(item, contato.telefone, previa)
  if (mudanca) return mudanca
  const regra = await podeEnviar(tx, { espacoId }, item.pessoaId, item.modeloChave, { agora, canal: 'api' })
  if (regra.decisao === 'so_assistido') return 'SEM_ACEITE'
  if (regra.decisao === 'bloqueado') return regra.codigo ?? 'LIMITE_SEMANAL'
  const para = regra.decisao === 'agendar' ? new Date(regra.para) : agora
  const [tarefa] = await tx.update(tarefas).set({
    situacao: 'pendente', tentativas: 0, iniciadaEm: null, concluidaEm: null, ultimoErro: null,
    // A referência da tentativa distingue o aviso atrasado. A chave de envio permanece a mesma.
    proximaTentativaEm: para, dados: { mensagemId, referencia: gerarId() },
  }).where(and(eq(tarefas.espacoId, espacoId), eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_API),
    eq(tarefas.chaveIdempotencia, `comunicacao:enviar_api:${mensagemId}`),
    sql`${tarefas.dados}->>'mensagemId' = ${mensagemId}`, inArray(tarefas.situacao, ['feita', 'desistiu']))).returning({ id: tarefas.id })
  if (!tarefa) return 'SEM_TAREFA'
  await tx.update(mensagens).set({ situacao: 'na_fila', tentativaEm: null, falhaCodigo: null,
    agendadaPara: regra.decisao === 'agendar' ? para : null, motivoRegra: null }).where(daMensagem)
  return null
}

const esquemaDadosTarefa = z.object({ mensagemId: z.uuid(), referencia: z.uuid().optional() })

/**
 * Nunca envia em dobro. A tentativa é gravada e confirmada no banco antes da chamada à Meta, que acontece fora de
 * transação. Se não dá para saber se a mensagem saiu (tempo esgotado, erro interno da Meta ou queda do servidor no
 * meio), ela fica como sem_confirmacao e ninguém reenvia sozinho: um aviso da Meta ainda pode confirmá-la.
 */
export function criarExecutoresEnvioApi(opcoes: {
  abrirEnvio: AbrirEnvioWhatsapp
  agora?: () => Date
  // Somente na tentativa imediata pós-webhook: no agendador fica falso e a confirmação respeita o silêncio.
  dispensarSilencioConfirmacao?: boolean
}): Readonly<Record<string, ExecutorTarefa>> {
  return {
    [TIPO_TAREFA_ENVIAR_API]: async ({ tx, tarefa, agora: instante }) => {
      const dados = esquemaDadosTarefa.safeParse(tarefa.dados)
      if (!dados.success) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
      const { espacoId } = tarefa
      const daMensagem = and(
        eq(mensagens.espacoId, espacoId),
        eq(mensagens.id, dados.data.mensagemId),
        eq(mensagens.canal, 'api'),
      )

      // A tarefa voltou com a tentativa já gravada: o servidor caiu entre a chamada e o resultado.
      const interrompidas = await tx
        .update(mensagens)
        .set({ situacao: 'sem_confirmacao', falhaCodigo: 'ENVIO_INTERROMPIDO' })
        .where(and(daMensagem, eq(mensagens.situacao, 'enviando')))
        .returning({ id: mensagens.id })
      if (interrompidas.length > 0) return

      const naFila = and(daMensagem, eq(mensagens.situacao, 'na_fila'))
      const [mensagem] = await tx
        .select({
          id: mensagens.id,
          pessoaId: mensagens.pessoaId,
          urgenteAprovada: mensagens.urgenteAprovada,
          confirmacaoSaida: mensagens.confirmacaoSaida,
          telefone: mensagens.telefone,
          modeloChave: mensagens.modeloChave,
          textoFinal: mensagens.textoFinal,
        })
        .from(mensagens)
        .where(naFila)
        .limit(1)
      // Já resolvida, ou apagada a pedido do titular.
      if (!mensagem) return

      const falharSemChamar = async (codigo: string): Promise<void> => {
        await tx.update(mensagens).set({ situacao: 'falhou', falhaCodigo: codigo, agendadaPara: null, motivoRegra: null }).where(naFila)
      }

      await travarEnvioPessoa(tx, espacoId, mensagem.pessoaId)
      // Só o reenvio tem referência própria. Ele pode esperar o fim do silêncio, e o contato pode mudar nesse tempo.
      if (dados.data.referencia) {
        const contato = await obterContatoPessoaSistemaNoBanco(tx, mensagem.pessoaId)
        if (contato && mudancaDesdeTentativa(mensagem, contato.telefone)) return falharSemChamar('CONTATO_ALTERADO')
      }
      const agora = opcoes.agora?.() ?? instante
      // A aprovação e a exceção de confirmação de saída só foram persistidas pelo servidor.
      const regra = await podeEnviar(tx, { espacoId, papel: mensagem.urgenteAprovada ? 'dono' : undefined },
        mensagem.pessoaId, mensagem.modeloChave, { agora, canal: 'api', urgente: mensagem.urgenteAprovada,
          aprovadoPeloDono: mensagem.urgenteAprovada, confirmacaoSaida: mensagem.confirmacaoSaida,
          dispensarSilencioConfirmacao: opcoes.dispensarSilencioConfirmacao === true })
      if (regra.decisao === 'agendar') {
        await tx.update(mensagens).set({ agendadaPara: new Date(regra.para), motivoRegra: regra.motivo }).where(naFila)
        await enfileirarTarefaNoBanco(tx, espacoId, { tipo: TIPO_TAREFA_ENVIAR_API,
          chaveIdempotencia: `comunicacao:adiar:${mensagem.id}:${agora.toISOString()}`,
          dados: dados.data, proximaTentativaEm: new Date(regra.para) }, agora)
        return
      }
      if (regra.decisao === 'so_assistido') {
        await tx.update(mensagens).set({ canal: 'whatsapp_assistido', situacao: 'preparada',
          motivoRegra: regra.motivo, agendadaPara: null }).where(naFila)
        return
      }
      if (regra.decisao === 'bloqueado') {
        const codigoFalha = regra.codigo ?? 'LIMITE_SEMANAL'
        await tx.update(mensagens).set({ situacao: 'falhou', falhaCodigo: codigoFalha, motivoRegra: regra.motivo, agendadaPara: null }).where(naFila)
        return
      }

      const ehTextoLivre = mensagem.modeloChave === MODELO_TEXTO_LIVRE
      const conteudo: ConteudoEnvioMeta | undefined = ehTextoLivre
        ? { tipo: 'texto', texto: mensagem.textoFinal }
        : obterModeloAprovado(mensagem.modeloChave)?.conteudo
      if (!conteudo) return falharSemChamar('MODELO_NAO_APROVADO')
      // A janela pode ter fechado enquanto a mensagem esperava na fila.
      if (ehTextoLivre && !(await janelaEstaAberta(tx, espacoId, mensagem.telefone, agora))) {
        return falharSemChamar('FORA_DA_JANELA')
      }

      const envio = await opcoes.abrirEnvio(tx, espacoId)
      if (!envio.ok) return falharSemChamar(envio.codigo)

      const reservadas = await tx
        .update(mensagens)
        .set({ situacao: 'enviando', tentativaEm: agora, agendadaPara: null, motivoRegra: null })
        .where(naFila)
        .returning({ id: mensagens.id })
      if (reservadas.length === 0) return
      if (regra.excedeuLimite) await registrarEvento(tx, { espacoId }, {
        tipo: 'comunicacao.limite_excedido_urgente', pessoaId: mensagem.pessoaId,
        alvoTipo: 'mensagem', alvoId: mensagem.id, dados: { urgenteAprovada: true, canal: 'api' },
      })
      // As falhas de antes não contam daqui em diante. Se o servidor cair no meio, a tarefa ainda volta a este executor
      // para marcar sem_confirmacao, em vez de desistir e deixar a mensagem presa em enviando.
      await tx
        .update(tarefas)
        .set({ tentativas: 0 })
        .where(and(eq(tarefas.espacoId, espacoId), eq(tarefas.id, tarefa.id)))

      return async () => {
        const resultado = await envio.enviar({
          destinoE164: mensagem.telefone,
          conteudo,
          referencia: dados.data.referencia ?? mensagem.id,
        })
        return async (txResultado) => {
          // Um aviso da Meta pode ter chegado antes daqui: a situação só muda se ainda estiver em aberto.
          const emAberto = and(daMensagem, inArray(mensagens.situacao, ['enviando', 'sem_confirmacao']))
          if (resultado.desfecho === 'aceita') {
            await txResultado.update(mensagens).set({ resumoExterno: resultado.resumoExterno }).where(daMensagem)
            await txResultado
              .update(mensagens)
              .set({ situacao: 'enviada', enviadaEm: sql`${mensagens.tentativaEm}`, falhaCodigo: null })
              .where(emAberto)
            return
          }
          await txResultado
            .update(mensagens)
            .set({
              situacao: resultado.desfecho === 'incerta' ? 'sem_confirmacao' : 'falhou',
              falhaCodigo: resultado.codigo,
            })
            .where(emAberto)
        }
      }
    },
  }
}

// Os avisos chegam repetidos e fora de ordem: cada situação só avança a partir das anteriores.
const AVANCOS: Readonly<Record<string, { nova: SituacaoMensagem; de: SituacaoMensagem[] }>> = {
  sent: { nova: 'enviada', de: ['enviando', 'sem_confirmacao'] },
  delivered: { nova: 'entregue', de: ['enviando', 'sem_confirmacao', 'enviada'] },
  read: { nova: 'lida', de: ['enviando', 'sem_confirmacao', 'enviada', 'entregue'] },
  failed: { nova: 'falhou', de: ['enviando', 'sem_confirmacao', 'enviada'] },
}

// O espaço vem do número que recebeu o aviso, e a RLS da transação prende a mudança a ele.
export async function registrarSituacaoEnvioApi(aviso: {
  tx: TransacaoNodePg
  espacoId: string
  status: string
  resumoExterno: string
  referencia: string | null
  codigo: string | null
}): Promise<void> {
  if (!Object.hasOwn(AVANCOS, aviso.status)) return
  const { nova, de } = AVANCOS[aviso.status]!
  await aviso.tx
    .update(mensagens)
    .set({
      situacao: nova,
      resumoExterno: aviso.resumoExterno,
      ...(nova === 'falhou'
        ? { falhaCodigo: aviso.codigo }
        : { falhaCodigo: null, enviadaEm: sql`coalesce(${mensagens.enviadaEm}, ${mensagens.tentativaEm})` }),
    })
    .where(
      and(
        eq(mensagens.espacoId, aviso.espacoId),
        eq(mensagens.canal, 'api'),
        inArray(mensagens.situacao, de),
        or(
          eq(mensagens.resumoExterno, aviso.resumoExterno),
          // A referência só serve enquanto o identificador da Meta não foi gravado.
          aviso.referencia ? and(isNull(mensagens.resumoExterno), sql`
            coalesce((select t.dados->>'referencia' from public.tarefas t
              where t.espaco_id = ${mensagens.espacoId}
                and t.chave_idempotencia = 'comunicacao:enviar_api:' || ${mensagens.id}::text),
              ${mensagens.id}::text) = ${aviso.referencia}`) : undefined,
        ),
      ),
    )
}

// A janela conta da hora em que a pessoa escreveu, não da chegada do aviso: a Meta reenvia avisos por dias.
export async function abrirJanelaWhatsapp(recebida: {
  tx: TransacaoNodePg
  espacoId: string
  telefone: string
  enviadaEm: Date
  recebidaEm: Date
}): Promise<void> {
  const { tx, espacoId, recebidaEm } = recebida
  const telefone = telefoneWhatsappCanonico(recebida.telefone)
  const inicio = Math.min(recebida.enviadaEm.getTime(), recebidaEm.getTime())
  const abertaAte = new Date(inicio + DURACAO_JANELA_MS)
  if (!(abertaAte > recebidaEm) || !/^\+\d{8,20}$/.test(telefone)) return

  // Janela vencida não serve para nada: sai daqui para não guardar telefone à toa.
  await tx
    .delete(janelasWhatsapp)
    .where(and(eq(janelasWhatsapp.espacoId, espacoId), lte(janelasWhatsapp.abertaAte, recebidaEm)))
  await tx
    .insert(janelasWhatsapp)
    .values({ espacoId, telefone, abertaAte })
    .onConflictDoUpdate({
      target: [janelasWhatsapp.espacoId, janelasWhatsapp.telefone],
      set: { abertaAte: sql`greatest(${janelasWhatsapp.abertaAte}, excluded.aberta_ate)` },
    })
}
