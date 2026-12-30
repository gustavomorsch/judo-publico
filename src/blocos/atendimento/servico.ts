import { and, asc, desc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type {
  ContatoRecebidoDto,
  RespostaListaContatosRecebidos,
  SituacaoContatoRecebido,
  TipoReconhecidoContato,
} from '../../lib/atendimento.ts'
import type { FuncaoTradutorTermos } from '../../lib/dicionario.ts'
import { formatarTelefonePendente, montarLinkConversaWhatsapp } from '../../lib/pendentes.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import type {
  ContextoPendentes,
  FontePendentes,
  ItemPendenteBruto,
  ResultadoResolverPendente,
} from '../../pendentes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  criarTradutorDoEspaco,
  enfileirarTarefaNoBanco,
  espacos,
  papelAtendeMinimo,
  registrarEvento,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import {
  listarDependentesDosResponsaveisNoBanco,
  listarNomesPessoasNoBanco,
  reconhecerPessoasPorTelefoneSistemaNoBanco,
  type CandidatoReconhecimentoTelefone,
  type DependenteDoResponsavelBanco,
} from '../pessoas/index.ts'
import {
  garantirInteressadoWhatsappNoBanco,
  listarTelefonesNaoInteressadosAtivosNoBanco,
  marcarInteressadoRespondidoWhatsappNoBanco,
} from '../vendas/index.ts'
import { contatosRecebidos } from './esquema.ts'
import { TIPOS_EVENTO_ATENDIMENTO } from './eventos.ts'
import {
  TIPO_TAREFA_GARANTIR_INTERESSADO_WHATSAPP,
  TIPO_TAREFA_MARCAR_INTERESSADO_RESPONDIDO_WHATSAPP,
} from './rotinas.ts'
import type { FiltrosListarContatosRecebidos } from './validacao.ts'

export const JANELA_MESMO_CONTATO_MS = 4 * 60 * 60 * 1000
const SEMENTE_LOCK_CONTATO_TELEFONE = 4101
const TELEFONE_CANONICO_VALIDO = /^\+[0-9]{8,20}$/
// Tipos de aviso da Meta que alteram ou reagem a uma mensagem existente, sem abrir nem reabrir conversa.
const TIPOS_NAO_CONVERSA = new Set(['reaction', 'edit', 'revoke', 'system'])

export type ExecutorTransacaoAtendimento = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoAtendimento<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
    }

export interface ResultadoReconhecimentoContato {
  pessoaId: string | null
  tipoReconhecido: TipoReconhecidoContato
}

function classificarCandidato(
  candidato: CandidatoReconhecimentoTelefone,
): { prioridade: number; tipo: Exclude<TipoReconhecidoContato, 'desconhecido'> } {
  // Prioridade explícita quando o mesmo telefone pertence a mais de uma pessoa ou mistura vínculos:
  // 1) cliente com vínculo ativo;
  // 2) contato relacionado de pelo menos um dependente com vínculo ativo (mesmo que outro tenha saído);
  // 3) ex-cliente (vínculo próprio encerrado ou apenas dependentes encerrados);
  // 4) contato relacionado de dependente ainda sem vínculo;
  // 5) cadastro existente sem vínculo nem dependentes (pode ser equipe, fornecedor ou interessado).
  if (candidato.temVinculoAtivo) return { prioridade: 1, tipo: 'cliente' }
  if (candidato.temDependenteAtivo) return { prioridade: 2, tipo: 'contato_relacionado' }
  if (candidato.temVinculoEncerrado || candidato.temDependenteEncerrado) {
    return { prioridade: 3, tipo: 'ex_cliente' }
  }
  if (candidato.temDependenteQualquer) return { prioridade: 4, tipo: 'contato_relacionado' }
  return { prioridade: 5, tipo: 'cadastro' }
}

export function escolherReconhecimentoContato(
  candidatos: readonly CandidatoReconhecimentoTelefone[],
): ResultadoReconhecimentoContato {
  if (candidatos.length === 0) {
    return { pessoaId: null, tipoReconhecido: 'desconhecido' }
  }

  const ordenados = candidatos
    .map((candidato) => ({
      candidato,
      ...classificarCandidato(candidato),
    }))
    .sort(
      (a, b) =>
        a.prioridade - b.prioridade ||
        a.candidato.criadoEm.getTime() - b.candidato.criadoEm.getTime() ||
        a.candidato.pessoaId.localeCompare(b.candidato.pessoaId),
    )

  const escolhido = ordenados[0]!
  return {
    pessoaId: escolhido.candidato.pessoaId,
    tipoReconhecido: escolhido.tipo,
  }
}

function juntarNomesEmPortugues(nomes: readonly string[]): string {
  if (nomes.length === 0) return ''
  if (nomes.length === 1) return nomes[0]!
  if (nomes.length === 2) return `${nomes[0]} e ${nomes[1]}`
  return `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`
}

