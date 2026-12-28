import { sql } from 'drizzle-orm'
import { montarVariaveisModelo, renderizarTextoModelo } from '../../lib/comunicacao.ts'
import {
  extrairPrimeiroNome,
  formatarListaPrimeirosNomes,
  montarMensagemLinkAceite,
  MODELO_MENSAGEM_LINK_ACEITE_OPCIONAL,
  type CriancaPendenteDto,
  type FamiliaPendenteDto,
  type LinkAceiteGeradoDto,
  type RespostaPendentesDocumentosDto,
  type SituacaoTermoDto,
  type TermoDto,
  type TipoTermo,
  type VersaoTermoDto,
} from '../../lib/documentos.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { temAceiteMensagensNoBanco } from './aceite-mensagens.ts'
import { obterModeloPersonalizadoNoBanco } from '../comunicacao/index.ts'
import {
  criarTradutorDoEspaco,
  gerarId,
  gerarLink,
  registrarEvento,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import { lerConfiguracaoDocumentosPacote } from './config.ts'
import { termos, termoVersoes } from './esquema.ts'
import {
  esquemaCriarTermo,
  esquemaGerarLinkAceite,
  type EntradaCriarTermo,
  esquemaParametroIdTermo,
  esquemaParametroPessoa,
  esquemaPublicarVersao,
  type EntradaGerarLinkAceite,
  type EntradaPublicarVersao,
} from './validacao.ts'

export type ExecutorTransacaoDocumentos = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoDocumentos<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 404 | 409
      code: 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

export const TIPO_EVENTO_VERSAO_PUBLICADA = 'documentos.versao_publicada'

const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

function formatarErrosZod(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    detalhes[campo] = [...(detalhes[campo] ?? []), issue.message]
  }
  return detalhes
}

type LinhaTermo = {
  id: string
  tipo: TipoTermo
  titulo: string
  obrigatorio: boolean
  exige_confirmacao: boolean
  versao_id: string
  versao: number
  texto: string
  publicada_em: string
}

// Termos do espaço ativo com a versão vigente (a de número mais alto), em 1 consulta.
async function consultarTermos(tx: TransacaoNodePg, espacoId: string, termoId?: string): Promise<LinhaTermo[]> {
  const res = await tx.execute<LinhaTermo>(sql`
    select
      t.id::text as id,
      t.tipo,
      t.titulo,
      t.obrigatorio,
      t.exige_confirmacao,
      v.id::text as versao_id,
      v.versao,
      v.texto,
      to_char(v.publicada_em at time zone 'UTC', ${ISO_UTC}) as publicada_em
    from public.termos t
    inner join lateral (
      select tv.id, tv.versao, tv.texto, tv.publicada_em
      from public.termo_versoes tv
      where tv.espaco_id = t.espaco_id
        and tv.termo_id = t.id
      order by tv.versao desc
      limit 1
    ) v on true
    where t.espaco_id = ${espacoId}::uuid
      ${termoId ? sql`and t.id = ${termoId}::uuid` : sql``}
    order by t.criado_em asc, t.id asc
    limit 500
  `)
  return res.rows
}

function paraTermoDto(linha: LinhaTermo): TermoDto {
  return {
    id: linha.id,
    tipo: linha.tipo,
    titulo: linha.titulo,
    obrigatorio: linha.obrigatorio,
    exigeConfirmacao: linha.exige_confirmacao,
    versaoAtual: { id: linha.versao_id, versao: Number(linha.versao), texto: linha.texto, publicadaEm: linha.publicada_em },
  }
}

export async function listarTermos(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
): Promise<ResultadoServicoDocumentos<TermoDto[]>> {
  const linhas = await executar(contexto, (tx) => consultarTermos(tx, contexto.espacoId))
  return { ok: true, dados: linhas.map(paraTermoDto) }
}

