import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { normalizarTelefoneE164 } from '../../../lib/telefone.ts'
import {
  MODELO_HELLO_WORLD,
  descreverFalhaWhatsapp,
  type ConexaoWhatsappDto,
  type RespostaConexoesRahz,
  type SituacaoTesteWhatsapp,
} from '../../../lib/whatsapp.ts'
import { extrairCodigoErroBanco } from '../../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../../servidor/transacao.ts'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  espacos,
  gerarId,
  registrarEvento,
  tarefas,
  type ExecutorTarefa,
} from '../../nucleo/index.ts'
import { cifrarCredencialConexao, decifrarCredencialConexao, ErroCriptografiaConexao } from '../criptografia.ts'
import { conexoes, PROVEDOR_WHATSAPP_META_ID, type ConexaoResumo } from '../esquema.ts'
import {
  COLUNAS_RESUMO_CONEXAO,
  formatarErrosZod,
  mapearErroCriptografia,
  obterCredencialConexaoSistemaNoBanco,
  TIPOS_EVENTO_INTEGRACOES,
  type ExecutorTransacaoIntegracoes,
  type ResultadoServicoIntegracoes,
} from '../servico.ts'
import { conferirNumeroNaMeta, enviarMensagemNaMeta, type BuscarGraph } from './graph.ts'
import { resumirIdentificadorMeta } from './webhook.ts'

export const TIPO_TAREFA_MENSAGEM_TESTE = 'whatsapp.mensagem_teste'
const VALIDADE_MENSAGEM_TESTE_MS = 10 * 60 * 1000
const CODIGOS_DO_TOKEN = new Set(['10', '190', '200'])

const idMeta = (mensagem: string) => z.string().trim().regex(/^[0-9]{5,30}$/, mensagem)

const esquemaConectar = z.object({
  numeroId: idMeta('Informe o ID do número, só com algarismos.'),
  contaId: idMeta('Informe o ID da conta, só com algarismos.'),
  token: z.string().trim().regex(/^[\x21-\x7e]{20,2000}$/, 'Cole o token completo, sem espaços.'),
}).strict()

const esquemaMensagemTeste = z.object({
  pedidoId: z.uuid('Pedido inválido.'),
  celular: z.string().trim().max(40, 'Informe um celular válido.').transform((valor, ctx) => {
    const normalizado = normalizarTelefoneE164(valor)
    if (!normalizado) {
      ctx.addIssue({ code: 'custom', message: 'Informe um celular válido, com DDD.' })
      return z.NEVER
    }
    return normalizado
  }),
}).strict()

const esquemaDadosTarefa = z.object({ conexaoId: z.uuid(), destinoCifrado: z.string().min(1) })

function invalido(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): ResultadoServicoIntegracoes<never> {
  return {
    ok: false,
    status: 400,
    code: 'VALIDATION_FAILED',
    message: 'Verifique os dados informados.',
    details: formatarErrosZod(issues),
  }
}

async function lerWhatsappAtivo(tx: TransacaoNodePg, espacoId: string): Promise<ConexaoResumo | undefined> {
  const [linha] = await tx
    .select(COLUNAS_RESUMO_CONEXAO)
    .from(conexoes)
    .where(and(eq(conexoes.espacoId, espacoId), eq(conexoes.tipo, 'whatsapp'), eq(conexoes.situacao, 'ativa')))
    .limit(1)
  return linha
}

function paraDto(linha: ConexaoResumo | undefined): ConexaoWhatsappDto | null {
  if (!linha?.numeroExternoId || !linha.contaExternaId || !linha.numeroExibicao) return null
  return {
    contaId: linha.contaExternaId,
    numeroId: linha.numeroExternoId,
    numeroExibicao: linha.numeroExibicao,
    teste:
      linha.testeSituacao && linha.testeEm
        ? { situacao: linha.testeSituacao, codigo: linha.testeCodigo, em: linha.testeEm.toISOString() }
        : null,
  }
}

export async function consultarConexoesRahz(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
): Promise<RespostaConexoesRahz> {
  return executar(contexto, async (tx) => {
    const [espaco] = await tx
      .select({ id: espacos.id, nome: espacos.nome, fuso: espacos.fuso })
      .from(espacos)
      .where(eq(espacos.id, contexto.espacoId))
    return { espaco: espaco!, whatsapp: paraDto(await lerWhatsappAtivo(tx, contexto.espacoId)) }
  })
}

