import { sql } from 'drizzle-orm'
import type { Encaixe } from '../../encaixes/tipos.ts'
import { TIPO_EVENTO_APP_INSTALADO } from '../../lib/implantacao.ts'
import { ID_ENCAIXE_INSTALAR_APP, TITULO_CARTAO_INSTALAR_APP } from '../../lib/instalar-app.ts'

export const encaixeInstalarApp: Encaixe = {
  id: ID_ENCAIXE_INSTALAR_APP,
  tela: 'hoje',
  bloco: 'nucleo',
  prioridade: 20,
  papelMinimo: 'equipe',
  papeisExcluidos: ['rahz'],
  async carregar(contexto) {
    if (contexto.papel === 'rahz') {
      return []
    }

    const resultado = await contexto.tx.execute<{ instalado: boolean }>(sql`
      select exists (
        select 1
        from public.eventos e
        where e.espaco_id = ${contexto.espacoId}::uuid
          and e.tipo = ${TIPO_EVENTO_APP_INSTALADO}
          and e.alvo_tipo = 'usuario'
          and e.alvo_id = ${contexto.usuarioId}::uuid
      ) as instalado
    `)

    if (resultado.rows[0]?.instalado === true) {
      return []
    }

    return [
      {
        id: ID_ENCAIXE_INSTALAR_APP,
        encaixeId: ID_ENCAIXE_INSTALAR_APP,
        bloco: 'nucleo',
        prioridade: 20,
        titulo: TITULO_CARTAO_INSTALAR_APP,
        conteudo: {
          tipo: 'texto',
          mensagem: 'Coloque o app na tela inicial para abrir com um toque, mesmo sem sinal.',
        },
        acao: {
          rotulo: 'Instalar o app',
          destino: '/instalar',
        },
      },
    ]
  },
}

export const ENCAIXES_NUCLEO: readonly Encaixe[] = [encaixeInstalarApp]