// Publica a próxima versão do termo. Quem só aceitou a anterior volta a ficar pendente (critério 3).
// Sem trava explícita: a UNIQUE (espaco_id, termo_id, versao) recusa duas publicações simultâneas do mesmo número.
export async function publicarVersao(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  termoIdBruto: string,
  entrada: EntradaPublicarVersao,
): Promise<ResultadoServicoDocumentos<VersaoTermoDto>> {
  const parametro = esquemaParametroIdTermo.safeParse({ id: termoIdBruto })
  if (!parametro.success) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Termo não encontrado.' }
  const validado = esquemaPublicarVersao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique o texto informado.',
      details: formatarErrosZod(validado.error.issues),
    }
  }
  const texto = validado.data.texto

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoDocumentos<VersaoTermoDto>> => {
      const [atual] = await consultarTermos(tx, contexto.espacoId, parametro.data.id)
      if (!atual) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Termo não encontrado.' }
      if (atual.texto === texto) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'O texto é igual ao da versão atual. Altere o texto para publicar uma versão nova.',
        }
      }

      const id = gerarId()
      const versao = Number(atual.versao) + 1
      const [gravada] = await tx
        .insert(termoVersoes)
        .values({ id, espacoId: contexto.espacoId, termoId: atual.id, versao, texto })
        .returning({ publicadaEm: termoVersoes.publicadaEm })

      // Sem texto nem título no evento: só o termo e o número da versão.
      await registrarEvento(tx, contexto, {
        tipo: TIPO_EVENTO_VERSAO_PUBLICADA,
        alvoTipo: 'termo_versao',
        alvoId: id,
        dados: { termoId: atual.id, versao },
      })

      return { ok: true, dados: { id, versao, texto, publicadaEm: gravada!.publicadaEm.toISOString() } }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Outra versão deste termo acabou de ser publicada. Recarregue a página e confira.',
      }
    }
    throw erro
  }
}

// Situação dos termos obrigatórios de uma pessoa: pendente quando nenhum responsável aceitou a versão vigente
// em nome dela (aceitar só a anterior não basta). Uma consulta para a lista toda.
export async function situacaoAceitesComFuso(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
): Promise<ResultadoServicoDocumentos<{ termos: SituacaoTermoDto[]; fuso: string }>> {
  const parametro = esquemaParametroPessoa.safeParse({ pessoaId: pessoaIdBruto })
  if (!parametro.success) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada.' }
  const pessoaId = parametro.data.pessoaId

  const resultado = await executar(contexto, async (tx) => {
    const res = await tx.execute<{
      existe: boolean
      fuso: string
      termo_id: string | null
      tipo: TipoTermo | null
      titulo: string | null
      versao_atual: number | null
      versao_aceita: number | null
      aceito_em: string | null
    }>(sql`
      with alvo as (
        select p.id, p.espaco_id, e.fuso
        from public.pessoas p
        inner join public.espacos e
          on e.id = p.espaco_id
        where p.espaco_id = ${contexto.espacoId}::uuid
          and p.id = ${pessoaId}::uuid
      )
      select
        true as existe,
        alvo.fuso,
        t.id::text as termo_id,
        t.tipo,
        t.titulo,
        v.versao as versao_atual,
        a.versao as versao_aceita,
        to_char(a.aceito_em at time zone 'UTC', ${ISO_UTC}) as aceito_em
      from alvo
      left join public.termos t
        on t.espaco_id = alvo.espaco_id
       and t.obrigatorio
      left join lateral (
        select tv.versao
        from public.termo_versoes tv
        where tv.espaco_id = t.espaco_id
          and tv.termo_id = t.id
        order by tv.versao desc
        limit 1
      ) v on true
      left join lateral (
        select tv.versao, ac.aceito_em
        from public.aceites ac
        inner join public.termo_versoes tv
          on tv.espaco_id = ac.espaco_id
         and tv.id = ac.termo_versao_id
        where ac.espaco_id = alvo.espaco_id
          and ac.em_nome_de = alvo.id
          and tv.termo_id = t.id
        order by tv.versao desc, ac.aceito_em desc
        limit 1
      ) a on true
      order by t.criado_em asc nulls last, t.id asc
    `)
    return res.rows
  })

  if (resultado.length === 0) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada.' }
  const fuso = resultado[0]!.fuso
  return {
    ok: true,
    dados: {
      fuso,
      termos: resultado
        .filter((linha) => linha.termo_id !== null && linha.versao_atual !== null)
        .map((linha) => {
          const versaoAtual = Number(linha.versao_atual)
          const versaoAceita = linha.versao_aceita === null ? null : Number(linha.versao_aceita)
          return {
            termoId: linha.termo_id!,
            tipo: linha.tipo!,
            titulo: linha.titulo!,
            versaoAtual,
            versaoAceita,
            aceitoEm: linha.aceito_em,
            pendente: versaoAceita !== versaoAtual,
          }
        }),
    },
  }
}