function mapearFalhaConferencia(codigo: string): ResultadoServicoIntegracoes<never> {
  const message = descreverFalhaWhatsapp(codigo)
  const campo = CODIGOS_DO_TOKEN.has(codigo)
    ? 'token'
    : codigo === '100'
      ? 'contaId'
      : codigo === 'NUMERO_FORA_DA_CONTA'
        ? 'numeroId'
        : null
  if (campo) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message, details: { [campo]: [message] } }
  }
  return {
    ok: false,
    status: 503,
    code: 'SERVICO_INDISPONIVEL',
    message: `Não foi possível conferir os dados com a Meta agora (código ${codigo}). Nada foi gravado.`,
  }
}

// Confere os dados na Meta antes de gravar. Se o espaço já tem um número ligado, troca os dados dele.
export async function conectarWhatsapp(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
  entrada: unknown,
  opcoes: { chaveCifra: string | undefined; buscar?: BuscarGraph },
): Promise<ResultadoServicoIntegracoes<ConexaoWhatsappDto>> {
  const validado = esquemaConectar.safeParse(entrada)
  if (!validado.success) return invalido(validado.error.issues)
  const { numeroId, contaId, token } = validado.data

  const atual = await executar(contexto, (tx) => lerWhatsappAtivo(tx, contexto.espacoId))
  const conexaoId = atual?.id ?? gerarId()

  // A cifra vem antes da consulta: sem chave no ambiente, o token nem sai daqui.
  let credencialCifrada: string
  try {
    credencialCifrada = await cifrarCredencialConexao(
      token,
      { espacoId: contexto.espacoId, conexaoId },
      opcoes.chaveCifra,
    )
  } catch (erro) {
    if (erro instanceof ErroCriptografiaConexao) return mapearErroCriptografia(erro)
    throw erro
  }

  const conferido = await conferirNumeroNaMeta({ contaId, numeroId, token }, opcoes.buscar)
  if (!conferido.ok) return mapearFalhaConferencia(conferido.codigo)

  const dados = {
    provedor: PROVEDOR_WHATSAPP_META_ID,
    credencialCifrada,
    situacao: 'ativa' as const,
    contaExternaId: contaId,
    numeroExternoId: numeroId,
    numeroExibicao: conferido.dados.numeroExibicao,
    testeEm: null,
    testeSituacao: null,
    testeCodigo: null,
    testeResumo: null,
  }

  try {
    const linha = await executar(contexto, async (tx) => {
      const [gravada] = atual
        ? await tx
            .update(conexoes)
            .set(dados)
            .where(and(eq(conexoes.espacoId, contexto.espacoId), eq(conexoes.id, conexaoId)))
            .returning(COLUNAS_RESUMO_CONEXAO)
        : await tx
            .insert(conexoes)
            .values({ id: conexaoId, espacoId: contexto.espacoId, tipo: 'whatsapp', ...dados })
            .returning(COLUNAS_RESUMO_CONEXAO)

      // Só IDs internos: o número e os IDs da Meta não entram no evento.
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_INTEGRACOES.conexaoSalva,
        alvoTipo: 'conexao',
        alvoId: conexaoId,
        dados: { conexaoId, tipo: 'whatsapp', provedor: PROVEDOR_WHATSAPP_META_ID, situacao: 'ativa' },
      })
      return gravada!
    })
    return { ok: true, dados: paraDto(linha)! }
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) !== '23505') throw erro
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Este número já está ligado a outro espaço, ou outra pessoa acabou de ligar um número aqui.',
    }
  }
}

