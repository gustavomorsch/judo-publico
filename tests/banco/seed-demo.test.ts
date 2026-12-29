import { spawnSync } from 'node:child_process'
import { sql } from 'drizzle-orm'
import { afterEach, expect, it, vi } from 'vitest'
import {
  DEMO_EMAILS,
  DEMO_IDS,
  MENSAGEM_SEED_BLOQUEADO,
  SEEDS_BLOCOS,
  semearEspacosDemo,
  type SeedBloco,
} from '../../scripts/seed-demo.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/artes-marciais/index.ts'
import { prepararBanco, type BancoTeste } from './preparar.ts'

const TABELAS_SEMEADAS = [
  'auth."user"',
  'privado.operadores_rahz',
  'public.espacos',
  'public.membros',
  'public.acessos_suporte',
  'public.pedidos_titular',
  'public.organizacoes',
  'public.locais',
  'public.grupos',
  'public.compromissos',
  'public.pessoas',
  'public.relacoes',
  'public.vinculos',
  'public.eventos',
  'public.links_acesso',
  'public.tarefas',
  'public.demo_marcacoes',
  'public.niveis',
  'public.progressoes',
  'public.criterios_nivel',
  'public.listas_elegibilidade',
  'public.listas_elegibilidade_itens',
  'public.presencas',
  'public.presencas_ligacoes',
  'public.contratos_equipe',
  'public.alocacoes',
  'public.termos',
  'public.termo_versoes',
  'public.aceites',
  'public.modelos_mensagem',
  'public.mensagens',
  'public.janelas_whatsapp',
  'public.preferencias_envio',
  'public.importacoes',
  'public.leituras_saude',
  'public.observacoes',
  'public.ofertas',
  'public.precos_oferta',
  'public.descontos',
  'public.assinaturas',
  'public.cobrancas',
  'public.cobranca_itens',
  'public.recebimentos',
  'public.acordos',
  'public.regras_periodo',
  'public.pausas',
  'public.contas_pagar',
  'public.pagamentos',
  'public.categorias',
  'public.lancamentos',
  'public.conexoes',
  'public.riscos',
  'public.riscos_financeiros',
  'public.respostas_saida',
  'public.receitas',
  'public.execucoes',
  'public.segmentos',
  'public.excecoes_local',
  'public.feriados_ignorados',
  'public.metas',
  'public.toques_acao',
  'public.pedidos_avaliacao',
  'public.avaliacoes',
  'public.eventos_espaco',
  'public.inscricoes',
  'public.contatos_recebidos',
  'public.oportunidades',
  'privado.avisos_recebidos',
  'privado.avisos_ignorados',
] as const

async function contarLinhasTabelas(banco: BancoTeste): Promise<Record<string, number>> {
  const contagens: Record<string, number> = {}
  for (const tabela of TABELAS_SEMEADAS) {
    const resultado = await banco.db.execute<{ total: number }>(
      sql.raw(`select count(*)::int as total from ${tabela}`),
    )
    contagens[tabela] = resultado.rows[0]!.total
  }
  return contagens
}

let banco: BancoTeste | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  await banco?.fechar()
  banco = undefined
})

it('CA2: recusa produção e ausência de AMBIENTE=teste na função exportada antes de gravar', async () => {
  banco = await prepararBanco()
  vi.stubEnv('AMBIENTE', 'producao')
  await expect(semearEspacosDemo(banco.db, { ambiente: 'teste' })).rejects.toThrow(
    MENSAGEM_SEED_BLOQUEADO,
  )

  vi.stubEnv('AMBIENTE', 'desenvolvimento')
  vi.stubEnv('NODE_ENV', 'development')
  await expect(semearEspacosDemo(banco.db)).rejects.toThrow(MENSAGEM_SEED_BLOQUEADO)

  expect(
    (await banco.db.execute(sql`select count(*)::int as total from public.membros`)).rows,
  ).toEqual([{ total: 0 }])
})