export async function situacaoAceites(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
): Promise<ResultadoServicoDocumentos<SituacaoTermoDto[]>> {
  const resultado = await situacaoAceitesComFuso(executar, contexto, pessoaIdBruto)
  if (!resultado.ok) return resultado
  return { ok: true, dados: resultado.dados.termos }
}

const LIMITE_PENDENTES = 500

// Lista de famílias com termos obrigatórios pendentes entre clientes ativos hoje, agrupada pelo contato principal (DOC.3).
export async function listarFamiliasPendentes(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  opcoes: { agora?: Date; termoId?: string } = {},
): Promise<ResultadoServicoDocumentos<RespostaPendentesDocumentosDto>> {
  if (opcoes.termoId && !esquemaParametroIdTermo.safeParse({ id: opcoes.termoId }).success) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Termo inválido.' }
  }
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  const linhas = await executar(contexto, async (tx) => {
    const res = await tx.execute<{
      fuso: string
      pessoa_id: string | null
      pessoa_nome: string | null
      termos_pendentes: number | null
      responsavel_id: string | null
      responsavel_nome: string | null
      responsavel_telefone: string | null
    }>(sql`
      with base as (
        select
          e.id as espaco_id,
          e.fuso,
          (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
      ),
      ativos_hoje as (
        select distinct v.espaco_id, v.pessoa_id
        from public.vinculos v
        inner join base b
          on b.espaco_id = v.espaco_id
        where v.espaco_id = ${contexto.espacoId}::uuid
          and v.inicio_em <= b.hoje_local
          and (v.fim_em is null or v.fim_em > b.hoje_local)
      ),
      pendentes_pessoa as (
        select
          ah.pessoa_id,
          count(distinct t.id)::int as termos_pendentes
        from ativos_hoje ah
        inner join public.termos t
          on t.espaco_id = ah.espaco_id
         ${opcoes.termoId ? sql`and t.id = ${opcoes.termoId}::uuid` : sql`and t.obrigatorio`}
        inner join lateral (
          select tv.id
          from public.termo_versoes tv
          where tv.espaco_id = t.espaco_id
            and tv.termo_id = t.id
          order by tv.versao desc
          limit 1
        ) tv on true
        where not exists (
          select 1
          from public.aceites a
          where a.espaco_id = ah.espaco_id
            and a.termo_versao_id = tv.id
            and (
              (t.tipo <> 'mensagens' and a.em_nome_de = ah.pessoa_id)
              or (t.tipo = 'mensagens' and a.aceito_por = (
                select r.relacionada_id from public.relacoes r
                join public.pessoas rp on rp.espaco_id = r.espaco_id and rp.id = r.relacionada_id
                where r.espaco_id = ah.espaco_id and r.pessoa_id = ah.pessoa_id
                order by r.contato_principal desc, (rp.telefone is not null) desc, r.criado_em asc, r.id asc limit 1
              ))
            )
        )
        group by ah.pessoa_id
      ),
      com_contato as (
        select
          p.id::text as pessoa_id,
          p.nome as pessoa_nome,
          pp.termos_pendentes,
          resp.id::text as responsavel_id,
          resp.nome as responsavel_nome,
          resp.telefone as responsavel_telefone
        from pendentes_pessoa pp
        inner join public.pessoas p
          on p.espaco_id = ${contexto.espacoId}::uuid
         and p.id = pp.pessoa_id
        left join lateral (
          select r_pessoa.id, r_pessoa.nome, r_pessoa.telefone
          from public.relacoes r
          inner join public.pessoas r_pessoa
            on r_pessoa.espaco_id = r.espaco_id
           and r_pessoa.id = r.relacionada_id
          where r.espaco_id = p.espaco_id
            and r.pessoa_id = p.id
          order by r.contato_principal desc, (r_pessoa.telefone is not null) desc, r.criado_em asc, r.id asc
          limit 1
        ) resp on true
        order by (resp.id is null) asc, resp.nome asc nulls last, resp.id asc nulls last, p.nome asc, p.id asc
        limit ${LIMITE_PENDENTES}
      )
      select
        b.fuso,
        c.pessoa_id,
        c.pessoa_nome,
        c.termos_pendentes,
        c.responsavel_id,
        c.responsavel_nome,
        c.responsavel_telefone
      from base b
      left join com_contato c on true
    `)
    return res.rows
  })

  const fuso = linhas[0]?.fuso ?? 'America/Sao_Paulo'
  const familiasMapa = new Map<string, FamiliaPendenteDto>()
  let totalPessoas = 0

  for (const linha of linhas) {
    if (!linha.pessoa_id || !linha.pessoa_nome) continue
    totalPessoas += 1
    const crianca: CriancaPendenteDto = {
      id: linha.pessoa_id,
      nome: linha.pessoa_nome,
      primeiroNome: extrairPrimeiroNome(linha.pessoa_nome),
      termosPendentes: Number(linha.termos_pendentes ?? 1),
    }
    const chaveFamilia = linha.responsavel_id ?? `sem-responsavel:${linha.pessoa_id}`
    const existente = familiasMapa.get(chaveFamilia)
    if (existente) {
      existente.criancas.push(crianca)
      continue
    }
    familiasMapa.set(chaveFamilia, {
      id: chaveFamilia,
      responsavel: linha.responsavel_id && linha.responsavel_nome
        ? {
            id: linha.responsavel_id,
            nome: linha.responsavel_nome,
            primeiroNome: extrairPrimeiroNome(linha.responsavel_nome),
            telefone: linha.responsavel_telefone,
          }
        : null,
      criancas: [crianca],
    })
  }

  const familias = [...familiasMapa.values()]
  return {
    ok: true,
    dados: {
      fuso,
      totalFamilias: familias.length,
      totalPessoas,
      familias,
    },
  }
}

