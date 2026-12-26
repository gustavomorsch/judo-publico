import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  IDADE_MAXIMA_FILTRO,
  IDADE_MINIMA_FILTRO,
  LIMITE_BUSCA_PESSOAS,
  LIMITE_PAGINA_PESSOAS,
  montarPadroesBuscaPalavra,
  SITUACOES_LISTA_PESSOAS,
  type ItemListaPessoasDto,
  type RespostaListaPessoasDto,
} from '../../lib/pessoas-busca.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import type { ContextoSessao } from '../../servidor/transacao.ts'
import type { FiltroListaPessoas } from './filtros.ts'
import type { ExecutorTransacaoPessoas, ResultadoServicoPessoas } from './servico.ts'

const textoOpcional = (maximo: number) =>
  z.preprocess(
    (valor) => {
      if (typeof valor !== 'string') return undefined
      const limpo = valor.trim()
      return limpo.length > 0 ? limpo : undefined
    },
    z.string().max(maximo).optional(),
  )

const uuidOpcional = (mensagem: string) =>
  z.preprocess(
    (valor) => {
      if (typeof valor !== 'string') return undefined
      const limpo = valor.trim().toLowerCase()
      return limpo.length > 0 ? limpo : undefined
    },
    z.string().uuid(mensagem).optional(),
  )

const inteiroOpcional = (minimo: number, maximo: number, mensagem: string) =>
  z.preprocess(
    (valor) => {
      if (valor === undefined || valor === null) return undefined
      if (typeof valor === 'string') {
        const limpo = valor.trim()
        if (!limpo) return undefined
        return Number(limpo)
      }
      return valor
    },
    z.number({ message: mensagem }).int(mensagem).min(minimo, mensagem).max(maximo, mensagem).optional(),
  )

export const esquemaQueryListaPessoas = z
  .object({
    busca: textoOpcional(LIMITE_BUSCA_PESSOAS),
    grupo: uuidOpcional('Identificador de grupo inválido.'),
    local: uuidOpcional('Identificador de local inválido.'),
    situacao: z
      .preprocess(
        (valor) => {
          if (typeof valor !== 'string') return undefined
          const limpo = valor.trim()
          return limpo.length > 0 ? limpo : undefined
        },
        z.enum(SITUACOES_LISTA_PESSOAS, { message: 'Situação de filtro inválida.' }).default('todos'),
      ),
    idadeMin: inteiroOpcional(
      IDADE_MINIMA_FILTRO,
      IDADE_MAXIMA_FILTRO,
      `A idade mínima deve estar entre ${IDADE_MINIMA_FILTRO} e ${IDADE_MAXIMA_FILTRO}.`,
    ),
    idadeMax: inteiroOpcional(
      IDADE_MINIMA_FILTRO,
      IDADE_MAXIMA_FILTRO,
      `A idade máxima deve estar entre ${IDADE_MINIMA_FILTRO} e ${IDADE_MAXIMA_FILTRO}.`,
    ),
    pagina: inteiroOpcional(1, 100_000, 'Página inválida.').default(1),
    limite: inteiroOpcional(
      1,
      LIMITE_PAGINA_PESSOAS,
      `O limite deve estar entre 1 e ${LIMITE_PAGINA_PESSOAS}.`,
    ).default(LIMITE_PAGINA_PESSOAS),
  })
  .refine(
    (dados) =>
      dados.idadeMin === undefined ||
      dados.idadeMax === undefined ||
      dados.idadeMin <= dados.idadeMax,
    {
      message: 'A idade mínima não pode ser maior que a idade máxima.',
      path: ['idadeMin'],
    },
  )

export type QueryListaPessoasBruta = Record<string, string | number | undefined>

export interface OpcoesListaPessoas {
  blocosLigados?: readonly BlocoId[]
  filtrosExternos?: readonly FiltroListaPessoas[]
  agora?: () => Date
}

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'filtros'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function normalizarItensLista(bruto: unknown): ItemListaPessoasDto[] {
  if (!Array.isArray(bruto)) return []
  return bruto as ItemListaPessoasDto[]
}

export interface FiltroExternoAplicado {
  filtro: FiltroListaPessoas
  valor: string
}

export type FiltrosBasePessoas = Pick<
  z.infer<typeof esquemaQueryListaPessoas>,
  'busca' | 'grupo' | 'local' | 'situacao' | 'idadeMin' | 'idadeMax'
>

