import { sql } from 'drizzle-orm'
import type { GanchoAoCriarEspaco } from '../../ganchos/tipos.ts'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'
import { TIPO_EVENTO_APP_INSTALADO } from '../../lib/implantacao.ts'
import type { ExecutorTarefa, RotinaAgendada } from './tarefas.ts'

export const TIPO_TAREFA_BATIMENTO = 'nucleo.batimento'

// Gancho chamado na mesma transação da criação do espaço (NUC.5), sob RLS como app_usuario.
export const aoCriarEspacoNucleo: GanchoAoCriarEspaco = async () => undefined

// Rotina de prova da fundação (FUN.8): 1 tarefa por hora local por espaço dentro da janela 7h..22h.
export const rotinaBatimento: RotinaAgendada = {
  nome: TIPO_TAREFA_BATIMENTO,
  bloco: 'nucleo',
  quando: 'hora',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_BATIMENTO,
      chaveIdempotencia: `${TIPO_TAREFA_BATIMENTO}:${ctx.dataLocal}T${ctx.horaLocalTexto}`,
      dados: {
        origem: 'cron',
        horaLocal: `${ctx.dataLocal}T${ctx.horaLocalTexto}`,
        fuso: ctx.fuso,
      },
    },
  ],
}

export const ROTINAS_NUCLEO: ReadonlyArray<RotinaAgendada> = [rotinaBatimento]

export const EXECUTORES_NUCLEO: Readonly<Record<string, ExecutorTarefa>> = {
  // O batimento apenas se marca como feito pelo despachante ao concluir sem erro.
  [TIPO_TAREFA_BATIMENTO]: async () => undefined,
}

const condicaoAppInstalado: PassoImplantacao['condicaoSql'] = ({ espacoId }) => sql`
  exists (
    select 1
    from public.membros m
    where m.espaco_id = ${espacoId}::uuid
      and m.papel in ('dono', 'equipe')
      and not m.somente_suporte
      and m.encerrado_em is null
  )
  and not exists (
    select 1
    from public.membros m
    where m.espaco_id = ${espacoId}::uuid
      and m.papel in ('dono', 'equipe')
      and not m.somente_suporte
      and m.encerrado_em is null
      and not exists (
        select 1
        from public.eventos e
        where e.espaco_id = m.espaco_id
          and e.tipo = ${TIPO_EVENTO_APP_INSTALADO}
          and e.alvo_tipo = 'usuario'
          and e.alvo_id = m.usuario_id
      )
  )
`

export const PASSOS_IMPLANTACAO_NUCLEO: readonly PassoImplantacao[] = [
  {
    id: 'nucleo.app_instalado',
    bloco: 'nucleo',
    ordem: 40,
    texto: () => 'Instalar o app no celular',
    motivo: (t) =>
      `Com o app na tela inicial, abrir ${t('presenca', { artigo: true })} leva um toque e funciona mesmo sem sinal`,
    link: '/instalar',
    condicaoSql: condicaoAppInstalado,
    concluido: criarAvaliadorPasso(condicaoAppInstalado),
  },
]