// Gera um link pessoal com finalidade 'aceite' (30 dias) para o responsável de uma criança no espaço ativo (DOC.3).
// Nunca confia em responsavelId vindo do navegador sem confirmar a relação na tabela relacoes do espaço ativo.
// Links anteriores do mesmo responsável seguem válidos (não são revogados) para não quebrar uma mensagem já enviada.
export async function gerarLinkAceite(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  entrada: EntradaGerarLinkAceite,
  opcoes: { origem: string; agora?: Date },
): Promise<ResultadoServicoDocumentos<LinkAceiteGeradoDto>> {
  const validado = esquemaGerarLinkAceite.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const { criancaId, responsavelId, escopo, termoId } = validado.data
  const agora = opcoes.agora ?? new Date()
  const agoraIso = agora.toISOString()
  const origemLimpa = opcoes.origem.replace(/\/+$/, '')

  return executar(contexto, async (tx): Promise<ResultadoServicoDocumentos<LinkAceiteGeradoDto>> => {
    const [termoSelecionado] = termoId ? await consultarTermos(tx, contexto.espacoId, termoId) : []
    if (termoId && !termoSelecionado) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Termo não encontrado.' }
    }
    if (termoSelecionado?.exige_confirmacao) {
      return { ok: false, status: 409, code: 'CONFLICT', message: 'Este termo exige confirmação. O envio do link ainda não está disponível.' }
    }

    const consultaAlvo = await tx.execute<{
      espaco_nome: string
      pacote_id: string
      dicionario: unknown
      hoje_local: string
      crianca_id: string | null
      crianca_nome: string | null
    }>(sql`
      select
        e.nome as espaco_nome,
        e.pacote_id,
        e.dicionario,
        to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local,
        p.id::text as crianca_id,
        p.nome as crianca_nome
      from public.espacos e
      left join public.pessoas p
        on p.espaco_id = e.id
       and p.id = ${criancaId}::uuid
      where e.id = ${contexto.espacoId}::uuid
      limit 1
    `)

    const alvo = consultaAlvo.rows[0]
    if (!alvo || !alvo.crianca_id || !alvo.crianca_nome) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada.' }
    }

    const consultaResp = await tx.execute<{
      id: string
      nome: string
      telefone: string | null
    }>(sql`
      select resp.id::text as id, resp.nome, resp.telefone
      from public.relacoes r
      inner join public.pessoas resp
        on resp.espaco_id = r.espaco_id
       and resp.id = r.relacionada_id
      where r.espaco_id = ${contexto.espacoId}::uuid
        and r.pessoa_id = ${criancaId}::uuid
        ${responsavelId ? sql`and r.relacionada_id = ${responsavelId}::uuid` : sql``}
      order by r.contato_principal desc, (resp.telefone is not null) desc, r.criado_em asc, r.id asc
      limit 1
    `)

    const responsavel = consultaResp.rows[0]
    if (!responsavel) {
      if (responsavelId) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Responsável não encontrado para esta pessoa.',
        }
      }
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Cadastre um responsável antes de gerar o link de aceite.',
      }
    }

    let criancasMensagem: Array<{ id: string; nome: string }> = [
      { id: alvo.crianca_id, nome: alvo.crianca_nome },
    ]

    if (escopo === 'familia') {
      const consultaFamilia = await tx.execute<{ id: string; nome: string }>(sql`
        with ativos_pendentes as (
          select distinct v.pessoa_id
          from public.vinculos v
          inner join public.termos t
            on t.espaco_id = v.espaco_id
           and not t.exige_confirmacao
           ${termoId ? sql`and t.id = ${termoId}::uuid` : sql`and t.obrigatorio`}
          inner join lateral (
            select tv.id
            from public.termo_versoes tv
            where tv.espaco_id = t.espaco_id
              and tv.termo_id = t.id
            order by tv.versao desc
            limit 1
          ) tv on true
          where v.espaco_id = ${contexto.espacoId}::uuid
            and v.inicio_em <= ${alvo.hoje_local}::date
            and (v.fim_em is null or v.fim_em > ${alvo.hoje_local}::date)
            and not exists (
              select 1
              from public.aceites a
              where a.espaco_id = v.espaco_id
                and a.termo_versao_id = tv.id
                and ((t.tipo = 'mensagens' and a.aceito_por = ${responsavel.id}::uuid)
                  or (t.tipo <> 'mensagens' and a.em_nome_de = v.pessoa_id))
            )
        )
        select p.id::text as id, p.nome
        from ativos_pendentes ap
        inner join public.pessoas p
          on p.espaco_id = ${contexto.espacoId}::uuid
         and p.id = ap.pessoa_id
        inner join lateral (
          select r.relacionada_id
          from public.relacoes r
          inner join public.pessoas rp
            on rp.espaco_id = r.espaco_id
           and rp.id = r.relacionada_id
          where r.espaco_id = p.espaco_id
            and r.pessoa_id = p.id
          order by r.contato_principal desc, (rp.telefone is not null) desc, r.criado_em asc, r.id asc
          limit 1
        ) principal on principal.relacionada_id = ${responsavel.id}::uuid
        order by p.nome asc, p.id asc
        limit 50
      `)

      if (consultaFamilia.rows.length > 0) {
        const porId = new Map<string, { id: string; nome: string }>()
        for (const linha of consultaFamilia.rows) {
          porId.set(linha.id, linha)
        }
        if (!termoId) porId.set(alvo.crianca_id, { id: alvo.crianca_id, nome: alvo.crianca_nome })
        criancasMensagem = [...porId.values()].sort(
          (a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.id.localeCompare(b.id, 'en'),
        )
      } else if (termoSelecionado) {
        return { ok: false, status: 409, code: 'CONFLICT', message: 'Esta família não tem pendência para o termo selecionado.' }
      }
    } else if (termoSelecionado) {
      const pendencia = await tx.execute<{ pendente: boolean }>(sql`
        select not exists (
          select 1 from public.aceites a
          where a.espaco_id = ${contexto.espacoId}::uuid
            and a.termo_versao_id = ${termoSelecionado.versao_id}::uuid
            ${termoSelecionado.tipo === 'mensagens'
              ? sql`and a.aceito_por = ${responsavel.id}::uuid`
              : sql`and a.em_nome_de = ${alvo.crianca_id}::uuid`}
        ) as pendente
      `)
      if (!pendencia.rows[0]?.pendente) {
        return { ok: false, status: 409, code: 'CONFLICT', message: 'Esta pessoa não tem pendência para o termo selecionado.' }
      }
    }

    // Sem filtro, o texto obrigatório só serve quando ainda há obrigação para alguém da mensagem.
    let exigeAceiteObrigatorio = termoSelecionado?.obrigatorio ?? false
    if (!termoSelecionado) {
      const ids = sql.join(criancasMensagem.map((c) => sql`${c.id}::uuid`), sql`, `)
      const pendencias = await tx.execute<{ obrigatorio: boolean }>(sql`
        select exists (
          select 1 from public.termos t
          inner join lateral (
            select id from public.termo_versoes
            where espaco_id = t.espaco_id and termo_id = t.id order by versao desc limit 1
          ) tv on true
          where t.espaco_id = ${contexto.espacoId}::uuid and t.obrigatorio and not t.exige_confirmacao
            and exists (
              select 1 from public.pessoas p
              where p.espaco_id = t.espaco_id and p.id in (${ids})
                and not exists (
                  select 1 from public.aceites a
                  where a.espaco_id = t.espaco_id and a.termo_versao_id = tv.id and a.em_nome_de = p.id
                )
            )
        ) as obrigatorio
      `)
      exigeAceiteObrigatorio = pendencias.rows[0]?.obrigatorio ?? false
    }

    const gerado = await gerarLink(
      async (_ctx, fn) => fn(tx),
      contexto,
      { pessoaId: responsavel.id, finalidade: 'aceite' },
      { permitirTeste: false, agora },
    )
    if (!gerado.ok) {
      return {
        ok: false,
        status: gerado.status,
        code: gerado.code,
        message: gerado.message,
        details: gerado.details,
      }
    }

    const pacote = obterPacote(alvo.pacote_id)
    const configDocumentos = pacote ? lerConfiguracaoDocumentosPacote(pacote) : null
    const t = criarTradutorDoEspaco({
      pacoteId: alvo.pacote_id,
      dicionario: sanitizarTrocasDicionario(alvo.dicionario),
    })

    const urlCompleta = `${origemLimpa}${gerado.dados.url}`
    const modeloConsentimentoPersonalizado = exigeAceiteObrigatorio ? await obterModeloPersonalizadoNoBanco(
      tx,
      contexto.espacoId,
      'consentimento',
    ) : null
    const criancasNomes = criancasMensagem.map((c) => c.nome)
    const usarPersonalizado =
      modeloConsentimentoPersonalizado !== null &&
      modeloConsentimentoPersonalizado.texto.includes('{{link}}')
    const mensagem = usarPersonalizado
      ? renderizarTextoModelo(
          modeloConsentimentoPersonalizado.texto,
          montarVariaveisModelo({
            contatoRelacionado: extrairPrimeiroNome(responsavel.nome),
            cliente: formatarListaPrimeirosNomes(criancasNomes),
            link: urlCompleta,
            espaco: alvo.espaco_nome,
          }),
        )
      : montarMensagemLinkAceite({
          modelo: exigeAceiteObrigatorio ? configDocumentos?.mensagemEnvioLink : MODELO_MENSAGEM_LINK_ACEITE_OPCIONAL,
          t,
          responsavelNome: responsavel.nome,
          criancasNomes,
          link: urlCompleta,
        })

    return {
      ok: true,
      dados: {
        id: gerado.dados.id,
        url: gerado.dados.url,
        expiraEm: gerado.dados.expiraEm.toISOString(),
        responsavel: {
          id: responsavel.id,
          nome: responsavel.nome,
          primeiroNome: extrairPrimeiroNome(responsavel.nome),
          telefone: responsavel.telefone,
        },
        criancas: criancasMensagem.map((c) => ({
          id: c.id,
          primeiroNome: extrairPrimeiroNome(c.nome),
        })),
        mensagem,
        linkWhatsApp: gerarLinkWhatsApp(responsavel.telefone, mensagem),
      },
    }
  })
}

