import { fireEvent, render as renderBase, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import TelaImportacao, { PreviaImportacao } from './index'
import { IMPORTACAO_50, IMPORTACAO_PIOR, IMPORTACAO_MUITOS, REFERENCIAS_IMPORTACAO } from '../../../tests/fixtures/importacao'

function render(elemento: Parameters<typeof renderBase>[0]) {
  return renderBase(elemento, { wrapper: ({ children }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider> })
}

afterEach(() => vi.unstubAllGlobals())
it('mantém correções bloqueadas até consultar novamente os contatos e preserva edição no erro', async () => {
  const consultar = vi.fn().mockRejectedValueOnce(new Error('rede')).mockResolvedValueOnce(REFERENCIAS_IMPORTACAO.existentes)
  render(<PreviaImportacao iniciais={IMPORTACAO_50.slice(0, 1)} referencias={REFERENCIAS_IMPORTACAO} consultar={consultar} />)
  fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 99876-5432' } })
  expect(screen.getByText('Bloqueada')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Conferir correções' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível conferir as correções')
  expect(screen.getByLabelText('Telefone')).toHaveValue('(21) 99876-5432')
  fireEvent.click(screen.getByRole('button', { name: 'Conferir correções' }))
  expect(await screen.findByText('Já cadastrado: Carla Souza')).toBeInTheDocument()
})
it('mostra 50 linhas e problemas ao lado, permite corrigir telefone ou descartar', () => {
  render(<PreviaImportacao iniciais={IMPORTACAO_50} referencias={REFERENCIAS_IMPORTACAO} />)
  expect(screen.getAllByRole('article')).toHaveLength(50)
  const primeira = within(screen.getAllByRole('article')[0]!)
  expect(primeira.getByText('Sem telefone do responsável')).toBeInTheDocument()
  expect(primeira.getByText('Bloqueada')).toBeInTheDocument()
  fireEvent.change(primeira.getByLabelText('Telefone'), { target: { value: '(21) 97777-1212' } })
  expect(primeira.queryByText('Sem telefone do responsável')).not.toBeInTheDocument()
  fireEvent.click(primeira.getByRole('button', { name: 'Descartar linha' }))
  expect(primeira.getByText('Descartada')).toBeInTheDocument()
  fireEvent.click(primeira.getByRole('button', { name: 'Restaurar linha' }))
  expect(primeira.queryByText('Descartada')).not.toBeInTheDocument()
})
it('oferece decisões de mesmo responsável, cadastro existente e grupo, sem decidir sozinho', () => {
  render(<PreviaImportacao iniciais={IMPORTACAO_PIOR} referencias={REFERENCIAS_IMPORTACAO} />)
  expect(screen.getAllByText('Mesmo responsável?')).toHaveLength(2)
  const item = within(screen.getAllByRole('article')[1]!)
  expect(item.getByText('Já cadastrado: Carla Souza')).toBeInTheDocument()
  expect(item.getByRole('button', { name: 'Ligar a este cadastro' })).toBeInTheDocument()
  fireEvent.click(item.getByRole('button', { name: 'Criar novo' }))
  expect(item.queryByText('Já cadastrado: Carla Souza')).not.toBeInTheDocument()
  expect(item.getByText('Turma não encontrada: Infantil 3')).toBeInTheDocument()
  fireEvent.change(item.getByLabelText('Escolher turma'), { target: { value: 'g1' } })
  expect(item.queryByText('Turma não encontrada: Infantil 3')).not.toBeInTheDocument()
})
it('pior caso, vazio, um e mil preservam ações, plural e paginação sem artefatos', () => {
  const { rerender, container } = render(<PreviaImportacao iniciais={[]} referencias={REFERENCIAS_IMPORTACAO} />)
  expect(screen.getByText('Nenhuma linha. Escolha outro arquivo.')).toBeInTheDocument()
  rerender(<PreviaImportacao key="um" iniciais={IMPORTACAO_PIOR.slice(0, 1)} referencias={REFERENCIAS_IMPORTACAO} />)
  expect(screen.getByText('1 linha')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Descartar linha' })).toBeEnabled()
  rerender(<PreviaImportacao key="muitos" iniciais={IMPORTACAO_MUITOS} referencias={REFERENCIAS_IMPORTACAO} />)
  expect(screen.getByText('1.000 linhas')).toBeInTheDocument()
  expect(screen.getAllByRole('article')).toHaveLength(50)
  fireEvent.click(screen.getByRole('button', { name: 'Próximas linhas' }))
  expect(screen.getByText(/Linhas 51 a 100/)).toBeInTheDocument()
  expect(container.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
})
it('tela separa carregamento, erro com nova tentativa e vazio com modelo', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })))
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cliente}><TelaImportacao espaco={{ id: 'a', nome: 'Escola', papel: 'dono' }} /></QueryClientProvider>)
  expect(screen.getByLabelText('Carregando referências')).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Baixar planilha modelo' })).toHaveAttribute('href', '/modelos/importacao.xlsx')
})

it('bloqueia conflito entre páginas, permite corrigir e envia novo sem substituir por cadastro existente', async () => {
  const cadastro = '019a0000-0000-7000-8000-000000000204'
  const linhas = IMPORTACAO_MUITOS.slice(0, 51).map((l, i) => ({ ...l, nome: `Pessoa importada ${i + 1}`, telefone: `+55219988${String(10000 + i).slice(-5)}` }))
  linhas[50]!.telefone = linhas[0]!.telefone
  const referencias = { ...REFERENCIAS_IMPORTACAO, existentes: [{ id: cadastro, nome: 'Carla Souza', telefone: linhas[0]!.telefone }] }
  const pedidos: { inicio: number; linhas: { decisao: { cadastro?: string } }[] }[] = []
  const buscar = vi.fn(async (_url, opcoes) => {
    const corpo = JSON.parse(opcoes.body)
    pedidos.push(corpo)
    const processadas = corpo.inicio + corpo.linhas.length
    return new Response(JSON.stringify({ id: corpo.id, concluida: processadas === corpo.total, resumo: { total: corpo.total, processadas, clientes: processadas, responsaveis: processadas - (processadas === 51 ? 1 : 0), matriculas: processadas } }))
  })
  vi.stubGlobal('fetch', buscar)
  render(<PreviaImportacao iniciais={linhas} referencias={referencias} />)
  const primeira = within(screen.getAllByRole('article')[0]!)
  fireEvent.change(primeira.getByLabelText('Decidir responsável'), { target: { value: 'separado' } })
  fireEvent.click(primeira.getByRole('button', { name: /^Criar novo$/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Próximas linhas' }))
  const ultima = within(screen.getByRole('article'))
  fireEvent.change(ultima.getByLabelText('Decidir responsável'), { target: { value: '1' } })
  fireEvent.click(ultima.getByRole('button', { name: 'Ligar a este cadastro' }))
  expect(ultima.getByText(/Escolhas conflitantes/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Gravar$/ })).toBeDisabled()
  expect(buscar).not.toHaveBeenCalled()
  fireEvent.click(ultima.getByRole('button', { name: /^Criar novo$/ }))
  expect(screen.queryByText(/Escolhas conflitantes/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Gravar$/ })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /^Gravar$/ }))
  expect(await screen.findByText('Importação concluída')).toBeInTheDocument()
  expect(pedidos.map((p) => p.inicio)).toEqual([0, 50])
  expect(pedidos[0]!.linhas[0]!.decisao.cadastro).toBe('novo')
  expect(pedidos[1]!.linhas[0]!.decisao.cadastro).toBe('novo')
})