export function formatarIdentificacaoContato(
  tipo: TipoReconhecidoContato,
  t: FuncaoTradutorTermos,
  dependentes: readonly DependenteDoResponsavelBanco[] = [],
): string {
  if (tipo === 'desconhecido') return 'Desconhecido'
  if (tipo === 'cliente') return t('cliente', { maiuscula: true })
  if (tipo === 'ex_cliente') return `Ex-${t('cliente')}`
  if (tipo === 'cadastro') return `Cadastro sem ${t('vinculo')}`

  const rotuloRelacionado = t('contato_relacionado', { maiuscula: true })
  const ativos = dependentes.filter((d) => d.ativo)
  const escolhidos = ativos.length > 0 ? ativos : dependentes
  if (escolhidos.length === 0) return rotuloRelacionado
  return `${rotuloRelacionado} de ${juntarNomesEmPortugues(escolhidos.map((d) => d.nome))}`
}

async function travarTelefoneNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  telefoneCanonico: string,
): Promise<void> {
  await tx.execute(sql`
    select pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(${`${espacoId}:${telefoneCanonico}`}, ${SEMENTE_LOCK_CONTATO_TELEFONE})
    )
  `)
}

function calcularSituacao(
  ultimaMensagemEm: Date,
  respondidoHumanoEm: Date | null,
): SituacaoContatoRecebido {
  return respondidoHumanoEm !== null && respondidoHumanoEm.getTime() >= ultimaMensagemEm.getTime()
    ? 'respondido'
    : 'pendente'
}

export interface EntradaMensagemRecebidaAtendimento {
  tx: TransacaoNodePg
  espacoId: string
  avisoId?: string
  telefone: string
  enviadaEm: Date | null
  recebidaEm: Date
  tipo?: string
  // Nome do perfil do WhatsApp (ATD.2): repassado apenas ao funil quando o contato é desconhecido.
  // Nunca vai para contatos_recebidos, eventos, logs ou mensagens de erro.
  nomePerfil?: string | null
}

