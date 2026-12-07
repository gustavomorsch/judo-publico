import { sql } from 'drizzle-orm'
import type { GanchoAoCriarEspaco } from '../../ganchos/tipos.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import { gerarId } from '../nucleo/index.ts'
import { niveis, type NovoNivel } from './esquema.ts'
import { esquemaConfiguracaoNiveisPacote, type ConfiguracaoNiveisPacote } from './validacao.ts'

// Lê e confere configuracao.niveis do pacote. Pacote sem escala devolve null; escala malformada é erro.
export function lerConfiguracaoNiveisPacote(pacote: Pick<Pacote, 'configuracao'>): ConfiguracaoNiveisPacote | null {
  const bruto = pacote.configuracao.niveis
  if (bruto === undefined) return null
  const validado = esquemaConfiguracaoNiveisPacote.safeParse(bruto)
  if (!validado.success) throw new Error('Configuração de níveis do pacote inválida.')
  return validado.data
}

// Linhas da escala do pacote para um espaço, em ordem a partir de 1. O seed usa a mesma função.
export function montarNiveisDoPacote(
  espacoId: string,
  configuracao: ConfiguracaoNiveisPacote,
  criarId: (indice: number) => string = () => gerarId(),
): NovoNivel[] {
  return configuracao.niveis.map((nivel, indice) => ({
    id: criarId(indice),
    espacoId,
    escala: configuracao.escala,
    nome: nivel.nome,
    ordem: indice + 1,
    cor: nivel.cor,
    ativo: true,
  }))
}

// Grava a escala do pacote no espaço recém-criado, na mesma transação e sob RLS (operador rahz no espaço novo).
export const aoCriarEspacoNiveis: GanchoAoCriarEspaco = async (tx, pacote) => {
  const configuracao = lerConfiguracaoNiveisPacote(pacote)
  if (!configuracao) return
  const atual = await tx.execute<{ espaco_id: string | null }>(
    sql`select nullif(pg_catalog.current_setting('app.espaco_id', true), '') as espaco_id`,
  )
  const espacoId = atual.rows[0]?.espaco_id
  if (!espacoId) throw new Error('Espaço ativo ausente ao gravar os níveis do pacote.')
  await tx.insert(niveis).values(montarNiveisDoPacote(espacoId, configuracao))
}
