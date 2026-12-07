import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinkAceiteGeradoDto, SituacaoAceitesRespostaDto } from '@/lib/documentos'
import type { EspacoUsuario } from './espacos-api'
import { SecaoTermos } from './ficha-termos'

const PESSOA_ID = '019a0000-0000-7000-8000-000000000209'

function criarEspaco(
  papel: EspacoUsuario['papel'] = 'dono',
  dicionario: EspacoUsuario['dicionario'] = {},
): EspacoUsuario {
  return {
    id: '019a0000-0000-7000-8000-000000000001',
    nome: 'Judô Exemplo',
    papel,
    pacoteId: 'artes-marciais',
    blocosLigados: ['nucleo', 'pessoas', 'documentos'],
    dicionario,
  }
}

function renderizar(
  opcoes: {
    papel?: EspacoUsuario['papel']
    temResponsavel?: boolean
    dicionario?: EspacoUsuario['dicionario']
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <SecaoTermos
        espaco={criarEspaco(opcoes.papel ?? 'dono', opcoes.dicionario ?? {})}
        pessoaId={PESSOA_ID}
        temResponsavel={opcoes.temResponsavel ?? true}
      />
    </QueryClientProvider>,
  )
}

describe('SecaoTermos na ficha (DOC.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1 e CA2: mostra "Consentimento: pendente" com botão "Enviar link" para dono e gera link do WhatsApp com mensagem', async () => {
    const situacao: SituacaoAceitesRespostaDto = {
      fuso: 'America/Sao_Paulo',
      termos: [
        {
          termoId: 't1',
          tipo: 'consentimento_dados',
          titulo: 'Consentimento para os dados da criança',
          versaoAtual: 1,
          versaoAceita: null,
          aceitoEm: null,
          pendente: true,
        },
      ],
    }
    const mensagem =
      'Olá, Carla! Para a matrícula de Ana, precisamos do seu aceite: https://app.example/l/token123'
    const linkGerado: LinkAceiteGeradoDto = {
      id: 'l1',
      url: '/l/token123',
      expiraEm: '2027-01-01T15:00:00.000Z',
      responsavel: { id: 'r1', nome: 'Carla Souza', primeiroNome: 'Carla', telefone: '+5521999990020' },
      criancas: [{ id: PESSOA_ID, primeiroNome: 'Ana' }],
      mensagem,
      linkWhatsApp: `https://wa.me/5521999990020?text=${encodeURIComponent(mensagem)}`,
    }

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === `/api/documentos/pessoas/${PESSOA_ID}/situacao`) {
        return Response.json(situacao)
      }
      if (url === '/api/documentos/links-aceite' && init?.method === 'POST') {
        return Response.json({ link: linkGerado }, { status: 201 })
      }
      return Response.json({}, { status: 404 })
    })

    renderizar({ papel: 'dono' })

    expect(await screen.findByText('Consentimento: pendente')).toBeVisible()
    const botao = screen.getByRole('button', { name: 'Enviar link' })
    expect(botao).toBeVisible()

    fireEvent.click(botao)

    const linkWa = await screen.findByRole('link', { name: 'Abrir WhatsApp para Carla Souza' })
    expect(linkWa).toHaveAttribute('href', linkGerado.linkWhatsApp)
    expect(linkWa).toHaveAttribute('target', '_blank')
    expect(screen.getByText(mensagem)).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/documentos/links-aceite',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ criancaId: PESSOA_ID, escopo: 'pessoa' }),
      }),
    )
  })

  it('responsável sem telefone mostra link para copiar sem botão de WhatsApp quebrado', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/situacao')) {
        return Response.json({
          fuso: 'America/Sao_Paulo',
          termos: [
            {
              termoId: 't1',
              tipo: 'consentimento_dados',
              titulo: 'Consentimento para os dados da criança',
              versaoAtual: 1,
              versaoAceita: null,
              aceitoEm: null,
              pendente: true,
            },
          ],
        })
      }
      if (url === '/api/documentos/links-aceite' && init?.method === 'POST') {
        return Response.json(
          {
            link: {
              id: 'l2',
              url: '/l/tokenSemTel',
              expiraEm: '2027-01-01T15:00:00.000Z',
              responsavel: { id: 'r1', nome: 'Carla Souza', primeiroNome: 'Carla', telefone: null },
              criancas: [{ id: PESSOA_ID, primeiroNome: 'Ana' }],
              mensagem: 'Olá, Carla!',
              linkWhatsApp: null,
            },
          },
          { status: 201 },
        )
      }
      return Response.json({}, { status: 404 })
    })

    renderizar({ papel: 'dono' })
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar link' }))

    expect(await screen.findByText(/Carla Souza está sem telefone cadastrado/)).toBeVisible()
    expect(screen.getByText(/\/l\/tokenSemTel/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Copiar link' })).toBeVisible()
    expect(screen.queryByRole('link', { name: /WhatsApp/i })).not.toBeInTheDocument()
  })

  it('equipe vê situação pendente sem botão "Enviar link"; termo aceito exibe data e hora no fuso', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        fuso: 'America/Sao_Paulo',
        termos: [
          {
            termoId: 't1',
            tipo: 'consentimento_dados',
            titulo: 'Consentimento para os dados da criança',
            versaoAtual: 1,
            versaoAceita: null,
            aceitoEm: null,
            pendente: true,
          },
        ],
      }),
    )

    const { unmount } = renderizar({ papel: 'equipe' })
    expect(await screen.findByText('Consentimento: pendente')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Enviar link' })).not.toBeInTheDocument()
    unmount()

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        fuso: 'America/Sao_Paulo',
        termos: [
          {
            termoId: 't1',
            tipo: 'consentimento_dados',
            titulo: 'Consentimento para os dados da criança',
            versaoAtual: 1,
            versaoAceita: 1,
            aceitoEm: '2026-11-14T17:30:00.000Z',
            pendente: false,
          },
        ],
      }),
    )

    renderizar({ papel: 'dono' })
    expect(await screen.findByText('Consentimento: aceito em 14/11/2026 14:30')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Enviar link' })).not.toBeInTheDocument()
  })

  it('cobre estados de carregando, erro com Tentar de novo e vazio', async () => {
    let resolver: (resp: Response) => void = () => undefined
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () => new Promise<Response>((res) => { resolver = res }),
      )
      .mockResolvedValueOnce(Response.json({ termos: [], fuso: 'America/Sao_Paulo' }))

    renderizar({ papel: 'dono' })
    expect(screen.getByLabelText('Carregando termos')).toBeVisible()

    resolver(Response.json({ error: { message: 'Falha temporária nos termos.' } }, { status: 500 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária nos termos.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText('Nenhum termo obrigatório cadastrado neste espaço.')).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('usa o dicionário com flexão de gênero quando não há responsável cadastrado', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        fuso: 'America/Sao_Paulo',
        termos: [
          {
            termoId: 't1',
            tipo: 'consentimento_dados',
            titulo: 'Consentimento para os dados da criança',
            versaoAtual: 1,
            versaoAceita: null,
            aceitoEm: null,
            pendente: true,
          },
        ],
      }),
    )

    renderizar({
      papel: 'dono',
      temResponsavel: false,
      dicionario: { contato_relacionado: { singular: 'guardiã', plural: 'guardiãs', genero: 'f' } },
    })

    expect(await screen.findByText('Cadastre uma guardiã para enviar o link de aceite.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Enviar link' })).not.toBeInTheDocument()
  })
})
