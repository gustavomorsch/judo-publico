import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import type { Cartao, Encaixe } from '../../encaixes/tipos.ts'
import { formatarTituloContaAmanha, obterRotuloContaPagar } from '../../lib/contas-pagar.ts'
import {
  formatarDataIsoBr,
  formatarMoedaCentavos,
  ROTULOS_PENDENCIA_PROVEDOR_COBRANCA,
  somarDiasIso,
} from '../../lib/dinheiro.ts'
import { listarNomesPessoasNoBanco, listarOrganizacoesNoBanco } from '../pessoas/index.ts'
import { categorias, cobrancaItens, cobrancas, contasPagar } from './esquema.ts'

export const ID_ENCAIXE_CONTAS_AMANHA = 'dinheiro.contas_amanha'
export const ID_ENCAIXE_PENDENCIAS_PROVEDOR = 'dinheiro.pendencias_provedor'

export const encaixeContasAmanha: Encaixe = {
  id: ID_ENCAIXE_CONTAS_AMANHA,
  tela: 'hoje',
  bloco: 'dinheiro',
  prioridade: 15,
  papelMinimo: 'dono',
  async carregar(ctx): Promise<Cartao[]> {
    const amanha = somarDiasIso(ctx.dataHoje, 1)

    const linhas = await ctx.tx
      .select({
        id: contasPagar.id,
        descricao: contasPagar.descricao,
        valorCentavos: contasPagar.valorCentavos,
        vencimento: contasPagar.vencimento,
        favorecidoPessoaId: contasPagar.favorecidoPessoaId,
        favorecidoOrganizacaoId: contasPagar.favorecidoOrganizacaoId,
        favorecidoTexto: contasPagar.favorecidoTexto,
        categoriaNome: categorias.nome,
      })
      .from(contasPagar)
      .innerJoin(
        categorias,
        and(eq(categorias.espacoId, contasPagar.espacoId), eq(categorias.id, contasPagar.categoriaId)),
      )
      .where(
        and(
          eq(contasPagar.espacoId, ctx.espacoId),
          eq(contasPagar.situacao, 'aberta'),
          eq(contasPagar.vencimento, amanha),
        ),
      )
      .orderBy(asc(contasPagar.id))
      .limit(20)

    if (linhas.length === 0) return []

    const pessoasIds = linhas
      .map((linha) => linha.favorecidoPessoaId)
      .filter((id): id is string => id !== null)
    const temOrganizacoes = linhas.some((linha) => linha.favorecidoOrganizacaoId !== null)

    const [nomesPessoas, listaOrgs] = await Promise.all([
      listarNomesPessoasNoBanco(ctx.tx, ctx.espacoId, pessoasIds),
      temOrganizacoes ? listarOrganizacoesNoBanco(ctx.tx, ctx.espacoId) : Promise.resolve([]),
    ])
    const nomesOrgs = new Map(listaOrgs.map((org) => [org.id, org.nome]))

    const resolvidas = linhas.map((linha) => {
      const favorecidoNome =
        linha.favorecidoTexto ??
        (linha.favorecidoPessoaId ? nomesPessoas.get(linha.favorecidoPessoaId) : undefined) ??
        (linha.favorecidoOrganizacaoId ? nomesOrgs.get(linha.favorecidoOrganizacaoId) : undefined) ??
        ''
      const rotulo = obterRotuloContaPagar({
        descricao: linha.descricao,
        favorecidoNome,
        categoriaNome: linha.categoriaNome,
      })
      return {
        ...linha,
        favorecidoNome,
        rotulo,
      }
    })

    if (resolvidas.length === 1) {
      const conta = resolvidas[0]!
      const subtitulo =
        conta.favorecidoNome && conta.favorecidoNome !== conta.rotulo
          ? `${conta.favorecidoNome} · ${conta.categoriaNome}`
          : conta.categoriaNome
      return [
        {
          id: ID_ENCAIXE_CONTAS_AMANHA,
          encaixeId: ID_ENCAIXE_CONTAS_AMANHA,
          bloco: 'dinheiro',
          prioridade: 15,
          titulo: formatarTituloContaAmanha(conta.rotulo),
          subtitulo,
          conteudo: {
            tipo: 'texto',
            mensagem: `${formatarMoedaCentavos(conta.valorCentavos)} · vence em ${formatarDataIsoBr(conta.vencimento)}`,
          },
          acao: {
            rotulo: 'Ver contas a pagar',
            destino: '/contas',
          },
        },
      ]
    }

    return [
      {
        id: ID_ENCAIXE_CONTAS_AMANHA,
        encaixeId: ID_ENCAIXE_CONTAS_AMANHA,
        bloco: 'dinheiro',
        prioridade: 15,
        titulo: `Contas a pagar amanhã (${resolvidas.length.toLocaleString('pt-BR')})`,
        conteudo: {
          tipo: 'lista',
          itens: resolvidas.map((conta) => ({
            id: conta.id,
            titulo: formatarTituloContaAmanha(conta.rotulo),
            detalhe: conta.favorecidoNome
              ? `${formatarMoedaCentavos(conta.valorCentavos)} · ${conta.favorecidoNome}`
              : `${formatarMoedaCentavos(conta.valorCentavos)} · ${conta.categoriaNome}`,
            etiqueta: formatarDataIsoBr(conta.vencimento),
          })),
        },
        acao: {
          rotulo: 'Ver contas a pagar',
          destino: '/contas',
        },
      },
    ]
  },
}

