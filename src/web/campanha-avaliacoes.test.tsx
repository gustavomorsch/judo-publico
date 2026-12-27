import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encode as encodeQr } from 'uqr'
import type { ResumoCampanhaAvaliacoesDto } from '@/lib/reputacao'
import type { EspacoUsuario } from './espacos-api'
import TelaCampanhaAvaliacoes from './campanha-avaliacoes'

const ESPACO_BASE: EspacoUsuario = {
  id: '01950000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas'],
  dicionario: {},
  camposExtrasPessoa: [],
}

const RESUMO_BASE: ResumoCampanhaAvaliacoesDto = {
  fuso: 'America/Sao_Paulo',
  escolaNome: 'Judô Exemplo',
  apelido: 'judo-exemplo',
  caminhoLinkGeral: '/e/judo-exemplo/avaliar',
  urlAvaliacaoGoogle: 'https://g.page/r/judo-exemplo-demo/review',
  ritmoSemanalSugerido: 15,
  totalAvaliacoesLinkGeral: 4,
  avaliacoesPorSemana: [
    { semanaInicio: '2026-12-21', semanaFim: '2026-12-27', total: 3 },
    { semanaInicio: '2026-12-14', semanaFim: '2026-12-20', total: 1 },
  ],
  filaAssistida: {
    preparadas: 15,
    enviadas: 12,
  },
}