export type ExecutorTransacaoSistemaIntegracoes = <T>(
  espacoId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

// O celular vai cifrado na tarefa e sai dela assim que o envio termina.
export async function enfileirarMensagemTeste(
  dependencias: {
    executar: ExecutorTransacaoIntegracoes
    executarSistema: ExecutorTransacaoSistemaIntegracoes
  },
  contexto: ContextoSessao,
  entrada: unknown,
  opcoes: { chaveCifra: string | undefined; agora: Date },
): Promise<ResultadoServicoIntegracoes<{ tarefaId: string | null }>> {
  const validado = esquemaMensagemTeste.safeParse(entrada)
  if (!validado.success) return invalido(validado.error.issues)

  const conexao = await dependencias.executar(contexto, (tx) => lerWhatsappAtivo(tx, contexto.espacoId))
  if (!paraDto(conexao)) {
    return { ok: false, status: 409, code: 'CONFLICT', message: 'Ligue o WhatsApp antes de enviar o teste.' }
  }
  const conexaoId = conexao!.id

  let destinoCifrado: string
  try {
    destinoCifrado = await cifrarCredencialConexao(
      validado.data.celular,
      { espacoId: contexto.espacoId, conexaoId },
      opcoes.chaveCifra,
    )
  } catch (erro) {
    if (erro instanceof ErroCriptografiaConexao) return mapearErroCriptografia(erro)
    throw erro
  }

  const tarefa = await dependencias.executarSistema(contexto.espacoId, (tx) =>
    enfileirarTarefaNoBanco(
      tx,
      contexto.espacoId,
      {
        tipo: TIPO_TAREFA_MENSAGEM_TESTE,
        chaveIdempotencia: `whatsapp:mensagem_teste:${validado.data.pedidoId}`,
        dados: { conexaoId, destinoCifrado },
      },
      opcoes.agora,
    ),
  )
  return { ok: true, dados: { tarefaId: tarefa.id ?? null } }
}

// Recusa da Meta é resultado do teste, não falha da tarefa: repetir sozinho mandaria mensagem sem ninguém pedir.
export function criarExecutoresWhatsapp(opcoes: {
  chaveCifra: string | undefined
  buscar?: BuscarGraph
}): Readonly<Record<string, ExecutorTarefa>> {
  return {
    [TIPO_TAREFA_MENSAGEM_TESTE]: async ({ tx, tarefa, agora }) => {
      const dados = esquemaDadosTarefa.safeParse(tarefa.dados)
      if (!dados.success) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
      const { conexaoId, destinoCifrado } = dados.data

      const concluir = async (
        situacao: SituacaoTesteWhatsapp,
        codigo: string | null,
        resumo: string | null = null,
      ) => {
        await tx
          .update(conexoes)
          .set({ testeEm: agora, testeSituacao: situacao, testeCodigo: codigo, testeResumo: resumo })
          .where(
            and(
              eq(conexoes.espacoId, tarefa.espacoId),
              eq(conexoes.id, conexaoId),
              // Um teste atrasado não apaga o resultado de um mais novo.
              or(isNull(conexoes.testeEm), lt(conexoes.testeEm, tarefa.criadoEm)),
            ),
          )
        await tx
          .update(tarefas)
          .set({ dados: { conexaoId } })
          .where(and(eq(tarefas.espacoId, tarefa.espacoId), eq(tarefas.id, tarefa.id)))
      }

      if (agora.getTime() - tarefa.criadoEm.getTime() > VALIDADE_MENSAGEM_TESTE_MS) {
        return concluir('falhou', 'TESTE_EXPIRADO')
      }

      let aberta: Awaited<ReturnType<typeof obterCredencialConexaoSistemaNoBanco>>
      let destinoE164: string
      try {
        aberta = await obterCredencialConexaoSistemaNoBanco(tx, tarefa.espacoId, 'whatsapp', opcoes.chaveCifra)
        destinoE164 = await decifrarCredencialConexao(
          destinoCifrado,
          { espacoId: tarefa.espacoId, conexaoId },
          opcoes.chaveCifra,
        )
      } catch (erro) {
        // Chave de cifra trocada no ambiente: repetir não resolve, é preciso colar o token de novo.
        if (erro instanceof ErroCriptografiaConexao && erro.code === 'CONEXOES_DECIFRAGEM_FALHOU') {
          return concluir('falhou', 'CREDENCIAL_ILEGIVEL')
        }
        throw erro
      }
      if (aberta?.conexao.id !== conexaoId || !aberta.conexao.numeroExternoId || !aberta.credencial) {
        return concluir('falhou', 'CONEXAO_ALTERADA')
      }

      const envio = await enviarMensagemNaMeta(
        {
          numeroId: aberta.conexao.numeroExternoId,
          token: aberta.credencial,
          destinoE164,
          conteudo: MODELO_HELLO_WORLD,
        },
        opcoes.buscar,
      )
      if (!envio.ok) return concluir('falhou', envio.codigo)
      return concluir('aceita', null, await resumirIdentificadorMeta(envio.dados.identificador))
    },
  }
}
