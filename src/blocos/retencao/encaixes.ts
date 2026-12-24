import type { ContextoEncaixe, Encaixe, ItemCartao } from '../../encaixes/tipos.ts'
import type { FuncaoTradutorTermos } from '../../lib/dicionario.ts'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import { formatarAusenciasSeguidas } from '../../lib/frequencia.ts'
import { flexaoGenero } from '../../lib/implantacao.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { obterConfiguracaoRetencaoPacote, obterPacote, type TipoRelacao } from '../../pacotes/index.ts'
import { lerConfiguracaoEspacoNoBanco } from '../nucleo/index.ts'
import { familia, listarNomesPessoasNoBanco, obterContatoPessoaNoBanco } from '../pessoas/index.ts'
import type { SinalFinanceiro, SinalFrequencia } from './calculo.ts'
import { listarRiscosAltosNoBanco, type RiscoAltoBanco } from './servico.ts'

export const ID_ENCAIXE_RISCO_AFASTAMENTO = 'retencao.risco_afastamento'
export const LIMITE_ALERTAS_HOJE = 10

const DIAS_SEMANA_PLURAL = ['domingos', 'segundas', 'terças', 'quartas', 'quintas', 'sextas', 'sábados']

function formatarFaltasMesmoDia({ diaSemana, quantidade }: { diaSemana: number; quantidade: number }): string {
  const artigo = diaSemana === 0 || diaSemana === 6 ? 'nos últimos' : 'nas últimas'
  return `${artigo} ${quantidade} ${DIAS_SEMANA_PLURAL[diaSemana]}`
}

export function descreverSinal(sinal: SinalFrequencia | SinalFinanceiro, t: FuncaoTradutorTermos): string {
  switch (sinal.tipo) {
    case 'queda_frequencia':
      return `Frequência caiu de ${sinal.mediaPercentual}% para ${sinal.mesPercentual}%`
    case 'faltas_seguidas':
      return formatarAusenciasSeguidas(sinal.quantidade, t, flexaoGenero(t, 'compromisso', 'm', 'f') as 'm' | 'f') ?? ''
    case 'faltas_mesmo_dia':
      return `Faltou ${sinal.dias.map(formatarFaltasMesmoDia).join(' e ')}`
    case 'sem_presenca':
      return `Não veio nos últimos ${sinal.dias} dias`
    case 'atraso_pagamento':
      return `Pagamento atrasado há mais de ${sinal.dias} dias`
  }
}

// O artigo só entra quando o parentesco cadastrado o informa; nunca é deduzido do nome.
const ARTIGO_POR_RELACAO: Partial<Record<TipoRelacao, string>> = { mae: 'a ', avo_f: 'a ', pai: 'o ', avo_m: 'o ' }

async function obterContatoPrincipal(ctx: ContextoEncaixe, pessoaId: string) {
  const resultado = await familia((_contexto, fn) => fn(ctx.tx), ctx, pessoaId)
  // familia() já devolve o contato principal primeiro.
  const responsavel = resultado.ok ? resultado.dados.responsaveis[0] : undefined
  if (responsavel) {
    return {
      nome: extrairPrimeiroNome(responsavel.nome),
      artigo: ARTIGO_POR_RELACAO[responsavel.tipo] ?? '',
      telefone: responsavel.telefone,
    }
  }
  const propria = await obterContatoPessoaNoBanco(ctx.tx, ctx.espacoId, pessoaId)
  return propria && { nome: extrairPrimeiroNome(propria.nome), artigo: '', telefone: propria.telefone }
}

async function montarItem(ctx: ContextoEncaixe, risco: RiscoAltoBanco, nome: string): Promise<ItemCartao> {
  const contato = await obterContatoPrincipal(ctx, risco.pessoaId)
  const link = gerarLinkWhatsApp(contato?.telefone)
  const frases = risco.sinais.map((sinal) => descreverSinal(sinal, ctx.t))
  if (contato) frases.push(`Ligar para ${contato.artigo}${contato.nome}${link ? '' : ' (sem telefone cadastrado)'}`)
  return {
    id: risco.pessoaId,
    titulo: nome,
    detalhe: `${frases.join('. ')}.`,
    ...(contato && link
      ? { acao: { rotulo: 'WhatsApp', destino: link, rotuloAcessivel: `WhatsApp de ${contato.nome}` } }
      : {}),
  }
}

export const encaixeRiscoAfastamento: Encaixe = {
  id: ID_ENCAIXE_RISCO_AFASTAMENTO,
  tela: 'hoje',
  bloco: 'presenca',
  prioridade: 13,
  papelMinimo: 'equipe',
  async carregar(ctx) {
    const { pacoteId } = await lerConfiguracaoEspacoNoBanco(ctx.tx, ctx.espacoId)
    const configuracao = obterConfiguracaoRetencaoPacote(obterPacote(pacoteId))
    if (!configuracao) return []

    const { total, itens } = await listarRiscosAltosNoBanco(ctx.tx, ctx.espacoId, {
      pontosRiscoAlto: configuracao.pontosRiscoAlto,
      verPagamentos: ctx.papel !== 'equipe' && ctx.blocosLigados.includes('dinheiro'),
      limite: LIMITE_ALERTAS_HOJE,
    })
    if (itens.length === 0) return []

    const nomes = await listarNomesPessoasNoBanco(ctx.tx, ctx.espacoId, itens.map((item) => item.pessoaId))
    const linhas: ItemCartao[] = []
    for (const item of itens) {
      linhas.push(await montarItem(ctx, item, nomes.get(item.pessoaId) ?? ctx.t('cliente', { maiuscula: true })))
    }

    return [
      {
        id: ID_ENCAIXE_RISCO_AFASTAMENTO,
        encaixeId: ID_ENCAIXE_RISCO_AFASTAMENTO,
        bloco: 'presenca',
        prioridade: 13,
        titulo: `Sinais de afastamento (${total.toLocaleString('pt-BR')})`,
        ...(total > itens.length ? { subtitulo: `Mostrando os ${itens.length} com mais sinais` } : {}),
        conteudo: { tipo: 'lista', itens: linhas },
      },
    ]
  },
}

export const ENCAIXES_RETENCAO: readonly Encaixe[] = [encaixeRiscoAfastamento]
