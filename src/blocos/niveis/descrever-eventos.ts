import { idsDosDados, nomesPorId } from '../../encaixes/nomes.ts'
import type { DescritorEventos } from '../../encaixes/tipos.ts'
import { TIPO_EVENTO_PROGRESSAO_REGISTRADA } from './servico.ts'

// "Faixa Amarela": o termo do nível vem do dicionário e o nome, do nível gravado na progressão (PES.6).
export const DESCRITOR_EVENTOS_NIVEIS: DescritorEventos = {
  bloco: 'niveis',
  tipos: [TIPO_EVENTO_PROGRESSAO_REGISTRADA],
  async descrever({ tx, espacoId, t }, eventos) {
    const niveis = await nomesPorId(tx, 'niveis', espacoId, idsDosDados(eventos, ['nivelId']))
    const termo = t('nivel', { maiuscula: true })
    return new Map(
      eventos.map((evento) => {
        const nome = niveis.get(String(evento.dados.nivelId))
        const prefixo = evento.dados.origem === 'correcao' ? 'Correção de graduação: ' : ''
        return [evento.id, nome ? `${prefixo}${termo} ${nome}` : `${termo} (nível removido)`]
      }),
    )
  },
}
