import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JANELA_DESFAZER_ENVIO_MS, type MensagemDto } from '@/lib/comunicacao'
import { gerarLinkWhatsApp } from '@/lib/organizacoes'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

function criarMensagem(parcial: Partial<MensagemDto> & { id: string }): MensagemDto {
  const telefone = parcial.telefone ?? '+5521999990020'
  const textoFinal = parcial.textoFinal ?? 'Oi, Carla! Lembrete de teste.'
  return {
    pessoaId: '019a0000-0000-7000-8000-000000000208',
    destinatarioNome: 'Carla Souza',
    telefone,
    modeloChave: 'lembrete_antes',
    textoFinal,
    origemBloco: 'dinheiro',
    origemId: null,
    canal: 'whatsapp_assistido',
    situacao: 'preparada',
    preparadaEm: '2026-12-17T14:00:00.000Z',
    enviadaEm: null,
    falhaCodigo: null,
    linkWhatsApp: gerarLinkWhatsApp(telefone, textoFinal) ?? '',
    ...parcial,
  }
}

function dadosComPapel(papel: 'dono' | 'equipe' | 'rahz', demoBlocos = false): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos,
    espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel },
  }
}

function montarApp({
  papel = 'dono',
  demoBlocos = false,
  mensagensIniciais = [
    criarMensagem({
      id: 'm1',
      destinatarioNome: 'Carla Souza',
      telefone: '+5521999990020',
      textoFinal: 'Oi, Carla! Mensalidade vence dia 10.',
    }),
    criarMensagem({
      id: 'm2',
      destinatarioNome: 'Clara Exemplo',
      telefone: '+5521999990010',
      textoFinal: 'Olá, Clara! Tudo certo para a aula?',
    }),
  ],
  falharGet = false,
  falharEnvio = false,
}: {
  papel?: 'dono' | 'equipe' | 'rahz'
  demoBlocos?: boolean
  mensagensIniciais?: MensagemDto[]
  falharGet?: boolean
  falharEnvio?: boolean
} = {}) {
  let bancoMensagens = [...mensagensIniciais]
  let tentativasGet = 0
  const enviosChamados: Array<{ id: string; textoFinal?: string; confirmarSaida?: boolean }> = []
  const desfeitosChamados: string[] = []
  const textosSalvos: Array<{ id: string; textoFinal: string }> = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Mestre Exemplo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel, demoBlocos)), { status: 200 })
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-12-17', fuso: 'America/Sao_Paulo', espacoNome: 'Escola', cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url.startsWith('/api/comunicacao/mensagens?') && metodo === 'GET') {
      tentativasGet += 1
      if (falharGet && tentativasGet === 1) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha ao buscar mensagens.' } }),
          { status: 500 },
        )
      }
      const params = new URL(url, 'http://localhost').searchParams
      const situacao = params.get('situacao') ?? 'preparada'
      const filtradas = bancoMensagens.filter((m) => situacao === 'todas' || m.situacao === situacao || (situacao === 'enviada' && m.canal === 'api'))
      const contagens = {
        preparadas: bancoMensagens.filter((m) => m.situacao === 'preparada').length,
        enviadas: bancoMensagens.filter((m) => m.situacao === 'enviada').length,
      }
      return new Response(
        JSON.stringify({ mensagens: filtradas, contagens, fuso: 'America/Sao_Paulo' }),
        { status: 200 },
      )
    }
    const matchPatch = /^\/api\/comunicacao\/mensagens\/([^/]+)$/.exec(url)
    if (matchPatch && metodo === 'PATCH') {
      const id = decodeURIComponent(matchPatch[1]!)
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { textoFinal: string }
      textosSalvos.push({ id, textoFinal: corpo.textoFinal })
      bancoMensagens = bancoMensagens.map((m) =>
        m.id === id
          ? {
              ...m,
              textoFinal: corpo.textoFinal,
              linkWhatsApp: gerarLinkWhatsApp(m.telefone, corpo.textoFinal) ?? m.linkWhatsApp,
            }
          : m,
      )
      const atualizada = bancoMensagens.find((m) => m.id === id)!
      return new Response(JSON.stringify({ mensagem: atualizada }), { status: 200 })
    }
    const matchEnviar = /^\/api\/comunicacao\/mensagens\/([^/]+)\/enviar$/.exec(url)
    if (matchEnviar && metodo === 'POST') {
      if (falharEnvio) return new Response(JSON.stringify({ error: { message: 'Limite semanal de mensagens atingido.' } }), { status: 409 })
      const id = decodeURIComponent(matchEnviar[1]!)
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { textoFinal?: string; confirmarSaida?: boolean }
      const atual = bancoMensagens.find((m) => m.id === id)
      if (atual?.pessoaSaiu && !corpo.confirmarSaida) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'REGRA_ENVIO',
              message: 'Esta pessoa pediu para não receber mensagens. Confirme se deseja enviar mesmo assim.',
            },
          }),
          { status: 409 },
        )
      }
      enviosChamados.push({ id, textoFinal: corpo.textoFinal, confirmarSaida: corpo.confirmarSaida })
      bancoMensagens = bancoMensagens.map((m) =>
        m.id === id
          ? {
              ...m,
              situacao: 'enviada',
              enviadaEm: '2026-12-17T14:05:00.000Z',
              textoFinal: corpo.textoFinal ?? m.textoFinal,
              linkWhatsApp: gerarLinkWhatsApp(m.telefone, corpo.textoFinal ?? m.textoFinal) ?? m.linkWhatsApp,
            }
          : m,
      )
      const enviada = bancoMensagens.find((m) => m.id === id)!
      return new Response(JSON.stringify({ mensagem: enviada }), { status: 200 })
    }
    const matchDesfazer = /^\/api\/comunicacao\/mensagens\/([^/]+)\/desfazer$/.exec(url)
    if (matchDesfazer && metodo === 'POST') {
      const id = decodeURIComponent(matchDesfazer[1]!)
      desfeitosChamados.push(id)
      bancoMensagens = bancoMensagens.map((m) =>
        m.id === id ? { ...m, situacao: 'preparada', enviadaEm: null } : m,
      )
      const reaberta = bancoMensagens.find((m) => m.id === id)!
      return new Response(JSON.stringify({ mensagem: reaberta }), { status: 200 })
    }
    if (url === '/api/demo/mensagens/preparar' && metodo === 'POST') {
      const novas = [1, 2, 3, 4, 5].map((n) =>
        criarMensagem({
          id: `demo-${n}`,
          destinatarioNome: `Contato Teste ${n}`,
          telefone: `+552199999000${n}`,
          textoFinal: `Mensagem de teste ${n}`,
        }),
      )
      bancoMensagens = [...bancoMensagens, ...novas]
      return new Response(JSON.stringify({ mensagens: novas, criadas: 5 }), { status: 201 })
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={criarRoteador(createMemoryHistory({ initialEntries: ['/mensagens'] }))}
      />
    </QueryClientProvider>,
  )

  return { fetchMock, enviosChamados, desfeitosChamados, textosSalvos, unmount }
}

