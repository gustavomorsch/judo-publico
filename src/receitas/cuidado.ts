import { sql } from 'drizzle-orm'
import { listarCompromissosRealizadosNoBanco } from '../blocos/agenda/index.ts'
import type { DefinicaoReceita } from '../blocos/automacoes/index.ts'
import {
  lerConfiguracaoMensagensNoBanco,
  obterTextoModeloNoBanco,
  podeEnviar,
  prepararMensagemNoBanco,
} from '../blocos/comunicacao/index.ts'
import { ErroTarefaCodigo } from '../blocos/nucleo/index.ts'
import {
  diaNoFuso,
  idade,
  normalizarTelefoneE164,
  obterContatoPrincipalPessoaNoBanco,
  type ContatoPrincipalPessoaBanco,
} from '../blocos/pessoas/index.ts'
import { descontarPausas, type PausaCalculo } from '../blocos/retencao/index.ts'
import { montarVariaveisModelo, renderizarTextoModelo } from '../lib/comunicacao.ts'
import { extrairPrimeiroNome } from '../lib/documentos.ts'
import {
  calcularAusenciasSeguidas,
  temVinculoAtivoNoDia,
  type PeriodoVinculoCalculo,
} from '../lib/frequencia.ts'
import { gerarLinkWhatsApp } from '../lib/organizacoes.ts'
import { TIPO_EVENTO_AUSENCIA_REGISTRADA, type SituacaoPresenca } from '../lib/presencas.ts'
import { RECEITAS_ARTES_MARCIAIS } from '../pacotes/artes-marciais/receitas.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export const CHAVE_RECEITA_CUIDADO = 'retencao.cuidado'
const MODELO_CUIDADO = 'cuidado'
const SEMENTE_LOCK_CUIDADO_PESSOA = 4201
const MOTIVO_SUBSTITUICAO_CUIDADO = 'Substituída por nova mensagem de cuidado.'
const IDADE_MINIMA_CONTATO_PROPRIO = 18

const CATALOGO_CUIDADO = RECEITAS_ARTES_MARCIAIS.find((item) => item.chave === CHAVE_RECEITA_CUIDADO)!

export type DestinatarioCuidadoResolvido =
  | {
      ok: true
      destinatarioId: string
      destinatarioNome: string
      telefoneNormalizado: string
      pessoaNome: string
      ehProprioContato: boolean
    }
  | {
      ok: false
      motivo: 'SEM_CONTATO_PRINCIPAL' | 'SEM_TELEFONE'
    }

export function resolverDestinatarioCuidado(
  dados: ContatoPrincipalPessoaBanco,
  hoje: string,
): DestinatarioCuidadoResolvido {
  if (dados.temResponsaveis) {
    if (!dados.contatoId || !dados.contatoNome) {
      return { ok: false, motivo: 'SEM_CONTATO_PRINCIPAL' }
    }
    const telefoneNormalizado = dados.contatoTelefone
      ? normalizarTelefoneE164(dados.contatoTelefone)
      : null
    if (!telefoneNormalizado || !gerarLinkWhatsApp(telefoneNormalizado)) {
      return { ok: false, motivo: 'SEM_TELEFONE' }
    }
    return {
      ok: true,
      destinatarioId: dados.contatoId,
      destinatarioNome: dados.contatoNome,
      telefoneNormalizado,
      pessoaNome: dados.pessoaNome,
      ehProprioContato: false,
    }
  }

  // Sem responsável cadastrado: só usa a própria pessoa como contato se ela tiver 18 anos ou mais no dia local do espaço.
  const anos = idade({ dataNascimento: dados.pessoaDataNascimento }, hoje)
  if (anos === null || anos < IDADE_MINIMA_CONTATO_PROPRIO) {
    return { ok: false, motivo: 'SEM_CONTATO_PRINCIPAL' }
  }

  const telefoneNormalizado = dados.pessoaTelefone
    ? normalizarTelefoneE164(dados.pessoaTelefone)
    : null
  if (!telefoneNormalizado || !gerarLinkWhatsApp(telefoneNormalizado)) {
    return { ok: false, motivo: 'SEM_TELEFONE' }
  }
  return {
    ok: true,
    destinatarioId: dados.pessoaId,
    destinatarioNome: dados.pessoaNome,
    telefoneNormalizado,
    pessoaNome: dados.pessoaNome,
    ehProprioContato: true,
  }
}

