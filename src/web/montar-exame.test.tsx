import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ELEGIBILIDADE_MUITOS, ELEGIBILIDADE_PIOR_CASO } from '../../tests/fixtures/elegibilidade.pior-caso'
import type { ListaElegibilidadeDto } from '@/lib/elegibilidade'
import type { EspacoUsuario } from './espacos-api'
import TelaMontarExame from './montar-exame'

const DONO: EspacoUsuario = { id: 'espaco-sintetico', nome: 'Exemplo', papel: 'dono', pacoteId: 'artes-marciais', blocosLigados: ['niveis', 'pessoas'] }
const [MARIA, BRUNO, CARLA] = ELEGIBILIDADE_PIOR_CASO.candidatos

const responder = (corpo: unknown, status = 200) => Response.json(corpo, { status })
const erro = (message: string, status: number) => responder({ error: { code: 'X', message } }, status)

async function montar(espaco: EspacoUsuario = DONO, abrir = true) {
  const raiz = createRootRoute({ component: () => <TelaMontarExame espaco={espaco} /> })
  const resultado = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createRouter({ routeTree: raiz, history: createMemoryHistory() }) as never} />
    </QueryClientProvider>,
  )
  const campo = await screen.findByLabelText('Data do exame de faixa')
  if (abrir) {
    fireEvent.change(campo, { target: { value: '2026-12-15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }))
  }
  return resultado
}
const caixa = (nome: string) => screen.getByRole('checkbox', { name: nome })
const secao = (nome: string) => within(screen.getByRole('region', { name: nome }))

afterEach(() => vi.restoreAllMocks())

describe('Montar exame (NIV.3)', () => {
  it('não busca nada antes de escolher a data e distingue carregando, erro e vazio', async () => {
    let resolver!: (r: Response) => void
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => new Promise((r) => { resolver = r }))
      .mockResolvedValueOnce(responder({ ...ELEGIBILIDADE_PIOR_CASO, candidatos: [] }))
    await montar(DONO, false)
    expect(screen.getByRole('button', { name: 'Ver lista' })).toBeDisabled()
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Data do exame de faixa'), { target: { value: '2026-12-15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }))
    expect(await screen.findByLabelText('Montando a lista')).toHaveAttribute('aria-busy', 'true')
    expect(String(fetch.mock.calls[0]![0])).toBe('/api/niveis/elegibilidade?dataAvaliacao=2026-12-15')
    resolver(erro('Não foi possível carregar.', 500))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar.')
    expect(screen.queryByText(/Nenhum aluno/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum aluno para avaliar em 15/12/2026')).toBeVisible()
  })

  it('CA1 e CA2: aptos vêm marcados com o motivo, quase aptos mostram o que falta e quem não tem próxima faixa não é marcável', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(ELEGIBILIDADE_PIOR_CASO))
    const { container } = await montar()
    await screen.findByRole('region', { name: 'Aptos' })
    expect(caixa(MARIA!.nome)).toBeChecked()
    expect(caixa(CARLA!.nome)).not.toBeChecked()
    expect(secao('Aptos').getAllByText('11 meses de faixa (mínimo 6)')).toHaveLength(2)
    expect(secao('Quase aptos').getByText('Frequência de 55%, mínimo 70% (11 de 20 aulas)')).toBeVisible()
    expect(secao('Quase aptos').getByText('Faltam 2 semanas de faixa (completa em 29/12/2026)')).toBeVisible()
    expect(secao('Sem avaliação').getAllByRole('checkbox')).toHaveLength(1)
    expect(caixa('Sem critério')).not.toBeChecked()
    expect(screen.getByRole('link', { name: 'Conferir em Configurações' })).toHaveAttribute('href', '/configuracoes/niveis')
    expect(screen.getByRole('button', { name: 'Confirmar lista (2)' })).toBeEnabled()
    expect(screen.queryByText(/pode ser diferente da que o dono vê/)).not.toBeInTheDocument()
    expect(container.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
  })

  it('CA3: desmarca um apto, marca um quase apto e envia só quem ficou', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? responder({ id: 'lista', confirmadaEm: '2026-12-01T15:00:00.000Z', incluidos: 2, desmarcados: 1, acrescentados: 1 }, 201)
        : responder(ELEGIBILIDADE_PIOR_CASO))
    await montar()
    fireEvent.click(await screen.findByRole('checkbox', { name: BRUNO!.nome }))
    fireEvent.click(caixa(CARLA!.nome))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar lista (2)' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Lista de 15/12/2026 confirmada: 2 na lista, 1 sugestão desmarcada, 1 fora da sugestão.')
    const envio = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(String(envio[1]?.body))).toEqual({
      dataAvaliacao: '2026-12-15', versao: ELEGIBILIDADE_PIOR_CASO.versao, incluidos: [MARIA!.pessoaId, CARLA!.pessoaId],
    })
  })

  it('lista que mudou: mostra o aviso, atualiza e mantém as marcações feitas', async () => {
    let atual: ListaElegibilidadeDto = ELEGIBILIDADE_PIOR_CASO
    const enviadas: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return responder(atual)
      enviadas.push((JSON.parse(String(init.body)) as { versao: string }).versao)
      return erro('A lista mudou enquanto você conferia.', 409)
    })
    await montar()
    fireEvent.click(await screen.findByRole('checkbox', { name: BRUNO!.nome }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar lista (1)' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('A lista mudou enquanto você conferia.')
    atual = { ...ELEGIBILIDADE_PIOR_CASO, versao: 'b'.repeat(64) }
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar lista' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar lista (1)' })).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(caixa(BRUNO!.nome)).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar lista (1)' }))
    await waitFor(() => expect(enviadas).toEqual(['a'.repeat(64), 'b'.repeat(64)]))
  })

  it('reabre com as marcações da última confirmação e não confirma lista vazia', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder({
      ...ELEGIBILIDADE_PIOR_CASO,
      ultimaConfirmacao: {
        confirmadaEm: '2026-12-01T15:00:00.000Z',
        decisoes: [{ pessoaId: MARIA!.pessoaId, incluido: false }, { pessoaId: CARLA!.pessoaId, incluido: true }],
      },
    }))
    await montar()
    expect(await screen.findByText(/Você confirmou esta lista em 01\/12\/2026 12:00/)).toBeVisible()
    expect(caixa(MARIA!.nome)).not.toBeChecked()
    expect(caixa(CARLA!.nome)).toBeChecked()
    fireEvent.click(caixa(CARLA!.nome))
    fireEvent.click(caixa(BRUNO!.nome))
    expect(screen.getByRole('button', { name: 'Confirmar lista (0)' })).toBeDisabled()
    expect(screen.getByText('Marque pelo menos uma pessoa para confirmar.')).toBeVisible()
  })

  it('mudar a data sem abrir a lista nova impede confirmar a antiga', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? responder({ id: 'lista', confirmadaEm: '2026-12-01T15:00:00.000Z', incluidos: 2, desmarcados: 0, acrescentados: 0 }, 201)
        : responder(ELEGIBILIDADE_PIOR_CASO))
    const envios = () => fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    await montar()
    expect(await screen.findByRole('heading', { name: 'Lista para 15/12/2026' })).toBeVisible()
    const campo = screen.getByLabelText('Data do exame de faixa')
    fireEvent.change(campo, { target: { value: '2027-02-20' } })
    const confirmar = screen.getByRole('button', { name: 'Confirmar lista (2)' })
    expect(confirmar).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('esta lista ainda é de 15/12/2026')
    fireEvent.submit(confirmar.closest('form')!)
    fireEvent.change(campo, { target: { value: '' } })
    expect(confirmar).toBeDisabled()
    expect(envios()).toHaveLength(0)

    fireEvent.change(campo, { target: { value: '2027-02-20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }))
    expect(await screen.findByRole('heading', { name: 'Lista para 20/02/2027' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar lista (2)' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Lista de 20/02/2027 confirmada: 2 na lista.')
    expect(envios().map(([, init]) => (JSON.parse(String(init!.body)) as { dataAvaliacao: string }).dataAvaliacao)).toEqual(['2027-02-20'])
  })

  it('equipe não recebe link de configuração, e 200 pessoas cabem na lista', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(ELEGIBILIDADE_MUITOS))
    await montar({ ...DONO, papel: 'equipe' })
    expect(await screen.findByRole('button', { name: 'Confirmar lista (200)' })).toBeEnabled()
    expect(screen.getByText(/Peça ao dono para conferir/)).toBeVisible()
    expect(screen.getByText('A frequência considera só as aulas das turmas a que você tem acesso e pode ser diferente da que o dono vê.')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Conferir em Configurações' })).not.toBeInTheDocument()
  })
})
