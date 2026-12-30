import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import {
  JANELA_DESFAZER_ENVIO_MS,
  LIMITE_TEXTO_MENSAGEM,
  mesclarVariaveisPadraoModelo,
  montarVariaveisModelo,
  renderizarTextoModelo,
  renderizarTextoModeloComLinkOpcional,
  SITUACOES_MENSAGEM,
  TOLERANCIA_REDE_DESFAZER_MS,
  type MensagemDto,
  type RespostaListaMensagensDto,
} from '../../lib/comunicacao.ts'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { resolverTipoPreferenciaEnvio } from '../../lib/preferencias-envio.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEvento } from '../nucleo/index.ts'
import {
  listarContatosComTelefoneNoBanco,
  listarContatosPessoasSistemaNoBanco,
  listarNomesPessoasNoBanco,
  normalizarTelefoneE164,
  obterContatoPessoaNoBanco,
  obterContatoPessoaSistemaNoBanco,
} from '../pessoas/index.ts'
import { podeEnviar, travarEnvioPessoa } from './regras-envio.ts'
import { mensagens, preferenciasEnvio, type CanalMensagem, type SituacaoMensagem } from './esquema.ts'
import {
  lerConfiguracaoEspacoNoBanco,
  obterTextoModeloNoBanco,
  resolverModelosPacote,
  type ExecutorTransacaoComunicacao,
} from './servico.ts'
import {
  esquemaAtualizarTextoMensagem,
  esquemaIdMensagem,
  esquemaListarMensagens,
  esquemaMarcarMensagemEnviada,
  esquemaPrepararDemoMensagens,
  esquemaPrepararMensagem,
  type EntradaAtualizarTextoMensagem,
  type EntradaMarcarMensagemEnviada,
  type EntradaPrepararDemoMensagens,
  type EntradaPrepararMensagem,
  type FiltrosListarMensagens,
} from './validacao.ts'

export const TIPO_EVENTO_MENSAGEM_PREPARADA = 'comunicacao.mensagem_preparada'
export const TIPO_EVENTO_MENSAGEM_ENVIADA = 'comunicacao.mensagem_enviada'
export const TIPO_EVENTO_MENSAGEM_DESFEITA = 'comunicacao.mensagem_desfeita'
export const TIPO_EVENTO_MENSAGEM_DESCARTADA = 'comunicacao.mensagem_descartada'

export type ResultadoServicoMensagens<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 404 | 409
      code: string
      message: string
      details?: Record<string, string[]>
    }

export interface ResultadoPrepararMensagem {
  mensagem: MensagemDto
  criada: boolean
}

export interface ResultadoPrepararDemoMensagens {
  mensagens: MensagemDto[]
  criadas: number
}

export interface OpcoesServicoMensagens {
  agora?: () => Date
  modo?: 'usuario' | 'sistema'
  urgente?: boolean
  aprovadoPeloDono?: boolean
  quantidadeDestinatarios?: number
  // Guarda interna das automações. Nunca vem do corpo da rota de preparação.
  previaEsperada?: { pessoaId: string; telefone: string; textoFinal: string }
}

interface LinhaMensagemBanco {
  id: string
  pessoaId: string
  telefone: string
  modeloChave: string
  textoFinal: string
  origemBloco: string
  origemId: string | null
  canal: CanalMensagem
  situacao: SituacaoMensagem
  preparadaEm: Date
  enviadaEm: Date | null
  falhaCodigo: string | null
  motivoRegra: string | null
  agendadaPara: Date | null
}

const COLUNAS_MENSAGEM = {
  id: mensagens.id,
  pessoaId: mensagens.pessoaId,
  telefone: mensagens.telefone,
  modeloChave: mensagens.modeloChave,
  textoFinal: mensagens.textoFinal,
  origemBloco: mensagens.origemBloco,
  origemId: mensagens.origemId,
  canal: mensagens.canal,
  situacao: mensagens.situacao,
  preparadaEm: mensagens.preparadaEm,
  enviadaEm: mensagens.enviadaEm,
  falhaCodigo: mensagens.falhaCodigo,
  motivoRegra: mensagens.motivoRegra,
  agendadaPara: mensagens.agendadaPara,
} as const