// Isola a chamada ao bloco vendas em savepoint: falha no funil não desfaz contato nem janela 24h,
// fica registrada só com IDs para a operação e é repetida numa tarefa própria sem duplicar.
async function garantirInteressadoIsolado(
  tx: TransacaoNodePg,
  espacoId: string,
  dados: {
    contatoId: string
    avisoId?: string
    telefoneCanonico: string
    nomePerfil?: string | null
    escritaEm: Date
    recebidaEm: Date
  },
): Promise<{ pendente: boolean }> {
  await tx.execute(sql`savepoint atd2_garantir_interessado`)
  try {
    await garantirInteressadoWhatsappNoBanco(tx, espacoId, {
      telefone: dados.telefoneCanonico,
      nomePerfil: dados.nomePerfil ?? null,
      escritaEm: dados.escritaEm,
      recebidaEm: dados.recebidaEm,
    })
    await tx.execute(sql`release savepoint atd2_garantir_interessado`)
    return { pendente: false }
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint atd2_garantir_interessado`)
    await tx.execute(sql`release savepoint atd2_garantir_interessado`)
    console.error(
      JSON.stringify({
        rota: 'atendimento.interessado_whatsapp',
        codigo: extrairCodigoErroBanco(erro),
        espacoId,
        contatoId: dados.contatoId,
        ...(dados.avisoId ? { avisoId: dados.avisoId } : {}),
      }),
    )
    await enfileirarTarefaNoBanco(
      tx,
      espacoId,
      {
        tipo: TIPO_TAREFA_GARANTIR_INTERESSADO_WHATSAPP,
        chaveIdempotencia: `atendimento:interessado:${dados.contatoId}:${dados.escritaEm.getTime()}`,
        dados: {
          contatoId: dados.contatoId,
          escritaEm: dados.escritaEm.toISOString(),
          recebidaEm: dados.recebidaEm.toISOString(),
          ...(dados.avisoId ? { avisoId: dados.avisoId } : {}),
        },
        proximaTentativaEm: dados.recebidaEm,
      },
      dados.recebidaEm,
    )
    return { pendente: true }
  }
}

// Registra um contato recebido pelo WhatsApp dentro da transação de app_sistema (ATD.1).
// A regra das 4 horas mede o intervalo entre uma mensagem e a seguinte usando a hora em que a pessoa escreveu,
// limitada à hora da chegada; quando a hora vem zero ou inválida, usa a hora da chegada.
export async function registrarMensagemRecebidaWhatsapp(
  entrada: EntradaMensagemRecebidaAtendimento,
): Promise<{ contatoId: string; criado: boolean; interessadoPendente?: boolean } | null> {
  const { tx, espacoId, recebidaEm, tipo } = entrada
  if (Number.isNaN(recebidaEm.getTime())) return null
  if (tipo && TIPOS_NAO_CONVERSA.has(tipo)) return null

  const horaEscritaValida =
    entrada.enviadaEm !== null &&
    !Number.isNaN(entrada.enviadaEm.getTime()) &&
    entrada.enviadaEm.getTime() > 0
  const enviadaEm = horaEscritaValida
    ? new Date(Math.min(entrada.enviadaEm!.getTime(), recebidaEm.getTime()))
    : recebidaEm

  const telefoneCanonico = telefoneWhatsappCanonico(entrada.telefone)
  if (!TELEFONE_CANONICO_VALIDO.test(telefoneCanonico)) return null

  // Serializa processamento simultâneo do mesmo número no mesmo espaço para impedir contato duplicado.
  await travarTelefoneNoEspaco(tx, espacoId, telefoneCanonico)

  const limiteInferior = new Date(enviadaEm.getTime() - JANELA_MESMO_CONTATO_MS)
  const limiteSuperior = new Date(enviadaEm.getTime() + JANELA_MESMO_CONTATO_MS)

  const [existente] = await tx
    .select({
      id: contatosRecebidos.id,
      tipoReconhecido: contatosRecebidos.tipoReconhecido,
      recebidoEm: contatosRecebidos.recebidoEm,
      ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm,
      respondidoHumanoEm: contatosRecebidos.respondidoHumanoEm,
      pendenteDesde: contatosRecebidos.pendenteDesde,
      resolvidoAte: contatosRecebidos.resolvidoAte,
      situacao: contatosRecebidos.situacao,
    })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        gt(contatosRecebidos.ultimaMensagemEm, limiteInferior),
        lt(contatosRecebidos.recebidoEm, limiteSuperior),
      ),
    )
    .orderBy(desc(contatosRecebidos.ultimaMensagemEm), desc(contatosRecebidos.id))
    .limit(1)

  if (existente) {
    const novoRecebidoEm =
      enviadaEm.getTime() < existente.recebidoEm.getTime() ? enviadaEm : existente.recebidoEm
    const novaUltimaMensagemEm =
      enviadaEm.getTime() > existente.ultimaMensagemEm.getTime()
        ? enviadaEm
        : existente.ultimaMensagemEm
    const novaSituacao = calcularSituacao(novaUltimaMensagemEm, existente.respondidoHumanoEm)

    const marcoTratadoMs = Math.max(
      existente.respondidoHumanoEm?.getTime() ?? -Infinity,
      existente.resolvidoAte?.getTime() ?? -Infinity,
    )
    const estavaPendenteAntes =
      existente.situacao === 'pendente' &&
      (existente.resolvidoAte === null ||
        existente.resolvidoAte.getTime() < existente.ultimaMensagemEm.getTime())
    const ficaPendenteDepois =
      novaSituacao === 'pendente' &&
      (existente.resolvidoAte === null ||
        existente.resolvidoAte.getTime() < novaUltimaMensagemEm.getTime())

    let novoPendenteDesde: Date | null
    if (!ficaPendenteDepois) {
      novoPendenteDesde = null
    } else if (!estavaPendenteAntes) {
      // Reabriu após resposta humana ou resolução manual: a espera começa nesta mensagem.
      novoPendenteDesde = enviadaEm
    } else {
      const basePendente =
        existente.pendenteDesde ??
        (marcoTratadoMs === -Infinity ? existente.recebidoEm : existente.ultimaMensagemEm)
      novoPendenteDesde =
        enviadaEm.getTime() > marcoTratadoMs && enviadaEm.getTime() < basePendente.getTime()
          ? enviadaEm
          : basePendente
    }

    const pendenteDesdeMudou =
      (novoPendenteDesde?.getTime() ?? null) !== (existente.pendenteDesde?.getTime() ?? null)

    if (
      novoRecebidoEm.getTime() !== existente.recebidoEm.getTime() ||
      novaUltimaMensagemEm.getTime() !== existente.ultimaMensagemEm.getTime() ||
      novaSituacao !== existente.situacao ||
      pendenteDesdeMudou
    ) {
      await tx
        .update(contatosRecebidos)
        .set({
          recebidoEm: novoRecebidoEm,
          ultimaMensagemEm: novaUltimaMensagemEm,
          situacao: novaSituacao,
          pendenteDesde: novoPendenteDesde,
        })
        .where(and(eq(contatosRecebidos.espacoId, espacoId), eq(contatosRecebidos.id, existente.id)))
    }
    let interessadoPendente = false
    if (existente.tipoReconhecido === 'desconhecido') {
      const res = await garantirInteressadoIsolado(tx, espacoId, {
        contatoId: existente.id,
        avisoId: entrada.avisoId,
        telefoneCanonico,
        nomePerfil: entrada.nomePerfil ?? null,
        escritaEm: enviadaEm,
        recebidaEm,
      })
      interessadoPendente = res.pendente
    }
    return { contatoId: existente.id, criado: false, interessadoPendente }
  }

  const candidatos = await reconhecerPessoasPorTelefoneSistemaNoBanco(tx, telefoneCanonico, recebidaEm)
  const { pessoaId, tipoReconhecido } = escolherReconhecimentoContato(candidatos)

  const [inserido] = await tx
    .insert(contatosRecebidos)
    .values({
      espacoId,
      canal: 'whatsapp',
      telefone: telefoneCanonico,
      pessoaId,
      tipoReconhecido,
      recebidoEm: enviadaEm,
      ultimaMensagemEm: enviadaEm,
      respondidoAutoEm: null,
      respondidoHumanoEm: null,
      primeiraRespostaHumanaEm: null,
      pendenteDesde: enviadaEm,
      situacao: 'pendente',
    })
    .returning({ id: contatosRecebidos.id })

  // Evento sem nome, telefone ou texto: apenas IDs e classificação neutra.
  await registrarEvento(tx, { espacoId }, {
    tipo: TIPOS_EVENTO_ATENDIMENTO.contatoRecebido,
    pessoaId,
    alvoTipo: 'contato_recebido',
    alvoId: inserido!.id,
    dados: { canal: 'whatsapp', tipoReconhecido, situacao: 'pendente' },
  })

  let interessadoPendente = false
  if (tipoReconhecido === 'desconhecido') {
    const res = await garantirInteressadoIsolado(tx, espacoId, {
      contatoId: inserido!.id,
      avisoId: entrada.avisoId,
      telefoneCanonico,
      nomePerfil: entrada.nomePerfil ?? null,
      escritaEm: enviadaEm,
      recebidaEm,
    })
    interessadoPendente = res.pendente
  }

  return { contatoId: inserido!.id, criado: true, interessadoPendente }
}

export interface EntradaEcoRespostaAtendimento {
  tx: TransacaoNodePg
  espacoId: string
  avisoId?: string
  telefone: string
  enviadaEm: Date | null
  recebidaEm: Date
  tipo?: string
}

// Marca todos os contatos pendentes daquele telefone cuja última mensagem seja anterior ou igual à resposta.
// Não sobrescreve contato já respondido, exceto se um eco anterior chegar atrasado e ainda for >= ultima_mensagem_em.
export async function registrarEcoRespostaWhatsapp(
  entrada: EntradaEcoRespostaAtendimento,
): Promise<{ contatosAtualizados: string[] } | null> {
  const { tx, espacoId, recebidaEm, tipo } = entrada
  if (Number.isNaN(recebidaEm.getTime())) return null
  if (tipo && TIPOS_NAO_CONVERSA.has(tipo)) return null
  if (
    entrada.enviadaEm === null ||
    Number.isNaN(entrada.enviadaEm.getTime()) ||
    entrada.enviadaEm.getTime() <= 0
  ) {
    return null
  }

  const momentoResposta = new Date(Math.min(entrada.enviadaEm.getTime(), recebidaEm.getTime()))
  const telefoneCanonico = telefoneWhatsappCanonico(entrada.telefone)
  if (!TELEFONE_CANONICO_VALIDO.test(telefoneCanonico)) return null

  await travarTelefoneNoEspaco(tx, espacoId, telefoneCanonico)

  const contatosAtualizados: string[] = []

  // 1) Marca todos os contatos pendentes alcançados por esta resposta e registra um evento por contato.
  // Preserva primeira_resposta_humana_em (gravada quando vazia ou corrigida se um eco anterior chegar atrasado).
  const pendentesAlcancados = await tx
    .select({
      id: contatosRecebidos.id,
      pessoaId: contatosRecebidos.pessoaId,
      respondidoHumanoEm: contatosRecebidos.respondidoHumanoEm,
      primeiraRespostaHumanaEm: contatosRecebidos.primeiraRespostaHumanaEm,
    })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        eq(contatosRecebidos.situacao, 'pendente'),
        lte(contatosRecebidos.ultimaMensagemEm, momentoResposta),
      ),
    )
    .orderBy(asc(contatosRecebidos.ultimaMensagemEm), asc(contatosRecebidos.id))

  for (const contato of pendentesAlcancados) {
    const referenciaPrimeira = contato.primeiraRespostaHumanaEm ?? contato.respondidoHumanoEm
    const novaPrimeiraResposta =
      referenciaPrimeira && referenciaPrimeira.getTime() < momentoResposta.getTime()
        ? referenciaPrimeira
        : momentoResposta

    await tx
      .update(contatosRecebidos)
      .set({
        respondidoHumanoEm: momentoResposta,
        primeiraRespostaHumanaEm: novaPrimeiraResposta,
        pendenteDesde: null,
        situacao: 'respondido',
      })
      .where(and(eq(contatosRecebidos.espacoId, espacoId), eq(contatosRecebidos.id, contato.id)))

    await registrarEvento(tx, { espacoId }, {
      tipo: TIPOS_EVENTO_ATENDIMENTO.contatoRespondido,
      pessoaId: contato.pessoaId,
      alvoTipo: 'contato_recebido',
      alvoId: contato.id,
      dados: { canal: 'whatsapp', situacao: 'respondido' },
    })
    contatosAtualizados.push(contato.id)
  }

  // 2) Exceção em contatos já respondidos: se um eco anterior chegar atrasado e ainda for >= ultima_mensagem_em,
  // vale a hora mais antiga que respondeu à última mensagem. Também corrige primeira_resposta_humana_em.
  const corrigidosAtrasados = await tx
    .update(contatosRecebidos)
    .set({
      respondidoHumanoEm: momentoResposta,
      primeiraRespostaHumanaEm: sql`least(coalesce(${contatosRecebidos.primeiraRespostaHumanaEm}, ${contatosRecebidos.respondidoHumanoEm}), ${momentoResposta.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(contatosRecebidos.espacoId, espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        eq(contatosRecebidos.situacao, 'respondido'),
        lte(contatosRecebidos.ultimaMensagemEm, momentoResposta),
        gt(contatosRecebidos.respondidoHumanoEm, momentoResposta),
      ),
    )
    .returning({ id: contatosRecebidos.id })

  for (const linha of corrigidosAtrasados) {
    contatosAtualizados.push(linha.id)
  }

  // 3) Se um eco ainda mais antigo chegar atrasado para contato que já tem resposta humana registrada
  // (mesmo que tenha reaberto depois), corrige primeira_resposta_humana_em sem mudar situacao.
  await tx
    .update(contatosRecebidos)
    .set({
      primeiraRespostaHumanaEm: momentoResposta,
    })
    .where(
      and(
        eq(contatosRecebidos.espacoId, espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        sql`${contatosRecebidos.respondidoHumanoEm} is not null`,
        lte(contatosRecebidos.recebidoEm, momentoResposta),
        sql`coalesce(${contatosRecebidos.primeiraRespostaHumanaEm}, ${contatosRecebidos.respondidoHumanoEm}) > ${momentoResposta.toISOString()}::timestamptz`,
      ),
    )

  // Tira a próxima ação "responder" de interessados novos no funil quando o dono responde pelo celular (ATD.2).
  // Isolado em savepoint para nunca desfazer o "respondido" do contato em caso de falha no bloco vendas.
  await tx.execute(sql`savepoint atd2_eco_interessado`)
  try {
    await marcarInteressadoRespondidoWhatsappNoBanco(tx, telefoneCanonico, momentoResposta)
    await tx.execute(sql`release savepoint atd2_eco_interessado`)
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint atd2_eco_interessado`)
    await tx.execute(sql`release savepoint atd2_eco_interessado`)
    let contatoIdRef = contatosAtualizados[0]
    if (!contatoIdRef) {
      const [recente] = await tx
        .select({ id: contatosRecebidos.id })
        .from(contatosRecebidos)
        .where(
          and(
            eq(contatosRecebidos.espacoId, espacoId),
            eq(contatosRecebidos.canal, 'whatsapp'),
            eq(contatosRecebidos.telefone, telefoneCanonico),
          ),
        )
        .orderBy(desc(contatosRecebidos.ultimaMensagemEm), desc(contatosRecebidos.id))
        .limit(1)
      contatoIdRef = recente?.id
    }
    console.error(
      JSON.stringify({
        rota: 'atendimento.eco_interessado_whatsapp',
        codigo: extrairCodigoErroBanco(erro),
        espacoId,
        contatosIds: contatosAtualizados,
        ...(entrada.avisoId ? { avisoId: entrada.avisoId } : {}),
      }),
    )
    const referencia = contatoIdRef ?? entrada.avisoId
    if (referencia) {
      await enfileirarTarefaNoBanco(
        tx,
        espacoId,
        {
          tipo: TIPO_TAREFA_MARCAR_INTERESSADO_RESPONDIDO_WHATSAPP,
          chaveIdempotencia: `atendimento:eco_interessado:${referencia}:${momentoResposta.getTime()}`,
          dados: {
            ...(contatoIdRef ? { contatoId: contatoIdRef } : {}),
            ...(entrada.avisoId ? { avisoId: entrada.avisoId } : {}),
            momentoResposta: momentoResposta.toISOString(),
          },
          proximaTentativaEm: recebidaEm,
        },
        recebidaEm,
      )
    }
  }

  return { contatosAtualizados }
}

// Leitura paginada dos contatos recebidos (restrita a dono e rahz), montando a identificação na hora.
export async function listarContatosRecebidos(
  executar: ExecutorTransacaoAtendimento,
  contexto: ContextoSessao,
  filtros: FiltrosListarContatosRecebidos,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoServicoAtendimento<RespostaListaContatosRecebidos>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para consultar contatos recebidos.',
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const { pagina, limite, situacao, tipo } = filtros

  const dados = await executar(contexto, async (tx): Promise<RespostaListaContatosRecebidos> => {
    const [dadosEspaco] = await tx
      .select({
        pacoteId: espacos.pacoteId,
        dicionario: espacos.dicionario,
        hojeEspaco: sql<string>`to_char((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      })
      .from(espacos)
      .where(eq(espacos.id, contexto.espacoId))
      .limit(1)

    const t = criarTradutorDoEspaco(
      dadosEspaco
        ? {
            pacoteId: dadosEspaco.pacoteId,
            dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
          }
        : undefined,
    )
    const hojeEspaco = dadosEspaco?.hojeEspaco ?? agora.toISOString().slice(0, 10)

    const condicoes = [eq(contatosRecebidos.espacoId, contexto.espacoId)]
    if (situacao) condicoes.push(eq(contatosRecebidos.situacao, situacao))
    if (tipo) condicoes.push(eq(contatosRecebidos.tipoReconhecido, tipo))

    const linhas = await tx
      .select({
        id: contatosRecebidos.id,
        canal: contatosRecebidos.canal,
        telefone: contatosRecebidos.telefone,
        pessoaId: contatosRecebidos.pessoaId,
        tipoReconhecido: contatosRecebidos.tipoReconhecido,
        recebidoEm: contatosRecebidos.recebidoEm,
        ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm,
        respondidoAutoEm: contatosRecebidos.respondidoAutoEm,
        respondidoHumanoEm: contatosRecebidos.respondidoHumanoEm,
        situacao: contatosRecebidos.situacao,
      })
      .from(contatosRecebidos)
      .where(and(...condicoes))
      .orderBy(desc(contatosRecebidos.ultimaMensagemEm), desc(contatosRecebidos.id))
      .limit(limite + 1)
      .offset(pagina * limite)

    const temMais = linhas.length > limite
    const paginaAtual = linhas.slice(0, limite)

    const pessoasIds = paginaAtual
      .map((linha) => linha.pessoaId)
      .filter((id): id is string => id !== null)
    const responsaveisIds = paginaAtual
      .filter((linha) => linha.tipoReconhecido === 'contato_relacionado' && linha.pessoaId !== null)
      .map((linha) => linha.pessoaId as string)

    const [nomesPorPessoa, dependentesPorResponsavel] = await Promise.all([
      listarNomesPessoasNoBanco(tx, contexto.espacoId, pessoasIds),
      listarDependentesDosResponsaveisNoBanco(tx, contexto.espacoId, responsaveisIds, hojeEspaco),
    ])

    const contatos: ContatoRecebidoDto[] = paginaAtual.map((linha) => ({
      id: linha.id,
      canal: linha.canal,
      telefone: linha.telefone,
      pessoaId: linha.pessoaId,
      pessoaNome: linha.pessoaId ? (nomesPorPessoa.get(linha.pessoaId) ?? null) : null,
      tipoReconhecido: linha.tipoReconhecido,
      identificacao: formatarIdentificacaoContato(
        linha.tipoReconhecido,
        t,
        linha.pessoaId ? (dependentesPorResponsavel.get(linha.pessoaId) ?? []) : [],
      ),
      recebidoEm: linha.recebidoEm.toISOString(),
      ultimaMensagemEm: linha.ultimaMensagemEm.toISOString(),
      respondidoAutoEm: linha.respondidoAutoEm ? linha.respondidoAutoEm.toISOString() : null,
      respondidoHumanoEm: linha.respondidoHumanoEm ? linha.respondidoHumanoEm.toISOString() : null,
      situacao: linha.situacao,
    }))

    return {
      contatos,
      pagina,
      limite,
      proximaPagina: temMais ? pagina + 1 : null,
    }
  })

  return { ok: true, dados }
}

interface GrupoPendenteAtendimento {
  id: string
  telefone: string
  pessoaId: string | null
  tipoReconhecido: TipoReconhecidoContato
  esperandoDesde: Date
  vistoAte: Date
  esperasContatos: Date[]
}

export interface ItemPendenteAtendimentoComMeta {
  item: ItemPendenteBruto
  telefone: string
  pessoaId: string | null
  esperasContatos: Date[]
}

// Regra única para listar e contar pendentes do atendimento (ATD.4):
// 1) um item por telefone, mesmo com vários contatos pendentes em dias diferentes;
// 2) está resolvido apenas enquanto resolvido_ate >= ultima_mensagem_em;
// 3) a espera conta de pendente_desde (ou recebido_em quando vazia, para compatibilidade com o Worker anterior);
// 4) números marcados como "Não é interessado" (ATD.8) ficam fora apenas quando tipo_reconhecido = 'desconhecido',
//    consultados exclusivamente pela porta pública do bloco vendas.
async function consultarGruposPendentesAtendimentoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<GrupoPendenteAtendimento[]> {
  const desconhecidosRes = await tx.execute<{ telefone: string }>(sql`
    select distinct cr.telefone
    from public.contatos_recebidos cr
    where cr.espaco_id = ${espacoId}::uuid
      and cr.situacao = 'pendente'
      and cr.tipo_reconhecido = 'desconhecido'
      and (cr.resolvido_ate is null or cr.resolvido_ate < cr.ultima_mensagem_em)
  `)

  const naoInteressados =
    desconhecidosRes.rows.length > 0
      ? await listarTelefonesNaoInteressadosAtivosNoBanco(
          tx,
          espacoId,
          desconhecidosRes.rows.map((linha) => linha.telefone),
        )
      : new Set<string>()

  const filtroNaoInteressados =
    naoInteressados.size > 0
      ? sql`and not (cr.tipo_reconhecido = 'desconhecido' and cr.telefone = any(${`{${[...naoInteressados].join(',')}}`}::text[]))`
      : sql``

  const res = await tx.execute<{
    id: string
    telefone: string
    pessoa_id: string | null
    tipo_reconhecido: TipoReconhecidoContato
    esperando_desde: string
    visto_ate: string
    esperas_contatos: string[]
  }>(sql`
    with pendentes as (
      select
        cr.id,
        cr.telefone,
        cr.pessoa_id,
        cr.tipo_reconhecido,
        cr.ultima_mensagem_em,
        coalesce(cr.pendente_desde, cr.recebido_em) as esperando_contato
      from public.contatos_recebidos cr
      where cr.espaco_id = ${espacoId}::uuid
        and cr.situacao = 'pendente'
        and (cr.resolvido_ate is null or cr.resolvido_ate < cr.ultima_mensagem_em)
        ${filtroNaoInteressados}
    ),
    agrupados as (
      select
        p.telefone,
        min(p.esperando_contato) as esperando_desde,
        max(p.ultima_mensagem_em) as visto_ate,
        array_agg(
          to_char(p.esperando_contato at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          order by p.esperando_contato asc
        ) as esperas_contatos
      from pendentes p
      group by p.telefone
    ),
    mais_recente as (
      select distinct on (p.telefone)
        p.telefone,
        p.id,
        p.pessoa_id,
        p.tipo_reconhecido
      from pendentes p
      order by p.telefone, p.ultima_mensagem_em desc, p.id desc
    )
    select
      mr.id::text as id,
      a.telefone,
      mr.pessoa_id::text as pessoa_id,
      mr.tipo_reconhecido,
      to_char(a.esperando_desde at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as esperando_desde,
      to_char(a.visto_ate at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as visto_ate,
      a.esperas_contatos
    from agrupados a
    join mais_recente mr on mr.telefone = a.telefone
    order by a.esperando_desde asc, mr.id asc
  `)

  return res.rows.map((linha) => ({
    id: linha.id,
    telefone: linha.telefone,
    pessoaId: linha.pessoa_id,
    tipoReconhecido: linha.tipo_reconhecido,
    esperandoDesde: new Date(linha.esperando_desde),
    vistoAte: new Date(linha.visto_ate),
    esperasContatos: (linha.esperas_contatos ?? []).map((iso) => new Date(iso)),
  }))
}

export async function contarPendentesAtendimentoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<number> {
  const grupos = await consultarGruposPendentesAtendimentoNoBanco(tx, espacoId)
  return grupos.length
}

export async function listarPendentesAtendimentoComMetaNoBanco(
  contexto: ContextoPendentes,
  parametros: { limite: number },
): Promise<ItemPendenteAtendimentoComMeta[]> {
  const grupos = await consultarGruposPendentesAtendimentoNoBanco(contexto.tx, contexto.espacoId)
  const pagina = grupos.slice(0, parametros.limite)
  if (pagina.length === 0) return []

  const pessoasIds = pagina
    .map((grupo) => grupo.pessoaId)
    .filter((id): id is string => id !== null)
  const responsaveisIds = pagina
    .filter((grupo) => grupo.tipoReconhecido === 'contato_relacionado' && grupo.pessoaId !== null)
    .map((grupo) => grupo.pessoaId as string)

  const [nomesPorPessoa, dependentesPorResponsavel] = await Promise.all([
    listarNomesPessoasNoBanco(contexto.tx, contexto.espacoId, pessoasIds),
    listarDependentesDosResponsaveisNoBanco(
      contexto.tx,
      contexto.espacoId,
      responsaveisIds,
      contexto.dataHoje,
    ),
  ])

  return pagina.map((grupo) => {
    const pessoaNome = grupo.pessoaId ? (nomesPorPessoa.get(grupo.pessoaId) ?? null) : null
    const dependentes = grupo.pessoaId ? (dependentesPorResponsavel.get(grupo.pessoaId) ?? []) : []
    return {
      item: {
        id: grupo.id,
        titulo: pessoaNome ?? formatarTelefonePendente(grupo.telefone),
        tipo: formatarIdentificacaoContato(grupo.tipoReconhecido, contexto.t, dependentes),
        esperandoDesde: grupo.esperandoDesde,
        vistoAte: grupo.vistoAte,
        linkConversa: montarLinkConversaWhatsapp(grupo.telefone),
      },
      telefone: grupo.telefone,
      pessoaId: grupo.pessoaId,
      esperasContatos: grupo.esperasContatos,
    }
  })
}

export async function listarPendentesAtendimentoNoBanco(
  contexto: ContextoPendentes,
  parametros: { limite: number },
): Promise<ItemPendenteBruto[]> {
  const entradas = await listarPendentesAtendimentoComMetaNoBanco(contexto, parametros)
  return entradas.map((entrada) => entrada.item)
}

// Marca como resolvidos todos os contatos pendentes daquele telefone até a hora vista na tela (ATD.4).
// Usa a trava por telefone (semente 4101) antes de atualizar. Não altera situacao nem o funil de interessados.
export async function resolverContatoPendenteNoBanco(
  contexto: ContextoPendentes,
  entrada: { itemId: string; vistoAte: Date },
): Promise<ResultadoResolverPendente> {
  if (contexto.papel !== 'dono') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Apenas o dono pode marcar um pendente como resolvido.',
    }
  }
  if (!z.uuid().safeParse(entrada.itemId).success) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Contato pendente não encontrado neste espaço.',
    }
  }
  if (Number.isNaN(entrada.vistoAte.getTime())) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Data de referência inválida.',
    }
  }

  const [referencia] = await contexto.tx
    .select({
      telefone: contatosRecebidos.telefone,
    })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, contexto.espacoId),
        eq(contatosRecebidos.id, entrada.itemId),
      ),
    )
    .limit(1)

  if (!referencia) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Contato pendente não encontrado neste espaço.',
    }
  }

  const telefoneCanonico = telefoneWhatsappCanonico(referencia.telefone)
  await travarTelefoneNoEspaco(contexto.tx, contexto.espacoId, telefoneCanonico)

  const alcancados = await contexto.tx
    .select({
      id: contatosRecebidos.id,
      pessoaId: contatosRecebidos.pessoaId,
      ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm,
    })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, contexto.espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        eq(contatosRecebidos.situacao, 'pendente'),
        or(
          isNull(contatosRecebidos.resolvidoAte),
          lt(contatosRecebidos.resolvidoAte, contatosRecebidos.ultimaMensagemEm),
        ),
        lte(contatosRecebidos.ultimaMensagemEm, entrada.vistoAte),
      ),
    )
    .orderBy(asc(contatosRecebidos.ultimaMensagemEm), asc(contatosRecebidos.id))

  for (const contato of alcancados) {
    await contexto.tx
      .update(contatosRecebidos)
      .set({
        resolvidoPor: contexto.usuarioId,
        resolvidoEm: contexto.agora,
        resolvidoAte: contato.ultimaMensagemEm,
      })
      .where(
        and(
          eq(contatosRecebidos.espacoId, contexto.espacoId),
          eq(contatosRecebidos.id, contato.id),
        ),
      )

    await registrarEvento(
      contexto.tx,
      { espacoId: contexto.espacoId },
      {
        tipo: TIPOS_EVENTO_ATENDIMENTO.contatoResolvido,
        pessoaId: contato.pessoaId,
        alvoTipo: 'contato_recebido',
        alvoId: contato.id,
        dados: { canal: 'whatsapp', resolvidoPor: contexto.usuarioId },
      },
    )
  }

  const [maisNovo] = await contexto.tx
    .select({ id: contatosRecebidos.id })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, contexto.espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, telefoneCanonico),
        eq(contatosRecebidos.situacao, 'pendente'),
        or(
          isNull(contatosRecebidos.resolvidoAte),
          lt(contatosRecebidos.resolvidoAte, contatosRecebidos.ultimaMensagemEm),
        ),
        gt(contatosRecebidos.ultimaMensagemEm, entrada.vistoAte),
      ),
    )
    .limit(1)

  if (alcancados.length === 0 && maisNovo) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Chegou uma nova mensagem deste contato depois que a lista carregou. Atualize antes de resolver.',
    }
  }

  if (alcancados.length === 0) {
    return { ok: true, jaResolvido: true }
  }

  return {
    ok: true,
    jaResolvido: false,
    ...(maisNovo ? { temMaisRecente: true } : {}),
  }
}

export const FONTE_PENDENTES_ATENDIMENTO: FontePendentes = {
  id: 'atendimento',
  bloco: 'nucleo',
  papelMinimo: 'dono',
  listar: listarPendentesAtendimentoNoBanco,
  contar: (contexto) => contarPendentesAtendimentoNoBanco(contexto.tx, contexto.espacoId),
  resolver: resolverContatoPendenteNoBanco,
}
