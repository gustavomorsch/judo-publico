import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { tabelasGlobais, type TabelaGlobal } from './tabelas-globais.ts'

export interface ViolacaoTabela {
  tabela: string
  motivo: string
}

export interface ResultadoChecagemTabelas {
  aprovado: boolean
  tabelasVerificadas: number
  violacoes: ViolacaoTabela[]
}

export interface ConfigBancoProjeto {
  tabelaEspaco: string
  colunaEspaco: string
}

interface LinhaCatalogo {
  nome: string
  rls_ativa: boolean
  tem_espaco_id: boolean
}

export function lerConfigBancoProjeto(
  caminhoFabricaToml = resolve(process.cwd(), 'fabrica.toml'),
): ConfigBancoProjeto {
  const conteudo = readFileSync(caminhoFabricaToml, 'utf8')
  let emBanco = false
  let tabelaEspaco: string | undefined
  let colunaEspaco: string | undefined

  for (const linhaBruta of conteudo.split(/\r?\n/)) {
    const linha = linhaBruta.replace(/#.*$/, '').trim()
    if (!linha) continue
    if (linha.startsWith('[')) {
      emBanco = linha === '[banco]'
      continue
    }
    if (!emBanco) continue
    const matchTabela = linha.match(/^tabela_espaco\s*=\s*["']([^"']+)["']$/)
    if (matchTabela) tabelaEspaco = matchTabela[1]
    const matchColuna = linha.match(/^coluna_espaco\s*=\s*["']([^"']+)["']$/)
    if (matchColuna) colunaEspaco = matchColuna[1]
  }

  if (!tabelaEspaco || !colunaEspaco) {
    throw new Error('Não encontrei [banco].tabela_espaco e [banco].coluna_espaco no fabrica.toml.')
  }
  return { tabelaEspaco, colunaEspaco }
}

export async function checarTabelas(
  pglite: PGlite,
  globais: readonly TabelaGlobal[] = tabelasGlobais,
  configBanco: ConfigBancoProjeto = lerConfigBancoProjeto(),
): Promise<ResultadoChecagemTabelas> {
  const globaisSet = new Set(globais.map((item) => item.nome.toLowerCase()))
  const tabelaEspaco = configBanco.tabelaEspaco.toLowerCase()
  const consulta = await pglite.query<LinhaCatalogo>(
    `
    select
      c.relname as nome,
      c.relrowsecurity as rls_ativa,
      exists (
        select 1
        from pg_catalog.pg_attribute a
        where a.attrelid = c.oid
          and a.attname = $1
          and a.attnum > 0
          and not a.attisdropped
      ) as tem_espaco_id
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
    order by c.relname
    `,
    [configBanco.colunaEspaco],
  )

  const violacoes: ViolacaoTabela[] = []
  let tabelasVerificadas = 0

  for (const linha of consulta.rows) {
    const nomeNormalizado = linha.nome.toLowerCase()
    if (globaisSet.has(nomeNormalizado)) continue
    tabelasVerificadas += 1
    if (nomeNormalizado !== tabelaEspaco && !linha.tem_espaco_id) {
      violacoes.push({ tabela: linha.nome, motivo: `sem coluna ${configBanco.colunaEspaco}` })
    }
    if (!linha.rls_ativa) {
      violacoes.push({ tabela: linha.nome, motivo: 'sem RLS habilitada' })
    }
  }

  return {
    aprovado: violacoes.length === 0,
    tabelasVerificadas,
    violacoes,
  }
}

export async function checarTabelasDasMigrations(
  pastaMigrations = resolve(process.cwd(), 'drizzle'),
  globais: readonly TabelaGlobal[] = tabelasGlobais,
): Promise<ResultadoChecagemTabelas> {
  const pglite = new PGlite()
  try {
    const db = drizzle(pglite)
    await migrate(db, { migrationsFolder: pastaMigrations })
    return await checarTabelas(pglite, globais)
  } finally {
    await pglite.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const resultado = await checarTabelasDasMigrations()
    if (!resultado.aprovado) {
      for (const violacao of resultado.violacoes) {
        process.stderr.write(`REPROVADO: tabela "${violacao.tabela}" (${violacao.motivo}).\n`)
      }
      process.exitCode = 1
    } else {
      process.stdout.write(
        `APROVADO: ${resultado.tabelasVerificadas} tabela(s) verificada(s) no schema public.\n`,
      )
    }
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : 'erro desconhecido'
    process.stderr.write(`Falha ao conferir tabelas: ${mensagem}\n`)
    process.exitCode = 1
  }
}