// Condições sobre "pessoas p" e "base b" (hoje_local), usadas pela lista da tela e pelas listas salvas (PES.10).
export function montarCondicoesPessoas(
  contexto: ContextoSessao,
  dados: FiltrosBasePessoas,
  filtrosExternosAplicados: readonly FiltroExternoAplicado[],
): SQL[] {
  const condicoes: SQL[] = [sql`p.espaco_id = ${contexto.espacoId}::uuid`]
  if (contexto.papel === 'equipe') condicoes.push(sql`privado.pode_acessar_pessoa(p.id)`)

  if (dados.busca) {
    const padroes = montarPadroesBuscaPalavra(dados.busca)
    if (padroes) {
      condicoes.push(sql`(
        p.nome_busca like ${padroes.prefixo} escape '\\'
        or p.nome_busca like ${padroes.palavra} escape '\\'
        or exists (
          select 1
          from public.relacoes r
          inner join public.pessoas resp
            on resp.espaco_id = r.espaco_id
           and resp.id = r.relacionada_id
          where r.espaco_id = p.espaco_id
            and r.pessoa_id = p.id
            and (
              resp.nome_busca like ${padroes.prefixo} escape '\\'
              or resp.nome_busca like ${padroes.palavra} escape '\\'
            )
        )
      )`)
    }
  }

  if (dados.situacao === 'ativos') {
    const condicoesVinculo: SQL[] = [
      sql`vf.espaco_id = p.espaco_id`,
      sql`vf.pessoa_id = p.id`,
      sql`vf.inicio_em <= b.hoje_local`,
      sql`(vf.fim_em is null or vf.fim_em > b.hoje_local)`,
    ]
    if (dados.grupo) condicoesVinculo.push(sql`vf.grupo_id = ${dados.grupo}::uuid`)
    if (dados.local) condicoesVinculo.push(sql`vf.local_id = ${dados.local}::uuid`)
    condicoes.push(sql`exists (
      select 1
      from public.vinculos vf
      where ${sql.join(condicoesVinculo, sql` and `)}
    )`)
  } else if (dados.situacao === 'inativos') {
    condicoes.push(sql`not exists (
      select 1
      from public.vinculos vf
      where vf.espaco_id = p.espaco_id
        and vf.pessoa_id = p.id
        and vf.inicio_em <= b.hoje_local
        and (vf.fim_em is null or vf.fim_em > b.hoje_local)
    )`)
    if (dados.grupo || dados.local) {
      const condicoesHistorico: SQL[] = [
        sql`vh.espaco_id = p.espaco_id`,
        sql`vh.pessoa_id = p.id`,
      ]
      if (dados.grupo) condicoesHistorico.push(sql`vh.grupo_id = ${dados.grupo}::uuid`)
      if (dados.local) condicoesHistorico.push(sql`vh.local_id = ${dados.local}::uuid`)
      condicoes.push(sql`exists (
        select 1
        from public.vinculos vh
        where ${sql.join(condicoesHistorico, sql` and `)}
      )`)
    }
  } else if (dados.grupo || dados.local) {
    const condicoesVinculo: SQL[] = [
      sql`vf.espaco_id = p.espaco_id`,
      sql`vf.pessoa_id = p.id`,
    ]
    if (dados.grupo) condicoesVinculo.push(sql`vf.grupo_id = ${dados.grupo}::uuid`)
    if (dados.local) condicoesVinculo.push(sql`vf.local_id = ${dados.local}::uuid`)
    condicoes.push(sql`exists (
      select 1
      from public.vinculos vf
      where ${sql.join(condicoesVinculo, sql` and `)}
    )`)
  }

  if (dados.idadeMin !== undefined) {
    condicoes.push(
      sql`p.data_nascimento is not null and extract(year from age(b.hoje_local, p.data_nascimento))::int >= ${dados.idadeMin}`,
    )
  }

  if (dados.idadeMax !== undefined) {
    condicoes.push(
      sql`p.data_nascimento is not null and extract(year from age(b.hoje_local, p.data_nascimento))::int <= ${dados.idadeMax}`,
    )
  }

  for (const { filtro, valor } of filtrosExternosAplicados) {
    condicoes.push(
      sql`(${filtro.condicaoSql({
        espacoId: contexto.espacoId,
        aliasPessoa: 'p',
        hojeLocalSql: sql`b.hoje_local`,
        valor,
      })})`,
    )
  }

  return condicoes
}