// Consulta reutilizada por COM.6: pessoaId é sempre quem aceitou, nunca outro responsável.
// Para mensagens, em_nome_de é apenas a referência da relação; a autorização vale para aceito_por.
export async function temAceite(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  pessoaId: string,
  tipo: TipoTermo,
  emNomeDe?: string,
): Promise<boolean> {
  if (!esquemaParametroPessoa.safeParse({ pessoaId }).success ||
      (emNomeDe !== undefined && !esquemaParametroPessoa.safeParse({ pessoaId: emNomeDe }).success)) return false
  return executar(contexto, async (tx) => {
    if (tipo === 'mensagens') return temAceiteMensagensNoBanco(tx, pessoaId)
    const res = await tx.execute<{ tem: boolean }>(sql`
      select exists (
        select 1 from public.termos t
        inner join lateral (
          select id from public.termo_versoes
          where espaco_id = t.espaco_id and termo_id = t.id order by versao desc limit 1
        ) v on true
        inner join public.aceites a on a.espaco_id = t.espaco_id and a.termo_versao_id = v.id
        where t.espaco_id = ${contexto.espacoId}::uuid and t.tipo = ${tipo}
          and a.aceito_por = ${pessoaId}::uuid
          and a.em_nome_de = ${emNomeDe ?? pessoaId}::uuid
      ) as tem
    `)
    return res.rows[0]?.tem ?? false
  })
}

