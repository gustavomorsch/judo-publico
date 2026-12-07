import { Client } from 'pg'
const project = process.env.NEON_PROJECT_ID_TESTE
const token = process.env.NEON_API_KEY
const email = process.env.SEED_EMAIL_OPERADOR?.trim().toLowerCase()
if (!project || !token || !email) throw new Error('Configuracao ausente')
async function neon(path) {
  const response = await fetch(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(project)}${path}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error('NEON_API_INDISPONIVEL')
  return response.json()
}
let client
try {
  const data = await neon('/branches')
  const branch = data.branches.find(item => item.name === 'pr-1')
  if (!branch) throw new Error('BRANCH_TESTE_AUSENTE')
  const params = new URLSearchParams({ branch_id: branch.id, database_name: 'neondb', role_name: 'neondb_owner', pooled: 'false' })
  const connection = await neon(`/connection_uri?${params}`)
  client = new Client({ connectionString: connection.uri, connectionTimeoutMillis: 20000, statement_timeout: 15000 })
  await client.connect()
  await client.query('begin read only')
  const { rows: [result] } = await client.query(`
    select
      (select count(*)::int from auth."user" where lower(email) = $1) as operadores_com_email_cadastrado,
      (select count(*)::int from auth."user" u where lower(u.email) = $1 and privado.usuario_e_membro(u.id)) as operadores_com_vinculo_ativo,
      (select count(*)::int from auth.verification where identifier like '%' || $1 || '%') as registros_de_verificacao,
      (select count(*)::int from auth.verification where identifier like '%' || $1 || '%' and created_at > now() - interval '2 hours') as verificacoes_ultimas_duas_horas,
      (select count(*)::int from auth.limites_login where chave like 'email:pedir:%' and janela_inicio > now() - interval '2 hours') as contadores_de_pedido_recentes
  `, [email])
  await client.query('rollback')
  console.log(JSON.stringify(result))
} catch (error) {
  console.log(JSON.stringify({ diagnostico: 'falhou', codigo: /^[0-9A-Z_]{2,30}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO' }))
  process.exitCode = 1
} finally {
  await client?.end().catch(() => {})
}
