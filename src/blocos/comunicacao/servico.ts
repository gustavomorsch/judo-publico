import { and, eq, sql } from 'drizzle-orm'
import {
  descreverVariavelModelo,
  gerarPreviaModeloMensagem,
  validarTextoModelo,
  type CategoriaMetaModelo,
  type DefinicaoModeloMensagemPacote,
  type ModeloMensagemDto,
} from '../../lib/comunicacao.ts'
import {
  obterModelosMensagemPacote,
  obterPacote,
  PACOTE_ARTES_MARCIAIS,
} from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  criarTradutorDoEspaco,
  espacos,
  registrarEvento,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import { modelosMensagem } from './esquema.ts'
import {
  esquemaChaveModelo,
  esquemaSalvarModelo,
  type EntradaSalvarModelo,
} from './validacao.ts'

export const TIPO_EVENTO_MODELO_ATUALIZADO = 'comunicacao.modelo_atualizado'
export const TIPO_EVENTO_MODELO_RESTAURADO = 'comunicacao.modelo_restaurado'

const LIMITE_MODELOS_ESPACO = 100

export type ExecutorTransacaoComunicacao = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoComunicacao<T> =
  | { ok: true; dados: T }
  | { ok: false; status: 400 | 404; code: string; message: string; details?: Record<string, string[]> }

export interface ModeloPersonalizadoBanco {
  id: string
  chave: string
  titulo: string
  texto: string
  categoriaMeta: CategoriaMetaModelo
  atualizadoEm: Date
}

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

export async function lerConfiguracaoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<{ nome: string; fuso: string; pacoteId: string; dicionario: unknown } | null> {
  const [linha] = await tx
    .select({
      nome: espacos.nome,
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      dicionario: espacos.dicionario,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)
  return linha ?? null
}

export function resolverModelosPacote(pacoteId?: string): readonly DefinicaoModeloMensagemPacote[] {
  const pacote = obterPacote(pacoteId) ?? PACOTE_ARTES_MARCIAIS
  return obterModelosMensagemPacote(pacote)
}

function montarModeloDto(parametros: {
  padrao: DefinicaoModeloMensagemPacote
  personalizado: ModeloPersonalizadoBanco | null
  t: ReturnType<typeof criarTradutorDoEspaco>
}): ModeloMensagemDto {
  const { padrao, personalizado, t } = parametros
  const textoAtual = personalizado ? personalizado.texto : padrao.texto
  const tituloAtual = personalizado ? personalizado.titulo : padrao.titulo
  return {
    chave: padrao.chave,
    titulo: tituloAtual,
    texto: textoAtual,
    textoPadrao: padrao.texto,
    previa: gerarPreviaModeloMensagem(textoAtual, t),
    categoriaMeta: padrao.categoriaMeta,
    variaveis: padrao.variaveis.map((variavel) => ({
      chave: variavel,
      rotulo: descreverVariavelModelo(variavel, t),
    })),
    personalizado: personalizado !== null,
    atualizadoEm: personalizado ? personalizado.atualizadoEm.toISOString() : null,
  }
}

// Consulta estreita usada por outros blocos (como DOC.3 e COM.2) dentro da mesma transação.
export async function obterModeloPersonalizadoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  chave: string,
): Promise<ModeloPersonalizadoBanco | null> {
  const [linha] = await tx
    .select({
      id: modelosMensagem.id,
      chave: modelosMensagem.chave,
      titulo: modelosMensagem.titulo,
      texto: modelosMensagem.texto,
      categoriaMeta: modelosMensagem.categoriaMeta,
      atualizadoEm: modelosMensagem.atualizadoEm,
    })
    .from(modelosMensagem)
    .where(and(eq(modelosMensagem.espacoId, espacoId), eq(modelosMensagem.chave, chave)))
    .limit(1)
  return linha ?? null
}

export async function obterTextoModeloNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  chave: string,
  pacoteId?: string,
): Promise<string | null> {
  const personalizado = await obterModeloPersonalizadoNoBanco(tx, espacoId, chave)
  if (personalizado) return personalizado.texto
  const modelos = resolverModelosPacote(pacoteId)
  const padrao = modelos.find((item) => item.chave === chave)
  return padrao?.texto ?? null
}

export async function listarModelosMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
): Promise<ResultadoServicoComunicacao<ModeloMensagemDto[]>> {
  const resultado = await executar(contexto, async (tx) => {
    const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    if (!configEspaco) return null

    const linhas = await tx
      .select({
        id: modelosMensagem.id,
        chave: modelosMensagem.chave,
        titulo: modelosMensagem.titulo,
        texto: modelosMensagem.texto,
        categoriaMeta: modelosMensagem.categoriaMeta,
        atualizadoEm: modelosMensagem.atualizadoEm,
      })
      .from(modelosMensagem)
      .where(eq(modelosMensagem.espacoId, contexto.espacoId))
      .limit(LIMITE_MODELOS_ESPACO)

    const porChave = new Map<string, ModeloPersonalizadoBanco>()
    for (const linha of linhas) {
      porChave.set(linha.chave, linha)
    }

    const modelosPacote = resolverModelosPacote(configEspaco.pacoteId)
    const t = criarTradutorDoEspaco({
      pacoteId: configEspaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(configEspaco.dicionario),
    })

    return modelosPacote.map((padrao) =>
      montarModeloDto({
        padrao,
        personalizado: porChave.get(padrao.chave) ?? null,
        t,
      }),
    )
  })

  if (!resultado) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
  }
  return { ok: true, dados: resultado }
}