it('CA2: recusa CLI sem AMBIENTE=teste e em produção com "Seed bloqueado neste ambiente" sem vazar conexão nem e-mail', () => {
  const urlSentinela = ['postgres', '://', 'u', ':', 'p', '@banco.exemplo.invalid/judo'].join('')
  const emailSentinela = 'operador-sentinela@demo.example'

  const cenarios: Array<Record<string, string | undefined>> = [
    { PATH: process.env.PATH, DATABASE_URL: urlSentinela, SEED_EMAIL_OPERADOR: emailSentinela },
    {
      PATH: process.env.PATH,
      AMBIENTE: 'desenvolvimento',
      DATABASE_URL: urlSentinela,
      SEED_EMAIL_OPERADOR: emailSentinela,
    },
    {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      AMBIENTE: 'teste',
      DATABASE_URL: urlSentinela,
      SEED_EMAIL_OPERADOR: emailSentinela,
    },
    {
      PATH: process.env.PATH,
      AMBIENTE: 'producao',
      DATABASE_URL: urlSentinela,
      SEED_EMAIL_OPERADOR: emailSentinela,
    },
  ]

  for (const env of cenarios) {
    const execucao = spawnSync('node', ['scripts/seed-demo.ts'], { env, encoding: 'utf8' })
    expect(execucao.status).toBe(1)
    expect(execucao.stderr).toContain(MENSAGEM_SEED_BLOQUEADO)
    expect(execucao.stderr).not.toContain(urlSentinela)
    expect(execucao.stderr).not.toContain(emailSentinela)
    expect(execucao.stdout).not.toContain(urlSentinela)
    expect(execucao.stdout).not.toContain(emailSentinela)
  }
})

