import { sql } from 'drizzle-orm'
import { caminhoPresencaCompromisso } from '../../lib/agenda-hoje.ts'
import type { Encaixe } from '../../encaixes/tipos.ts'
import { flexaoGenero } from '../../lib/implantacao.ts'
import { listarCompromissosHoje } from './hoje.ts'

export const ENCAIXES_AGENDA: readonly Encaixe[] = [{
  id: 'agenda.grupos_alocados', tela: 'hoje', bloco: 'agenda', prioridade: 30,
  papelMinimo: 'equipe', papeisExcluidos: ['dono', 'rahz'],
  async carregar(ctx) {
    // Escala vigente como alternativa nos dias sem compromissos visíveis.
    const res = await ctx.tx.execute<{ id: string; nome: string }>(sql`
      select g.id::text, g.nome from public.grupos g
      where g.espaco_id = ${ctx.espacoId}::uuid
        and g.inicio_em <= ${ctx.dataHoje}::date
        and (g.fim_em is null or g.fim_em > ${ctx.dataHoje}::date)
        and not exists (select 1 from public.compromissos c
          where c.espaco_id = ${ctx.espacoId}::uuid and c.dia = ${ctx.dataHoje}::date)
      order by g.nome, g.id limit 100
    `)
    if (!res.rows.length) return []
    return [{
      id: 'agenda.grupos_alocados', encaixeId: 'agenda.grupos_alocados', bloco: 'agenda', prioridade: 30,
      titulo: ctx.t('grupo', { plural: true, maiuscula: true }),
      conteudo: { tipo: 'lista', itens: res.rows.map(g => ({ id: g.id, titulo: g.nome })) },
      acao: { rotulo: 'Ver agenda', destino: '/agenda' },
    }]
  },
}, {
  id: 'agenda.compromissos_hoje', tela: 'hoje', bloco: 'agenda', prioridade: 20, papelMinimo: 'equipe',
  async carregar(ctx, { agora }) {
    const itens = await listarCompromissosHoje(ctx, agora)
    let seguinte: (typeof itens)[number] | undefined
    return [...itens].reverse().map((item) => {
      const proximo = seguinte
      if (item.situacao !== 'cancelada') seguinte = item
      const pendente = ctx.blocosLigados.includes('presenca') && item.situacao === 'prevista' && item.terminou === true
      const situacao = item.situacao === 'cancelada'
        ? flexaoGenero(ctx.t, 'compromisso', 'Cancelado', 'Cancelada')
        : `${ctx.t('presenca', { maiuscula: true })} ${
            item.situacao === 'realizada'
              ? flexaoGenero(ctx.t, 'presenca', 'feito', 'feita')
              : pendente
                ? 'pendente'
                : 'a fazer'
          }`
      return {
        id: `agenda.compromisso:${item.id}`, encaixeId: 'agenda.compromissos_hoje',
        bloco: 'agenda' as const, prioridade: 20, horario: item.horaInicio,
        titulo: item.grupoNome ?? ctx.t('compromisso', { maiuscula: true }),
        subtitulo: item.localNome,
        conteudo: { tipo: 'lista' as const, itens: [
          { id: 'resumo', titulo: situacao, detalhe: `${item.totalClientes.toLocaleString('pt-BR')} ${ctx.t('cliente', { plural: item.totalClientes !== 1 })}` },
          ...(item.situacao !== 'cancelada' && proximo && proximo.localId !== item.localId
            ? [{ id: 'proximo', titulo: `Próximo local: ${proximo.localNome}, ${proximo.horaInicio}` }]
            : []),
        ] },
        ...(ctx.blocosLigados.includes('presenca') && item.situacao !== 'cancelada'
          ? { acao: { rotulo: `Fazer ${ctx.t('presenca')}`, destino: caminhoPresencaCompromisso(item.id) } }
          : {}),
      }
    }).reverse()
  },
}]