// Tudo o que já saiu da fila assistida, inclusive as mensagens da API em qualquer situação (COM.4).
const SITUACOES_HISTORICO: readonly SituacaoMensagem[] = SITUACOES_MENSAGEM.filter((item) => item !== 'preparada' && item !== 'descartada')

function formatarErrosZod(
  problemas: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of problemas) {
    const campo = problema.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(problema.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function montarMensagemDto(
  linha: LinhaMensagemBanco,
  destinatarioNome: string,
  pessoaSaiu = false,
): MensagemDto {
  const linkWhatsApp = gerarLinkWhatsApp(linha.telefone, linha.textoFinal) ?? ''
  return {
    id: linha.id,
    pessoaId: linha.pessoaId,
    destinatarioNome,
    telefone: linha.telefone,
    modeloChave: linha.modeloChave,
    textoFinal: linha.textoFinal,
    origemBloco: linha.origemBloco,
    origemId: linha.origemId,
    canal: linha.canal,
    situacao: linha.situacao,
    preparadaEm: linha.preparadaEm.toISOString(),
    enviadaEm: linha.enviadaEm ? linha.enviadaEm.toISOString() : null,
    falhaCodigo: linha.falhaCodigo,
    linkWhatsApp,
    motivoRegra: linha.motivoRegra,
    agendadaPara: linha.agendadaPara?.toISOString() ?? null,
    pessoaSaiu,
  }
}

async function mapearSaidasDasMensagens(
  tx: TransacaoNodePg,
  espacoId: string,
  linhas: ReadonlyArray<Pick<LinhaMensagemBanco, 'pessoaId' | 'situacao'>>,
): Promise<ReadonlySet<string>> {
  const pessoasPreparadas = [
    ...new Set(linhas.filter((l) => l.situacao === 'preparada').map((l) => l.pessoaId)),
  ]
  if (pessoasPreparadas.length === 0) return new Set()
  const bloqueios = await tx
    .select({
      pessoaId: preferenciasEnvio.pessoaId,
      tipo: preferenciasEnvio.tipo,
    })
    .from(preferenciasEnvio)
    .where(
      and(
        eq(preferenciasEnvio.espacoId, espacoId),
        inArray(preferenciasEnvio.pessoaId, pessoasPreparadas),
        eq(preferenciasEnvio.recebe, false),
      ),
    )
  return new Set(bloqueios.map((b) => `${b.pessoaId}:${b.tipo}`))
}

/**
 * Contrato de preparo de mensagem no banco (usado por outros blocos na mesma transação, como DIN.15).
 * Idempotência por `(espaco_id, chave)`: a primeira chamada grava a mensagem, registra o evento e devolve
 * `{ criada: true, mensagem }`; uma segunda chamada com a mesma chave no mesmo espaço não altera o texto,
 * não grava novo evento e devolve a mensagem original com `{ criada: false, mensagem }`.
 */
export async function prepararMensagemNoBanco(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  entradaBruta: EntradaPrepararMensagem,
  opcoes?: OpcoesServicoMensagens,
): Promise<ResultadoServicoMensagens<ResultadoPrepararMensagem>> {
  const validado = esquemaPrepararMensagem.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados da mensagem.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const modo = opcoes?.modo ?? 'usuario'
  const { pessoaId, modelo, variaveis, origem, chave } = validado.data
  const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
  if (!configEspaco) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
  }

  const padrao = resolverModelosPacote(configEspaco.pacoteId).find((item) => item.chave === modelo)
  if (!padrao) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Modelo de mensagem não encontrado.' }
  }

  const pessoa =
    modo === 'sistema'
      ? await obterContatoPessoaSistemaNoBanco(tx, pessoaId)
      : await obterContatoPessoaNoBanco(tx, contexto.espacoId, pessoaId)
  if (!pessoa) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada neste espaço.' }
  }

  const telefoneNormalizado = pessoa.telefone ? normalizarTelefoneE164(pessoa.telefone) : null
  if (!telefoneNormalizado || !gerarLinkWhatsApp(telefoneNormalizado)) {
    return {
      ok: false,
      status: 400,
      code: 'SEM_TELEFONE',
      message: 'Pessoa sem telefone válido.',
    }
  }

  const variaveisFinais = mesclarVariaveisPadraoModelo(variaveis, {
    contatoRelacionado: extrairPrimeiroNome(pessoa.nome),
    espaco: configEspaco.nome,
  })

  for (const obrigatoria of padrao.obrigatorias ?? []) {
    const valor = variaveisFinais[obrigatoria]?.trim() ?? ''
    if (!valor) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: `Este modelo precisa da variável {{${obrigatoria}}}.`,
        details: { variaveis: [`Este modelo precisa da variável {{${obrigatoria}}}.`] },
      }
    }
  }

  const textoModelo = await obterTextoModeloNoBanco(tx, contexto.espacoId, modelo, configEspaco.pacoteId)
  if (!textoModelo) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Modelo de mensagem não encontrado.' }
  }

  const linkEhOpcional =
    padrao.variaveis.includes('link') && !(padrao.obrigatorias ?? []).includes('link')
  const textoFinal = linkEhOpcional
    ? renderizarTextoModeloComLinkOpcional(textoModelo, variaveisFinais)
    : renderizarTextoModelo(textoModelo, variaveisFinais).trim()
  const esperada = opcoes?.previaEsperada
  if (esperada && (esperada.pessoaId !== pessoa.id || normalizarTelefoneE164(esperada.telefone) !== telefoneNormalizado || esperada.textoFinal !== textoFinal)) {
    return { ok: false, status: 409, code: 'PREVIA_ALTERADA', message: 'Os dados mudaram. Confira a prévia novamente.' }
  }
  if (textoFinal.length < 1 || textoFinal.length > LIMITE_TEXTO_MENSAGEM) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'O texto final da mensagem ficou fora do tamanho permitido.',
    }
  }

  const agora = (opcoes?.agora ?? (() => new Date()))()

  const [inserida] = await tx
    .insert(mensagens)
    .values({
      espacoId: contexto.espacoId,
      pessoaId: pessoa.id,
      telefone: telefoneNormalizado,
      modeloChave: modelo,
      textoFinal,
      origemBloco: origem.bloco,
      origemId: origem.id ?? null,
      canal: 'whatsapp_assistido',
      situacao: 'preparada',
      chaveIdempotencia: chave,
      preparadaEm: agora,
      enviadaEm: null,
    })
    .onConflictDoNothing({
      target: [mensagens.espacoId, mensagens.chaveIdempotencia],
    })
    .returning(COLUNAS_MENSAGEM)

  if (inserida) {
    // Nunca grava telefone, nome ou texto da mensagem em eventos: apenas IDs e metadados neutros.
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_MENSAGEM_PREPARADA,
      pessoaId: pessoa.id,
      alvoTipo: 'mensagem',
      alvoId: inserida.id,
      dados: {
        modeloChave: modelo,
        origemBloco: origem.bloco,
        canal: 'whatsapp_assistido',
      },
    })
    return {
      ok: true,
      dados: {
        mensagem: montarMensagemDto(inserida, pessoa.nome),
        criada: true,
      },
    }
  }

  const [existente] = await tx
    .select(COLUNAS_MENSAGEM)
    .from(mensagens)
    .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.chaveIdempotencia, chave)))
    .limit(1)

  if (!existente) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não foi possível localizar a mensagem já preparada.',
    }
  }

  let nomeDestinatario = pessoa.nome
  if (existente.pessoaId !== pessoa.id) {
    if (modo === 'sistema') {
      const contatos = await listarContatosPessoasSistemaNoBanco(tx, [existente.pessoaId])
      nomeDestinatario = contatos.get(existente.pessoaId)?.nome ?? 'Destinatário'
    } else {
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [existente.pessoaId])
      nomeDestinatario = nomes.get(existente.pessoaId) ?? 'Destinatário'
    }
  }

  return {
    ok: true,
    dados: {
      mensagem: montarMensagemDto(existente, nomeDestinatario),
      criada: false,
    },
  }
}

