import { sql } from 'drizzle-orm'
import { idsDosDados } from '../../encaixes/nomes.ts'
import type { DescritorEventos } from '../../encaixes/tipos.ts'
import { TIPO_EVENTO_AUSENCIA_REGISTRADA } from '../../lib/presencas.ts'

function formatarDiaCurto(dia: string): string {
  const [, mes, d] = dia.split('-')
  return mes && d ? `${d}/${mes}` : dia
}

// "Falta na aula de 12/11": o dia é o do compromisso, não o do envio (a marcação pode chegar depois).
export const DESCRITOR_EVENTOS_PRESENCA: DescritorEventos = {
  bloco: 'presenca',
  tipos: [TIPO_EVENTO_AUSENCIA_REGISTRADA],
  async descrever({ tx, espacoId, t }, eventos) {
    const ids = idsDosDados(eventos, ['compromissoId'])
    const dias = new Map<string, string>()
    if (ids.length > 0) {
      const res = await tx.execute<{ id: string; dia: string }>(sql`
        select id::text as id, to_char(dia, 'YYYY-MM-DD') as dia
        from public.compromissos
        where espaco_id = ${espacoId}::uuid
          and id = any(${`{${ids.join(',')}}`}::uuid[])
      `)
      for (const linha of res.rows) dias.set(linha.id, linha.dia)
    }
    // "a aula" vira "na aula"; "o treino", "no treino" (o gênero vem do dicionário).
    const noCompromisso = t('compromisso', { artigo: true }).replace(/^(a|o|as|os) /, 'n$1 ')
    return new Map(
      eventos.map((evento) => {
        const rotulo = evento.dados.situacao === 'falta_justificada' ? 'Falta justificada' : 'Falta'
        const dia = dias.get(String(evento.dados.compromissoId))
        return [evento.id, dia ? `${rotulo} ${noCompromisso} de ${formatarDiaCurto(dia)}` : rotulo]
      }),
    )
  },
}