export async function salvarModeloMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  chaveBruta: string,
  entrada: EntradaSalvarModelo,
): Promise<ResultadoServicoComunicacao<ModeloMensagemDto>> {
  const chaveValidada = esquemaChaveModelo.safeParse(chaveBruta)
  if (!chaveValidada.success) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Modelo de mensagem não encontrado.',
    }
  }

  const validado = esquemaSalvarModelo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const chave = chaveValidada.data
  const texto = validado.data.texto

  return executar(contexto, async (tx): Promise<ResultadoServicoComunicacao<ModeloMensagemDto>> => {
    const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    if (!configEspaco) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
    }

    const padrao = resolverModelosPacote(configEspaco.pacoteId).find((item) => item.chave === chave)
    if (!padrao) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Modelo de mensagem não encontrado.',
      }
    }

    const validacaoTexto = validarTextoModelo(texto, padrao.variaveis, padrao.obrigatorias)
    if (!validacaoTexto.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validacaoTexto.mensagem,
        details: { texto: [validacaoTexto.mensagem] },
      }
    }

    const t = criarTradutorDoEspaco({
      pacoteId: configEspaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(configEspaco.dicionario),
    })

    const tituloFinal = validado.data.titulo ?? padrao.titulo

    // O banco guarda somente o que difere do pacote; salvar o próprio padrão limpa a linha.
    if (texto === padrao.texto && tituloFinal === padrao.titulo) {
      const [removido] = await tx
        .delete(modelosMensagem)
        .where(and(eq(modelosMensagem.espacoId, contexto.espacoId), eq(modelosMensagem.chave, chave)))
        .returning({ id: modelosMensagem.id })

      if (removido) {
        await registrarEvento(tx, contexto, {
          tipo: TIPO_EVENTO_MODELO_RESTAURADO,
          alvoTipo: 'modelo_mensagem',
          alvoId: removido.id,
          dados: { chave },
        })
      }

      return {
        ok: true,
        dados: montarModeloDto({ padrao, personalizado: null, t }),
      }
    }

    const [salvo] = await tx
      .insert(modelosMensagem)
      .values({
        espacoId: contexto.espacoId,
        chave,
        titulo: tituloFinal,
        texto,
        categoriaMeta: padrao.categoriaMeta,
      })
      .onConflictDoUpdate({
        target: [modelosMensagem.espacoId, modelosMensagem.chave],
        set: {
          titulo: tituloFinal,
          texto,
          categoriaMeta: padrao.categoriaMeta,
          atualizadoEm: sql`now()`,
        },
      })
      .returning({
        id: modelosMensagem.id,
        chave: modelosMensagem.chave,
        titulo: modelosMensagem.titulo,
        texto: modelosMensagem.texto,
        categoriaMeta: modelosMensagem.categoriaMeta,
        atualizadoEm: modelosMensagem.atualizadoEm,
      })

    // Nunca grava texto livre do dono em eventos: só a chave do modelo e o fato de ter mudado.
    await registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_MODELO_ATUALIZADO,
      alvoTipo: 'modelo_mensagem',
      alvoId: salvo!.id,
      dados: { chave },
    })

    return {
      ok: true,
      dados: montarModeloDto({ padrao, personalizado: salvo!, t }),
    }
  })
}

export async function restaurarModeloMensagem(
  executar: ExecutorTransacaoComunicacao,
  contexto: ContextoSessao,
  chaveBruta: string,
): Promise<ResultadoServicoComunicacao<ModeloMensagemDto>> {
  const chaveValidada = esquemaChaveModelo.safeParse(chaveBruta)
  if (!chaveValidada.success) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Modelo de mensagem não encontrado.',
    }
  }

  const chave = chaveValidada.data

  return executar(contexto, async (tx): Promise<ResultadoServicoComunicacao<ModeloMensagemDto>> => {
    const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    if (!configEspaco) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
    }

    const padrao = resolverModelosPacote(configEspaco.pacoteId).find((item) => item.chave === chave)
    if (!padrao) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Modelo de mensagem não encontrado.',
      }
    }

    const [removido] = await tx
      .delete(modelosMensagem)
      .where(and(eq(modelosMensagem.espacoId, contexto.espacoId), eq(modelosMensagem.chave, chave)))
      .returning({ id: modelosMensagem.id })

    if (removido) {
      await registrarEvento(tx, contexto, {
        tipo: TIPO_EVENTO_MODELO_RESTAURADO,
        alvoTipo: 'modelo_mensagem',
        alvoId: removido.id,
        dados: { chave },
      })
    }

    const t = criarTradutorDoEspaco({
      pacoteId: configEspaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(configEspaco.dicionario),
    })

    return {
      ok: true,
      dados: montarModeloDto({ padrao, personalizado: null, t }),
    }
  })
}