/**
 * Contrato de preparo de mensagem: garante idempotência por `(espaco_id, chave)`.
 * Uma segunda chamada com a mesma chave devolve a mensagem original sem alterar o texto (`criada: false`).
 */
export async function prepararMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  entrada: EntradaPrepararMensagem,
  opcoes?: OpcoesServicoMensagens,
): Promise<ResultadoServicoMensagens<ResultadoPrepararMensagem>> {
  return executar(contexto, (tx) => prepararMensagemNoBanco(tx, contexto, entrada, opcoes))
}

export async function listarMensagens(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  filtrosBrutos?: FiltrosListarMensagens,
): Promise<ResultadoServicoMensagens<RespostaListaMensagensDto>> {
  const validado = esquemaListarMensagens.safeParse(filtrosBrutos ?? {})
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Filtros inválidos.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const { situacao, origem, limite } = validado.data

  const resultado = await executar(contexto, async (tx) => {
    const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    if (!configEspaco) return null

    const condicoesContagem = [eq(mensagens.espacoId, contexto.espacoId)]
    if (origem) condicoesContagem.push(eq(mensagens.origemBloco, origem))

    const totais = await tx
      .select({
        situacao: mensagens.situacao,
        total: sql<number>`count(*)::int`,
      })
      .from(mensagens)
      .where(and(...condicoesContagem))
      .groupBy(mensagens.situacao)

    let preparadas = 0
    let enviadas = 0
    for (const item of totais) {
      if (item.situacao === 'preparada') preparadas = item.total
      if (SITUACOES_HISTORICO.includes(item.situacao)) enviadas += item.total
    }

    const condicoesLista = [...condicoesContagem]
    if (situacao === 'preparada') {
      condicoesLista.push(eq(mensagens.situacao, 'preparada'))
    } else {
      condicoesLista.push(
        inArray(mensagens.situacao, situacao === 'todas' ? ['preparada', ...SITUACOES_HISTORICO] : SITUACOES_HISTORICO),
      )
    }

    const ordenacao =
      situacao === 'preparada'
        ? [asc(mensagens.preparadaEm), asc(mensagens.id)]
        : [
            // Mensagem da API que não saiu não tem enviada_em: entra pelo momento em que foi pedida.
            sql`case when ${mensagens.canal} = 'api' then coalesce(${mensagens.enviadaEm}, ${mensagens.preparadaEm}) else ${mensagens.enviadaEm} end desc`,
            desc(mensagens.preparadaEm),
            desc(mensagens.id),
          ]

    const linhas = await tx
      .select(COLUNAS_MENSAGEM)
      .from(mensagens)
      .where(and(...condicoesLista))
      .orderBy(...ordenacao)
      .limit(limite)

    const [nomes, saidas] = await Promise.all([
      listarNomesPessoasNoBanco(
        tx,
        contexto.espacoId,
        linhas.map((linha) => linha.pessoaId),
      ),
      mapearSaidasDasMensagens(tx, contexto.espacoId, linhas),
    ])

    return {
      mensagens: linhas.map((linha) =>
        montarMensagemDto(
          linha,
          nomes.get(linha.pessoaId) ?? 'Destinatário',
          linha.situacao === 'preparada' &&
            saidas.has(`${linha.pessoaId}:${resolverTipoPreferenciaEnvio(linha.modeloChave)}`),
        ),
      ),
      contagens: { preparadas, enviadas },
      fuso: configEspaco.fuso,
    }
  })

  if (!resultado) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
  }
  return { ok: true, dados: resultado }
}