function montarTela(espaco: EspacoUsuario = ESPACO_BASE) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute()
  const campanhaRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <TelaCampanhaAvaliacoes espaco={espaco} />,
  })
  const mensagensRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/mensagens',
    component: () => <div>Mensagens a enviar</div>,
  })
  const routeTree = rootRoute.addChildren([campanhaRoute, mensagensRoute])
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TelaCampanhaAvaliacoes (REP.4)', () => {
  it('exibe os quatro estados: carregando, erro com retentativa, vazio sem avaliações e sucesso completo com QR code uqr e cópia', async () => {
    let resolverPrimeira: ((resposta: Response) => void) | undefined
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolver) => {
            resolverPrimeira = resolver
          }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(RESUMO_BASE), { status: 200 }))

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    montarTela()

    // 1. Estado carregando.
    expect(await screen.findByLabelText('Carregando campanha de avaliações')).toBeVisible()

    // 2. Estado erro (nunca aparece como vazio).
    resolverPrimeira!(
      new Response(JSON.stringify({ error: { message: 'Falha temporária no servidor.' } }), {
        status: 500,
      }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária no servidor.')

    // 3. Tentar novamente leva ao estado de sucesso completo.
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByTestId('link-geral-campanha')).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const urlEsperada = `${window.location.origin}/e/judo-exemplo/avaliar`
    expect(screen.getByTestId('link-geral-campanha')).toHaveTextContent(urlEsperada)

    // CA4: QR code gerado via uqr codifica exatamente a URL completa do link geral.
    const qrSvg = screen.getByRole('img', { name: 'QR code do link geral de avaliação' })
    expect(qrSvg).toHaveAttribute('data-qr-valor', urlEsperada)
    const esperadoQr = encodeQr(urlEsperada, { ecc: 'M', border: 2 }).data
    expect(qrSvg).toHaveAttribute('viewBox', `0 0 ${esperadoQr.length} ${esperadoQr.length}`)

    // CA1: texto pronto para grupos sem travessão e botão de copiar funcionando.
    const textoGrupos = screen.getByTestId('texto-grupos-campanha').textContent ?? ''
    expect(textoGrupos).toContain('Judô Exemplo')
    expect(textoGrupos).toContain(urlEsperada)
    expect(textoGrupos).not.toContain('\u2014')

    fireEvent.click(screen.getByRole('button', { name: 'Copiar texto' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(textoGrupos))
    expect(screen.getByRole('button', { name: 'Texto copiado' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Copiar link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(urlEsperada))
    expect(screen.getByRole('button', { name: 'Link copiado' })).toBeVisible()

    // CA3: contagem por semana com plural e singular corretos.
    expect(screen.getByText('21/12 a 27/12/2026')).toBeVisible()
    expect(screen.getByText('3 avaliações')).toBeVisible()
    expect(screen.getByText('14/12 a 20/12/2026')).toBeVisible()
    expect(screen.getByText('1 avaliação')).toBeVisible()

    // C.11: botões para baixar (SVG standalone) e imprimir o QR code sem dependência nova.
    let blobBaixado: Blob | null = null
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      blobBaixado = obj as Blob
      return 'blob:qrcode-teste'
    })
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickAnchorSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})

    fireEvent.click(screen.getByRole('button', { name: 'Baixar QR code' }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(clickAnchorSpy).toHaveBeenCalledTimes(1)
    expect(blobBaixado).toBeInstanceOf(Blob)
    expect(blobBaixado!.type).toContain('image/svg+xml')
    expect(revokeObjectURL).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Imprimir QR code' }))
    expect(printSpy).toHaveBeenCalledTimes(1)

    // Cartaz exclusivo de impressão existe no DOM (oculto na tela normal) com nome da escola, QR code e link.
    const cartazImpressao = screen.getByLabelText('Cartaz do QR code para impressão')
    expect(cartazImpressao).toHaveAttribute('data-impressao-qr-campanha', 'true')
    expect(cartazImpressao).toHaveClass('hidden')
    expect(cartazImpressao).toHaveTextContent('Judô Exemplo')
    expect(screen.getByTestId('link-impressao-qr-campanha')).toHaveTextContent(urlEsperada)
  })

  it('mostra aviso claro sem link nem QR code quebrado quando o espaço não tem apelido configurado', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...RESUMO_BASE,
          apelido: null,
          caminhoLinkGeral: null,
          totalAvaliacoesLinkGeral: 0,
          avaliacoesPorSemana: [],
          filaAssistida: { preparadas: 0, enviadas: 0 },
        } satisfies ResumoCampanhaAvaliacoesDto),
        { status: 200 },
      ),
    )

    montarTela()

    expect(await screen.findByText('Link geral ainda não configurado')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(/Peça à Rahz para configurar o apelido/)
    expect(screen.queryByTestId('link-geral-campanha')).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'QR code do link geral de avaliação' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('texto-grupos-campanha')).not.toBeInTheDocument()
    expect(screen.getByText('Ainda não há avaliações recebidas pelo link geral.')).toBeVisible()
  })

  it('suporta dicionário personalizado do espaço e pior caso (nome longo, virada de ano e contagens grandes)', async () => {
    const espacoPersonalizado: EspacoUsuario = {
      ...ESPACO_BASE,
      nome: 'Associação Desportiva e Educacional de Artes Marciais Tradicionais da Zona Sul do Rio de Janeiro Ltda',
      dicionario: {
        cliente: { singular: 'praticante', plural: 'praticantes', genero: 'm' },
        espaco: { singular: 'academia', plural: 'academias', genero: 'f' },
      },
    }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...RESUMO_BASE,
          escolaNome: espacoPersonalizado.nome,
          totalAvaliacoesLinkGeral: 1200,
          avaliacoesPorSemana: [
            { semanaInicio: '2026-12-28', semanaFim: '2027-01-03', total: 1000 },
          ],
          filaAssistida: { preparadas: 15, enviadas: 1050 },
        } satisfies ResumoCampanhaAvaliacoesDto),
        { status: 200 },
      ),
    )

    montarTela(espacoPersonalizado)

    expect(await screen.findByTestId('link-geral-campanha')).toBeVisible()
    expect(screen.getAllByText(/ex-praticantes/i).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByTestId('texto-grupos-campanha').textContent).toContain('a academia')
    expect(screen.getByText('28/12/2026 a 03/01/2027')).toBeVisible()
    expect(screen.getByText('1.000 avaliações')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|\u2014/)
  })
})