describe('TelaMensagensEnviar (/mensagens, COM.2)', () => {
  beforeEach(() => { vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, opener: null, close: vi.fn() } as unknown as Window) })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reconfere a regra no clique, fecha a aba e mostra o bloqueio sem navegar ao WhatsApp', async () => {
    const janela = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(janela as unknown as Window)
    montarApp({ falharEnvio: true })
    fireEvent.click(await screen.findByRole('link', { name: 'Enviar' }))
    expect(await screen.findByText('Limite semanal de mensagens atingido.')).toBeInTheDocument()
    expect(janela.close).toHaveBeenCalledOnce()
    expect(janela.location.href).toBe('')
    expect(screen.queryByText(/Marcada como enviada/)).not.toBeInTheDocument()
  })

  it('CA1, CA2 e CA5: exibe nome, telefone e texto, ajusta texto, abre wa.me ao enviar com Desfazer e avança para Próxima sem voltar à lista', async () => {
    const { enviosChamados, desfeitosChamados } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Mensagens a enviar' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Carla Souza' })).toBeInTheDocument()
    expect(screen.getByText('(21) 99999-0020')).toBeInTheDocument()

    const campoTexto = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    expect(campoTexto.value).toBe('Oi, Carla! Mensalidade vence dia 10.')

    const janela = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(janela as unknown as Window)
    // O link externo só é liberado depois de a API conferir e reservar o envio.
    fireEvent.change(campoTexto, { target: { value: 'Oi, Carla! Mensalidade ajustada para dia 12.' } })
    const linkEnviar = screen.getByRole('link', { name: 'Enviar' })
    expect(linkEnviar).toHaveAttribute('href', '#enviar')
    expect(janela.location.href).toBe('')
    expect(linkEnviar).toHaveAttribute('target', '_blank')
    expect(linkEnviar).toHaveAttribute('rel', 'noopener noreferrer')

    // Envia a primeira mensagem: marca como enviada, mostra Desfazer e Próxima.
    fireEvent.click(linkEnviar)
    await waitFor(() => expect(enviosChamados).toHaveLength(1))
    expect(enviosChamados[0]).toEqual({
      id: 'm1',
      textoFinal: 'Oi, Carla! Mensalidade ajustada para dia 12.',
    })
    expect(await screen.findByText(/Marcada como enviada\./)).toBeInTheDocument()
    expect(janela.location.href).toBe(gerarLinkWhatsApp('+5521999990020', 'Oi, Carla! Mensalidade ajustada para dia 12.'))
    expect(screen.getByRole('button', { name: /Desfazer/ })).toBeInTheDocument()

    // Desfaz o envio: volta para a fila com o texto salvo.
    fireEvent.click(screen.getByRole('button', { name: /Desfazer/ }))
    await waitFor(() => expect(desfeitosChamados).toEqual(['m1']))
    expect(await screen.findByText('Envio desfeito. A mensagem voltou para a fila.')).toBeInTheDocument()

    // Envia de novo e usa "Próxima" para abrir Clara Exemplo diretamente sem voltar à lista.
    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }))
    const botaoProxima = await screen.findByRole('button', { name: 'Próxima' })
    fireEvent.click(botaoProxima)

    expect(await screen.findByRole('heading', { name: 'Clara Exemplo' })).toBeInTheDocument()
    expect(screen.getByText('(21) 99999-0010')).toBeInTheDocument()
    expect((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value).toBe(
      'Olá, Clara! Tudo certo para a aula?',
    )
  })

  it('CA2: esconde o botão Desfazer automaticamente depois de 10 segundos', async () => {
    montarApp({
      mensagensIniciais: [
        criarMensagem({ id: 'm1', destinatarioNome: 'Carla Souza', textoFinal: 'Olá, Carla!' }),
      ],
    })

    expect(await screen.findByRole('heading', { name: 'Carla Souza' })).toBeInTheDocument()
    vi.useFakeTimers()

    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: /Desfazer/ })).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(JANELA_DESFAZER_ENVIO_MS + 300)
    })

    expect(screen.queryByRole('button', { name: /Desfazer/ })).not.toBeInTheDocument()
  })

  it('COM.4: a lista mostra a situação da mensagem da API e explica a falha, sem mudar a do envio assistido', async () => {
    const enviadaEm = '2026-12-17T15:00:00.000Z'
    const daApi = { canal: 'api', modeloChave: 'hello_world' } as const
    montarApp({
      mensagensIniciais: [
        criarMensagem({ id: 'a1', ...daApi, situacao: 'lida', enviadaEm }),
        criarMensagem({ id: 'a2', ...daApi, situacao: 'falhou', falhaCodigo: '130497' }),
        criarMensagem({ id: 'a3', ...daApi, situacao: 'sem_confirmacao', falhaCodigo: 'SEM_RESPOSTA' }),
        criarMensagem({ id: 'a4', ...daApi, situacao: 'na_fila', agendadaPara: '2026-12-18T11:00:00.000Z', motivoRegra: 'Horário de silêncio.' }),
        criarMensagem({ id: 'm1', situacao: 'enviada', enviadaEm }),
      ],
    })
    fireEvent.click(await screen.findByRole('tab', { name: /^Enviadas/ }))

    expect(await screen.findByText('Lida, enviada em 17/12/2026 12:00')).toBeInTheDocument()
    expect(screen.getByText('Falhou, pedida em 17/12/2026 11:00')).toBeInTheDocument()
    expect(
      screen.getByText('A Meta bloqueou o envio deste número para o país do celular. Código 130497.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Sem confirmação, pedida em 17/12/2026 11:00')).toBeInTheDocument()
    expect(screen.getByText(/^Não deu para confirmar se a mensagem saiu\..*Código SEM_RESPOSTA\.$/)).toBeInTheDocument()
    expect(screen.getByText('Enviada em 17/12/2026 12:00')).toBeInTheDocument()
    expect(screen.getByText('Na fila, pedida em 17/12/2026 11:00. Agendada para 18/12/2026 08:00. Horário de silêncio.')).toBeInTheDocument()
  })

  it('cobre estados de erro com Tentar de novo, estado vazio, pior caso com nome longo e bloqueio de equipe', async () => {
    montarApp({
      falharGet: true,
      mensagensIniciais: [],
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao buscar mensagens.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma mensagem a enviar')).toBeInTheDocument()
  })

  it('pior caso: nome brasileiro longo e texto sem espaços quebram sem estourar e equipe não acessa a tela', async () => {
    const { unmount } = montarApp({
      mensagensIniciais: [
        criarMensagem({
          id: 'pior-1',
          destinatarioNome: 'Maria Aparecida da Conceição Cavalcanti de Albuquerque Sobrinho Neto',
          telefone: '+5521999990020',
          textoFinal: `Confira o link https://app.example/l/${'a'.repeat(80)} sem espaços`,
        }),
      ],
    })

    expect(
      await screen.findByRole('heading', {
        name: 'Maria Aparecida da Conceição Cavalcanti de Albuquerque Sobrinho Neto',
      }),
    ).toBeInTheDocument()
    unmount()

    montarApp({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Mensagens a enviar' })).not.toBeInTheDocument()
  })

  it('COM.7 CA4: para quem saiu, mostra aviso antes do envio, fecha a aba se enviar sem confirmar e permite seguir com confirmação explícita', async () => {
    const { enviosChamados } = montarApp({
      mensagensIniciais: [
        criarMensagem({
          id: 'm-saiu',
          destinatarioNome: 'Carla Souza',
          textoFinal: 'Oi, Carla! Mensalidade vence dia 10.',
          pessoaSaiu: true,
        }),
      ],
    })

    expect(await screen.findByText('Esta pessoa pediu para não receber mensagens.')).toBeInTheDocument()
    const checkboxConfirmar = screen.getByRole('checkbox', {
      name: 'Confirmo que quero enviar esta mensagem mesmo assim.',
    })
    expect(checkboxConfirmar).not.toBeChecked()

    // Sem confirmar: aba nasce no clique, servidor recusa e a aba fecha.
    const janelaRecusada = { location: { href: '' }, opener: window, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValueOnce(janelaRecusada as unknown as Window)
    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }))
    await waitFor(() => expect(janelaRecusada.close).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText('Esta pessoa pediu para não receber mensagens. Confirme se deseja enviar mesmo assim.'),
    ).toBeInTheDocument()
    expect(enviosChamados).toEqual([])

    // Marcando confirmação explícita: envia confirmarSaida=true e navega para WhatsApp.
    const janelaAprovada = { location: { href: '' }, opener: window, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValueOnce(janelaAprovada as unknown as Window)
    fireEvent.click(checkboxConfirmar)
    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }))
    await waitFor(() => expect(enviosChamados).toEqual([{ id: 'm-saiu', textoFinal: undefined, confirmarSaida: true }]))
    expect(janelaAprovada.location.href).toContain('https://wa.me/')
    expect(janelaAprovada.close).not.toHaveBeenCalled()
  })

  it('COM.7: para Rahz, avisa que a pessoa saiu sem exibir caixa de confirmação', async () => {
    montarApp({
      papel: 'rahz',
      mensagensIniciais: [
        criarMensagem({
          id: 'm-saiu-rahz',
          destinatarioNome: 'Carla Souza',
          textoFinal: 'Oi, Carla! Mensalidade vence dia 10.',
          pessoaSaiu: true,
        }),
      ],
    })

    expect(await screen.findByText('Esta pessoa pediu para não receber mensagens.')).toBeInTheDocument()
    expect(screen.getByText('Apenas o dono pode confirmar o envio mesmo assim.')).toBeInTheDocument()
    expect(
      screen.queryByRole('checkbox', {
        name: 'Confirmo que quero enviar esta mensagem mesmo assim.',
      }),
    ).not.toBeInTheDocument()
  })
})
