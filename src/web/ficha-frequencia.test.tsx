import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import { FREQUENCIA_PESSOA_PIOR_CASO } from '../../tests/fixtures/frequencia.pior-caso'
import type { EspacoUsuario } from './espacos-api'
import { SecaoFrequencia } from './ficha-frequencia'

const PESSOA_ID = FREQUENCIA_PESSOA_PIOR_CASO.pior.pessoaId

function espacoTeste(parcial: Partial<EspacoUsuario> = {}): EspacoUsuario {
  return { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe', ...parcial }
}

function renderizar(espaco: EspacoUsuario = espacoTeste()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <SecaoFrequencia espaco={espaco} pessoaId={PESSOA_ID} />
    </QueryClientProvider>,
  )
}

describe('SecaoFrequencia na ficha (PRE.7)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1 e CA3: exibe "Frequência no mês: 7 de 8 (88%)", falta justificada à parte, "Faltou as 2 últimas aulas" e média dos 3 meses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(FREQUENCIA_PESSOA_PIOR_CASO.pior), { status: 200 }),
    )
    renderizar()

    expect(screen.getByLabelText('Carregando frequência')).toHaveAttribute('aria-busy', 'true')
    expect(await screen.findByText('Frequência no mês: 7 de 8 (88%)')).toBeVisible()
    expect(screen.getByText('1 falta justificada')).toBeVisible()
    expect(screen.getByText('Faltou as 2 últimas aulas')).toBeVisible()
    expect(screen.getByText('Média dos 3 meses anteriores: 88%')).toBeVisible()
  })

  it('estado vazio: sem aulas realizadas mostra mensagem clara e nunca "0 de 0 (NaN%)"', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(FREQUENCIA_PESSOA_PIOR_CASO.vazio), { status: 200 }),
    )
    renderizar()

    expect(await screen.findByText('Nenhuma aula realizada neste mês.')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/NaN|undefined|null|\[object Object\]/)
    expect(screen.queryByText(/Faltou/)).not.toBeInTheDocument()
  })

  it('estado de erro: mostra alerta com "Tentar de novo" e recarrega quando a API volta', async () => {
    let falhar = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (falhar) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha simulada na frequência.' } }),
          { status: 500 },
        )
      }
      return new Response(JSON.stringify(FREQUENCIA_PESSOA_PIOR_CASO.pior), { status: 200 })
    })

    renderizar()
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha simulada na frequência.')
    expect(screen.queryByText('Nenhuma aula realizada neste mês.')).not.toBeInTheDocument()

    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Frequência no mês: 7 de 8 (88%)')).toBeVisible()
  })

  it('pior caso: singular (1), números grandes (1.000+) em pt-BR e dicionário masculino', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(FREQUENCIA_PESSOA_PIOR_CASO.um), { status: 200 }),
    )
    const { unmount } = renderizar()
    expect(await screen.findByText('Frequência no mês: 0 de 1 (0%)')).toBeVisible()
    expect(screen.getByText('1 falta justificada')).toBeVisible()
    expect(screen.queryByText(/Faltou/)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/NaN|undefined|null|\[object Object\]/)
    unmount()

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(FREQUENCIA_PESSOA_PIOR_CASO.muitos), { status: 200 }),
    )
    renderizar(
      espacoTeste({
        dicionario: {
          compromisso: { singular: 'compromisso', plural: 'compromissos', genero: 'm' },
        },
      }),
    )
    expect(await screen.findByText('Frequência no mês: 1.284 de 1.500 (86%)')).toBeVisible()
    expect(screen.getByText('1.000 faltas justificadas')).toBeVisible()
    expect(screen.getByText('Faltou os 1.000 últimos compromissos')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/NaN|undefined|null|\[object Object\]/)
  })
})
