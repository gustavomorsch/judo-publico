import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CampoExtraDefinicao } from '@/lib/campos-extras'
import type { FichaDto } from '@/lib/ficha'
import type { EspacoUsuario } from './espacos-api'
import { SecaoCamposExtras } from './ficha-campos-extras'

const PESSOA_ID = '019b0000-0000-7000-8000-000000100003'

const DEFINICAO_ARTES_MARCIAIS: readonly CampoExtraDefinicao[] = [
  { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
]

function criarEspaco(papel: 'dono' | 'equipe' | 'rahz' = 'dono', pacoteId = 'artes-marciais'): EspacoUsuario {
  return {
    id: '019b0000-0000-7000-8000-000000000001',
    nome: 'Judô Exemplo',
    papel,
    pacoteId,
    blocosLigados: ['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe'],
  }
}

function criarFicha(
  definicoes: readonly CampoExtraDefinicao[] = DEFINICAO_ARTES_MARCIAIS,
  valores: Record<string, string | number> = {},
): FichaDto {
  return {
    pessoa: { id: PESSOA_ID, nome: 'Davi Exemplo', idade: 6, dataNascimento: '2020-05-14', telefone: null },
    situacao: { ativo: true, desde: '2026-02-01' },
    vinculos: [],
    ultimoGrupoId: null,
    responsaveis: [],
    camposExtras: { definicoes, valores },
    secoes: [],
    linhaDoTempo: [],
  }
}

function renderizar(opcoes: {
  papel?: 'dono' | 'equipe' | 'rahz'
  pacoteId?: string
  definicoes?: readonly CampoExtraDefinicao[]
  valores?: Record<string, string | number>
  carregando?: boolean
} = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <SecaoCamposExtras
        espaco={criarEspaco(opcoes.papel ?? 'dono', opcoes.pacoteId ?? 'artes-marciais')}
        ficha={criarFicha(opcoes.definicoes, opcoes.valores)}
        carregando={opcoes.carregando}
      />
    </QueryClientProvider>,
  )
}

describe('SecaoCamposExtras (NUC.11)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1: dono vê "Registro na federação", estado vazio, preenche "RJ-12345" e salva com sucesso', async () => {
    const envios: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe(`/api/pessoas/${PESSOA_ID}/campos-extras`)
      expect(init?.method).toBe('PATCH')
      envios.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ camposExtras: { registro_federacao: 'RJ-12345' } }), { status: 200 })
    })

    renderizar({ papel: 'dono', valores: {} })
    expect(screen.getByRole('heading', { name: 'Informações adicionais' })).toBeInTheDocument()
    expect(screen.getByText('Nenhuma informação adicional preenchida.')).toBeInTheDocument()

    const campo = screen.getByLabelText('Registro na federação')
    fireEvent.change(campo, { target: { value: 'RJ-12345' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByText('Informações salvas.')).toBeInTheDocument()
    expect(envios).toEqual([{ camposExtras: { registro_federacao: 'RJ-12345' } }])
  })

  it('CA2: mostra "Use até 30 caracteres" no campo quando servidor recusa 40 caracteres, foca o campo e preserva o digitado', async () => {
    const texto40 = 'A'.repeat(40)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Use até 30 caracteres',
            details: { registro_federacao: ['Use até 30 caracteres'] },
          },
        }),
        { status: 400 },
      ),
    )

    renderizar({ papel: 'dono', valores: {} })
    const campo = screen.getByLabelText('Registro na federação')
    fireEvent.change(campo, { target: { value: texto40 } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Use até 30 caracteres')
    expect(campo).toHaveAttribute('aria-invalid', 'true')
    expect(campo).toHaveValue(texto40)
    expect(document.activeElement).toBe(campo)
  })

  it('CA4: ficha de espaço de outro pacote (sem campos declarados) não renderiza a seção nem "Registro na federação"', () => {
    const { container } = renderizar({ papel: 'dono', pacoteId: 'outro-pacote', definicoes: [] })
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText('Registro na federação')).not.toBeInTheDocument()
  })

  it('estados de carregando e erro de servidor com "Tentar de novo" mantendo o texto digitado', async () => {
    const { unmount } = renderizar({ carregando: true })
    expect(screen.getByLabelText('Carregando informações adicionais')).toHaveAttribute('aria-busy', 'true')
    unmount()

    let tentativas = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      tentativas += 1
      if (tentativas === 1) {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro temporário.' } }), { status: 500 })
      }
      return new Response(JSON.stringify({ camposExtras: { registro_federacao: 'RJ-777' } }), { status: 200 })
    })

    renderizar({ papel: 'dono', valores: {} })
    const campo = screen.getByLabelText('Registro na federação')
    fireEvent.change(campo, { target: { value: 'RJ-777' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByText('Erro temporário.')).toBeInTheDocument()
    expect(campo).toHaveValue('RJ-777')

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Informações salvas.')).toBeInTheDocument()
    expect(tentativas).toBe(2)
  })

  it('equipe vê os campos em modo somente leitura, sem input editável nem botão Salvar', () => {
    renderizar({ papel: 'equipe', valores: { registro_federacao: 'RJ-10002' } })
    expect(screen.getByRole('heading', { name: 'Informações adicionais' })).toBeInTheDocument()
    expect(screen.getByText('Registro na federação')).toBeInTheDocument()
    expect(screen.getByText('RJ-10002')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('renderiza e envia corretamente os quatro tipos (texto, número, data e lista)', async () => {
    const definicoes: readonly CampoExtraDefinicao[] = [
      { chave: 'apelido_esportivo', rotulo: 'Apelido', tipo: 'texto', maximo: 40 },
      { chave: 'peso_kg', rotulo: 'Peso (kg)', tipo: 'numero', minimo: 10, maximo: 200 },
      { chave: 'data_filiacao', rotulo: 'Data de filiação', tipo: 'data' },
      { chave: 'categoria', rotulo: 'Categoria', tipo: 'lista', opcoes: ['Sub-11', 'Sub-13'] },
    ]
    const envios: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      envios.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ camposExtras: {} }), { status: 200 })
    })

    renderizar({ papel: 'dono', definicoes, valores: {} })
    fireEvent.change(screen.getByLabelText('Apelido'), { target: { value: 'Tigre' } })
    fireEvent.change(screen.getByLabelText('Peso (kg)'), { target: { value: '35.5' } })
    fireEvent.change(screen.getByLabelText('Data de filiação'), { target: { value: '2026-04-01' } })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'Sub-13' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(envios).toHaveLength(1))
    expect(envios[0]).toEqual({
      camposExtras: {
        apelido_esportivo: 'Tigre',
        peso_kg: 35.5,
        data_filiacao: '2026-04-01',
        categoria: 'Sub-13',
      },
    })
  })
})
