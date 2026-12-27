import type { AberturaEnvioWhatsapp } from '../../../lib/whatsapp.ts'
import type { TransacaoNodePg } from '../../../servidor/transacao.ts'
import { ErroCriptografiaConexao } from '../criptografia.ts'
import { obterCredencialConexaoSistemaNoBanco } from '../servico.ts'
import { enviarMensagemNaMeta, type BuscarGraph } from './graph.ts'
import { resumirIdentificadorMeta } from './webhook.ts'

// Falhas internas da Meta (API Unknown, API Service, Something went wrong, Service unavailable): o pedido chegou lá
// e a resposta não garante que a mensagem ficou para trás.
const CODIGOS_INCERTOS = new Set(['SEM_RESPOSTA', 'RESPOSTA_INVALIDA', '1', '2', '131000', '131016'])

// Todo 5xx é incerto, qualquer que seja o código no corpo.
function ehIncerto({ codigo, status = 0 }: { codigo: string; status?: number }): boolean {
  return status === 408 || status >= 500 || CODIGOS_INCERTOS.has(codigo)
}

// Abre a credencial dentro da transação e devolve a função que chama a Meta, para ser usada só depois do commit.
// O token fica preso na função e não sai deste bloco.
export async function abrirEnvioWhatsappNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { chaveCifra: string | undefined; buscar?: BuscarGraph },
): Promise<AberturaEnvioWhatsapp> {
  let aberta: Awaited<ReturnType<typeof obterCredencialConexaoSistemaNoBanco>>
  try {
    aberta = await obterCredencialConexaoSistemaNoBanco(tx, espacoId, 'whatsapp', opcoes.chaveCifra)
  } catch (erro) {
    if (erro instanceof ErroCriptografiaConexao) return { ok: false, codigo: 'CREDENCIAL_ILEGIVEL' }
    throw erro
  }
  const numeroId = aberta?.conexao.numeroExternoId
  const token = aberta?.credencial
  if (!numeroId || !token) return { ok: false, codigo: 'SEM_CONEXAO' }

  return {
    ok: true,
    enviar: async (dados) => {
      const resultado = await enviarMensagemNaMeta({ numeroId, token, ...dados }, opcoes.buscar)
      if (resultado.ok) {
        return { desfecho: 'aceita', resumoExterno: await resumirIdentificadorMeta(resultado.dados.identificador) }
      }
      return { desfecho: ehIncerto(resultado) ? 'incerta' : 'recusada', codigo: resultado.codigo }
    },
  }
}