export const encaixePendenciasProvedor: Encaixe = {
  id: ID_ENCAIXE_PENDENCIAS_PROVEDOR,
  tela: 'hoje',
  bloco: 'dinheiro',
  prioridade: 14,
  papelMinimo: 'dono',
  async carregar(ctx): Promise<Cartao[]> {
    const linhas = await ctx.tx
      .select({
        id: cobrancas.id,
        vencimento: cobrancas.vencimento,
        valorTotalCentavos: cobrancas.valorTotalCentavos,
        pendenciaProvedor: cobrancas.pendenciaProvedor,
      })
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, ctx.espacoId), isNotNull(cobrancas.pendenciaProvedor)))
      .orderBy(desc(cobrancas.pendenciaProvedorEm), desc(cobrancas.id))
      .limit(20)

    if (linhas.length === 0) return []

    const somenteEstorno = linhas.every((l) => l.pendenciaProvedor === 'estorno')
    // A devolução precisa dizer de quem é a taxa: a descrição do item ligado à inscrição traz a oferta e o primeiro nome.
    // Um desconto acrescenta outro item, sem referência, que não serve de rótulo.
    const devolucoes = linhas.filter((l) => l.pendenciaProvedor === 'devolucao').map((l) => l.id)
    const itens = devolucoes.length
      ? await ctx.tx
          .select({ cobrancaId: cobrancaItens.cobrancaId, descricao: cobrancaItens.descricao })
          .from(cobrancaItens)
          .where(
            and(
              eq(cobrancaItens.espacoId, ctx.espacoId),
              inArray(cobrancaItens.cobrancaId, devolucoes),
              isNotNull(cobrancaItens.referenciaTipo),
            ),
          )
      : []
    const descricoes = new Map(itens.map((item) => [item.cobrancaId, `${item.descricao} · `]))
    // A devolução se decide no evento, onde está quem cancelou.
    const acao =
      devolucoes.length > 0
        ? { rotulo: `Ver ${ctx.t('evento', { plural: true })}`, destino: '/eventos' }
        : { rotulo: `Ver ${ctx.t('cobranca', { plural: true })}`, destino: '/cobrancas' }

    if (linhas.length === 1) {
      const item = linhas[0]!
      const titulo =
        item.pendenciaProvedor !== null
          ? ROTULOS_PENDENCIA_PROVEDOR_COBRANCA[item.pendenciaProvedor]
          : 'Aviso do provedor para conferir'
      return [
        {
          id: ID_ENCAIXE_PENDENCIAS_PROVEDOR,
          encaixeId: ID_ENCAIXE_PENDENCIAS_PROVEDOR,
          bloco: 'dinheiro',
          prioridade: 14,
          titulo,
          conteudo: {
            tipo: 'texto',
            mensagem: `${descricoes.get(item.id) ?? ''}${formatarMoedaCentavos(item.valorTotalCentavos)} · vencimento ${formatarDataIsoBr(item.vencimento)} · sem alteração automática`,
          },
          acao,
        },
      ]
    }

    const totalTexto = linhas.length.toLocaleString('pt-BR')
    const titulo = somenteEstorno
      ? `Estornos do provedor para conferir (${totalTexto})`
      : devolucoes.length === linhas.length
        ? `Taxas pagas: decidir devolução (${totalTexto})`
        : devolucoes.length > 0
          ? `Avisos de pagamento para conferir (${totalTexto})`
          : `Avisos do provedor para conferir (${totalTexto})`

    return [
      {
        id: ID_ENCAIXE_PENDENCIAS_PROVEDOR,
        encaixeId: ID_ENCAIXE_PENDENCIAS_PROVEDOR,
        bloco: 'dinheiro',
        prioridade: 14,
        titulo,
        conteudo: {
          tipo: 'lista',
          itens: linhas.map((item) => ({
            id: item.id,
            titulo:
              item.pendenciaProvedor !== null
                ? ROTULOS_PENDENCIA_PROVEDOR_COBRANCA[item.pendenciaProvedor]
                : 'Aviso do provedor para conferir',
            detalhe: `${descricoes.get(item.id) ?? ''}${formatarMoedaCentavos(item.valorTotalCentavos)} · vencimento ${formatarDataIsoBr(item.vencimento)}`,
          })),
        },
        acao,
      },
    ]
  },
}

export const ENCAIXES_DINHEIRO: readonly Encaixe[] = [
  encaixePendenciasProvedor,
  encaixeContasAmanha,
]
