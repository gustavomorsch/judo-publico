import { sql } from 'drizzle-orm'
import type { ConteudoAceiteLinkDto, CriancaAceiteLinkDto } from '../../lib/documentos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId } from '../nucleo/index.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

// Estas funções rodam como app_publico, depois de privado.resolver_link ter fixado app.espaco_id e app.link_pessoa_id
// na mesma transação. O banco limita o que se vê e o que se grava (migration 0061); aqui só se monta a resposta.

export type ResultadoAceiteLink =
  | { ok: true; aceitoEm: string }
  | { ok: false; motivo: 'bloco_desligado' | 'indisponivel' }

// Escola, crianças do responsável e, de cada uma, os termos obrigatórios cuja versão vigente ninguém aceitou por ela.
// Devolve null quando o bloco documentos está desligado no espaço do link.
export async function consultarAceitesDoLink(tx: TransacaoNodePg): Promise<ConteudoAceiteLinkDto | null> {
  const espaco = await tx.execute<{ nome: string; documentos_ligado: boolean }>(
    sql`select nome, documentos_ligado from privado.espaco_do_link()`,
  )
  const dadosEspaco = espaco.rows[0]
  if (!dadosEspaco || !dadosEspaco.documentos_ligado) return null

  const res = await tx.execute<{
    crianca_id: string
    primeiro_nome: string
    termo_versao_id: string | null
    titulo: string | null
    versao: number | null
    texto: string | null
  }>(sql`
    select
      c.id::text as crianca_id,
      c.primeiro_nome,
      v.id::text as termo_versao_id,
      t.titulo,
      v.versao,
      v.texto
    from privado.criancas_do_link() c
    left join public.termos t
      on t.obrigatorio
    left join lateral (
      select tv.id, tv.versao, tv.texto
      from public.termo_versoes tv
      where tv.espaco_id = t.espaco_id
        and tv.termo_id = t.id
      order by tv.versao desc
      limit 1
    ) v on true
    where t.id is null
      or not exists (
        select 1
        from public.aceites a
        where a.espaco_id = t.espaco_id
          and a.termo_versao_id = v.id
          and a.em_nome_de = c.id
      )
    order by c.primeiro_nome asc, c.id asc, t.criado_em asc nulls last, t.id asc nulls last
  `)

  const criancas = new Map<string, CriancaAceiteLinkDto>()
  for (const linha of res.rows) {
    let crianca = criancas.get(linha.crianca_id)
    if (!crianca) {
      crianca = { id: linha.crianca_id, primeiroNome: linha.primeiro_nome, pendentes: [] }
      criancas.set(linha.crianca_id, crianca)
    }
    if (linha.termo_versao_id && linha.titulo && linha.texto && linha.versao !== null) {
      crianca.pendentes.push({
        termoVersaoId: linha.termo_versao_id,
        titulo: linha.titulo,
        versao: Number(linha.versao),
        texto: linha.texto,
      })
    }
  }

  // Só as crianças com algo pendente aparecem; sem nenhuma, a página mostra "Tudo certo".
  return { escola: dadosEspaco.nome, criancas: [...criancas.values()].filter((c) => c.pendentes.length > 0) }
}

// Grava o aceite do responsável do link em nome de uma das crianças dele, na versão vigente de um termo obrigatório.
// Aceitar de novo a mesma versão devolve a hora do primeiro aceite (o banco não duplica).
export async function registrarAceiteDoLink(
  tx: TransacaoNodePg,
  entrada: { criancaId: unknown; termoVersaoId: unknown },
): Promise<ResultadoAceiteLink> {
  const criancaId = typeof entrada.criancaId === 'string' ? entrada.criancaId.trim() : ''
  const termoVersaoId = typeof entrada.termoVersaoId === 'string' ? entrada.termoVersaoId.trim() : ''
  if (!PADRAO_UUID.test(criancaId) || !PADRAO_UUID.test(termoVersaoId)) return { ok: false, motivo: 'indisponivel' }

  const espaco = await tx.execute<{ documentos_ligado: boolean }>(sql`select documentos_ligado from privado.espaco_do_link()`)
  if (!espaco.rows[0]?.documentos_ligado) return { ok: false, motivo: 'bloco_desligado' }

  // O termo precisa ser obrigatório, e a criança, do responsável do link. Que a versão é a vigente, quem garante é o
  // gatilho do banco (migration 0063), sob a mesma trava da publicação de versões: conferir aqui abriria uma corrida.
  const valida = await tx.execute<{ ok: boolean }>(sql`
    select true as ok
    from public.termo_versoes v
    inner join public.termos t
      on t.espaco_id = v.espaco_id
     and t.id = v.termo_id
    where v.id = ${termoVersaoId}::uuid
      and t.obrigatorio
      and exists (select 1 from privado.criancas_do_link() c where c.id = ${criancaId}::uuid)
  `)
  if (!valida.rows[0]?.ok) return { ok: false, motivo: 'indisponivel' }

  // Em savepoint: a recusa do gatilho (versão que deixou de ser vigente) não pode abortar a transação inteira.
  let inserido: { rows: Array<{ aceito_em: string }> }
  try {
    inserido = await tx.transaction((sub) =>
      (sub as unknown as TransacaoNodePg).execute<{ aceito_em: string }>(sql`
        insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
        values (
          ${gerarId()}::uuid,
          nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid,
          ${termoVersaoId}::uuid,
          nullif(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid,
          ${criancaId}::uuid,
          'link'
        )
        on conflict on constraint aceites_espaco_versao_crianca_responsavel_unique do nothing
        returning to_char(aceito_em at time zone 'UTC', ${ISO_UTC}) as aceito_em
      `),
    )
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23514') return { ok: false, motivo: 'indisponivel' }
    throw erro
  }
  if (inserido.rows[0]) return { ok: true, aceitoEm: inserido.rows[0].aceito_em }

  const existente = await tx.execute<{ aceito_em: string }>(sql`
    select to_char(aceito_em at time zone 'UTC', ${ISO_UTC}) as aceito_em
    from public.aceites
    where termo_versao_id = ${termoVersaoId}::uuid
      and em_nome_de = ${criancaId}::uuid
      and aceito_por = nullif(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid
  `)
  const linha = existente.rows[0]
  return linha ? { ok: true, aceitoEm: linha.aceito_em } : { ok: false, motivo: 'indisponivel' }
}
