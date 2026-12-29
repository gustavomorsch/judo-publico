import { describe, expect, it } from 'vitest'
import { INDICADORES_PRODUCAO } from '../indicadores/index.ts'
import { criarTradutor, criarTradutorDoEspaco } from './dicionario.ts'
import {
  avaliarComparacaoCartaoIndicador,
  formatarLinhaComoEsta,
  formatarValorCartaoIndicador,
} from './indicadores-explicados.ts'
import {
  DESTINOS_ACAO_INDICADOR,
  obterCartoesIndicadorPacote,
  PACOTE_ARTES_MARCIAIS,
} from '../pacotes/index.ts'
import { NOMES_TELAS_POR_ROTA } from '../web/rotas.tsx'

describe('cartões de indicadores explicados no pacote (GES.5)', () => {
  it('define exatamente os quatro cartões do escopo, todos presentes no catálogo e com destinos válidos no app', () => {
    const cartoes = obterCartoesIndicadorPacote(PACOTE_ARTES_MARCIAIS)
    expect(cartoes.map((c) => c.indicadorId)).toEqual([
      'dinheiro.recebido',
      'dinheiro.em_atraso',
      'presenca.frequencia_media',
      'atendimento.respostas_em_24h',
    ])

    const idsCatalogo = new Set(INDICADORES_PRODUCAO.map((i) => i.id))
    const rotasApp = new Set(Object.keys(NOMES_TELAS_POR_ROTA))

    for (const destino of DESTINOS_ACAO_INDICADOR) {
      expect(rotasApp.has(destino), `Destino ${destino} precisa existir no app`).toBe(true)
    }

    const t = criarTradutor(PACOTE_ARTES_MARCIAIS.dicionario)
    for (const cartao of cartoes) {
      expect(idsCatalogo.has(cartao.indicadorId), `${cartao.indicadorId} precisa estar no catálogo`).toBe(true)
      expect(DESTINOS_ACAO_INDICADOR).toContain(cartao.proximaAcao.destino)
      expect(rotasApp.has(cartao.proximaAcao.destino)).toBe(true)
      expect(cartao.oQueE(t).length).toBeGreaterThan(10)
      expect(cartao.alavancas.length).toBeGreaterThanOrEqual(2)
      expect(cartao.alavancas.length).toBeLessThanOrEqual(3)
      expect(cartao.proximaAcao.rotulo(t).length).toBeGreaterThan(3)
      // Sem travessão em nenhum texto dos cartões.
      expect(cartao.oQueE(t)).not.toContain('—')
      expect(cartao.proximaAcao.rotulo(t)).not.toContain('—')
      for (const alavanca of cartao.alavancas) {
        expect(alavanca(t)).not.toContain('—')
      }
    }
  })

  it('CA5: aplica o dicionário personalizado quando aluno vira estudante', () => {
    const cartoes = obterCartoesIndicadorPacote(PACOTE_ARTES_MARCIAIS)
    const tEstudante = criarTradutorDoEspaco({
      pacoteId: PACOTE_ARTES_MARCIAIS.id,
      dicionario: {
        cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
      },
    })

    for (const cartao of cartoes) {
      const textos = [
        cartao.titulo ? cartao.titulo(tEstudante) : '',
        cartao.oQueE(tEstudante),
        ...cartao.alavancas.map((a) => a(tEstudante)),
        cartao.proximaAcao.rotulo(tEstudante),
      ].join(' ')
      expect(textos.toLowerCase()).toContain('estudante')
      expect(textos.toLowerCase()).not.toContain('aluno')
    }
  })

  it('separa os dois cartões do painel financeiro e os dois do painel de clientes', () => {
    const cartoes = obterCartoesIndicadorPacote(PACOTE_ARTES_MARCIAIS)
    expect(cartoes.filter((c) => c.painel === 'financeiro').map((c) => c.indicadorId)).toEqual([
      'dinheiro.recebido',
      'dinheiro.em_atraso',
    ])
    expect(cartoes.filter((c) => c.painel === 'clientes').map((c) => c.indicadorId)).toEqual([
      'presenca.frequencia_media',
      'atendimento.respostas_em_24h',
    ])
  })
})