export async function criarTermo(
  executar: ExecutorTransacaoDocumentos,
  contexto: ContextoSessao,
  entrada: EntradaCriarTermo,
): Promise<ResultadoServicoDocumentos<TermoDto>> {
  const validado = esquemaCriarTermo.safeParse(entrada)
  if (!validado.success) return { ok: false, status: 400, code: 'VALIDATION_FAILED',
    message: 'Verifique os dados do termo.', details: formatarErrosZod(validado.error.issues) }
  return executar(contexto, async (tx) => {
    const id = gerarId()
    const versaoId = gerarId()
    await tx.insert(termos).values({ id, espacoId: contexto.espacoId, tipo: 'outro',
      titulo: validado.data.titulo, obrigatorio: validado.data.obrigatorio })
    const [v] = await tx.insert(termoVersoes).values({ id: versaoId, espacoId: contexto.espacoId,
      termoId: id, versao: 1, texto: validado.data.texto }).returning({ publicadaEm: termoVersoes.publicadaEm })
    await registrarEvento(tx, contexto, { tipo: TIPO_EVENTO_VERSAO_PUBLICADA, alvoTipo: 'termo_versao',
      alvoId: versaoId, dados: { termoId: id, versao: 1 } })
    return { ok: true, dados: { id, tipo: 'outro', titulo: validado.data.titulo,
      obrigatorio: validado.data.obrigatorio, exigeConfirmacao: false,
      versaoAtual: { id: versaoId, versao: 1, texto: validado.data.texto, publicadaEm: v!.publicadaEm.toISOString() } } }
  })
}

// Entre estas pessoas, quem já tem o aceite da versão vigente do termo, dado por qualquer responsável em nome dela.
export async function listarComAceiteVigenteNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  termoId: string,
  pessoasIds: readonly string[],
): Promise<Set<string>> {
  if (pessoasIds.length === 0) return new Set()
  const res = await tx.execute<{ id: string }>(sql`
    select distinct a.em_nome_de::text as id
    from public.aceites a
    where a.espaco_id = ${espacoId}::uuid
      and a.em_nome_de = any(${`{${pessoasIds.join(',')}}`}::uuid[])
      and a.termo_versao_id = (
        select v.id from public.termo_versoes v
        where v.espaco_id = ${espacoId}::uuid and v.termo_id = ${termoId}::uuid
        order by v.versao desc limit 1
      )
  `)
  return new Set(res.rows.map((linha) => linha.id))
}
