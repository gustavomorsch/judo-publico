import type { DescritorEventos } from '../../encaixes/tipos.ts'
import { TIPOS_EVENTO_EQUIPE } from './eventos.ts'

export const DESCRITOR_EVENTOS_EQUIPE: DescritorEventos = {
  bloco: 'equipe',
  tipos: [TIPOS_EVENTO_EQUIPE.contratoCriado, TIPOS_EVENTO_EQUIPE.contratoEncerrado],
  async descrever({ t }, eventos) {
    const termo = t('pessoa_equipe')
    return new Map(
      eventos.map((evento) => [
        evento.id,
        evento.tipo === TIPOS_EVENTO_EQUIPE.contratoCriado ? `Entrou na equipe como ${termo}` : 'Saiu da equipe',
      ]),
    )
  },
}
