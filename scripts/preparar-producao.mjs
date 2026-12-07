// Prepara o banco de produção para o Worker (FUN.7). Roda uma vez, no Mac do Gustavo,
// e de novo só para trocar a senha do login do Worker.
// Uso: pnpm preparar:producao [id-da-hyperdrive]
//
// 1. Aplica as migrations na produção (criam os papéis app_usuario, app_auth, app_sistema e app_publico).
// 2. Cria (ou troca a senha de) judo_worker: login próprio do Worker, sem BYPASSRLS,
//    sem ser dono de nada, sem herança (NOINHERIT), que só pode virar app_usuario, app_auth, app_sistema ou app_publico.
// 3. Cria a configuração da Hyperdrive judo-producao com esse login, sem cache
//    (ou atualiza, se receber o id dela: pnpm preparar:producao <id>).
//
// A senha do judo_worker é gerada aqui, vai direto para a Hyperdrive e não é mostrada nem guardada.
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import pg from 'pg'

const SERVICO_CHAVEIRO = 'judo-producao-banco-dono'
const NOME_HYPERDRIVE = 'judo-producao'
const LOGIN_WORKER = 'judo_worker'
const PAPEIS_ESPERADOS = ['app_auth', 'app_publico', 'app_sistema', 'app_usuario']

function parar(texto) {
  process.stderr.write(`\nParado: ${texto}\n`)
  process.exit(1)
}

function limparErro(texto, segredos) {
  let resultado = texto || ''
  for (const segredo of segredos) {
    if (segredo) resultado = resultado.replaceAll(segredo, '***')
  }
  return resultado
}

let urlDono
try {
  urlDono = execFileSync('security', ['find-generic-password', '-s', SERVICO_CHAVEIRO, '-w'], { encoding: 'utf8' }).trim()
} catch {
  parar(`não achei o item ${SERVICO_CHAVEIRO} no Porta-chaves.`)
}

// A Hyperdrive faz o próprio pool: ela precisa do endereço direto da Neon, sem -pooler nem channel_binding.
const direta = new URL(urlDono)
direta.hostname = direta.hostname.replace('-pooler.', '.')
direta.searchParams.delete('channel_binding')

process.stdout.write('== Aplicando as migrations na produção\n')
const migracao = spawnSync(process.execPath, ['scripts/migrar.ts'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: direta.toString() },
})
if (migracao.status !== 0) parar('as migrations falharam.')

process.stdout.write(`\n== Criando ou atualizando o login ${LOGIN_WORKER}\n`)
const senha = randomBytes(24).toString('base64url')
const cliente = new pg.Client({ connectionString: direta.toString() })
await cliente.connect()
try {
  const existe = await cliente.query('select 1 from pg_catalog.pg_roles where rolname = $1', [LOGIN_WORKER])
  const verbo = existe.rowCount ? 'alter' : 'create'
  const { rows } = await cliente.query(
    `select pg_catalog.format('${verbo} role %I with login nosuperuser nobypassrls nocreatedb nocreaterole noinherit password %L', $1::text, $2::text) as cmd`,
    [LOGIN_WORKER, senha],
  )
  await cliente.query(rows[0].cmd)
  await cliente.query(`grant app_usuario, app_auth, app_sistema, app_publico to ${LOGIN_WORKER} with inherit false, set true`)

  const confere = await cliente.query(
    `select r.rolbypassrls, r.rolsuper, r.rolinherit,
            (select count(*) from pg_catalog.pg_class c where c.relowner = r.oid)::int as tabelas_proprias,
            pg_catalog.array_agg(g.rolname::text order by g.rolname) as pode_virar
       from pg_catalog.pg_roles r
       join pg_catalog.pg_auth_members m on m.member = r.oid
       join pg_catalog.pg_roles g on g.oid = m.roleid
      where r.rolname = $1
      group by r.oid, r.rolbypassrls, r.rolsuper, r.rolinherit`,
    [LOGIN_WORKER],
  )
  const linha = confere.rows[0]
  process.stdout.write(`${JSON.stringify(linha)}\n`)
  const papeisIguais =
    Array.isArray(linha?.pode_virar) &&
    linha.pode_virar.length === PAPEIS_ESPERADOS.length &&
    PAPEIS_ESPERADOS.every((p, idx) => linha.pode_virar[idx] === p)

  if (!linha || linha.rolbypassrls || linha.rolsuper || linha.rolinherit || linha.tabelas_proprias !== 0 || !papeisIguais) {
    parar(`${LOGIN_WORKER} não ficou restrito como devia.`)
  }
} finally {
  await cliente.end()
}

const urlWorker = new URL(direta.toString())
urlWorker.username = LOGIN_WORKER
urlWorker.password = senha

process.stdout.write(`\n== Configurando a Hyperdrive ${NOME_HYPERDRIVE}\n`)
// Primeira vez: cria. Para trocar a senha depois: pnpm preparar:producao <id-da-hyperdrive>.
const idExistente = process.argv[2]
if (idExistente && !/^[0-9a-f]{32}$/i.test(idExistente)) {
  parar('o id da Hyperdrive deve ter 32 caracteres hexadecimais.')
}
// Cache desligado: as consultas dependem do papel e do espaço gravados na sessão (RLS).
const args = idExistente
  ? ['exec', 'wrangler', 'hyperdrive', 'update', idExistente, '--connection-string', urlWorker.toString(), '--caching-disabled']
  : ['exec', 'wrangler', 'hyperdrive', 'create', NOME_HYPERDRIVE, '--connection-string', urlWorker.toString(), '--caching-disabled']
const saida = spawnSync('pnpm', args, { encoding: 'utf8' })
if (saida.status !== 0) {
  const detalhe = limparErro(saida.stderr || saida.stdout, [
    senha,
    encodeURIComponent(senha),
    urlWorker.toString(),
    direta.toString(),
    urlDono,
  ]).slice(-500)
  parar(`o wrangler hyperdrive falhou: ${detalhe}`)
}
const id = idExistente ?? (saida.stdout.match(/[0-9a-f]{32}/) || [])[0]
process.stdout.write(
  `\nHyperdrive ${NOME_HYPERDRIVE}: ${id ?? '(confira no painel)'}\nRegistre esse id em [[env.producao.hyperdrive]] no wrangler.toml antes do primeiro pnpm publicar:producao.\n`,
)
