// Enriquecimento de pendentes do atendimento com respostas a mensagens de cuidado (RET.1).
// Vive em src/pendentes/ para cruzar atendimento, comunicacao, automacoes e pessoas pelas portas públicas sem ciclo.
import {
  FONTE_PENDENTES_ATENDIMENTO,
  listarPendentesAtendimentoComMetaNoBanco,
} from '../blocos/atendimento/index.ts'
import { listarPessoasAlvoExecucoesNoBanco } from '../blocos/automacoes/index.ts'
import {
  listarEnviosCuidadoRecentesNoBanco,
  type EnvioCuidadoRecenteBanco,
} from '../blocos/comunicacao/index.ts'
import { listarNomesPessoasNoBanco } from '../blocos/pessoas/index.ts'
import { extrairPrimeiroNome } from '../lib/documentos.ts'
import { telefoneWhatsappCanonico } from '../lib/telefone.ts'
import type { ContextoPendentes, FontePendentes, ItemPendenteBruto } from './tipos.ts'

export const JANELA_RESPOSTA_CUIDADO_MS = 72 * 60 * 60 * 1000
export const TIPO_PENDENTE_RESPOSTA_CUIDADO = 'Resposta ao cuidado'

function juntarNomesEmPortugues(nomes: readonly string[]): string {
  if (nomes.length === 0) return ''
  if (nomes.length === 1) return nomes[0]!
  if (nomes.length === 2) return `${nomes[0]} e ${nomes[1]}`
  return `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`
}

export function formatarTituloRespostaCuidado(
  nomeContato: string,
  nomesReferidos: readonly string[],
): string {
  const contato = extrairPrimeiroNome(nomeContato)
  if (nomesReferidos.length === 0) {
    return `${TIPO_PENDENTE_RESPOSTA_CUIDADO}: ${contato}`
  }
  const primeiros = nomesReferidos.map((nome) => extrairPrimeiroNome(nome))
  return `${TIPO_PENDENTE_RESPOSTA_CUIDADO}: ${contato} (${juntarNomesEmPortugues(primeiros)})`
}

function envioCorrespondeAoContatoPendente(
  envio: Pick<EnvioCuidadoRecenteBanco, 'enviadaEm'>,
  esperasContatos: readonly Date[],
): boolean {
  const enviadaMs = envio.enviadaEm.getTime()
  const limiteMs = enviadaMs + JANELA_RESPOSTA_CUIDADO_MS
  return esperasContatos.some((espera) => {
    const esperaMs = espera.getTime()
    // Só conta mensagem que chegou estritamente depois do envio e até exatamente 72 horas depois.
    return esperaMs > enviadaMs && esperaMs <= limiteMs
  })
}

async function listarPendentesAtendimentoComCuidado(
  contexto: ContextoPendentes,
  parametros: { limite: number },
): Promise<ItemPendenteBruto[]> {
  const entradas = await listarPendentesAtendimentoComMetaNoBanco(contexto, parametros)
  if (entradas.length === 0) return []

  let minEsperaMs = Infinity
  let maxEsperaMs = -Infinity
  for (const entrada of entradas) {
    for (const espera of entrada.esperasContatos) {
      const ms = espera.getTime()
      if (ms < minEsperaMs) minEsperaMs = ms
      if (ms > maxEsperaMs) maxEsperaMs = ms
    }
  }
  if (!Number.isFinite(minEsperaMs) || !Number.isFinite(maxEsperaMs)) {
    return entradas.map((entrada) => entrada.item)
  }

  const envios = await listarEnviosCuidadoRecentesNoBanco(contexto.tx, contexto.espacoId, {
    desde: new Date(minEsperaMs - JANELA_RESPOSTA_CUIDADO_MS),
    ate: new Date(maxEsperaMs),
  })
  if (envios.length === 0) {
    return entradas.map((entrada) => entrada.item)
  }

  const enviosPorTelefone = new Map<string, EnvioCuidadoRecenteBanco[]>()
  for (const envio of envios) {
    const canonico = telefoneWhatsappCanonico(envio.telefone)
    const lista = enviosPorTelefone.get(canonico) ?? []
    lista.push(envio)
    enviosPorTelefone.set(canonico, lista)
  }

  const enviosCasadosPorIndice = new Map<number, EnvioCuidadoRecenteBanco[]>()
  const execucoesIds: string[] = []
  const destinatariosIds: string[] = []

  for (let i = 0; i < entradas.length; i += 1) {
    const entrada = entradas[i]!
    const candidatos = enviosPorTelefone.get(telefoneWhatsappCanonico(entrada.telefone))
    if (!candidatos || candidatos.length === 0) continue

    const casados = candidatos.filter((envio) =>
      envioCorrespondeAoContatoPendente(envio, entrada.esperasContatos),
    )
    if (casados.length === 0) continue

    enviosCasadosPorIndice.set(i, casados)
    for (const envio of casados) {
      execucoesIds.push(envio.execucaoId)
      destinatariosIds.push(envio.pessoaId)
    }
  }

  if (enviosCasadosPorIndice.size === 0) {
    return entradas.map((entrada) => entrada.item)
  }

  const alvoPorExecucao = await listarPessoasAlvoExecucoesNoBanco(
    contexto.tx,
    contexto.espacoId,
    execucoesIds,
  )
  const pessoasIdsParaNome = [...destinatariosIds, ...alvoPorExecucao.values()]
  const nomes = await listarNomesPessoasNoBanco(
    contexto.tx,
    contexto.espacoId,
    pessoasIdsParaNome,
  )

  return entradas.map((entrada, indice) => {
    const casados = enviosCasadosPorIndice.get(indice)
    if (!casados) return entrada.item

    // Só considera envios cuja pessoa alvo ainda existe (exclusão LGPD remove o nome do pendente).
    const vivos = casados
      .map((envio) => {
        const alvoId = alvoPorExecucao.get(envio.execucaoId)
        if (!alvoId) return null
        const alvoNome = nomes.get(alvoId)
        const contatoNome = nomes.get(envio.pessoaId)
        if (!alvoNome || !contatoNome) return null
        return {
          destinatarioId: envio.pessoaId,
          contatoNome,
          alvoId,
          alvoNome,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    if (vivos.length === 0) return entrada.item

    const contatoNome = vivos[0]!.contatoNome
    const referidosPorId = new Map<string, string>()
    for (const registro of vivos) {
      if (registro.alvoId !== registro.destinatarioId) {
        referidosPorId.set(registro.alvoId, registro.alvoNome)
      }
    }
    const nomesReferidos = [...referidosPorId.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'))

    return {
      ...entrada.item,
      titulo: formatarTituloRespostaCuidado(contatoNome, nomesReferidos),
      tipo: TIPO_PENDENTE_RESPOSTA_CUIDADO,
    }
  })
}

// Mantém o mesmo ID ('atendimento'), contagem e resolução de FONTE_PENDENTES_ATENDIMENTO:
// o item do telefone continua único na lista e no Hoje, apenas muda título e tipo quando é resposta ao cuidado.
export const FONTE_PENDENTES_ATENDIMENTO_COM_CUIDADO: FontePendentes = {
  id: FONTE_PENDENTES_ATENDIMENTO.id,
  bloco: FONTE_PENDENTES_ATENDIMENTO.bloco,
  papelMinimo: FONTE_PENDENTES_ATENDIMENTO.papelMinimo,
  listar: listarPendentesAtendimentoComCuidado,
  contar: FONTE_PENDENTES_ATENDIMENTO.contar,
  resolver: FONTE_PENDENTES_ATENDIMENTO.resolver,
}