export async function atualizarTextoMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  mensagemIdBruto: string,
  entradaBruta: EntradaAtualizarTextoMensagem,
): Promise<ResultadoServicoMensagens<MensagemDto>> {
  const idValidado = esquemaIdMensagem.safeParse(mensagemIdBruto)
  if (!idValidado.success) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Identificador de mensagem inválido.' }
  }

  const validado = esquemaAtualizarTextoMensagem.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Escreva o texto da mensagem.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const mensagemId = idValidado.data
  const { textoFinal } = validado.data

  return executar(contexto, async (tx): Promise<ResultadoServicoMensagens<MensagemDto>> => {
    const [atual] = await tx
      .select(COLUNAS_MENSAGEM)
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId)))
      .limit(1)

    if (!atual) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Mensagem não encontrada.' }
    }

    if (atual.situacao !== 'preparada') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Só é possível ajustar o texto antes de enviar.',
      }
    }

    const [atualizada] = await tx
      .update(mensagens)
      .set({ textoFinal })
      .where(
        and(
          eq(mensagens.espacoId, contexto.espacoId),
          eq(mensagens.id, mensagemId),
          eq(mensagens.situacao, 'preparada'),
        ),
      )
      .returning(COLUNAS_MENSAGEM)

    if (!atualizada) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Só é possível ajustar o texto antes de enviar.',
      }
    }

    const [nomes, saidas] = await Promise.all([
      listarNomesPessoasNoBanco(tx, contexto.espacoId, [atualizada.pessoaId]),
      mapearSaidasDasMensagens(tx, contexto.espacoId, [atualizada]),
    ])
    return {
      ok: true,
      dados: montarMensagemDto(
        atualizada,
        nomes.get(atualizada.pessoaId) ?? 'Destinatário',
        saidas.has(`${atualizada.pessoaId}:${resolverTipoPreferenciaEnvio(atualizada.modeloChave)}`),
      ),
    }
  })
}

