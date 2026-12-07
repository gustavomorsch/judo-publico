import type { Encaixe } from '../../encaixes/tipos.ts'
import { caminhoPresencaCompromisso } from '../../lib/agenda-hoje.ts'
import { formatarDiaCurtoIso } from '../../lib/presencas.ts'
import {
  contarCompromissosSemPresencaAposPrazoNoBanco,
  listarPendentesJanelaEquipeNoBanco,
} from './pendentes.ts'
import { listarVisitantesPendentesNoBanco } from './visitantes.ts'

export const ENCAIXES_PRESENCA: readonly Encaixe[] = [
  {
    // Compromissos de ontem sem marcação ainda dentro da janela de correção da equipe (PRE.6).
    // Os de hoje já terminados aparecem no próprio cartão de agenda.compromissos_hoje, sem duplicação.
    id: 'presenca.pendentes',
    tela: 'hoje',
    bloco: 'presenca',
    prioridade: 12,
    papelMinimo: 'equipe',
    async carregar(ctx, { agora }) {
      const pendentes = await listarPendentesJanelaEquipeNoBanco(
        ctx.tx,
        ctx.espacoId,
        agora.toISOString(),
      )
      if (pendentes.length === 0) return []

      const rotuloAcao = `Fazer ${ctx.t('presenca')}`
      return [
        {
          id: 'presenca.pendentes',
          encaixeId: 'presenca.pendentes',
          bloco: 'presenca',
          prioridade: 12,
          titulo: `${ctx.t('presenca', { maiuscula: true })} pendente`,
          conteudo: {
            tipo: 'lista',
            itens: pendentes.map((item) => ({
              id: item.id,
              titulo: item.grupoNome ?? ctx.t('compromisso', { maiuscula: true }),
              detalhe: `Ontem, ${item.horaInicio} · ${item.localNome}`,
              acao: {
                rotulo: rotuloAcao,
                destino: caminhoPresencaCompromisso(item.id),
              },
            })),
          },
        },
      ]
    },
  },
  {
    // Cartão exclusivo do dono com visitantes e experimentais sem cadastro completado (PRE.4).
    id: 'presenca.completar_cadastro',
    tela: 'hoje',
    bloco: 'presenca',
    prioridade: 14,
    papelMinimo: 'dono',
    async carregar(ctx) {
      const visitantes = await listarVisitantesPendentesNoBanco(ctx.tx, ctx.espacoId)
      if (visitantes.length === 0) return []

      return [
        {
          id: 'presenca.completar_cadastro',
          encaixeId: 'presenca.completar_cadastro',
          bloco: 'presenca',
          prioridade: 14,
          titulo: 'Completar cadastro',
          conteudo: {
            tipo: 'lista',
            itens: visitantes.map((item) => {
              const rotuloTipo =
                item.situacao === 'experimental' ? ctx.t('experiencia') : ctx.t('visitante')
              const diaCurto = formatarDiaCurtoIso(item.dia)
              return {
                id: item.id,
                titulo: `Completar cadastro: ${item.nome} (${rotuloTipo} em ${diaCurto})`,
                ...(item.grupoNome ? { detalhe: item.grupoNome } : {}),
                acao: {
                  rotulo: 'Completar cadastro',
                  destino: `/clientes/novo?presencaId=${encodeURIComponent(item.id)}`,
                },
              }
            }),
          },
        },
      ]
    },
  },
  {
    // Cartão exclusivo do dono com a contagem de compromissos sem marcação após o prazo da equipe (PRE.6).
    id: 'presenca.sem_registro',
    tela: 'hoje',
    bloco: 'presenca',
    prioridade: 16,
    papelMinimo: 'dono',
    async carregar(ctx, { agora }) {
      const total = await contarCompromissosSemPresencaAposPrazoNoBanco(
        ctx.tx,
        ctx.espacoId,
        agora.toISOString(),
      )
      if (total === 0) return []

      return [
        {
          id: 'presenca.sem_registro',
          encaixeId: 'presenca.sem_registro',
          bloco: 'presenca',
          prioridade: 16,
          titulo: `${ctx.t('compromisso', { plural: true, maiuscula: true })} sem ${ctx.t('presenca')}`,
          conteudo: {
            tipo: 'indicador',
            valor: total.toLocaleString('pt-BR'),
            descricao: `${ctx.t('compromisso', { plural: total !== 1 })} após o prazo de correção`,
          },
          acao: {
            rotulo: `Ver ${ctx.t('compromisso', { plural: true })}`,
            destino: '/presencas/sem-registro',
          },
        },
      ]
    },
  },
]
