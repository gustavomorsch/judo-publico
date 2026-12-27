import { sql } from 'drizzle-orm'
import type { Encaixe } from '../../encaixes/tipos.ts'
import { frasePerguntarComoFoi } from '../../lib/interessados.ts'
import type { TipoRelacao } from '../../pacotes/tipos.ts'

const LIMITE_PERGUNTAS = 50

export const ENCAIXES_VENDAS: readonly Encaixe[] = [
  {
    // Do dia seguinte à experimental em diante, até o dono marcar que falou, cadastrar ou dar como perdido (VND.1).
    id: 'vendas.perguntar_como_foi',
    tela: 'hoje',
    bloco: 'pessoas',
    prioridade: 13,
    papelMinimo: 'dono',
    async carregar(ctx) {
      const res = await ctx.tx.execute<{
        id: string
        responsavel_nome: string | null
        tipo_relacao: TipoRelacao | null
        crianca_nome: string | null
      }>(sql`
        select o.id::text as id, o.responsavel_nome, o.tipo_relacao, o.crianca_nome
        from public.oportunidades o
        where o.espaco_id = ${ctx.espacoId}::uuid
          and o.etapa = 'compareceu'
          and o.proxima_acao = 'perguntar_como_foi'
          and o.proxima_acao_em <= ${ctx.dataHoje}::date
        order by o.proxima_acao_em, o.criado_em, o.id
        limit ${LIMITE_PERGUNTAS}
      `)
      if (res.rows.length === 0) return []
      return [
        {
          id: 'vendas.perguntar_como_foi',
          encaixeId: 'vendas.perguntar_como_foi',
          bloco: 'pessoas',
          prioridade: 13,
          titulo: `Depois da ${ctx.t('experiencia')}`,
          conteudo: {
            tipo: 'lista',
            itens: res.rows.map((linha) => {
              const titulo = frasePerguntarComoFoi({
                responsavelNome: linha.responsavel_nome,
                tipoRelacao: linha.tipo_relacao,
                criancaNome: linha.crianca_nome,
                aula: ctx.t('compromisso', { artigo: true }),
                responsavel: ctx.t('contato_relacionado'),
              })
              return {
                id: linha.id,
                titulo,
                acao: { rotulo: 'Abrir', rotuloAcessivel: `Abrir: ${titulo}`, destino: '/interessados' },
              }
            }),
          },
        },
      ]
    },
  },
]
