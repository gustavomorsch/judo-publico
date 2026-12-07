import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODIGO_ERRO_SANITIZADO } from '@/lib/sanitizar-sentry'
import { TelaDemoOperacao } from './demo-operacao'
import {
  BarreiraErroWeb,
  capturarErroWeb,
  definirCapturadorWebParaTeste,
  iniciarMonitoramentoWeb,
} from './monitoramento'
import type { ContextoErroWeb } from './sentry-cliente'

function ComponenteComErro(): never {
  throw new Error('Falha ao renderizar ficha de João da Silva (+5521999990000)')
}

describe('Monitoramento de erros nas telas e tela de prova (FUN.11)', () => {
  afterEach(() => {
    cleanup()
    definirCapturadorWebParaTeste(null)
    vi.restoreAllMocks()
  })

  it('sem VITE_SENTRY_DSN mantém monitoramento desligado sem derrubar o app', () => {
    expect(iniciarMonitoramentoWeb({ dsn: '' })).toBe(false)
    expect(iniciarMonitoramentoWeb({ dsn: '   ' })).toBe(false)
  })

  it('CA1: sanitiza mensagem livre e rota com nome/identificador, deduplica erro e captura via BarreiraErroWeb', () => {
    const capturados: Array<{ erro: Error; contexto: ContextoErroWeb }> = []
    definirCapturadorWebParaTeste((erro, contexto) => capturados.push({ erro, contexto }))

    const erroComPii = new Error('Erro de Maria Oliveira maria@escola.example 21999990000')
    expect(
      capturarErroWeb(erroComPii, {
        rota: '/api/pessoas/Maria-Oliveira?email=maria@escola.example',
        espacoId: '019a0000-0000-7000-8000-000000000001',
      }),
    ).toBe(true)
    // Mesma instância não é enviada duas vezes.
    expect(capturarErroWeb(erroComPii)).toBe(false)

    expect(capturados).toHaveLength(1)
    expect(capturados[0]?.erro.message).toBe(CODIGO_ERRO_SANITIZADO)
    expect(capturados[0]?.contexto.rota).toBe('/api/pessoas/:param')
    expect(JSON.stringify(capturados[0])).not.toContain('Maria')
    expect(JSON.stringify(capturados[0])).not.toContain('maria@escola.example')

    const spyConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <BarreiraErroWeb>
        <ComponenteComErro />
      </BarreiraErroWeb>,
    )
    expect(screen.getByText('Algo deu errado')).toBeInTheDocument()
    expect(capturados).toHaveLength(2)
    expect(capturados[1]?.erro.message).toBe('ERRO_RENDERIZACAO_WEB')
    expect(capturados[1]?.erro.message).not.toContain('João')
    expect(spyConsole).toHaveBeenCalled()
  })

  it('TelaDemoOperacao fica inexistente em produção, restrita ao papel rahz e dispara erro controlado em teste', () => {
    const capturados: Array<{ erro: Error; contexto: ContextoErroWeb }> = []
    definirCapturadorWebParaTeste((erro, contexto) => capturados.push({ erro, contexto }))

    const espacoRahz = { id: '019a0000-0000-7000-8000-000000000001', nome: 'Judô Exemplo', papel: 'rahz' as const }
    const espacoDono = { id: '019a0000-0000-7000-8000-000000000001', nome: 'Judô Exemplo', papel: 'dono' as const }

    // Produção: não expõe mecanismos de prova.
    const { rerender } = render(
      <TelaDemoOperacao espaco={espacoRahz} ambiente="producao" />,
    )
    expect(screen.getByText('Página não encontrada')).toBeInTheDocument()
    expect(screen.queryByText('Disparar erro de prova nas telas')).not.toBeInTheDocument()

    // Papel abaixo de rahz: acesso restrito.
    rerender(<TelaDemoOperacao espaco={espacoDono} ambiente="teste" />)
    expect(screen.getByText('Acesso restrito a operadores')).toBeInTheDocument()
    expect(screen.queryByText('Disparar erro de prova nas telas')).not.toBeInTheDocument()

    // Papel rahz em teste: dispara erro controlado com mensagem técnica permitida.
    rerender(
      <TelaDemoOperacao
        espaco={espacoRahz}
        usuarioId="019a0000-0000-7000-8000-000000000031"
        ambiente="teste"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Disparar erro de prova nas telas' }))
    expect(capturados).toHaveLength(1)
    expect(capturados[0]?.erro.message).toBe('Erro controlado de prova nas telas.')
    expect(capturados[0]?.contexto).toMatchObject({
      codigo: 'ERRO_PROVA_WEB',
      rota: '/demo/operacao',
      espacoId: espacoRahz.id,
      usuarioId: '019a0000-0000-7000-8000-000000000031',
    })
  })
})
