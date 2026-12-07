import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TermoDto } from '@/lib/documentos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const TERMO_ID = '019a0000-0000-7000-8000-000000001601'
const TEXTO_V1 = 'Autorizo a escola a guardar os dados da criança.\n\nPosso pedir para apagar a qualquer momento.'

const TERMO: TermoDto = {
  id: TERMO_ID,
  tipo: 'consentimento_dados',
  titulo: 'Consentimento para os dados da criança',
  obrigatorio: true,
  versaoAtual: { id: 'v1', versao: 1, texto: TEXTO_V1, publicadaEm: '2026-11-20T15:00:00.000Z' },
}

function dadosComPapel(papel: 'dono' | 'equipe'): RespostaEspacoAtivo {
  return { ...CENARIOS_BLOCOS.muitos, demoBlocos: false, espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel } }
}

function montarApp({
  papel = 'dono',
  responderPublicar,
}: {
  papel?: 'dono' | 'equipe'
  responderPublicar?: (texto: string) => Response
} = {}) {
  const publicacoes: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dadosComPapel(papel)), { status: 200 })
    if (url === '/api/hoje') {
      return new Response(JSON.stringify({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: 'Escola', cartoes: [] }), {
        status: 200,
      })
    }
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === '/api/documentos/termos' && metodo === 'GET') {
      return new Response(JSON.stringify({ termos: [TERMO] }), { status: 200 })
    }
    if (url === `/api/documentos/termos/${TERMO_ID}/versoes` && metodo === 'POST') {
      const { texto } = JSON.parse(String(init?.body ?? '{}')) as { texto: string }
      publicacoes.push(texto)
      if (responderPublicar) return responderPublicar(texto)
      return new Response(
        JSON.stringify({ versao: { id: 'v2', versao: 2, texto: texto.trim(), publicadaEm: '2026-11-28T15:00:00.000Z' } }),
        { status: 201 },
      )
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: ['/configuracoes/termos'] }))} />
    </QueryClientProvider>,
  )
  return { publicacoes }
}

describe('TelaTermos (/configuracoes/termos, DOC.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mostra o termo com a versão e o texto, e publica a versão 2 só depois de confirmar', async () => {
    const { publicacoes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Termos' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Consentimento para os dados da criança' })).toBeInTheDocument()
    expect(screen.getByText(/^Versão 1, publicada em 20\/11\/2026 · Obrigatório$/)).toBeInTheDocument()
    expect(screen.getByText('Ler o texto')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Publicar nova versão' }))
    const campo = screen.getByLabelText('Texto da versão 2') as HTMLTextAreaElement
    expect(campo.value).toBe(TEXTO_V1)

    // Texto igual ao atual não chega a pedir confirmação.
    fireEvent.click(screen.getByRole('button', { name: 'Publicar versão 2' }))
    expect(screen.getByRole('alert')).toHaveTextContent('O texto é igual ao da versão atual.')
    expect(publicacoes).toEqual([])

    fireEvent.change(campo, { target: { value: `${TEXTO_V1}\n\nFotos de treino ficam fora deste termo.` } })
    fireEvent.click(screen.getByRole('button', { name: 'Publicar versão 2' }))
    const confirmacao = screen.getByRole('group', { name: 'Confirmar publicação' })
    expect(confirmacao).toHaveTextContent('Todos os responsáveis vão precisar aceitar a versão 2')
    expect(publicacoes).toEqual([])

    fireEvent.click(within(confirmacao).getByRole('button', { name: 'Sim, publicar a versão 2' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Versão 2 publicada.')
    expect(publicacoes).toEqual([`${TEXTO_V1}\n\nFotos de treino ficam fora deste termo.`])
    expect(screen.getByText(/^Versão 2, publicada em 28\/11\/2026 · Obrigatório$/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Texto da versão 2')).not.toBeInTheDocument()
  })

  it('mostra a recusa do servidor e mantém o texto editado', async () => {
    montarApp({
      responderPublicar: () =>
        new Response(
          JSON.stringify({ error: { code: 'CONFLICT', message: 'Outra versão deste termo acabou de ser publicada. Recarregue a página e confira.' } }),
          { status: 409 },
        ),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Publicar nova versão' }))
    const campo = screen.getByLabelText('Texto da versão 2')
    fireEvent.change(campo, { target: { value: 'Texto novo.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Publicar versão 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, publicar a versão 2' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Outra versão deste termo acabou de ser publicada.')
    expect(screen.getByLabelText('Texto da versão 2')).toHaveValue('Texto novo.')
  })

  it('a equipe não abre a tela de termos', async () => {
    montarApp({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Configurações > Termos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Termos' })).not.toBeInTheDocument()
  })
})