describe('formatação e comparação de "Como está" (GES.5)', () => {
  it('CA2: formata valor, meta e mês anterior no formato exato esperado', () => {
    const linha = formatarLinhaComoEsta(
      {
        valorAtual: 64_000,
        unidade: 'centavos',
        meta: { metaId: 'm1', valorAlvo: 30_000, fim: '2026-12-31', situacao: 'no_ritmo' },
        anterior: { mes: '2026-10', valor: 82_000, confiavel: true },
      },
      '2026-11',
    )
    expect(linha).toBe('R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00')
  })

  it('inclui o ano no mês anterior quando ocorre virada de ano', () => {
    const linha = formatarLinhaComoEsta(
      {
        valorAtual: 64_000,
        unidade: 'centavos',
        meta: { metaId: 'm1', valorAlvo: 30_000, fim: '2026-03-31', situacao: 'no_ritmo' },
        anterior: { mes: '2025-12', valor: 82_000, confiavel: true },
      },
      '2026-01',
    )
    expect(linha).toBe('R$ 640,00 · meta R$ 300,00 · dezembro de 2025 R$ 820,00')
  })

  it('mostra "sem meta", "sem dados" (nunca zero) e "sem histórico" quando aplicável', () => {
    expect(
      formatarLinhaComoEsta(
        {
          valorAtual: null,
          unidade: 'percentual',
          meta: null,
          anterior: { mes: '2026-10', valor: null, confiavel: true },
        },
        '2026-11',
      ),
    ).toBe('sem dados · sem meta · outubro sem dados')

    expect(
      formatarLinhaComoEsta(
        {
          valorAtual: 45_000,
          unidade: 'centavos',
          meta: null,
          anterior: { mes: '2026-10', valor: null, confiavel: false },
        },
        '2026-11',
      ),
    ).toBe('R$ 450,00 · sem meta · outubro sem histórico')

    expect(formatarValorCartaoIndicador(null, 'percentual')).toBe('sem dados')
    expect(formatarValorCartaoIndicador(null, 'percentual', { maiusculaSemDados: true })).toBe(
      'Sem dados',
    )
  })

  it('avalia melhora e piora conforme o sentido bom e sempre menciona "até hoje"', () => {
    // Em atraso (sentido descer): caiu = melhorou; subiu = piorou.
    const atrasoMelhorou = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'dinheiro.em_atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        valorAtual: 64_000,
        anterior: { mes: '2026-10', valor: 82_000, confiavel: true },
      },
      '2026-11',
    )
    expect(atrasoMelhorou.estado).toBe('melhorou')
    expect(atrasoMelhorou.texto).toContain('Melhorou até hoje')
    expect(atrasoMelhorou.texto).toContain('R$ 180,00')

    const atrasoPiorou = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'dinheiro.em_atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        valorAtual: 95_000,
        anterior: { mes: '2026-10', valor: 82_000, confiavel: true },
      },
      '2026-11',
    )
    expect(atrasoPiorou.estado).toBe('piorou')
    expect(atrasoPiorou.texto).toContain('Piorou até hoje')

    // Frequência média (sentido subir): subiu = melhorou; caiu = piorou.
    const freqMelhorou = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'presenca.frequencia_media',
        unidade: 'percentual',
        sentidoBom: 'subir',
        valorAtual: 88,
        anterior: { mes: '2026-10', valor: 82, confiavel: true },
      },
      '2026-11',
    )
    expect(freqMelhorou.estado).toBe('melhorou')
    expect(freqMelhorou.texto).toContain('6 p.p.')

    const freqPiorou = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'presenca.frequencia_media',
        unidade: 'percentual',
        sentidoBom: 'subir',
        valorAtual: 75,
        anterior: { mes: '2026-10', valor: 82, confiavel: true },
      },
      '2026-11',
    )
    expect(freqPiorou.estado).toBe('piorou')
    expect(freqPiorou.texto).toContain('7 p.p.')
  })

  it('em Recebido nunca conclui que piorou só porque o mês atual ainda está em andamento', () => {
    const emAndamento = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'dinheiro.recebido',
        unidade: 'centavos',
        sentidoBom: 'subir',
        valorAtual: 200_000,
        anterior: { mes: '2026-10', valor: 450_000, confiavel: true },
      },
      '2026-11',
    )
    expect(emAndamento.estado).toBe('em_andamento')
    expect(emAndamento.texto).toContain('até hoje')
    expect(emAndamento.texto.toLowerCase()).not.toContain('piorou')
    expect(emAndamento.texto).toContain('R$ 2.500,00')

    const jaPassou = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'dinheiro.recebido',
        unidade: 'centavos',
        sentidoBom: 'subir',
        valorAtual: 500_000,
        anterior: { mes: '2026-10', valor: 450_000, confiavel: true },
      },
      '2026-11',
    )
    expect(jaPassou.estado).toBe('melhorou')
    expect(jaPassou.texto).toContain('Melhorou até hoje')
  })

  it('sinaliza sem histórico e sem dados com texto claro', () => {
    const semHistorico = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'dinheiro.em_atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        valorAtual: 64_000,
        anterior: { mes: '2025-12', valor: null, confiavel: false },
      },
      '2026-01',
    )
    expect(semHistorico.estado).toBe('sem_historico')
    expect(semHistorico.texto).toContain('dezembro de 2025')
    expect(semHistorico.texto).toContain('até hoje')

    const semDados = avaliarComparacaoCartaoIndicador(
      {
        indicadorId: 'atendimento.respostas_em_24h',
        unidade: 'percentual',
        sentidoBom: 'subir',
        valorAtual: null,
        anterior: { mes: '2026-10', valor: 80, confiavel: true },
      },
      '2026-11',
    )
    expect(semDados.estado).toBe('sem_base')
    expect(semDados.texto).toContain('até hoje')
  })
})