export async function marcarMensagemEnviada(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  mensagemIdBruto: string,
  entradaBruta?: EntradaMarcarMensagemEnviada,
  opcoes?: OpcoesServicoMensagens,
): Promise<ResultadoServicoMensagens<MensagemDto>> {
  const idValidado = esquemaIdMensagem.safeParse(mensagemIdBruto)
  if (!idValidado.success) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Identificador de mensagem inválido.' }
  }

  const validado = esquemaMarcarMensagemEnviada.safeParse(entradaBruta ?? {})
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique o texto da mensagem.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const mensagemId = idValidado.data
  const { textoFinal } = validado.data

  return executar(contexto, async (tx): Promise<ResultadoServicoMensagens<MensagemDto>> => {
    const [atual] = await tx
      .select(COLUNAS_MENSAGEM)
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId)))
      .limit(1)

    if (!atual) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Mensagem não encontrada.' }
    }

    if (atual.situacao === 'descartada') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Esta mensagem não está mais pendente de envio.',
      }
    }

    if (atual.situacao === 'enviada') {
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [atual.pessoaId])
      return {
        ok: true,
        dados: montarMensagemDto(atual, nomes.get(atual.pessoaId) ?? 'Destinatário'),
      }
    }

    await travarEnvioPessoa(tx, contexto.espacoId, atual.pessoaId)
    const agora = (opcoes?.agora ?? (() => new Date()))()
    const [aposTrava] = await tx.select(COLUNAS_MENSAGEM).from(mensagens).where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId))).limit(1)
    if (aposTrava?.situacao === 'enviada') {
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [aposTrava.pessoaId])
      return { ok: true, dados: montarMensagemDto(aposTrava, nomes.get(aposTrava.pessoaId) ?? 'Destinatário') }
    }
    const regra = await podeEnviar(tx, contexto, atual.pessoaId, atual.modeloChave, {
      agora,
      canal: 'whatsapp_assistido',
      urgente: validado.data.urgente ?? opcoes?.urgente,
      aprovadoPeloDono: validado.data.urgente === true || opcoes?.aprovadoPeloDono,
      confirmarSaida: validado.data.confirmarSaida === true,
      quantidadeDestinatarios: opcoes?.quantidadeDestinatarios,
    })
    if (regra.decisao !== 'pode') {
      const motivo = regra.decisao === 'agendar'
        ? `${regra.motivo} Envio disponível em ${new Intl.DateTimeFormat('pt-BR', { timeZone: (await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId))!.fuso, dateStyle: 'short', timeStyle: 'short' }).format(new Date(regra.para))}.`
        : regra.motivo
      await tx.update(mensagens).set({ motivoRegra: motivo, agendadaPara: regra.decisao === 'agendar' ? new Date(regra.para) : null })
        .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId), eq(mensagens.situacao, 'preparada')))
      return { ok: false, status: 409, code: 'REGRA_ENVIO', message: motivo }
    }

    // Filtra por situacao = 'preparada' no UPDATE para impedir marcação e evento duplicados em cliques simultâneos.
    const [enviada] = await tx
      .update(mensagens)
      .set({
        situacao: 'enviada',
        enviadaEm: agora,
        motivoRegra: null,
        agendadaPara: null,
        ...(textoFinal !== undefined ? { textoFinal } : {}),
      })
      .where(
        and(
          eq(mensagens.espacoId, contexto.espacoId),
          eq(mensagens.id, mensagemId),
          eq(mensagens.situacao, 'preparada'),
        ),
      )
      .returning(COLUNAS_MENSAGEM)

    if (!enviada) {
      const [jaEnviada] = await tx
        .select(COLUNAS_MENSAGEM)
        .from(mensagens)
        .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId)))
        .limit(1)
      if (!jaEnviada) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Mensagem não encontrada.' }
      }
      if (jaEnviada.situacao !== 'enviada') {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'Esta mensagem não está mais pendente de envio.',
        }
      }
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [jaEnviada.pessoaId])
      return {
        ok: true,
        dados: montarMensagemDto(jaEnviada, nomes.get(jaEnviada.pessoaId) ?? 'Destinatário'),
      }
    }

    if (regra.excedeuLimite) await registrarEvento(tx, contexto, {
      tipo: 'comunicacao.limite_excedido_urgente', pessoaId: enviada.pessoaId, alvoTipo: 'mensagem', alvoId: enviada.id,
      dados: { urgenteAprovada: true, canal: 'whatsapp_assistido' },
    })
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_MENSAGEM_ENVIADA,
      pessoaId: enviada.pessoaId,
      alvoTipo: 'mensagem',
      alvoId: enviada.id,
      dados: {
        modeloChave: enviada.modeloChave,
        origemBloco: enviada.origemBloco,
        canal: enviada.canal,
      },
    })

    const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [enviada.pessoaId])
    return {
      ok: true,
      dados: montarMensagemDto(enviada, nomes.get(enviada.pessoaId) ?? 'Destinatário'),
    }
  })
}

