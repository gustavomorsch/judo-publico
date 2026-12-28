import { idsDosDados, nomesPorId } from '../../encaixes/nomes.ts'
import type { DescritorEventos, EventoParaDescrever } from '../../encaixes/tipos.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'

const FRASES: Readonly<Record<string, string>> = {
  [TIPOS_EVENTO_EVENTOS.convidado]: 'Convite para',
  [TIPOS_EVENTO_EVENTOS.inscrito]: 'Inscrição em',
  [TIPOS_EVENTO_EVENTOS.confirmado]: 'Inscrição confirmada em',
  [TIPOS_EVENTO_EVENTOS.confirmacaoDesfeita]: 'Confirmação desfeita em',
  [TIPOS_EVENTO_EVENTOS.cancelado]: 'Inscrição cancelada em',
}

const FRASES_RESULTADO: Readonly<Record<string, string>> = {
  aprovado: 'Resultado aprovado em',
  nao_aprovado: 'Resultado não aprovado em',
}

function frase({ tipo, dados }: EventoParaDescrever): string | undefined {
  if (tipo !== TIPOS_EVENTO_EVENTOS.resultado) return FRASES[tipo]
  if (dados.situacao === 'ausente') return 'Ausência em'
  return FRASES_RESULTADO[String(dados.resultado)] ?? 'Presença em'
}

// "Inscrição em Festa junina": o nome vem do evento do espaço, lido agora pelo id gravado no histórico.
export const DESCRITOR_EVENTOS_EVENTOS: DescritorEventos = {
  // Bloco fora de blocos_ligados: acompanha o núcleo.
  bloco: 'nucleo',
  tipos: [...Object.keys(FRASES), TIPOS_EVENTO_EVENTOS.resultado, TIPOS_EVENTO_EVENTOS.resultadoRepetido],
  async descrever({ tx, espacoId }, eventos) {
    const nomes = await nomesPorId(tx, 'eventos_espaco', espacoId, idsDosDados(eventos, ['eventoId']))
    return new Map(
      eventos.map((evento) => {
        const inicio = frase(evento)
        // Marcação repetida: sem frase, a linha não aparece.
        return [evento.id, inicio ? `${inicio} ${nomes.get(String(evento.dados.eventoId)) ?? 'evento removido'}` : null]
      }),
    )
  },
}
