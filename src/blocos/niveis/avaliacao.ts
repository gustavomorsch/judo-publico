import { and, eq, sql } from 'drizzle-orm'
import type { NivelDto } from '../../lib/niveis.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, registrarEvento } from '../nucleo/index.ts'
import { listarProximosDaListaNoBanco } from './elegibilidade.ts'
import { progressoes } from './esquema.ts'
import { progressaoVigenteSql } from './progressao-vigente.ts'
import { listarNiveis, registrarProgressao, TIPO_EVENTO_PROGRESSAO_REGISTRADA, type ResultadoServicoNiveis } from './servico.ts'

// O que a aprovação numa avaliação faz com o nível de alguém (EVT.4).
// novo: ganha o nível indicado. ja_tem: já está nele, ou acima. ultimo: não há nível acima.
// indefinido: sem nível atual e com mais de uma escala, ou sem nível ativo no espaço.
export interface AlvoAvaliacao {
  situacao: 'novo' | 'ja_tem' | 'ultimo' | 'indefinido'
  nivel: { id: string; nome: string } | null
}

export interface DatasAvaliacao {
  // Dia em que a avaliação aconteceu: é a data da progressão.
  data: string
  // Data da lista confirmada (NIV.3) que indica o próximo nível de cada um.
  dataLista: string
}

// Catálogo e lista confirmada: iguais para todos de uma avaliação. Quem trata um lote lê uma vez só.
export interface BaseAvaliacao {
  catalogo: readonly NivelDto[]
  daLista: ReadonlyMap<string, string>
}

export async function lerBaseDaAvaliacaoNoBanco(tx: TransacaoNodePg, contexto: ContextoSessao, dataLista: string): Promise<BaseAvaliacao> {
  return {
    catalogo: await listarNiveis((_ctx, fn) => fn(tx), contexto, { incluirInativos: true }),
    daLista: await listarProximosDaListaNoBanco(tx, contexto.espacoId, dataLista),
  }
}

/**
 * Nível em avaliação de cada pessoa: o que consta na lista confirmada e, sem ele, o próximo da ordem a partir do nível
 * que ela tinha antes do dia. Quem foi graduado por outro caminho no dia, ou depois, não sobe duas vezes.
 */
export async function listarAlvosDaAvaliacaoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaIds: readonly string[],
  datas: DatasAvaliacao,
  base?: BaseAvaliacao,
): Promise<Map<string, AlvoAvaliacao>> {
  if (pessoaIds.length === 0) return new Map()
  const { espacoId } = contexto
  const vigente = (filtro = sql``) => sql`(
    select p.nivel_id::text from public.progressoes p
    where p.espaco_id = ${espacoId}::uuid and p.pessoa_id = alvo.id ${filtro} and ${progressaoVigenteSql('p')}
    order by p.concedida_em desc, p.criado_em desc, p.id desc
    limit 1
  )`
  const res = await tx.execute<{ pessoa_id: string; antes: string | null; atual: string | null }>(sql`
    select alvo.id::text as pessoa_id, ${vigente(sql`and p.concedida_em < ${datas.data}::date`)} as antes, ${vigente()} as atual
    from unnest(${`{${pessoaIds.join(',')}}`}::uuid[]) as alvo(id)
  `)
  const { catalogo, daLista } = base ?? (await lerBaseDaAvaliacaoNoBanco(tx, contexto, datas.dataLista))
  const porId = new Map(catalogo.map((nivel) => [nivel.id, nivel]))
  const ativos = catalogo.filter((nivel) => nivel.ativo)
  const umaEscala = new Set(ativos.map((nivel) => nivel.escala)).size === 1

  return new Map(
    res.rows.map((linha): [string, AlvoAvaliacao] => {
      const antes = linha.antes ? porId.get(linha.antes) : undefined
      const atual = linha.atual ? porId.get(linha.atual) : undefined
      const indicado = porId.get(daLista.get(linha.pessoa_id) ?? '')
      const nivel = indicado?.ativo
        ? indicado
        : antes
          ? ativos.find((n) => n.escala === antes.escala && n.ordem > antes.ordem)
          : umaEscala
            ? ativos[0]
            : undefined
      if (!nivel) return [linha.pessoa_id, { situacao: antes ? 'ultimo' : 'indefinido', nivel: null }]
      const jaTem = atual?.escala === nivel.escala && atual.ordem >= nivel.ordem
      return [linha.pessoa_id, { situacao: jaTem ? 'ja_tem' : 'novo', nivel: { id: nivel.id, nome: nivel.nome } }]
    }),
  )
}