export async function desfazerEnvioMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  mensagemIdBruto: string,
  opcoes?: OpcoesServicoMensagens,
): Promise<ResultadoServicoMensagens<MensagemDto>> {
  const idValidado = esquemaIdMensagem.safeParse(mensagemIdBruto)
  if (!idValidado.success) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Identificador de mensagem inválido.' }
  }

  const mensagemId = idValidado.data
  const agora = (opcoes?.agora ?? (() => new Date()))()

  return executar(contexto, async (tx): Promise<ResultadoServicoMensagens<MensagemDto>> => {
    const [atual] = await tx
      .select(COLUNAS_MENSAGEM)
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId)))
      .limit(1)

    if (!atual) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Mensagem não encontrada.' }
    }

    if (atual.situacao === 'descartada') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Esta mensagem não está mais disponível para desfazer o envio.',
      }
    }

    if (atual.situacao === 'preparada') {
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [atual.pessoaId])
      return {
        ok: true,
        dados: montarMensagemDto(atual, nomes.get(atual.pessoaId) ?? 'Destinatário'),
      }
    }

    const limiteJanelaMs = JANELA_DESFAZER_ENVIO_MS + TOLERANCIA_REDE_DESFAZER_MS
    const decorridoMs = atual.enviadaEm ? agora.getTime() - atual.enviadaEm.getTime() : limiteJanelaMs + 1
    if (decorridoMs > limiteJanelaMs) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'O prazo de 10 segundos para desfazer o envio já terminou.',
      }
    }

    // Filtra por situacao = 'enviada' no UPDATE para impedir reversão e evento duplicados em cliques simultâneos.
    const [reaberta] = await tx
      .update(mensagens)
      .set({
        situacao: 'preparada',
        enviadaEm: null,
      })
      .where(
        and(
          eq(mensagens.espacoId, contexto.espacoId),
          eq(mensagens.id, mensagemId),
          eq(mensagens.situacao, 'enviada'),
        ),
      )
      .returning(COLUNAS_MENSAGEM)

    if (!reaberta) {
      const [jaReaberta] = await tx
        .select(COLUNAS_MENSAGEM)
        .from(mensagens)
        .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.id, mensagemId)))
        .limit(1)
      if (!jaReaberta) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Mensagem não encontrada.' }
      }
      if (jaReaberta.situacao !== 'preparada') {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'Esta mensagem não está mais disponível para desfazer o envio.',
        }
      }
      const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, [jaReaberta.pessoaId])
      return {
        ok: true,
        dados: montarMensagemDto(jaReaberta, nomes.get(jaReaberta.pessoaId) ?? 'Destinatário'),
      }
    }

    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_MENSAGEM_DESFEITA,
      pessoaId: reaberta.pessoaId,
      alvoTipo: 'mensagem',
      alvoId: reaberta.id,
      dados: {
        modeloChave: reaberta.modeloChave,
        origemBloco: reaberta.origemBloco,
        canal: reaberta.canal,
      },
    })

    const [nomes, saidas] = await Promise.all([
      listarNomesPessoasNoBanco(tx, contexto.espacoId, [reaberta.pessoaId]),
      mapearSaidasDasMensagens(tx, contexto.espacoId, [reaberta]),
    ])
    return {
      ok: true,
      dados: montarMensagemDto(
        reaberta,
        nomes.get(reaberta.pessoaId) ?? 'Destinatário',
        saidas.has(`${reaberta.pessoaId}:${resolverTipoPreferenciaEnvio(reaberta.modeloChave)}`),
      ),
    }
  })
}