it('CA1: semeia "Judô Exemplo", espaço de isolamento, Rodolfo como equipe e operador rahz nos dois espaços', async () => {
  banco = await prepararBanco()
  const emailOperador = 'gustavo-demonstracao@operador.example'
  await semearEspacosDemo(banco.db, { emailOperador })

  const espacosLista = await banco.db.execute<{ id: string; nome: string }>(
    sql`select id, nome from public.espacos order by id`,
  )
  expect(espacosLista.rows).toEqual([
    { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo' },
    { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo' },
  ])

  const operadores = await banco.db.execute<{ usuario_id: string }>(
    sql`select usuario_id from privado.operadores_rahz order by usuario_id`,
  )
  expect(operadores.rows).toEqual([
    { usuario_id: DEMO_IDS.membroAmbos },
    { usuario_id: DEMO_IDS.operadorSuporte },
  ])

  const resultadoRahz = await banco.db.execute(sql`
    select m.usuario_id, m.espaco_id, m.papel, u.email from public.membros m
    join auth."user" u on u.id = m.usuario_id
    where m.papel = 'rahz' and not m.somente_suporte
    order by m.espaco_id
  `)
  expect(resultadoRahz.rows).toEqual([
    { usuario_id: DEMO_IDS.membroAmbos, espaco_id: DEMO_IDS.espacoA, papel: 'rahz', email: emailOperador },
    { usuario_id: DEMO_IDS.membroAmbos, espaco_id: DEMO_IDS.espacoB, papel: 'rahz', email: emailOperador },
  ])

  const equipe = await banco.db.execute<{ nome: string; papel: string; name: string }>(sql`
    select m.nome, m.papel, u.name
    from public.membros m
    join auth."user" u on u.id = m.usuario_id
    where m.usuario_id = ${DEMO_IDS.equipeA}::uuid
  `)
  expect(equipe.rows).toEqual([{ nome: 'Rodolfo', papel: 'equipe', name: 'Rodolfo' }])
})

it('CA3: rodar o seed 2 vezes não cria nenhum registro a mais em nenhuma tabela semeada', async () => {
  banco = await prepararBanco()
  const agora = new Date('2026-11-28T15:00:00.000Z')
  const emailOperador = 'gustavo-demonstracao@operador.example'

  await semearEspacosDemo(banco.db, { emailOperador, agora })
  const depoisPrimeira = await contarLinhasTabelas(banco)
  for (const tabela of TABELAS_SEMEADAS) {
    expect(depoisPrimeira[tabela]).toBeGreaterThan(0)
  }

  await semearEspacosDemo(banco.db, { emailOperador, agora })
  const depoisSegunda = await contarLinhasTabelas(banco)
  expect(depoisSegunda).toEqual(depoisPrimeira)
})

it('semeia sem erro com agora 400 dias antes da data real', async () => {
  banco = await prepararBanco()
  const agoraAntigo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000)

  await semearEspacosDemo(banco.db, { agora: agoraAntigo })

  const links = await banco.db.execute<{ id: string; prazo_valido: boolean }>(sql`
    select
      id::text as id,
      (expira_em > criado_em and expira_em <= criado_em + interval '90 days') as prazo_valido
    from public.links_acesso
    order by id
  `)
  expect(links.rows).toEqual([
    { id: DEMO_IDS.linkA, prazo_valido: true },
    { id: DEMO_IDS.linkB, prazo_valido: true },
  ])
})

it('CA4: aceita um bloco novo registrado só no teste sem mudar os arquivos dos outros blocos', async () => {
  banco = await prepararBanco()
  expect(SEEDS_BLOCOS.map((b) => b.nome)).toEqual(['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'equipe', 'documentos', 'comunicacao', 'dinheiro', 'integracoes', 'retencao', 'automacoes', 'gestao', 'reputacao', 'eventos', 'atendimento', 'vendas'])

  const execucoes: string[] = []
  const blocoExemplo: SeedBloco = {
    nome: 'bloco_exemplo_teste',
    async semear(tx, ctx) {
      execucoes.push(`semear:${ctx.emailOperador}`)
      // Confirma que roda dentro da mesma transação após os blocos anteriores já terem semeado os espaços.
      const espacosExistentes = await tx.execute<{ total: number }>(
        sql`select count(*)::int as total from public.espacos`,
      )
      expect(espacosExistentes.rows[0]?.total).toBe(2)
    },
    async semearDepois() {
      execucoes.push('semearDepois')
    },
  }

  await semearEspacosDemo(banco.db, { blocosExtras: [blocoExemplo] })
  expect(execucoes).toEqual([`semear:${DEMO_EMAILS.membroAmbos}`, 'semearDepois'])
  expect(SEEDS_BLOCOS.map((b) => b.nome)).toEqual(['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'equipe', 'documentos', 'comunicacao', 'dinheiro', 'integracoes', 'retencao', 'automacoes', 'gestao', 'reputacao', 'eventos', 'atendimento', 'vendas'])
})

it('semeia a configuração explícita do pacote e não redefine escolhas já salvas', async () => {
  banco = await prepararBanco()
  // Defaults futuros não devem trocar silenciosamente o pacote da demonstração.
  await banco.db.execute(sql`alter table public.espacos alter column pacote_id set default 'outro-pacote'`)
  await banco.db.execute(sql`alter table public.espacos alter column pacote_versao set default '2.0.0'`)
  await banco.db.execute(sql`alter table public.espacos alter column blocos_ligados set default array['nucleo']::text[]`)
  await semearEspacosDemo(banco.db)
  const configurados = await banco.db.execute(sql`select pacote_id, pacote_versao, blocos_ligados, marca from public.espacos order by id`)
  const esperado = {
    pacote_id: PACOTE_ARTES_MARCIAIS.id,
    pacote_versao: PACOTE_ARTES_MARCIAIS.versao,
    blocos_ligados: PACOTE_ARTES_MARCIAIS.blocos,
    marca: {},
  }
  expect(configurados.rows).toEqual([esperado, esperado])
  await banco.db.execute(sql`update public.espacos set pacote_versao = '1.1.0', blocos_ligados = array['nucleo', 'pessoas'],
    marca = '{"corPrincipal":"#123456","logo":"marca-demo","telefone":"+5500000000000"}'::jsonb where id = ${DEMO_IDS.espacoA}::uuid`)
  const antes = await banco.db.execute(sql`select * from public.espacos order by id`)
  await semearEspacosDemo(banco.db)
  expect((await banco.db.execute(sql`select * from public.espacos order by id`)).rows).toEqual(antes.rows)
})

it('não concede rahz em escola real nem aceita colisão de ID de espaço ou identidade do operador', async () => {
  banco = await prepararBanco()
  await banco.db.execute(sql`insert into public.espacos (id, nome) values (${DEMO_IDS.espacoA}::uuid, 'Escola sentinela não fictícia')`)
  await expect(semearEspacosDemo(banco.db)).rejects.toThrow('colisão')
  expect((await banco.db.execute(sql`select count(*)::int as total from public.membros`)).rows).toEqual([{ total: 0 }])
  expect((await banco.db.execute(sql`select count(*)::int as total from auth."user"`)).rows).toEqual([{ total: 0 }])
  await banco.db.execute(sql`delete from public.espacos`)
  await semearEspacosDemo(banco.db)
  await expect(semearEspacosDemo(banco.db, { emailOperador: DEMO_EMAILS.donoA })).rejects.toThrow('colisão')
  await expect(semearEspacosDemo(banco.db, { emailOperador: 'outro@operador.example' })).rejects.toThrow('colisão')
  const antes = await banco.db.execute(sql`select * from public.membros order by espaco_id, usuario_id`)
  await banco.db.execute(sql`insert into public.espacos (id, nome) values ('019a0000-0000-7000-8000-000000009999', 'Outra escola real sentinela')`)
  await semearEspacosDemo(banco.db)
  expect((await banco.db.execute(sql`select * from public.membros order by espaco_id, usuario_id`)).rows).toEqual(antes.rows)
})