// Lista pessoas do espaço ativo com busca (por nome da pessoa ou dos relacionados) e filtros combinados em 1 consulta SQL (PES.5).
export async function listarPessoasFiltradas(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  queryBruta: QueryListaPessoasBruta,
  opcoes: OpcoesListaPessoas = {},
): Promise<ResultadoServicoPessoas<RespostaListaPessoasDto>> {
  const validado = esquemaQueryListaPessoas.safeParse(queryBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os filtros informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const dados = validado.data
  const blocosLigados = new Set<BlocoId>(opcoes.blocosLigados ?? [])
  const filtrosAtivos = (opcoes.filtrosExternos ?? []).filter((filtro) =>
    blocosLigados.has(filtro.bloco),
  )

  const filtrosExternosAplicados: FiltroExternoAplicado[] = []
  for (const filtro of filtrosAtivos) {
    const bruto = queryBruta[filtro.parametroUrl]
    if (bruto === undefined || bruto === null) continue
    const texto = String(bruto).trim()
    if (!texto) continue
    const valorValidado = filtro.validarValor(texto)
    if (valorValidado === null) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os filtros informados.',
        details: { [filtro.parametroUrl]: ['Valor de filtro inválido.'] },
      }
    }
    filtrosExternosAplicados.push({ filtro, valor: valorValidado })
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  const pagina = dados.pagina ?? 1
  const limite = dados.limite ?? LIMITE_PAGINA_PESSOAS
  const offset = (pagina - 1) * limite

  const condicoes = montarCondicoesPessoas(contexto, dados, filtrosExternosAplicados)

  const filtrosComProjecao = filtrosAtivos.filter((filtro) => typeof filtro.projecaoSql === 'function')
  const extrasSql =
    filtrosComProjecao.length > 0
      ? sql`jsonb_build_object(${sql.join(
          filtrosComProjecao.flatMap((filtro) => [
            sql`${filtro.id}::text`,
            filtro.projecaoSql!({ aliasPessoa: 'pg' }),
          ]),
          sql`, `,
        )})`
      : sql`'{}'::jsonb`

  const resultado = await executar(contexto, async (tx) => {
    const consulta = await tx.execute<{ total: number; itens: unknown }>(sql`
      with base as (
        select (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
        limit 1
      ),
      filtradas as (
        select
          p.id,
          p.espaco_id,
          p.nome,
          p.nome_busca,
          p.data_nascimento,
          p.telefone,
          p.email,
          case
            when p.data_nascimento is not null
            then extract(year from age(b.hoje_local, p.data_nascimento))::int
            else null
          end as idade,
          exists (
            select 1
            from public.vinculos va
            where va.espaco_id = p.espaco_id
              and va.pessoa_id = p.id
              and va.inicio_em <= b.hoje_local
              and (va.fim_em is null or va.fim_em > b.hoje_local)
          ) as ativo
        from public.pessoas p
        cross join base b
        where ${sql.join(condicoes, sql` and `)}
      ),
      pagina as (
        select
          f.id,
          f.espaco_id,
          f.nome,
          f.nome_busca,
          f.data_nascimento,
          f.telefone,
          f.email,
          f.idade,
          f.ativo
        from filtradas f
        order by f.nome_busca asc, f.id asc
        limit ${limite}
        offset ${offset}
      )
      select
        (select count(*)::int from filtradas) as total,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'id', pg.id::text,
                'nome', pg.nome,
                'dataNascimento', to_char(pg.data_nascimento, 'YYYY-MM-DD'),
                'idade', pg.idade,
                'telefone', pg.telefone,
                'email', pg.email,
                'ativo', pg.ativo,
                'vinculosAtivos', coalesce(
                  (
                    select jsonb_agg(
                      jsonb_build_object(
                        'id', v.id::text,
                        'grupoId', v.grupo_id::text,
                        'grupoNome', g.nome,
                        'localId', v.local_id::text,
                        'localNome', l.nome
                      )
                      order by g.nome asc, v.id asc
                    )
                    from public.vinculos v
                    inner join public.grupos g
                      on g.espaco_id = v.espaco_id
                     and g.id = v.grupo_id
                    inner join public.locais l
                      on l.espaco_id = v.espaco_id
                     and l.id = v.local_id
                    cross join base b2
                    where v.espaco_id = pg.espaco_id
                      and v.pessoa_id = pg.id
                      and v.inicio_em <= b2.hoje_local
                      and (v.fim_em is null or v.fim_em > b2.hoje_local)
                  ),
                  '[]'::jsonb
                ),
                'responsaveis', coalesce(
                  (
                    select jsonb_agg(
                      jsonb_build_object(
                        'id', resp.id::text,
                        'nome', resp.nome,
                        'tipo', r.tipo,
                        'contatoPrincipal', r.contato_principal
                      )
                      order by r.contato_principal desc, resp.nome asc, resp.id asc
                    )
                    from public.relacoes r
                    inner join public.pessoas resp
                      on resp.espaco_id = r.espaco_id
                     and resp.id = r.relacionada_id
                    where r.espaco_id = pg.espaco_id
                      and r.pessoa_id = pg.id
                  ),
                  '[]'::jsonb
                ),
                'extras', ${extrasSql}
              )
              order by pg.nome_busca asc, pg.id asc
            )
            from pagina pg
          ),
          '[]'::jsonb
        ) as itens
    `)

    const linha = consulta.rows[0]
    const total = Number(linha?.total ?? 0)
    const itens = normalizarItensLista(linha?.itens)
    const totalPaginas = total === 0 ? 0 : Math.ceil(total / limite)
    return {
      itens,
      total,
      pagina,
      limite,
      totalPaginas,
    }
  })

  return { ok: true, dados: resultado }
}