// Descarta mensagens ainda preparadas (não enviadas) ligadas a uma origem específica,
// na mesma transação da mudança de estado (por exemplo, baixa, cancelamento ou acordo de cobrança).
// Mensagens já enviadas permanecem intactas no histórico.
export async function descartarMensagensPreparadasPorOrigemNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  origem: { bloco: string; id: string },
): Promise<number> {
  const descartadas = await tx
    .update(mensagens)
    .set({ situacao: 'descartada' })
    .where(
      and(
        eq(mensagens.espacoId, contexto.espacoId),
        eq(mensagens.origemBloco, origem.bloco),
        eq(mensagens.origemId, origem.id),
        eq(mensagens.situacao, 'preparada'),
      ),
    )
    .returning({
      id: mensagens.id,
      pessoaId: mensagens.pessoaId,
      modeloChave: mensagens.modeloChave,
      origemBloco: mensagens.origemBloco,
      canal: mensagens.canal,
    })

  for (const mensagem of descartadas) {
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_MENSAGEM_DESCARTADA,
      pessoaId: mensagem.pessoaId,
      alvoTipo: 'mensagem',
      alvoId: mensagem.id,
      dados: {
        modeloChave: mensagem.modeloChave,
        origemBloco: mensagem.origemBloco,
        canal: mensagem.canal,
      },
    })
  }

  const canceladas = await tx.execute<{ id: string; pessoa_id: string }>(sql`select * from privado.cancelar_api_na_fila(${origem.bloco}, ${origem.id}::uuid)`)
  for (const m of canceladas.rows) await registrarEvento(tx, contexto, {
    tipo: TIPO_EVENTO_MENSAGEM_DESCARTADA, pessoaId: m.pessoa_id, alvoTipo: 'mensagem', alvoId: m.id,
    dados: { canal: 'api', motivo: 'origem_resolvida' },
  })
  return descartadas.length + canceladas.rows.length
}

const CENARIOS_DEMO_ENVIO = [
  { modelo: 'lembrete_antes', valor: 'R$ 180,00', vencimento: '10/12' },
  { modelo: 'boas_vindas', valor: undefined, vencimento: undefined },
  { modelo: 'lembrete_depois', valor: 'R$ 150,00', vencimento: '05/12' },
  { modelo: 'reativacao', valor: undefined, vencimento: undefined },
  { modelo: 'lembrete_antes', valor: 'R$ 210,00', vencimento: '15/12' },
] as const

// Rota de demonstração (fora da produção): prepara 5 mensagens de teste usando o serviço real.
export async function prepararMensagensTesteDemo(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  entradaBruta?: EntradaPrepararDemoMensagens,
  opcoes?: OpcoesServicoMensagens,
): Promise<ResultadoServicoMensagens<ResultadoPrepararDemoMensagens>> {
  const validado = esquemaPrepararDemoMensagens.safeParse(entradaBruta ?? {})
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Parâmetros de teste inválidos.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const lote = validado.data.lote ?? 'padrao'
  const baseAgora = (opcoes?.agora ?? (() => new Date()))()

  return executar(contexto, async (tx): Promise<ResultadoServicoMensagens<ResultadoPrepararDemoMensagens>> => {
    const contatos = await listarContatosComTelefoneNoBanco(tx, contexto.espacoId, 5)
    if (contatos.length === 0) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Cadastre ao menos uma pessoa com telefone antes de preparar mensagens de teste.',
      }
    }

    const preparadas: MensagemDto[] = []
    let criadas = 0

    for (let i = 0; i < CENARIOS_DEMO_ENVIO.length; i += 1) {
      const cenario = CENARIOS_DEMO_ENVIO[i]!
      const contato = contatos[i % contatos.length]!
      const primeiroNome = extrairPrimeiroNome(contato.nome)
      const momentoItem = new Date(baseAgora.getTime() + i * 1_000)

      const resultado = await prepararMensagemNoBanco(
        tx,
        contexto,
        {
          pessoaId: contato.id,
          modelo: cenario.modelo,
          variaveis: montarVariaveisModelo({
            contatoRelacionado: primeiroNome,
            cliente: primeiroNome,
            valor: cenario.valor,
            vencimento: cenario.vencimento,
          }),
          origem: { bloco: 'demo' },
          chave: `demo:com2:${lote}:${i + 1}`,
        },
        { agora: () => momentoItem },
      )

      if (!resultado.ok) return resultado
      preparadas.push(resultado.dados.mensagem)
      if (resultado.dados.criada) criadas += 1
    }

    return { ok: true, dados: { mensagens: preparadas, criadas } }
  })
}

