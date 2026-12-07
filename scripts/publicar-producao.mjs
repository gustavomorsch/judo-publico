// Publica a produção a partir do Mac do Gustavo (FUN.7, até o GitHub Pro).
// Uso: pnpm publicar:producao
//
// 1. Confere que está na main, limpa e igual à origin/main.
// 2. Confere que o CI daquele commit terminou verde.
// 3. Confere que [[env.producao.hyperdrive]] está preenchido no wrangler.toml.
// 4. Gera o app (pnpm build).
// 5. Aplica as migrations na produção; se falharem, para aqui e nada é publicado.
// 6. Publica o Worker (wrangler deploy --env producao).
// 7. Confere em /api/saude a versão no ar e em /api/saude/banco o 404.
//
// A conexão de dono da produção fica só no Porta-chaves do macOS
// (serviço judo-producao-banco-dono). Nunca vai para arquivo, Git ou GitHub.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const SERVICO_CHAVEIRO = 'judo-producao-banco-dono'
const ENDERECO_PRODUCAO = 'https://rahz-escola.mtdmanagement.workers.dev'

function rodar(comando, args, opcoes = {}) {
  return execFileSync(comando, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opcoes }).trim()
}

function etapa(texto) {
  process.stdout.write(`\n== ${texto}\n`)
}

function parar(texto) {
  process.stderr.write(`\nParado: ${texto}\nNada foi publicado.\n`)
  process.exit(1)
}

function conferirHyperdriveConfigurada() {
  const toml = readFileSync('wrangler.toml', 'utf8')
  const linhasAtivas = toml
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  const idx = linhasAtivas.indexOf('[[env.producao.hyperdrive]]')
  if (idx === -1) {
    parar('falta configurar [[env.producao.hyperdrive]] no wrangler.toml (rode pnpm preparar:producao primeiro).')
  }
  const bloco = linhasAtivas.slice(idx + 1, idx + 6).join('\n')
  if (!/binding\s*=\s*"HYPERDRIVE"/.test(bloco) || !/id\s*=\s*"[0-9a-f]{32}"/i.test(bloco)) {
    parar('o bloco [[env.producao.hyperdrive]] no wrangler.toml precisa ter binding = "HYPERDRIVE" e um id hexadecimal de 32 caracteres.')
  }
}

etapa('Conferindo a branch')
const branch = rodar('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
if (branch !== 'main') parar(`você está na branch ${branch}, não na main.`)
if (rodar('git', ['status', '--porcelain'])) parar('há mudanças não commitadas.')
rodar('git', ['fetch', '--quiet', 'origin', 'main'])
const commit = rodar('git', ['rev-parse', 'HEAD'])
if (commit !== rodar('git', ['rev-parse', 'origin/main'])) parar('a main local não é igual à origin/main (rode git pull).')
process.stdout.write(`main em ${commit.slice(0, 7)}\n`)

etapa('Conferindo o CI deste commit')
let execucoes
try {
  execucoes = JSON.parse(
    rodar('gh', ['run', 'list', '--workflow', 'CI', '--commit', commit, '--json', 'status,conclusion', '--limit', '5']),
  )
} catch {
  parar('não consegui consultar o CI pelo gh. Confira se está autenticado (gh auth status).')
}
if (!execucoes.some((e) => e.status === 'completed' && e.conclusion === 'success')) {
  parar('o CI deste commit ainda não terminou verde. Espere o CI e rode de novo.')
}
process.stdout.write('CI verde\n')

etapa('Conferindo o binding da Hyperdrive no wrangler.toml')
conferirHyperdriveConfigurada()
process.stdout.write('Hyperdrive configurada\n')

etapa('Lendo a conexão da produção no Porta-chaves')
let urlDono
try {
  urlDono = rodar('security', ['find-generic-password', '-s', SERVICO_CHAVEIRO, '-w'])
} catch {
  parar(`não achei o item ${SERVICO_CHAVEIRO} no Porta-chaves (ver o passo a passo da FUN.7).`)
}

etapa('Gerando o app')
if (spawnSync('pnpm', ['build'], { stdio: 'inherit' }).status !== 0) parar('o build falhou.')

etapa('Aplicando as migrations na produção')
// Migrations pelo endereço direto da Neon (sem o -pooler nem channel_binding).
const urlDireta = new URL(urlDono)
urlDireta.hostname = urlDireta.hostname.replace('-pooler.', '.')
urlDireta.searchParams.delete('channel_binding')
const migracao = spawnSync(process.execPath, ['scripts/migrar.ts'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: urlDireta.toString() },
})
if (migracao.status !== 0) parar('as migrations falharam; a versão anterior continua no ar.')

etapa('Publicando o Worker')
if (spawnSync('pnpm', ['exec', 'wrangler', 'deploy', '--env', 'producao'], { stdio: 'inherit' }).status !== 0) {
  parar('o wrangler deploy falhou (as migrations já foram aplicadas e são compatíveis com a versão anterior).')
}

etapa('Conferindo a versão no ar e o bloqueio de /api/saude/banco')
for (let tentativa = 1; tentativa <= 10; tentativa++) {
  try {
    const resposta = await fetch(`${ENDERECO_PRODUCAO}/api/saude`, { cache: 'no-store' })
    const corpo = await resposta.json()
    if (corpo.versao === commit) {
      const saudeBanco = await fetch(`${ENDERECO_PRODUCAO}/api/saude/banco`, { cache: 'no-store' })
      if (saudeBanco.status !== 404) {
        parar(`publicado, mas /api/saude/banco respondeu ${saudeBanco.status} em vez de 404.`)
      }
      process.stdout.write(`No ar: ${ENDERECO_PRODUCAO} (versão ${commit.slice(0, 7)}, /api/saude/banco = 404)\n`)
      process.exit(0)
    }
  } catch {
    // tenta de novo
  }
  await new Promise((r) => setTimeout(r, 3000))
}
parar(`publicado, mas ${ENDERECO_PRODUCAO}/api/saude não respondeu com a versão ${commit.slice(0, 7)} em 30 s. Confira no painel da Cloudflare.`)
