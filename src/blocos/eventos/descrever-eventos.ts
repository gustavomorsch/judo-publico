import { idsDosDados, nomesPorId } from '../../encaixes/nomes.ts'
import type { DescritorEventos } from '../../encaixes/tipos.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'

const FRASES: Readonly<Record<string, string>> = {
  [TIPOS_EVENTO_EVENTOS.convidado]: 'Convite para',
  [TIPOS_EVENTO_EVENTOS.inscrito]: 'Inscrição em',
  [TIPOS_EVENTO_EVENTOS.confirmado]: 'Inscrição confirmada em',
  [TIPOS_EVENTO_EVENTOS.confirmacaoDesfeita]: 'Confirmação desfeita em',
  [TIPOS_EVENTO_EVENTOS.cancelado]: 'Inscrição cancelada em',
}

// "Inscrição em Festa junina": o nome vem do evento do espaço, lido agora pelo id gravado no histórico.
export const DESCRITOR_EVENTOS_EVENTOS: DescritorEventos = {
  // Bloco fora de blocos_ligados: acompanha o núcleo.
  bloco: 'nucleo',
  tipos: Object.keys(FRASES),
  async descrever({ tx, espacoId }, eventos) {
    const nomes = await nomesPorId(tx, 'eventos_espaco', espacoId, idsDosDados(eventos, ['eventoId']))
    return new Map(
      eventos.map((evento) => [evento.id, `${FRASES[evento.tipo]} ${nomes.get(String(evento.dados.eventoId)) ?? 'evento removido'}`]),
    )
  },
}