// Conta mensagens de uma chave prefixada preparadas numa data local do espaço (ex.: cota diária de campanha).
export async function contarMensagensPorPrefixoNaDataNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    prefixoChave: string
    dataLocal: string
    fuso: string
  },
): Promise<number> {
  const padrao = `${opcoes.prefixoChave}%`
  const res = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total
    from public.mensagens m
    where m.espaco_id = ${espacoId}::uuid
      and m.chave_idempotencia like ${padrao}
      and (m.preparada_em at time zone ${opcoes.fuso})::date = ${opcoes.dataLocal}::date
  `)
  return Number(res.rows[0]?.total ?? 0)
}

// Resumo de fila assistida (preparadas e enviadas) para uma combinação de bloco de origem e modelo.
export async function contarMensagensPorOrigemModeloNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  filtro: {
    origemBloco: string
    modeloChave: string
  },
): Promise<{ preparadas: number; enviadas: number }> {
  const linhas = await tx
    .select({
      situacao: mensagens.situacao,
      total: sql<number>`count(*)::int`,
    })
    .from(mensagens)
    .where(
      and(
        eq(mensagens.espacoId, espacoId),
        eq(mensagens.origemBloco, filtro.origemBloco),
        eq(mensagens.modeloChave, filtro.modeloChave),
      ),
    )
    .groupBy(mensagens.situacao)

  let preparadas = 0
  let enviadas = 0
  for (const linha of linhas) {
    if (linha.situacao === 'preparada') preparadas = linha.total
    if (linha.situacao === 'enviada') enviadas = linha.total
  }
  return { preparadas, enviadas }
}

export interface EnvioCuidadoRecenteBanco {
  id: string
  pessoaId: string
  telefone: string
  execucaoId: string
  enviadaEm: Date
}

// Mensagens de cuidado já marcadas como enviadas na janela consultada (RET.1).
// Somente mensagens com enviada_em preenchida contam para identificar respostas em Pendentes.
export async function listarEnviosCuidadoRecentesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  janela: { desde: Date; ate: Date },
): Promise<EnvioCuidadoRecenteBanco[]> {
  const linhas = await tx
    .select({
      id: mensagens.id,
      pessoaId: mensagens.pessoaId,
      telefone: mensagens.telefone,
      origemId: mensagens.origemId,
      enviadaEm: mensagens.enviadaEm,
    })
    .from(mensagens)
    .where(
      and(
        eq(mensagens.espacoId, espacoId),
        eq(mensagens.origemBloco, 'automacoes'),
        eq(mensagens.modeloChave, 'cuidado'),
        sql`${mensagens.origemId} is not null`,
        sql`${mensagens.enviadaEm} is not null`,
        sql`${mensagens.situacao} <> 'descartada'`,
        sql`${mensagens.enviadaEm} >= ${janela.desde.toISOString()}::timestamptz`,
        sql`${mensagens.enviadaEm} < ${janela.ate.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(desc(mensagens.enviadaEm), desc(mensagens.id))

  return linhas
    .filter((linha): linha is typeof linha & { origemId: string; enviadaEm: Date } =>
      linha.origemId !== null && linha.enviadaEm !== null,
    )
    .map((linha) => ({
      id: linha.id,
      pessoaId: linha.pessoaId,
      telefone: linha.telefone,
      execucaoId: linha.origemId,
      enviadaEm: linha.enviadaEm,
    }))
}