// Registra o nível de quem foi aprovado, na transação de quem chama. Devolve null quando não há nível novo a registrar.
export async function concederNivelDaAvaliacaoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
  datas: DatasAvaliacao,
  agora: Date,
  base?: BaseAvaliacao,
): Promise<ResultadoServicoNiveis<{ id: string } | null>> {
  const alvo = (await listarAlvosDaAvaliacaoNoBanco(tx, contexto, [pessoaId], datas, base)).get(pessoaId)
  if (alvo?.situacao !== 'novo' || !alvo.nivel) return { ok: true, dados: null }
  return registrarProgressao(
    (_ctx, fn) => fn(tx),
    contexto,
    { pessoaId, nivelId: alvo.nivel.id, concedidaEm: datas.data, origem: 'exame' },
    { agora },
  )
}

/**
 * Corrige uma progressão específica, sem apagar nada: acrescenta uma linha "correcao" ligada a ela, com a mesma data e o
 * nível que valia antes. As outras progressões da pessoa ficam como estão. Devolve null se ela já tinha sido corrigida.
 */
export async function corrigirProgressaoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  progressaoId: string,
  agora: Date,
): Promise<string | null> {
  const [alvo] = await tx
    .select({ pessoaId: progressoes.pessoaId, nivelId: progressoes.nivelId, concedidaEm: progressoes.concedidaEm })
    .from(progressoes)
    .where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.id, progressaoId), progressaoVigenteSql('progressoes')))
  if (!alvo) return null
  const res = await tx.execute<{ nivel_id: string }>(sql`
    select p.nivel_id::text as nivel_id
    from public.progressoes p
    inner join public.progressoes corrigida on corrigida.espaco_id = p.espaco_id and corrigida.id = ${progressaoId}::uuid
    where p.espaco_id = ${contexto.espacoId}::uuid and p.pessoa_id = corrigida.pessoa_id
      and (p.concedida_em, p.criado_em, p.id) < (corrigida.concedida_em, corrigida.criado_em, corrigida.id)
      and ${progressaoVigenteSql('p')}
    order by p.concedida_em desc, p.criado_em desc, p.id desc
    limit 1
  `)
  // Quem não tinha nível antes volta a ficar sem nível: a linha de correção repete o nível corrigido, que deixa de valer.
  const nivelId = res.rows[0]?.nivel_id ?? alvo.nivelId
  const id = gerarId()
  await tx.insert(progressoes).values({
    id,
    espacoId: contexto.espacoId,
    pessoaId: alvo.pessoaId,
    nivelId,
    concedidaEm: alvo.concedidaEm,
    concedidaPor: contexto.usuarioId,
    origem: 'correcao',
    corrigeId: progressaoId,
    criadoEm: agora,
  })
  await registrarEvento(tx, contexto, {
    tipo: TIPO_EVENTO_PROGRESSAO_REGISTRADA,
    pessoaId: alvo.pessoaId,
    alvoTipo: 'progressao',
    alvoId: id,
    dados: { nivelId, origem: 'correcao', corrigeId: progressaoId },
  })
  return id
}

// Das progressões informadas, as que ainda valem, com o nome do nível.
export async function listarNiveisDasProgressoesVigentesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const res = await tx.execute<{ id: string; nome: string }>(sql`
    select p.id::text as id, n.nome
    from public.progressoes p
    inner join public.niveis n on n.espaco_id = p.espaco_id and n.id = p.nivel_id
    where p.espaco_id = ${espacoId}::uuid and p.id = any (${`{${ids.join(',')}}`}::uuid[]) and ${progressaoVigenteSql('p')}
  `)
  return new Map(res.rows.map((linha) => [linha.id, linha.nome]))
}
