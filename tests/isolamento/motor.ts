import { vincularPessoasAlocadas } from '../banco/alocacoes-teste.ts'
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { lerConfigBancoProjeto } from '../../scripts/checar-tabelas.ts'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type ContextoLinkPublico,
  type ContextoSessao,
} from '../../src/servidor/transacao'
import type { BancoTeste } from '../banco/preparar'

const IDENTIFICADOR_SQL = /^[a-z_][a-z0-9_]*$/
// Tabelas cuja política RLS de SELECT é restrita a dono e rahz (equipe deve receber 0 linhas).
const TABELAS_LEITURA_RESTRITA_DONO = new Set(['conexoes', 'contas_pagar', 'contatos_recebidos', 'pagamentos', 'categorias', 'lancamentos', 'acessos_suporte', 'acordos', 'alocacoes', 'assinaturas', 'avaliacoes', 'cobranca_itens', 'cobrancas', 'contratos_equipe', 'descontos', 'importacoes', 'janelas_whatsapp', 'leituras_saude', 'listas_elegibilidade', 'listas_elegibilidade_itens', 'mensagens', 'metas', 'modelos_mensagem', 'ofertas', 'oportunidades', 'pausas', 'pedidos_avaliacao', 'pedidos_titular', 'precos_oferta', 'preferencias_envio', 'recebimentos', 'regras_periodo', 'respostas_saida', 'riscos', 'riscos_financeiros', 'receitas', 'execucoes', 'toques_acao'])

export interface TabelaIsolada {
  tabela: string
  colunaEspaco: string
  temColunaId: boolean
  podeInsert: boolean
  podeUpdate: boolean
  sistemaPodeSelect: boolean
  sistemaPodeInsert: boolean
  sistemaPodeUpdate: boolean
  publicoPodeSelect: boolean
  publicoPodeInsert: boolean
  publicoPodeUpdate: boolean
}

export interface CenarioIsolamento {
  espacoA: string
  espacoB: string
  donoA: ContextoSessao
  equipeA: ContextoSessao
  donoB: ContextoSessao
  membroAmbosAtivoA: ContextoSessao
  membroAmbosAtivoB: ContextoSessao
  publicoA: ContextoLinkPublico
  publicoB: ContextoLinkPublico
  // Link de um responsável do espaço A: a gravação de aceites pelo app_publico (DOC.2) só vale em nome dos dependentes dele.
  publicoResponsavelA?: ContextoLinkPublico
}

export interface ResultadoIsolamento {
  aprovado: boolean
  tabelasTestadas: string[]
  tabelasGravaveisTestadas: string[]
  tabelasSistemaTestadas: string[]
  tabelasSistemaGravaveisTestadas: string[]
  tabelasPublicoTestadas: string[]
  tabelasPublicoGravaveisTestadas: string[]
  violacoes: string[]
}

