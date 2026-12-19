import { and, asc, eq } from 'drizzle-orm'
import type { Cartao, Encaixe } from '../../encaixes/tipos.ts'
import { formatarTituloContaAmanha, obterRotuloContaPagar } from '../../lib/contas-pagar.ts'
import { formatarDataIsoBr, formatarMoedaCentavos, somarDiasIso } from '../../lib/dinheiro.ts'
import { listarNomesPessoasNoBanco, listarOrganizacoesNoBanco } from '../pessoas/index.ts'
import { categorias, contasPagar } from './esquema.ts'

export const ID_ENCAIXE_CONTAS_AMANHA = 'dinheiro.contas_amanha'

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

export const ENCAIXES_DINHEIRO: readonly Encaixe[] = [encaixeContasAmanha]