async function travarCuidadoPessoa(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<void> {
  await tx.execute(sql`
    select pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(${`retencao.cuidado:${espacoId}:${pessoaId}`}, ${SEMENTE_LOCK_CUIDADO_PESSOA})
    )
  `)
}

interface VinculoComPausasSistema extends PeriodoVinculoCalculo {
  id: string
  pausas: PausaCalculo[]
}

async function listarVinculosEPausasPessoaSistema(
  tx: TransacaoNodePg,
  pessoaId: string,
): Promise<VinculoComPausasSistema[]> {
  const { rows } = await tx.execute<{
    vinculo_id: string
    grupo_id: string
    inicio_em: string
    fim_em: string | null
    pausas: PausaCalculo[] | null
  }>(sql`
    select
      vinculo_id::text as vinculo_id,
      grupo_id::text as grupo_id,
      to_char(inicio_em, 'YYYY-MM-DD') as inicio_em,
      to_char(fim_em, 'YYYY-MM-DD') as fim_em,
      pausas
    from privado.vinculos_e_pausas_pessoa_sistema(${pessoaId}::uuid)
  `)
  return rows.map((linha) => ({
    id: linha.vinculo_id,
    grupoId: linha.grupo_id,
    inicioEm: linha.inicio_em,
    fimEm: linha.fim_em,
    pausas: Array.isArray(linha.pausas) ? linha.pausas : [],
  }))
}

async function carregarMarcacoesPessoaSistema(
  tx: TransacaoNodePg,
  pessoaId: string,
  compromissosIds: readonly string[],
): Promise<{
  situacaoPorCompromisso: Map<string, SituacaoPresenca>
  compromissosSoNaoRegulares: Set<string>
}> {
  const situacaoPorCompromisso = new Map<string, SituacaoPresenca>()
  const compromissosSoNaoRegulares = new Set<string>()
  if (compromissosIds.length === 0) {
    return { situacaoPorCompromisso, compromissosSoNaoRegulares }
  }

  const listaIds = sql.join(
    compromissosIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const { rows } = await tx.execute<{
    compromisso_id: string
    situacao: SituacaoPresenca | null
    so_nao_regulares: boolean
  }>(sql`
    select
      compromisso_id::text as compromisso_id,
      situacao,
      so_nao_regulares
    from privado.marcacoes_pessoa_sistema(${pessoaId}::uuid, array[${listaIds}])
  `)

  for (const linha of rows) {
    if (linha.situacao) {
      situacaoPorCompromisso.set(linha.compromisso_id, linha.situacao)
    }
    if (linha.so_nao_regulares) {
      compromissosSoNaoRegulares.add(linha.compromisso_id)
    }
  }
  return { situacaoPorCompromisso, compromissosSoNaoRegulares }
}

async function obterContatoPrincipalPessoaSistema(
  tx: TransacaoNodePg,
  pessoaId: string,
): Promise<ContatoPrincipalPessoaBanco | null> {
  const { rows } = await tx.execute<{
    pessoa_id: string
    pessoa_nome: string
    pessoa_telefone: string | null
    pessoa_data_nascimento: string | null
    tem_responsaveis: boolean
    contato_id: string | null
    contato_nome: string | null
    contato_telefone: string | null
  }>(sql`
    select
      pessoa_id::text as pessoa_id,
      pessoa_nome,
      pessoa_telefone,
      to_char(pessoa_data_nascimento, 'YYYY-MM-DD') as pessoa_data_nascimento,
      tem_responsaveis,
      contato_id::text as contato_id,
      contato_nome,
      contato_telefone
    from privado.contato_principal_pessoa_sistema(${pessoaId}::uuid)
  `)
  const linha = rows[0]
  if (!linha) return null
  return {
    pessoaId: linha.pessoa_id,
    pessoaNome: linha.pessoa_nome,
    pessoaTelefone: linha.pessoa_telefone,
    pessoaDataNascimento: linha.pessoa_data_nascimento,
    temResponsaveis: Boolean(linha.tem_responsaveis),
    contatoId: linha.contato_id,
    contatoNome: linha.contato_nome,
    contatoTelefone: linha.contato_telefone,
  }
}

async function verificarBloqueioRecenteCuidado(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  execucaoId: string,
  agora: Date,
): Promise<'APROVACAO_PENDENTE' | 'INTERVALO_14_DIAS' | 'DESCARTADA_RECENTEMENTE' | null> {
  const agoraIso = agora.toISOString()
  const { rows } = await tx.execute<{
    motivo_bloqueio: 'APROVACAO_PENDENTE' | 'INTERVALO_14_DIAS' | 'DESCARTADA_RECENTEMENTE'
  }>(sql`
    select
      case
        when ex.situacao = 'aguardando_aprovacao'
          or (ex.situacao = 'agendada' and ex.aprovacao_id is not null)
          then 'APROVACAO_PENDENTE'
        when ex.situacao = 'executada'
          and m.id is not null
          and m.situacao in ('preparada', 'enviada', 'na_fila', 'enviando', 'entregue', 'lida', 'sem_confirmacao')
          then 'INTERVALO_14_DIAS'
        else 'DESCARTADA_RECENTEMENTE'
      end as motivo_bloqueio
    from public.execucoes ex
    inner join public.receitas r
      on r.espaco_id = ex.espaco_id
     and r.id = ex.receita_id
    inner join public.eventos ev
      on ev.espaco_id = ex.espaco_id
     and ev.id = ex.gatilho_id
    left join public.mensagens m
      on m.espaco_id = ex.espaco_id
     and m.origem_bloco = 'automacoes'
     and m.origem_id = ex.id
     and m.modelo_chave = ${MODELO_CUIDADO}
    where ex.espaco_id = ${espacoId}::uuid
      and r.chave = ${CHAVE_RECEITA_CUIDADO}
      and ev.pessoa_id = ${pessoaId}::uuid
      and ex.id <> ${execucaoId}::uuid
      and (
        (
          ex.situacao = 'aguardando_aprovacao'
          and ex.aguardando_desde > ${agoraIso}::timestamptz - interval '48 hours'
        )
        or (
          ex.situacao = 'agendada'
          and ex.aprovacao_id is not null
        )
        or (
          ex.situacao = 'executada'
          and m.id is not null
          and m.situacao in ('preparada', 'enviada', 'na_fila', 'enviando', 'entregue', 'lida', 'sem_confirmacao')
          and coalesce(m.enviada_em, m.preparada_em) > ${agoraIso}::timestamptz - interval '14 days'
        )
        or (
          ex.situacao = 'executada'
          and m.id is not null
          and m.situacao = 'descartada'
          and coalesce(m.motivo_regra, '') <> ${MOTIVO_SUBSTITUICAO_CUIDADO}
          and m.atualizado_em > ${agoraIso}::timestamptz - interval '14 days'
        )
        or (
          ex.situacao = 'cancelada'
          and ex.resultado ->> 'motivo' = 'DESCARTADA'
          and ex.concluida_em > ${agoraIso}::timestamptz - interval '14 days'
        )
      )
    order by
      case
        when ex.situacao = 'aguardando_aprovacao'
          or (ex.situacao = 'agendada' and ex.aprovacao_id is not null) then 1
        when ex.situacao = 'executada'
          and m.id is not null
          and m.situacao in ('preparada', 'enviada', 'na_fila', 'enviando', 'entregue', 'lida', 'sem_confirmacao') then 2
        else 3
      end asc
    limit 1
  `)

  return rows[0]?.motivo_bloqueio ?? null
}

function montarVariaveisCuidado(dest: Extract<DestinatarioCuidadoResolvido, { ok: true }>, nomeEspaco?: string) {
  return montarVariaveisModelo({
    contatoRelacionado: extrairPrimeiroNome(dest.destinatarioNome),
    // Quando a própria pessoa é o contato (sem responsável), usa "você" para evitar "Oi, João! Senti falta de João".
    cliente: dest.ehProprioContato ? 'você' : extrairPrimeiroNome(dest.pessoaNome),
    ...(nomeEspaco !== undefined ? { espaco: nomeEspaco } : {}),
  })
}

export const receitaCuidado: DefinicaoReceita = {
  chave: CHAVE_RECEITA_CUIDADO,
  blocosNecessarios: CATALOGO_CUIDADO.blocosNecessarios,
  camposParametros: CATALOGO_CUIDADO.campos,
  gatilho: { tipo: 'evento', eventos: [TIPO_EVENTO_AUSENCIA_REGISTRADA] },

  condicao: async ({ tx, espacoId, fuso, agora, parametros, execucaoId, evento, sistema }) => {
    const pessoaId = evento?.pessoaId
    if (!pessoaId) return 'DADOS_REMOVIDOS'

    // Garante serialização no banco quando dois eventos da mesma pessoa são processados juntos.
    if (sistema) {
      await travarCuidadoPessoa(tx, espacoId, pessoaId)
    }

    const hoje = diaNoFuso(agora, fuso)
    const vinculos = await listarVinculosEPausasPessoaSistema(tx, pessoaId)
    const vinculosAtivosHoje = vinculos.filter((v) => temVinculoAtivoNoDia([v], hoje, null))
    if (vinculosAtivosHoje.length === 0) {
      return 'SEM_VINCULO_ATIVO'
    }

    const temPausaAtivaHoje = vinculosAtivosHoje.some((v) =>
      v.pausas.some((pausa) => pausa.inicio <= hoje && pausa.fim >= hoje),
    )
    if (temPausaAtivaHoje) {
      return 'EM_PAUSA'
    }

    const vinculosSemPausas = vinculos.flatMap((v) => descontarPausas(v, v.pausas))
    const grupoIds = [...new Set(vinculos.map((v) => v.grupoId))]
    const compromissos = await listarCompromissosRealizadosNoBanco(tx, espacoId, {
      grupoIds,
      fim: hoje,
      incluirSemGrupo: true,
    })

    const { situacaoPorCompromisso, compromissosSoNaoRegulares } =
      await carregarMarcacoesPessoaSistema(
        tx,
        pessoaId,
        compromissos.map((c) => c.id),
      )

    const seguidas = calcularAusenciasSeguidas({
      compromissosDesc: compromissos,
      vinculos: vinculosSemPausas,
      situacaoPorCompromisso,
      compromissosSoNaoRegulares,
    })

    const faltasMinimas = Number(parametros.faltasSeguidas ?? 2)
    if (seguidas < faltasMinimas) {
      return 'FALTAS_INSUFICIENTES'
    }

    const dadosContato = await obterContatoPrincipalPessoaSistema(tx, pessoaId)
    if (!dadosContato) return 'DADOS_REMOVIDOS'

    const dest = resolverDestinatarioCuidado(dadosContato, hoje)
    if (!dest.ok) return dest.motivo

    // Usa as regras existentes do COM.6 e COM.7: bloqueia quem saiu do tipo "cuidado".
    const decisaoEnvio = await podeEnviar(tx, { espacoId }, dest.destinatarioId, MODELO_CUIDADO, {
      agora,
      canal: 'whatsapp_assistido',
    })
    if (decisaoEnvio.decisao === 'bloqueado' && decisaoEnvio.codigo === 'PESSOA_SAIU') {
      return 'PESSOA_SAIU'
    }

    const bloqueioRecente = await verificarBloqueioRecenteCuidado(
      tx,
      espacoId,
      pessoaId,
      execucaoId,
      agora,
    )
    if (bloqueioRecente) return bloqueioRecente

    return null
  },

  previa: async ({ tx, espacoId, fuso, agora, evento, sistema }) => {
    const pessoaId = evento?.pessoaId
    if (!pessoaId) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')

    const dadosContato = sistema
      ? await obterContatoPrincipalPessoaSistema(tx, pessoaId)
      : await obterContatoPrincipalPessoaNoBanco(tx, espacoId, pessoaId)
    if (!dadosContato) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')

    const hoje = diaNoFuso(agora, fuso)
    const dest = resolverDestinatarioCuidado(dadosContato, hoje)
    if (!dest.ok) throw new ErroTarefaCodigo(dest.motivo)

    const config = await lerConfiguracaoMensagensNoBanco(tx, espacoId)
    const modelo = await obterTextoModeloNoBanco(tx, espacoId, MODELO_CUIDADO, config?.pacoteId)
    if (!config || !modelo) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')

    const texto = renderizarTextoModelo(modelo, montarVariaveisCuidado(dest, config.nome)).trim()
    return {
      destinatarioId: dest.destinatarioId,
      destino: dest.telefoneNormalizado,
      destinatario: dest.destinatarioNome,
      texto,
    }
  },

  acao: async ({ tx, espacoId, fuso, agora, execucaoId, evento, previaAprovada }) => {
    const pessoaId = evento?.pessoaId
    if (!pessoaId) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')

    const dadosContato = await obterContatoPrincipalPessoaSistema(tx, pessoaId)
    if (!dadosContato) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')

    const hoje = diaNoFuso(agora, fuso)
    const dest = resolverDestinatarioCuidado(dadosContato, hoje)
    if (!dest.ok) throw new ErroTarefaCodigo(dest.motivo)

    const resultado = await prepararMensagemNoBanco(
      tx,
      { espacoId },
      {
        pessoaId: dest.destinatarioId,
        modelo: MODELO_CUIDADO,
        variaveis: montarVariaveisCuidado(dest),
        origem: { bloco: 'automacoes', id: execucaoId },
        chave: `automacoes:${CHAVE_RECEITA_CUIDADO}:${execucaoId}`,
      },
      {
        agora: () => agora,
        modo: 'sistema',
        ...(previaAprovada
          ? {
              previaEsperada: {
                pessoaId: previaAprovada.destinatarioId,
                telefone: previaAprovada.destino,
                textoFinal: previaAprovada.texto,
              },
            }
          : {}),
      },
    )
    if (!resultado.ok) throw new ErroTarefaCodigo(resultado.code)

    // Na mesma transação, descarta mensagem de cuidado anterior desta mesma pessoa que ficou esquecida como preparada.
    await tx.execute(sql`
      select privado.descartar_cuidado_preparado_anterior_sistema(${pessoaId}::uuid, ${execucaoId}::uuid)
    `)

    return { mensagemId: resultado.dados.mensagem.id, clienteId: pessoaId }
  },
}