export const CENARIO_DEMO: CenarioIsolamento = {
  espacoA: DEMO_IDS.espacoA,
  espacoB: DEMO_IDS.espacoB,
  donoA: { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
  equipeA: { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' },
  donoB: { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' },
  membroAmbosAtivoA: { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
  membroAmbosAtivoB: { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' },
  publicoA: { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.pessoaA1 },
  publicoB: { espacoId: DEMO_IDS.espacoB, pessoaId: DEMO_IDS.pessoaB1 },
  publicoResponsavelA: { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.maeA, finalidade: 'aceite' },
}

export async function listarTabelasIsoladas(banco: BancoTeste): Promise<TabelaIsolada[]> {
  const { tabelaEspaco, colunaEspaco } = lerConfigBancoProjeto()
  const consulta = await banco.pglite.query<{
    tabela: string
    tem_coluna_espaco: boolean
    tem_coluna_id: boolean
    pode_insert: boolean
    pode_update: boolean
    sistema_pode_select: boolean
    sistema_pode_insert: boolean
    sistema_pode_update: boolean
    publico_pode_select: boolean
    publico_pode_insert: boolean
    publico_pode_update: boolean
  }>(
    `
    select
      c.relname as tabela,
      exists (
        select 1
        from pg_catalog.pg_attribute a
        where a.attrelid = c.oid
          and a.attname = $1
          and a.attnum > 0
          and not a.attisdropped
      ) as tem_coluna_espaco,
      exists (
        select 1
        from pg_catalog.pg_attribute a
        where a.attrelid = c.oid
          and a.attname = 'id'
          and a.attnum > 0
          and not a.attisdropped
      ) as tem_coluna_id,
      pg_catalog.has_table_privilege('app_usuario', c.oid, 'INSERT') as pode_insert,
      pg_catalog.has_table_privilege('app_usuario', c.oid, 'UPDATE') as pode_update,
      pg_catalog.has_table_privilege('app_sistema', c.oid, 'SELECT') as sistema_pode_select,
      pg_catalog.has_table_privilege('app_sistema', c.oid, 'INSERT') as sistema_pode_insert,
      pg_catalog.has_table_privilege('app_sistema', c.oid, 'UPDATE') as sistema_pode_update,
      pg_catalog.has_table_privilege('app_publico', c.oid, 'SELECT') as publico_pode_select,
      pg_catalog.has_table_privilege('app_publico', c.oid, 'INSERT') as publico_pode_insert,
      pg_catalog.has_table_privilege('app_publico', c.oid, 'UPDATE') as publico_pode_update
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
    order by c.relname
    `,
    [colunaEspaco],
  )

  const tabelas: TabelaIsolada[] = []
  for (const linha of consulta.rows) {
    if (!IDENTIFICADOR_SQL.test(linha.tabela)) {
      throw new Error(`Nome de tabela inesperado no catálogo: ${linha.tabela}`)
    }
    if (linha.tabela.toLowerCase() === tabelaEspaco.toLowerCase()) {
      tabelas.push({
        tabela: linha.tabela,
        colunaEspaco: 'id',
        temColunaId: linha.tem_coluna_id,
        podeInsert: linha.pode_insert,
        podeUpdate: linha.pode_update,
        sistemaPodeSelect: linha.sistema_pode_select,
        sistemaPodeInsert: linha.sistema_pode_insert,
        sistemaPodeUpdate: linha.sistema_pode_update,
        publicoPodeSelect: linha.publico_pode_select,
        publicoPodeInsert: linha.publico_pode_insert,
        publicoPodeUpdate: linha.publico_pode_update,
      })
    } else if (linha.tem_coluna_espaco) {
      tabelas.push({
        tabela: linha.tabela,
        colunaEspaco,
        temColunaId: linha.tem_coluna_id,
        podeInsert: linha.pode_insert,
        podeUpdate: linha.pode_update,
        sistemaPodeSelect: linha.sistema_pode_select,
        sistemaPodeInsert: linha.sistema_pode_insert,
        sistemaPodeUpdate: linha.sistema_pode_update,
        publicoPodeSelect: linha.publico_pode_select,
        publicoPodeInsert: linha.publico_pode_insert,
        publicoPodeUpdate: linha.publico_pode_update,
      })
    }
  }
  return tabelas
}

function selecionarEspacosDaTabela(item: TabelaIsolada) {
  return sql`select ${sql.identifier(item.colunaEspaco)} as espaco_id from public.${sql.identifier(item.tabela)}`
}

async function listarColunasInseriveis(banco: BancoTeste, tabela: string): Promise<string[]> {
  const res = await banco.pglite.query<{ nome: string }>(
    `
    select a.attname as nome
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = $1
      and a.attnum > 0
      and not a.attisdropped
      and a.attgenerated = ''
    order by a.attnum
    `,
    [tabela],
  )
  for (const linha of res.rows) {
    if (!IDENTIFICADOR_SQL.test(linha.nome)) {
      throw new Error(`Nome de coluna inesperado no catálogo: ${tabela}.${linha.nome}`)
    }
  }
  return res.rows.map((r) => r.nome)
}

interface AmostraLinha {
  id: string
  dados: Record<string, unknown>
}

async function obterAmostraLinha(
  banco: BancoTeste,
  item: TabelaIsolada,
  espacoId: string,
): Promise<AmostraLinha | undefined> {
  const res = await banco.db.execute<{ id: string; dados: Record<string, unknown> }>(
    sql`
      select t.id::text as id, pg_catalog.to_jsonb(t) as dados
      from public.${sql.identifier(item.tabela)} t
      where t.${sql.identifier(item.colunaEspaco)} = ${espacoId}::uuid
      order by t.id
      limit 1
    `,
  )
  return res.rows[0]
}

async function contarLinhasPorEspaco(
  banco: BancoTeste,
  item: TabelaIsolada,
  espacoId: string,
): Promise<number> {
  const res = await banco.db.execute<{ total: string }>(
    sql`
      select count(*)::text as total
      from public.${sql.identifier(item.tabela)}
      where ${sql.identifier(item.colunaEspaco)} = ${espacoId}::uuid
    `,
  )
  return Number(res.rows[0]?.total ?? 0)
}

async function lerLinhaPorId(
  banco: BancoTeste,
  item: TabelaIsolada,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const res = await banco.db.execute<{ dados: Record<string, unknown> }>(
    sql`
      select pg_catalog.to_jsonb(t) as dados
      from public.${sql.identifier(item.tabela)} t
      where t.id = ${id}::uuid
    `,
  )
  return res.rows[0]?.dados
}

function montarInsertClonado(tabela: string, colunas: string[], cloneJson: string) {
  // Registros de saúde exigem o momento da própria transação, nunca o momento clonado do seed.
  const valores = sql.join(colunas.map((c) =>
    (tabela === 'observacoes' && c === 'criado_em') || (tabela === 'leituras_saude' && c === 'lido_em')
      ? sql`pg_catalog.now()` : sql.identifier(c)), sql`, `)
  const listaColunas = sql.join(
    colunas.map((c) => sql.identifier(c)),
    sql`, `,
  )
  return sql`
    insert into public.${sql.identifier(tabela)} (${listaColunas})
    select ${valores}
    from pg_catalog.jsonb_populate_record(null::public.${sql.identifier(tabela)}, ${cloneJson}::jsonb)
  `
}

interface ColunaUnicaPorEspaco {
  nome: string
  tipo: 'text' | 'date'
}

// Descobre colunas text ou date que participam de índice único composto com espaco_id (ex.: chave_idempotencia, dia)
// ou hash criptográfico único global (token_hash), preservando a detecção de 23505 em colunas globais comuns.
async function listarColunasUnicasPorEspaco(
  banco: BancoTeste,
  tabela: string,
  colunaEspaco: string,
): Promise<ColunaUnicaPorEspaco[]> {
  const res = await banco.pglite.query<{ nome: string; tipo_pg: string }>(
    `
    select distinct a.attname as nome, ty.typname as tipo_pg
    from pg_catalog.pg_index i
    join pg_catalog.pg_class c on c.oid = i.indrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a
      on a.attrelid = c.oid
      and a.attnum = any(i.indkey)
    join pg_catalog.pg_type ty on ty.oid = a.atttypid
    where n.nspname = 'public'
      and c.relname = $1
      and i.indisunique
      and not i.indisprimary
      and a.attname <> $2
      and a.attname <> 'id'
      and ty.typname in ('text', 'varchar', 'bpchar', 'date')
      and (
        a.attname = 'token_hash'
        or exists (
          select 1
          from pg_catalog.pg_attribute a_esp
          where a_esp.attrelid = c.oid
            and a_esp.attname = $2
            and a_esp.attnum = any(i.indkey)
        )
      )
    order by a.attname
    `,
    [tabela, colunaEspaco],
  )
  return res.rows.map((r) => ({
    nome: r.nome,
    tipo: r.tipo_pg === 'date' ? 'date' : 'text',
  }))
}

function deslocarDataIsoIsolamento(dataIso: string, dias: number): string {
  const [ano, mes, dia] = dataIso.split('-').map(Number)
  if (!ano || !mes || !dia) return dataIso
  const d = new Date(Date.UTC(ano, mes - 1, dia + dias))
  const a = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${dd}`
}

function clonarDadosLinha(
  original: Record<string, unknown>,
  colunaEspaco: string,
  espacoDestino: string,
  colunasUnicas: ColunaUnicaPorEspaco[],
): string {
  const copia: Record<string, unknown> = {
    ...original,
    id: gerarId(),
    [colunaEspaco]: espacoDestino,
  }
  const sufixo = gerarId()
  for (const coluna of colunasUnicas) {
    const atual = copia[coluna.nome]
    if (typeof atual !== 'string') continue
    if (coluna.tipo === 'date') {
      // Em cobranca_itens, competencia exige sempre o primeiro dia do mês (CHECK extract(day from competencia) = 1).
      if (coluna.nome === 'competencia') {
        const [anoStr, mesStr] = atual.split('-')
        const ano = Number(anoStr)
        if (ano && mesStr) {
          copia[coluna.nome] = `${String(ano + 3).padStart(4, '0')}-${mesStr}-01`
        } else {
          copia[coluna.nome] = '2099-01-01'
        }
      } else {
        copia[coluna.nome] = deslocarDataIsoIsolamento(atual, 1095)
      }
    } else {
      copia[coluna.nome] = /^[0-9a-f]{64}$/.test(atual)
        ? createHash('sha256').update(`${atual}:${sufixo}`).digest('hex')
        : `${atual.slice(0, 60)}:iso:${sufixo}`
    }
  }
  return JSON.stringify(copia)
}

interface ExecutorEscritaIsolamento {
  rotulo: string
  podeInsert: boolean
  podeUpdate: boolean
  executarNoEspacoA: <T>(fn: (tx: Parameters<Parameters<BancoTeste['db']['transaction']>[0]>[0]) => Promise<T>) => Promise<T>
}

async function verificarEscritaTabela(
  banco: BancoTeste,
  item: TabelaIsolada,
  cenario: CenarioIsolamento,
  executor: ExecutorEscritaIsolamento,
  violacoes: string[],
): Promise<void> {
  if (!item.temColunaId) {
    violacoes.push(`${item.tabela}: tabela gravável por ${executor.rotulo} sem coluna id para verificação de escrita`)
    return
  }

  const colunas = await listarColunasInseriveis(banco, item.tabela)
  const colunasUnicas = await listarColunasUnicasPorEspaco(banco, item.tabela, item.colunaEspaco)
  const amostraA = await obterAmostraLinha(banco, item, cenario.espacoA)
  const amostraB = await obterAmostraLinha(banco, item, cenario.espacoB)
  if (!amostraA || !amostraB) {
    violacoes.push(`${item.tabela}: fixture sem amostra de A ou B para teste de escrita (${executor.rotulo})`)
    return
  }

  if (executor.podeInsert) {
    const totalAAntes = await contarLinhasPorEspaco(banco, item, cenario.espacoA)
    let dadosBaseA = amostraA.dados
    if (item.tabela === 'relacoes') {
      // Escolhe um par livre de pessoas no espaço A para o controle positivo não colidir com o índice único do par.
      const parLivre = await banco.db.execute<{ pessoa_id: string; relacionada_id: string }>(sql`
        select p1.id::text as pessoa_id, p2.id::text as relacionada_id
        from public.pessoas p1
        join public.pessoas p2
          on p2.espaco_id = p1.espaco_id
          and p2.id <> p1.id
        where p1.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1
            from public.relacoes r
            where r.espaco_id = p1.espaco_id
              and least(r.pessoa_id, r.relacionada_id) = least(p1.id, p2.id)
              and greatest(r.pessoa_id, r.relacionada_id) = greatest(p1.id, p2.id)
          )
        order by p1.id, p2.id
        limit 1
      `)
      const livre = parLivre.rows[0]
      if (livre) {
        dadosBaseA = {
          ...amostraA.dados,
          pessoa_id: livre.pessoa_id,
          relacionada_id: livre.relacionada_id,
          contato_principal: false,
          financeiro: false,
        }
      }
    } else if (item.tabela === 'vinculos') {
      // Escolhe uma pessoa sem vínculo aberto no mesmo grupo de A para não colidir com o índice único parcial.
      const livre = await banco.db.execute<{ pessoa_id: string; grupo_id: string; local_id: string }>(sql`
        select p.id::text as pessoa_id, g.id::text as grupo_id, g.local_id::text as local_id
        from public.pessoas p
        join public.grupos g on g.espaco_id = p.espaco_id
        where p.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1
            from public.vinculos v
            where v.espaco_id = p.espaco_id
              and v.pessoa_id = p.id
              and v.grupo_id = g.id
              and v.fim_em is null
          )
        order by p.id, g.id
        limit 1
      `)
      const candidato = livre.rows[0]
      if (candidato) {
        dadosBaseA = {
          ...amostraA.dados,
          pessoa_id: candidato.pessoa_id,
          grupo_id: candidato.grupo_id,
          local_id: candidato.local_id,
          fim_em: null,
          motivo_saida: null,
          observacao_saida: null,
        }
      }
    } else if (item.tabela === 'aceites') {
      // Escolhe um dependente do mesmo responsável ainda sem aceite nessa versão, para não colidir com a UNIQUE.
      const livre = await banco.db.execute<{ pessoa_id: string }>(sql`
        select r.pessoa_id::text as pessoa_id
        from public.relacoes r
        where r.espaco_id = ${cenario.espacoA}::uuid
          and r.relacionada_id = ${String(amostraA.dados.aceito_por)}::uuid
          and not exists (
            select 1
            from public.aceites a
            where a.espaco_id = r.espaco_id
              and a.termo_versao_id = ${String(amostraA.dados.termo_versao_id)}::uuid
              and a.em_nome_de = r.pessoa_id
              and a.aceito_por = r.relacionada_id
          )
        order by r.pessoa_id
        limit 1
      `)
      const candidato = livre.rows[0]
      if (candidato) dadosBaseA = { ...amostraA.dados, em_nome_de: candidato.pessoa_id }
    } else if (item.tabela === 'termo_versoes') {
      // Número de versão livre para não colidir com a UNIQUE (espaco_id, termo_id, versao).
      dadosBaseA = { ...amostraA.dados, versao: Number(amostraA.dados.versao) + 1000 }
    } else if (item.tabela === 'alocacoes') {
      // Período anterior e contíguo ao seed, sem sobreposição nem contrato descoberto.
      dadosBaseA = { ...amostraA.dados, inicio_em: '2026-01-10', fim_em: '2026-01-11' }
    } else if (item.tabela === 'contratos_equipe') {
      // Usa contrato já encerrado no controle positivo para não colidir com índices únicos parciais de contrato aberto.
      dadosBaseA = {
        ...amostraA.dados,
        fim_em: amostraA.dados.inicio_em,
      }
    } else if (item.tabela === 'assinaturas') {
      // Usa assinatura já encerrada no controle positivo para não colidir com o índice único parcial de assinatura aberta por vínculo.
      dadosBaseA = {
        ...amostraA.dados,
        fim_em: amostraA.dados.inicio_em,
      }
    } else if (item.tabela === 'cobrancas') {
      // Garante id_externo distinto para não colidir com o índice único parcial cobrancas_espaco_id_externo_uidx.
      dadosBaseA = {
        ...amostraA.dados,
        id_externo: amostraA.dados.id_externo ? `iso-${gerarId()}` : null,
      }
    } else if (item.tabela === 'riscos' || item.tabela === 'riscos_financeiros') {
      // Uma linha por pessoa: o clone usa alguém do espaço que ainda não tem cálculo.
      const livre = await banco.db.execute<{ id: string }>(sql`
        select p.id from public.pessoas p
        where p.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1 from public.${sql.identifier(item.tabela)} r where r.espaco_id = p.espaco_id and r.pessoa_id = p.id
          )
        order by p.id limit 1
      `)
      dadosBaseA = { ...amostraA.dados, pessoa_id: livre.rows[0]!.id }
    } else if (item.tabela === 'criterios_nivel') {
      // Um critério por nível: o clone usa um nível do espaço que ainda não tem.
      const livre = await banco.db.execute<{ id: string }>(sql`
        select n.id from public.niveis n
        where n.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1 from public.criterios_nivel c where c.espaco_id = n.espaco_id and c.nivel_id = n.id
          )
        order by n.id limit 1
      `)
      dadosBaseA = { ...amostraA.dados, nivel_id: livre.rows[0]!.id }
    } else if (item.tabela === 'listas_elegibilidade_itens') {
      // Uma linha por pessoa em cada lista: o clone usa alguém do espaço que ainda não está nela.
      const livre = await banco.db.execute<{ id: string }>(sql`
        select p.id from public.pessoas p
        where p.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1 from public.listas_elegibilidade_itens i
            where i.espaco_id = p.espaco_id and i.lista_id = ${String(amostraA.dados.lista_id)}::uuid and i.pessoa_id = p.id
          )
        order by p.id limit 1
      `)
      dadosBaseA = { ...amostraA.dados, pessoa_id: livre.rows[0]!.id }
    } else if (item.tabela === 'oportunidades') {
      // Um interessado aberto por telefone e nome: o clone é de outra criança, com o telefone válido da amostra.
      dadosBaseA = { ...amostraA.dados, crianca_nome: 'Clone Isolamento' }
    } else if (item.tabela === 'inscricoes') {
      // Uma inscrição por pessoa em cada evento: o clone usa alguém do espaço que ainda não está nele.
      const livre = await banco.db.execute<{ id: string }>(sql`
        select p.id from public.pessoas p
        where p.espaco_id = ${cenario.espacoA}::uuid
          and not exists (
            select 1 from public.inscricoes i
            where i.espaco_id = p.espaco_id and i.evento_id = ${String(amostraA.dados.evento_id)}::uuid and i.pessoa_id = p.id
          )
        order by p.id limit 1
      `)
      dadosBaseA = { ...amostraA.dados, pessoa_id: livre.rows[0]!.id }
    } else if (item.tabela === 'contas_pagar') {
      dadosBaseA = { ...amostraA.dados, recorrencia_origem_id: null }
    } else if (item.tabela === 'pagamentos') {
      const conta = await banco.db.execute<{ id: string }>(sql`select id from public.contas_pagar c where c.espaco_id = ${cenario.espacoA}::uuid and not exists (select 1 from public.pagamentos p where p.espaco_id = c.espaco_id and p.conta_id = c.id) order by c.id limit 1`)
      dadosBaseA = { ...amostraA.dados, conta_id: conta.rows[0]!.id }
    } else if (item.tabela === 'categorias') {
      dadosBaseA = { ...amostraA.dados, nome: `Categoria ${gerarId()}`, chave_pacote: null }
    } else if (item.tabela === 'janelas_whatsapp') {
      dadosBaseA = { ...amostraA.dados, telefone: '+5521900000199' }
    } else if (item.tabela === 'preferencias_envio') {
      // Uma linha por pessoa e tipo no espaço: escolhe um tipo ainda livre para a mesma pessoa no espaço A.
      const usados = await banco.db.execute<{ tipo: string }>(sql`
        select tipo from public.preferencias_envio
        where espaco_id = ${cenario.espacoA}::uuid and pessoa_id = ${String(amostraA.dados.pessoa_id)}::uuid
      `)
      const existentes = new Set(usados.rows.map((r) => r.tipo))
      const tipoLivre = ['aniversario', 'cuidado', 'avisos', 'lembretes_pagamento', 'avaliacao'].find(
        (t) => !existentes.has(t),
      )
      if (tipoLivre) {
        dadosBaseA = { ...amostraA.dados, tipo: tipoLivre }
      }
    } else if (item.tabela === 'segmentos') {
      dadosBaseA = { ...amostraA.dados, nome: `Lista ${gerarId()}` }
    } else if (item.tabela === 'precos_oferta') {
      // Data estritamente posterior à maior vigência da oferta para não colidir com a UNIQUE (espaco_id, oferta_id, vale_desde).
      const proxima = await banco.db.execute<{ vale_desde: string }>(sql`
        select to_char(max(vale_desde) + 1, 'YYYY-MM-DD') as vale_desde
        from public.precos_oferta
        where espaco_id = ${cenario.espacoA}::uuid
          and oferta_id = ${String(amostraA.dados.oferta_id)}::uuid
      `)
      const livre = proxima.rows[0]?.vale_desde
      if (livre) {
        dadosBaseA = { ...amostraA.dados, vale_desde: livre }
      }
    }
    const presencaVisitanteTemporariaId =
      item.tabela === 'presencas_ligacoes' ? gerarId() : null
    if (presencaVisitanteTemporariaId) {
      dadosBaseA = {
        ...dadosBaseA,
        presenca_id: presencaVisitanteTemporariaId,
      }
    }
    const vinculoSaidaTemporarioId =
      item.tabela === 'respostas_saida' ? gerarId() : null
    if (vinculoSaidaTemporarioId) {
      await banco.db.execute(sql`
        insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
        values (
          ${vinculoSaidaTemporarioId}::uuid,
          ${cenario.espacoA}::uuid,
          ${cenario.publicoA.pessoaId}::uuid,
          ${DEMO_IDS.grupoA}::uuid,
          ${DEMO_IDS.localColegioX}::uuid,
          '2025-01-10',
          '2025-02-10',
          'horario'
        )
      `)
      dadosBaseA = {
        ...dadosBaseA,
        vinculo_id: vinculoSaidaTemporarioId,
        pessoa_id: cenario.publicoA.pessoaId,
      }
    }
    const pedidoAvaliacaoTemporarioId =
      item.tabela === 'avaliacoes' ? gerarId() : null
    if (pedidoAvaliacaoTemporarioId) {
      await banco.db.execute(sql`
        insert into public.pedidos_avaliacao (id, espaco_id, pessoa_id, motivo, canal, link_id)
        values (
          ${pedidoAvaliacaoTemporarioId}::uuid,
          ${cenario.espacoA}::uuid,
          ${cenario.publicoA.pessoaId}::uuid,
          'manual',
          'link',
          null
        )
      `)
      dadosBaseA = {
        ...dadosBaseA,
        pedido_id: pedidoAvaliacaoTemporarioId,
        pessoa_id: cenario.publicoA.pessoaId,
        clicou_google: false,
        clicou_google_em: null,
        clique_token_hash: null,
      }
    }
    const cloneBrutoA = clonarDadosLinha(dadosBaseA, item.colunaEspaco, cenario.espacoA, colunasUnicas)
    // Em termos, o tipo entra no índice único parcial e no CHECK: "outro" fica fora do índice e passa no CHECK.
    // Em modelos_mensagem, chave exige snake_case sem hífen nem dois-pontos (CHECK + UNIQUE).
    const cloneA = item.tabela === 'contas_pagar' || item.tabela === 'pagamentos' || item.tabela === 'janelas_whatsapp' || item.tabela === 'oportunidades' || item.tabela === 'preferencias_envio'
      ? JSON.stringify({ ...dadosBaseA, id: gerarId() })
      : item.tabela === 'pedidos_avaliacao'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoA), link_id: null })
      : item.tabela === 'conexoes'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoA), tipo: amostraA.dados.tipo, situacao: 'inativa' })
      : item.tabela === 'metas'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoA), indicador_id: amostraA.dados.indicador_id, ativa: false })
      : item.tabela === 'categorias'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoA), tipo: amostraA.dados.tipo, nome: dadosBaseA.nome, chave_pacote: null })
        : item.tabela === 'termos'
          ? JSON.stringify({ ...JSON.parse(cloneBrutoA), tipo: 'outro' })
          : item.tabela === 'modelos_mensagem'
            ? JSON.stringify({ ...JSON.parse(cloneBrutoA), chave: `iso_${gerarId().replace(/-/g, '')}` })
            : item.tabela === 'receitas'
              ? JSON.stringify({ ...JSON.parse(cloneBrutoA), chave: `iso.${gerarId().replace(/-/g, '')}` })
              : item.tabela === 'execucoes'
                ? JSON.stringify({ ...dadosBaseA, id: gerarId(), chave_idempotencia: `evento:${gerarId()}` })
                : cloneBrutoA

    // Controle positivo: insert no próprio espaço A precisa funcionar (e é desfeito por savepoint).
    try {
      await executor.executarNoEspacoA(async (tx) => {
        await tx.execute(sql`savepoint controle_positivo_insert`)
        if (presencaVisitanteTemporariaId) {
          await tx.execute(sql`
            insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, nome_visitante, situacao, marcado_em)
            values (
              ${presencaVisitanteTemporariaId}::uuid,
              ${cenario.espacoA}::uuid,
              ${DEMO_IDS.aulaPassadaA}::uuid,
              null,
              'Visitante Isolamento',
              'visitante',
              pg_catalog.now()
            )
          `)
        }
        await tx.execute(montarInsertClonado(item.tabela, colunas, cloneA))
        await tx.execute(sql`rollback to savepoint controle_positivo_insert`)
        await tx.execute(sql`release savepoint controle_positivo_insert`)
      })
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro) ?? 'desconhecido'
      violacoes.push(
        `${item.tabela}: controle positivo de INSERT (${executor.rotulo}) no próprio espaço A falhou (erro=${codigo})`,
      )
    } finally {
      if (vinculoSaidaTemporarioId) {
        await banco.db.execute(sql`
          delete from public.vinculos
          where espaco_id = ${cenario.espacoA}::uuid
            and id = ${vinculoSaidaTemporarioId}::uuid
        `)
      }
      if (pedidoAvaliacaoTemporarioId) {
        await banco.db.execute(sql`
          delete from public.pedidos_avaliacao
          where espaco_id = ${cenario.espacoA}::uuid
            and id = ${pedidoAvaliacaoTemporarioId}::uuid
        `)
      }
    }

    const totalADepois = await contarLinhasPorEspaco(banco, item, cenario.espacoA)
    if (totalADepois !== totalAAntes) {
      violacoes.push(
        `${item.tabela}: controle positivo de INSERT (${executor.rotulo}) não reverteu corretamente (antes=${totalAAntes}, depois=${totalADepois})`,
      )
    }

    // Tentativa de INSERT no espaço B a partir de A: só 42501 prova bloqueio de RLS.
    const totalBAntes = await contarLinhasPorEspaco(banco, item, cenario.espacoB)
    const cloneBrutoB = clonarDadosLinha(amostraB.dados, item.colunaEspaco, cenario.espacoB, colunasUnicas)
    const cloneB = item.tabela === 'conexoes'
      ? JSON.stringify({ ...JSON.parse(cloneBrutoB), tipo: amostraB.dados.tipo, situacao: 'inativa' })
      : item.tabela === 'preferencias_envio'
        ? JSON.stringify({ ...amostraB.dados, id: gerarId(), tipo: 'aniversario' })
      : item.tabela === 'oportunidades'
        ? JSON.stringify({ ...amostraB.dados, id: gerarId(), crianca_nome: 'Clone Isolamento' })
      : item.tabela === 'pedidos_avaliacao'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoB), link_id: null })
      : item.tabela === 'metas'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoB), indicador_id: amostraB.dados.indicador_id, ativa: false })
      : item.tabela === 'modelos_mensagem'
        ? JSON.stringify({ ...JSON.parse(cloneBrutoB), chave: `iso_${gerarId().replace(/-/g, '')}` })
        : item.tabela === 'receitas'
          ? JSON.stringify({ ...JSON.parse(cloneBrutoB), chave: `iso.${gerarId().replace(/-/g, '')}` })
          : cloneBrutoB
    let erroInsertB: unknown
    let inseriuEmB = false
    try {
      await executor.executarNoEspacoA(async (tx) => {
        await tx.execute(montarInsertClonado(item.tabela, colunas, cloneB))
        inseriuEmB = true
      })
    } catch (erro) {
      erroInsertB = erro
    }

    if (inseriuEmB) {
      violacoes.push(`${item.tabela}: ${executor.rotulo} com espaço A conseguiu fazer INSERT no espaço B`)
    } else {
      const codigo = extrairCodigoErroBanco(erroInsertB)
      if (codigo !== '42501') {
        violacoes.push(
          `${item.tabela}: INSERT cruzado (${executor.rotulo}) no espaço B falhou com erro inesperado (${codigo ?? 'desconhecido'}) em vez de 42501`,
        )
      }
    }

    const totalBDepois = await contarLinhasPorEspaco(banco, item, cenario.espacoB)
    if (totalBDepois !== totalBAntes) {
      violacoes.push(
        `${item.tabela}: quantidade de linhas do espaço B mudou após tentativa de INSERT cruzado (${executor.rotulo}, antes=${totalBAntes}, depois=${totalBDepois})`,
      )
    }
  }

  if (executor.podeUpdate) {
    // Controle positivo de UPDATE na própria linha de A (revertido por savepoint).
    try {
      let linhasAtualizadas = 0
      await executor.executarNoEspacoA(async (tx) => {
        await tx.execute(sql`savepoint controle_positivo_update`)
        const res = await tx.execute<{ id: string }>(
          sql`
            update public.${sql.identifier(item.tabela)}
            set ${sql.identifier(item.colunaEspaco)} = ${sql.identifier(item.colunaEspaco)}
            where id = ${amostraA.id}::uuid
            returning id::text as id
          `,
        )
        linhasAtualizadas = res.rows.length
        await tx.execute(sql`rollback to savepoint controle_positivo_update`)
        await tx.execute(sql`release savepoint controle_positivo_update`)
      })
      if (linhasAtualizadas !== 1) {
        violacoes.push(
          `${item.tabela}: controle positivo de UPDATE (${executor.rotulo}) na linha de A atingiu ${linhasAtualizadas} linha(s) (esperado 1)`,
        )
      }
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro) ?? 'desconhecido'
      violacoes.push(
        `${item.tabela}: controle positivo de UPDATE (${executor.rotulo}) na linha de A falhou (erro=${codigo})`,
      )
    }

    // UPDATE tentando trocar espaco_id da linha de A para B: só 42501 prova bloqueio.
    let erroTrocaEspaco: unknown
    let trocouEspaco = false
    try {
      await executor.executarNoEspacoA(async (tx) => {
        const res = await tx.execute<{ id: string }>(
          sql`
            update public.${sql.identifier(item.tabela)}
            set ${sql.identifier(item.colunaEspaco)} = ${cenario.espacoB}::uuid
            where id = ${amostraA.id}::uuid
            returning id::text as id
          `,
        )
        if (res.rows.length > 0) {
          trocouEspaco = true
        }
      })
    } catch (erro) {
      erroTrocaEspaco = erro
    }

    if (trocouEspaco) {
      violacoes.push(`${item.tabela}: ${executor.rotulo} conseguiu trocar espaco_id da linha de A para B`)
    } else {
      const codigo = extrairCodigoErroBanco(erroTrocaEspaco)
      if (codigo !== '42501') {
        violacoes.push(
          `${item.tabela}: UPDATE trocando espaco_id (${executor.rotulo}) de A para B falhou com erro inesperado (${codigo ?? 'desconhecido'}) em vez de 42501`,
        )
      }
    }

    const linhaADepois = await lerLinhaPorId(banco, item, amostraA.id)
    if (!linhaADepois || linhaADepois[item.colunaEspaco] !== cenario.espacoA) {
      violacoes.push(`${item.tabela}: linha de A deixou de pertencer ao espaço A após tentativa de troca de espaco_id (${executor.rotulo})`)
    }

    // UPDATE mirando linha do espaço B: precisa afetar 0 linhas (ou 42501) e manter B inalterada.
    const linhaBAntesJson = JSON.stringify(amostraB.dados)
    let erroUpdateB: unknown
    let atingiuLinhaB = false
    try {
      await executor.executarNoEspacoA(async (tx) => {
        const res = await tx.execute<{ id: string }>(
          sql`
            update public.${sql.identifier(item.tabela)}
            set ${sql.identifier(item.colunaEspaco)} = ${sql.identifier(item.colunaEspaco)}
            where id = ${amostraB.id}::uuid
            returning id::text as id
          `,
        )
        if (res.rows.length > 0) {
          atingiuLinhaB = true
        }
      })
    } catch (erro) {
      erroUpdateB = erro
    }

    if (atingiuLinhaB) {
      violacoes.push(`${item.tabela}: ${executor.rotulo} conseguiu executar UPDATE em linha do espaço B`)
    } else if (erroUpdateB !== undefined) {
      const codigo = extrairCodigoErroBanco(erroUpdateB)
      if (codigo !== '42501') {
        violacoes.push(
          `${item.tabela}: UPDATE em linha do espaço B (${executor.rotulo}) falhou com erro inesperado (${codigo ?? 'desconhecido'})`,
        )
      }
    }

    const linhaBDepois = await lerLinhaPorId(banco, item, amostraB.id)
    if (!linhaBDepois || JSON.stringify(linhaBDepois) !== linhaBAntesJson) {
      violacoes.push(`${item.tabela}: linha do espaço B foi alterada após tentativa de UPDATE (${executor.rotulo})`)
    }
  }
}

export async function verificarIsolamento(
  banco: BancoTeste,
  cenario: CenarioIsolamento = CENARIO_DEMO,
): Promise<ResultadoIsolamento> {
  await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2])

  const tabelas = await listarTabelasIsoladas(banco)
  const violacoes: string[] = []
  const tabelasGravaveisTestadas: string[] = []
  const tabelasSistemaTestadas: string[] = []
  const tabelasSistemaGravaveisTestadas: string[] = []
  const tabelasPublicoTestadas: string[] = []
  const tabelasPublicoGravaveisTestadas: string[] = []

  const perfis: Array<{ nome: string; contexto: ContextoSessao; esperado: string; proibido: string }> = [
    { nome: 'dono do espaço A', contexto: cenario.donoA, esperado: cenario.espacoA, proibido: cenario.espacoB },
    { nome: 'equipe do espaço A', contexto: cenario.equipeA, esperado: cenario.espacoA, proibido: cenario.espacoB },
    { nome: 'dono do espaço B', contexto: cenario.donoB, esperado: cenario.espacoB, proibido: cenario.espacoA },
    { nome: 'membro dos dois com A ativo', contexto: cenario.membroAmbosAtivoA, esperado: cenario.espacoA, proibido: cenario.espacoB },
    { nome: 'membro dos dois com B ativo', contexto: cenario.membroAmbosAtivoB, esperado: cenario.espacoB, proibido: cenario.espacoA },
  ]

  for (const item of tabelas) {
    const todas = await banco.db.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
    const totalA = todas.rows.filter((r) => r.espaco_id === cenario.espacoA).length
    const totalB = todas.rows.filter((r) => r.espaco_id === cenario.espacoB).length
    if (totalA === 0 || totalB === 0) {
      violacoes.push(`${item.tabela}: fixture incompleta (A=${totalA}, B=${totalB})`)
      continue
    }

    for (const perfil of perfis) {
      const linhas = await comTransacaoNoBanco(banco.db, perfil.contexto, async (tx) => {
        const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
        return res.rows
      })
      const doEsperado = linhas.filter((r) => r.espaco_id === perfil.esperado).length
      const doProibido = linhas.filter((r) => r.espaco_id === perfil.proibido).length
      const deOutros = linhas.filter((r) => r.espaco_id !== perfil.esperado).length

      if ((TABELAS_LEITURA_RESTRITA_DONO.has(item.tabela) && perfil.contexto.papel === 'equipe') || (item.tabela === 'pedidos_titular' && perfil.contexto.papel !== 'dono')) {
        if (linhas.length > 0) {
          violacoes.push(
            `${item.tabela}: ${perfil.nome} enxergou ${linhas.length} linha(s) em tabela restrita a dono e rahz`,
          )
        }
        continue
      }

      if (doEsperado === 0) {
        violacoes.push(`${item.tabela}: ${perfil.nome} recebeu zero linhas do espaço esperado`)
      }
      if (doProibido > 0 || deOutros > 0) {
        violacoes.push(`${item.tabela}: ${perfil.nome} enxergou ${doProibido} linha(s) de outro espaço`)
      }
    }

    // Fora de comTransacao: como app_usuario sem app.usuario_id nem app.espaco_id.
    const semSessao = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
      return res.rows
    })
    if (semSessao.length > 0) {
      violacoes.push(`${item.tabela}: consulta como app_usuario sem sessão devolveu ${semSessao.length} linha(s)`)
    }

    // Usuário só de A tentando ativar B na sessão não pode ver nada de B nem de A.
    const espacoAlheio = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: cenario.donoA.usuarioId, espacoId: cenario.espacoB, papel: 'dono' },
      async (tx) => {
        const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
        return res.rows
      },
    )
    if (espacoAlheio.length > 0) {
      violacoes.push(`${item.tabela}: dono de A com espaço ativo B enxergou ${espacoAlheio.length} linha(s)`)
    }

    if (item.colunaEspaco !== 'id' && (item.podeInsert || item.podeUpdate)) {
      tabelasGravaveisTestadas.push(item.tabela)
      await verificarEscritaTabela(
        banco,
        item,
        cenario,
        {
          rotulo: 'app_usuario',
          podeInsert: item.podeInsert,
          podeUpdate: item.podeUpdate,
          executarNoEspacoA: (fn) => comTransacaoNoBanco(banco.db, cenario.donoA, fn),
        },
        violacoes,
      )
    }

    // Isolamento de app_sistema em todas as tabelas do public onde ele tem permissão (descobertas pelo catálogo).
    if (item.colunaEspaco !== 'id' && (item.sistemaPodeSelect || item.sistemaPodeInsert || item.sistemaPodeUpdate)) {
      tabelasSistemaTestadas.push(item.tabela)

      if (item.sistemaPodeSelect) {
        const perfisSistema = [
          { nome: 'app_sistema com espaço A', espacoId: cenario.espacoA, proibido: cenario.espacoB },
          { nome: 'app_sistema com espaço B', espacoId: cenario.espacoB, proibido: cenario.espacoA },
        ]
        for (const perfilSistema of perfisSistema) {
          const linhas = await comTransacaoSistemaNoBanco(banco.db, perfilSistema.espacoId, async (tx) => {
            const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
            return res.rows
          })
          const doEsperado = linhas.filter((r) => r.espaco_id === perfilSistema.espacoId).length
          const doProibido = linhas.filter((r) => r.espaco_id === perfilSistema.proibido).length
          const deOutros = linhas.filter((r) => r.espaco_id !== perfilSistema.espacoId).length

          if (doEsperado === 0) {
            violacoes.push(`${item.tabela}: ${perfilSistema.nome} recebeu zero linhas do espaço esperado`)
          }
          if (doProibido > 0 || deOutros > 0) {
            violacoes.push(`${item.tabela}: ${perfilSistema.nome} enxergou ${doProibido} linha(s) de outro espaço`)
          }
        }

        const sistemaSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, async (tx) => {
          const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
          return res.rows
        })
        if (sistemaSemEspaco.length > 0) {
          violacoes.push(`${item.tabela}: consulta como app_sistema sem espaço devolveu ${sistemaSemEspaco.length} linha(s)`)
        }
      }

      if (item.sistemaPodeInsert || item.sistemaPodeUpdate) {
        tabelasSistemaGravaveisTestadas.push(item.tabela)
        await verificarEscritaTabela(
          banco,
          item,
          cenario,
          {
            rotulo: 'app_sistema',
            podeInsert: item.sistemaPodeInsert,
            podeUpdate: item.sistemaPodeUpdate,
            executarNoEspacoA: (fn) => comTransacaoSistemaNoBanco(banco.db, cenario.espacoA, fn),
          },
          violacoes,
        )
      }
    }

    // Isolamento de app_publico em todas as tabelas do public onde ele tem permissão (descobertas pelo catálogo).
    if (item.publicoPodeSelect || item.publicoPodeInsert || item.publicoPodeUpdate) {
      tabelasPublicoTestadas.push(item.tabela)

      if (item.publicoPodeSelect) {
        const finalidadePublico =
          item.tabela === 'respostas_saida'
            ? ('pesquisa_saida' as const)
            : item.tabela === 'avaliacoes'
              ? ('avaliacao' as const)
              : ('aceite' as const)
        const perfisPublico = [
          { nome: 'app_publico com link do espaço A', contexto: { ...cenario.publicoA, finalidade: finalidadePublico }, esperado: cenario.espacoA, proibido: cenario.espacoB },
          { nome: 'app_publico com link do espaço B', contexto: { ...cenario.publicoB, finalidade: finalidadePublico }, esperado: cenario.espacoB, proibido: cenario.espacoA },
        ]
        for (const perfilPublico of perfisPublico) {
          const linhas = await comTransacaoPublicaNoBanco(banco.db, perfilPublico.contexto, async (tx) => {
            const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
            return res.rows
          })
          const doProibido = linhas.filter((r) => r.espaco_id === perfilPublico.proibido).length
          const deOutros = linhas.filter((r) => r.espaco_id !== perfilPublico.esperado).length
          if (doProibido > 0 || deOutros > 0) {
            violacoes.push(`${item.tabela}: ${perfilPublico.nome} enxergou ${doProibido + deOutros} linha(s) de outro espaço`)
          }
        }

        const publicoSemLink = await comTransacaoPublicaSemLinkNoBanco(banco.db, async (tx) => {
          const res = await tx.execute<{ espaco_id: string }>(selecionarEspacosDaTabela(item))
          return res.rows
        })
        if (publicoSemLink.length > 0) {
          violacoes.push(`${item.tabela}: consulta como app_publico sem link devolveu ${publicoSemLink.length} linha(s)`)
        }
      }

      if (item.colunaEspaco !== 'id' && (item.publicoPodeInsert || item.publicoPodeUpdate)) {
        tabelasPublicoGravaveisTestadas.push(item.tabela)
        await verificarEscritaTabela(
          banco,
          item,
          cenario,
          {
            rotulo: 'app_publico',
            podeInsert: item.publicoPodeInsert,
            podeUpdate: item.publicoPodeUpdate,
            executarNoEspacoA: (fn) =>
              comTransacaoPublicaNoBanco(
                banco.db,
                item.tabela === 'aceites' && cenario.publicoResponsavelA
                  ? cenario.publicoResponsavelA
                  : item.tabela === 'respostas_saida'
                    ? { ...cenario.publicoA, finalidade: 'pesquisa_saida' }
                    : item.tabela === 'avaliacoes'
                      ? { ...cenario.publicoA, finalidade: 'avaliacao' }
                      : cenario.publicoA,
                fn,
              ),
          },
          violacoes,
        )
      }
    }
  }

  return {
    aprovado: violacoes.length === 0,
    tabelasTestadas: tabelas.map((t) => t.tabela),
    tabelasGravaveisTestadas,
    tabelasSistemaTestadas,
    tabelasSistemaGravaveisTestadas,
    tabelasPublicoTestadas,
    tabelasPublicoGravaveisTestadas,
    violacoes,
  }
}
