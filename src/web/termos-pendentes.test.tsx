import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinkAceiteGeradoDto, RespostaPendentesDocumentosDto } from '@/lib/documentos'
import type { EspacoUsuario } from './espacos-api'
import TelaTermosPendentes from './termos-pendentes'

const ESPACO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas', 'documentos'],
  dicionario: {},
}

function renderizar(dicionario: EspacoUsuario['dicionario'] = {}) {
  const espaco = { ...ESPACO, dicionario }
  const raiz = createRootRoute()
  const pendentesRota = createRoute({
    getParentRoute: () => raiz,
    path: '/termos/pendentes',
    component: () => <TelaTermosPendentes espaco={espaco} />,
  })
  const clienteRota = createRoute({
    getParentRoute: () => raiz,
    path: '/clientes/$id',
    component: () => <div>Ficha</div>,
  })
  const termosRota = createRoute({
    getParentRoute: () => raiz,
    path: '/configuracoes/termos',
    component: () => <div>Termos</div>,
  })
  const hojeRota = createRoute({
    getParentRoute: () => raiz,
    path: '/hoje',
    component: () => <div>Hoje</div>,
  })
  const router = createRouter({
    routeTree: raiz.addChildren([pendentesRota, clienteRota, termosRota, hojeRota]),
    history: createMemoryHistory({ initialEntries: ['/termos/pendentes'] }),
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

describe('TelaTermosPendentes (/termos/pendentes, DOC.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA3: mostra uma linha por família, dois filhos recebem um link só e trata pior caso (nome longo, sem telefone, sem responsável)', async () => {
    const dados: RespostaPendentesDocumentosDto = {
      fuso: 'America/Sao_Paulo',
      totalFamilias: 3,
      totalPessoas: 4,
      familias: [
        {
          id: 'r-carla',
          responsavel: { id: 'r-carla', nome: 'Carla Souza', primeiroNome: 'Carla', telefone: '+5521999990020' },
          criancas: [
            { id: 'c-ana', nome: 'Ana Souza', primeiroNome: 'Ana', termosPendentes: 1 },
            { id: 'c-bento', nome: 'Bento Souza', primeiroNome: 'Bento', termosPendentes: 1 },
          ],
        },
        {
          id: 'r-longa',
          responsavel: {
            id: 'r-longa',
            nome: 'Maria Aparecida da Conceição Albuquerque Ferreira dos Santos Oliveira',
            primeiroNome: 'Maria',
            telefone: null,
          },
          criancas: [{ id: 'c-joao', nome: 'João Pedro Albuquerque Ferreira', primeiroNome: 'João', termosPendentes: 1 }],
        },
        {
          id: 'sem-responsavel:c-sem',
          responsavel: null,
          criancas: [{ id: 'c-sem', nome: 'Tiago Sem Responsável', primeiroNome: 'Tiago', termosPendentes: 1 }],
        },
      ],
    }

    const msgCarla = 'Olá, Carla! Para as matrículas de Ana e Bento, precisamos do seu aceite: https://app.example/l/tkcarla'
    const linkCarla: LinkAceiteGeradoDto = {
      id: 'l-carla',
      url: '/l/tkcarla',
      expiraEm: '2027-01-01T15:00:00.000Z',
      responsavel: dados.familias[0]!.responsavel!,
      criancas: [
        { id: 'c-ana', primeiroNome: 'Ana' },
        { id: 'c-bento', primeiroNome: 'Bento' },
      ],
      mensagem: msgCarla,
      linkWhatsApp: `https://wa.me/5521999990020?text=${encodeURIComponent(msgCarla)}`,
    }

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/documentos/pendentes') return Response.json(dados)
      if (url === '/api/documentos/links-aceite' && init?.method === 'POST') {
        const corpo = JSON.parse(String(init.body)) as { responsavelId?: string }
        if (corpo.responsavelId === 'r-carla') return Response.json({ link: linkCarla }, { status: 201 })
        return Response.json(
          {
            link: {
              id: 'l-longa',
              url: '/l/tklonga',
              expiraEm: '2027-01-01T15:00:00.000Z',
              responsavel: dados.familias[1]!.responsavel!,
              criancas: [{ id: 'c-joao', primeiroNome: 'João' }],
              mensagem: 'Olá, Maria!',
              linkWhatsApp: null,
            },
          },
          { status: 201 },
        )
      }
      return Response.json({}, { status: 404 })
    })

    renderizar()

    expect(await screen.findByText('3 famílias (4 alunos)')).toBeVisible()
    const lista = screen.getByRole('list', { name: 'Famílias com pendência' })
    const linhas = within(lista).getAllByRole('listitem').filter((li) => li.parentElement === lista)
    expect(linhas).toHaveLength(3)

    // Família Carla: 1 botão "Enviar link" para os dois filhos.
    const linhaCarla = linhas[0]!
    expect(within(linhaCarla).getByRole('link', { name: 'Ana Souza' })).toHaveAttribute('href', '/clientes/c-ana')
    expect(within(linhaCarla).getByRole('link', { name: 'Bento Souza' })).toHaveAttribute('href', '/clientes/c-bento')
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Enviar link para Carla Souza' }))

    const wa = await within(linhaCarla).findByRole('link', { name: 'Abrir WhatsApp para Carla Souza' })
    expect(wa).toHaveAttribute('href', linkCarla.linkWhatsApp)

    // Família sem telefone: mostra link para copiar, sem WhatsApp quebrado.
    const linhaSemTel = linhas[1]!
    fireEvent.click(within(linhaSemTel).getByRole('button', { name: /Enviar link para Maria Aparecida/ }))
    expect(await within(linhaSemTel).findByText(/sem telefone cadastrado/)).toBeVisible()
    expect(within(linhaSemTel).queryByRole('link', { name: /WhatsApp/i })).not.toBeInTheDocument()

    // Criança sem responsável: sem botão Enviar link, com atalho Abrir ficha.
    const linhaSemResp = linhas[2]!
    expect(within(linhaSemResp).getByRole('heading', { name: 'Sem responsável cadastrado' })).toBeVisible()
    expect(within(linhaSemResp).getByText('Cadastre um responsável na ficha para enviar o link de aceite.')).toBeVisible()
    expect(within(linhaSemResp).getByRole('link', { name: 'Abrir ficha' })).toHaveAttribute('href', '/clientes/c-sem')
    expect(within(linhaSemResp).queryByRole('button', { name: /Enviar link/ })).not.toBeInTheDocument()

    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/documentos/links-aceite')).toHaveLength(2)
  })

  it('cobre carregando, erro com Tentar de novo, 1 família singular e estado vazio', async () => {
    let resolver: (resp: Response) => void = () => undefined
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ termos: [] }))
      .mockImplementationOnce(() => new Promise<Response>((res) => { resolver = res }))
      .mockResolvedValueOnce(
        Response.json({
          fuso: 'America/Sao_Paulo',
          totalFamilias: 1,
          totalPessoas: 1,
          familias: [
            {
              id: 'r1',
              responsavel: { id: 'r1', nome: 'Clara Exemplo', primeiroNome: 'Clara', telefone: '+5521999990010' },
              criancas: [{ id: 'c1', nome: 'Davi Exemplo', primeiroNome: 'Davi', termosPendentes: 1 }],
            },
          ],
        }),
      )

    const { unmount } = renderizar()
    expect(await screen.findByLabelText('Carregando pendências de aceite')).toBeVisible()

    resolver(Response.json({ error: { message: 'Falha ao consultar pendências.' } }, { status: 500 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao consultar pendências.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('1 família (1 aluno)')).toBeVisible()
    unmount()

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ termos: [] })).mockResolvedValueOnce(
      Response.json({ fuso: 'America/Sao_Paulo', totalFamilias: 0, totalPessoas: 0, familias: [] }),
    )
    renderizar()
    expect(await screen.findByText('Nenhuma pendência de aceite')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Voltar para Hoje' })).toHaveAttribute('href', '/hoje')
  })

  it('usa o dicionário com flexão de gênero no aviso de criança sem responsável', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ termos: [] })).mockResolvedValueOnce(
      Response.json({
        fuso: 'America/Sao_Paulo',
        totalFamilias: 1,
        totalPessoas: 1,
        familias: [
          {
            id: 'sem-responsavel:c-sem',
            responsavel: null,
            criancas: [{ id: 'c-sem', nome: 'Tiago', primeiroNome: 'Tiago', termosPendentes: 1 }],
          },
        ],
      }),
    )

    renderizar({ contato_relacionado: { singular: 'guardiã', plural: 'guardiãs', genero: 'f' } })

    expect(await screen.findByRole('heading', { name: 'Sem guardiã cadastrada' })).toBeVisible()
    expect(screen.getByText('Cadastre uma guardiã na ficha para enviar o link de aceite.')).toBeVisible()
  })
  it('CA4: filtra termo opcional e mostra Uso de imagem: 12 pendentes, incluindo singular e vazio por filtro', async () => {
    const chamadas: string[] = []
    let total = 12
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      chamadas.push(url)
      if (url === '/api/documentos/termos') return Response.json({ termos: [{
        id: 'imagem', titulo: 'Uso de imagem', tipo: 'uso_imagem', obrigatorio: false,
        versaoAtual: { id: 'v1', versao: 1, texto: 'Autorização opcional.', publicadaEm: '2026-12-24T15:00:00Z' },
      }, { id: 'outro', titulo: 'Outro termo', tipo: 'outro', obrigatorio: false }] })
      return Response.json({ fuso: 'America/Sao_Paulo', totalFamilias: total, totalPessoas: total,
        familias: total ? [{ id: 'r1', responsavel: null, criancas: [{ id: 'c1', nome: 'Maria Aparecida dos Santos Albuquerque de Oliveira', primeiroNome: 'Maria', termosPendentes: 1 }] }] : [] })
    })
    renderizar()
    const filtro = await screen.findByRole('combobox', { name: 'Filtrar por termo' })
    await screen.findByRole('option', { name: 'Uso de imagem' })
    fireEvent.change(filtro, { target: { value: 'imagem' } })
    expect(await screen.findByText('Uso de imagem: 12 pendentes')).toBeVisible()
    expect(chamadas).toContain('/api/documentos/pendentes?termoId=imagem')
    total = 1
    fireEvent.change(filtro, { target: { value: 'outro' } })
    expect(await screen.findByText('Outro termo: 1 pendente')).toBeVisible()
    total = 0
    fireEvent.change(filtro, { target: { value: '' } })
    await screen.findByText('Nenhuma pendência de aceite')
    fireEvent.change(filtro, { target: { value: 'imagem' } })
    expect(await screen.findByText('Uso de imagem: 0 pendentes')).toBeVisible()
    expect(screen.getByText(/Nenhuma família pendente para o termo selecionado/)).toBeVisible()
  })

  it('envia o termo filtrado e não oferece envio quando exige confirmação', async () => {
    const corpos: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/documentos/termos') return Response.json({ termos: [
        { id: 'imagem', titulo: 'Uso de imagem', tipo: 'uso_imagem', obrigatorio: false, exigeConfirmacao: false },
        { id: 'viagem', titulo: 'Viagem', tipo: 'viagem', obrigatorio: false, exigeConfirmacao: true },
      ] })
      if (url === '/api/documentos/links-aceite') {
        corpos.push(JSON.parse(String(init?.body)))
        return Response.json({ link: { id: 'l1', url: '/l/teste', expiraEm: '2027-01-01T15:00:00Z',
          responsavel: { id: 'r1', nome: 'Carla Souza', primeiroNome: 'Carla', telefone: null },
          criancas: [{ id: 'c1', primeiroNome: 'Ana' }, { id: 'c2', primeiroNome: 'Bento' }],
          mensagem: 'Olá, Carla! Termos opcionais de Ana e Bento.', linkWhatsApp: null } }, { status: 201 })
      }
      return Response.json({ fuso: 'America/Sao_Paulo', totalFamilias: 1, totalPessoas: 2, familias: [
        { id: 'r1', responsavel: { id: 'r1', nome: 'Carla Souza', primeiroNome: 'Carla', telefone: null },
          criancas: [{ id: 'c1', nome: 'Ana Souza', primeiroNome: 'Ana', termosPendentes: 1 },
            { id: 'c2', nome: 'Bento Souza', primeiroNome: 'Bento', termosPendentes: 1 }] },
      ] })
    })
    renderizar()
    const filtro = await screen.findByRole('combobox', { name: 'Filtrar por termo' })
    await screen.findByRole('option', { name: 'Uso de imagem' })
    fireEvent.change(filtro, { target: { value: 'imagem' } })
    expect(await screen.findByText('Uso de imagem: 2 pendentes')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar link para Carla Souza' }))
    expect(await screen.findByText(/Carla Souza está sem telefone cadastrado/)).toBeVisible()
    expect(corpos).toEqual([{ criancaId: 'c1', responsavelId: 'r1', termoId: 'imagem', escopo: 'familia' }])
    fireEvent.change(filtro, { target: { value: 'viagem' } })
    expect(await screen.findByText('Viagem: 2 pendentes')).toBeVisible()
    expect(screen.getByText(/Exige confirmação/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /Enviar link/ })).not.toBeInTheDocument()
    expect(corpos).toHaveLength(1)
  })

})
