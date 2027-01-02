import { sql } from 'drizzle-orm'
import { TIPOS_ACAO_SISTEMA, type AcaoSistemaDto, type TipoAcaoSistema } from '../../lib/resumo-semana.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

// Blocos que preparam mensagens sozinhos. Ficam de fora a demonstração e o que alguém escreveu à mão.
const ORIGENS_DO_SISTEMA = ['dinheiro', 'automacoes', 'retencao', 'reputacao']

const TIPO_POR_MODELO: Readonly<Record<string, TipoAcaoSistema>> = {
  lembrete_antes: 'lembretes',
  lembrete_depois: 'lembretes',
  cuidado: 'cuidado',
  pesquisa_saida: 'pesquisa_saida',
  campanha_avaliacao: 'avaliacao',
}

// Quantas mensagens preparadas pelo sistema saíram no intervalo, com as duas pontas incluídas (GES.6).
// Só conta envio registrado: preparada, descartada, na fila, que falhou ou sem confirmação ficam de fora.
export async function contarEnviosDoSistemaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  { inicio, fim, fuso }: { inicio: string; fim: string; fuso: string },
): Promise<AcaoSistemaDto[]> {
  const { rows } = await tx.execute<{ modelo_chave: string; total: number }>(sql`
    select m.modelo_chave, count(*)::int as total
    from public.mensagens m
    where m.espaco_id = ${espacoId}::uuid
      and m.origem_bloco in (${sql.join(ORIGENS_DO_SISTEMA.map((origem) => sql`${origem}`), sql`, `)})
      and m.situacao in ('enviada', 'entregue', 'lida')
      and m.enviada_em >= (${inicio}::timestamp at time zone ${fuso})
      and m.enviada_em < ((${fim}::date + 1)::timestamp at time zone ${fuso})
    group by m.modelo_chave
  `)

  const totais = new Map<TipoAcaoSistema, number>()
  for (const linha of rows) {
    const tipo = TIPO_POR_MODELO[linha.modelo_chave] ?? 'outras'
    totais.set(tipo, (totais.get(tipo) ?? 0) + Number(linha.total))
  }
  return TIPOS_ACAO_SISTEMA.flatMap((tipo) => (totais.has(tipo) ? [{ tipo, total: totais.get(tipo)! }] : []))
}
