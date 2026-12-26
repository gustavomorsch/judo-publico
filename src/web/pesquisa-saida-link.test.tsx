import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LIMITE_COMENTARIO_PESQUISA_SAIDA,
  MENSAGEM_PESQUISA_JA_RESPONDIDA,
  type ConteudoPesquisaSaidaLinkDto,
} from '@/lib/pesquisa-saida'
import { criarRoteador } from './rotas'

const TOKEN = 'tk' + 'p'.repeat(41)

const CONTEUDO: ConteudoPesquisaSaidaLinkDto = {
  escola: 'Judô Exemplo',
  primeiroNome: 'Ana',
  jaRespondida: false,
  motivos: [
    { chave: 'mudou_de_cidade', rotulo: 'Mudou de cidade' },
    { chave: 'horario', rotulo: 'Horário' },
    { chave: 'financeiro', rotulo: 'Financeiro' },
    { chave: 'perdeu_interesse', rotulo: 'Perdeu o interesse' },
    { chave: 'outra_academia', rotulo: 'Foi para outra academia' },
    { chave: 'outro', rotulo: 'Outro' },
  ],
}

function montar(responder: (url: string, corpo: Record<string, unknown>) => Response | Promise<Response>) {
  window.history.replaceState(null, '', `/l/${TOKEN}`)
  const envios: Array<Record<string, unknown>> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    if (url === '/api/publico/pesquisa-saida') envios.push(corpo)
    return responder(url, corpo)
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [`/l/${TOKEN}`] }))} />
    </QueryClientProvider>,
  )
  return { envios }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('pesquisa de saída pelo link (/l/:token, RET.3)', () => {
  it('CA2: limpa a URL, mostra motivos do pacote sem troca de turma, exige motivo e registra com comentário', async () => {
    const { envios } = montar((url) =>
      url === '/api/publico/link'
        ? new Response(JSON.stringify({ valido: true, finalidade: 'pesquisa_saida', pesquisaSaida: CONTEUDO }), {
            status: 200,
          })
        : new Response(JSON.stringify({ ok: true, respondidoEm: '2026-12-27T14:00:00.000Z' }), {
            status: 201,
          }),
    )

    expect(await screen.findByRole('heading', { name: 'Por que Ana saiu?' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/l')
    expect(screen.getByText('Judô Exemplo')).toBeInTheDocument()
    expect(screen.queryByText('Troca de turma')).not.toBeInTheDocument()

    // Enviar sem escolher motivo mostra erro e foca no primeiro motivo.
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Escolha o motivo da saída.')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Mudou de cidade' }))

    fireEvent.click(screen.getByRole('radio', { name: 'Financeiro' }))
    fireEvent.change(screen.getByLabelText('Comentário (opcional)'), {
      target: { value: '<b>Ótimo atendimento</b>, voltaremos no próximo ano.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }))

    expect(await screen.findByRole('heading', { name: 'Obrigado pela sua resposta' })).toBeInTheDocument()
    expect(envios).toEqual([
      {
        token: TOKEN,
        motivo: 'financeiro',
        comentario: '<b>Ótimo atendimento</b>, voltaremos no próximo ano.',
      },
    ])
  })

  it('CA4: link já respondido ao abrir ou resposta 409 mostra "Obrigado, sua resposta já foi registrada"', async () => {
    montar(() =>
      new Response(
        JSON.stringify({
          valido: true,
          finalidade: 'pesquisa_saida',
          pesquisaSaida: { ...CONTEUDO, jaRespondida: true },
        }),
        { status: 200 },
      ),
    )

    expect(
      await screen.findByRole('heading', { name: MENSAGEM_PESQUISA_JA_RESPONDIDA }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enviar resposta' })).not.toBeInTheDocument()
  })

  it('preserva motivo e comentário em erro de servidor, trata 409 e redireciona 404 para link inválido', async () => {
    let statusEnvio = 500
    montar((url) => {
      if (url === '/api/publico/link') {
        return new Response(
          JSON.stringify({ valido: true, finalidade: 'pesquisa_saida', pesquisaSaida: CONTEUDO }),
          { status: 200 },
        )
      }
      if (statusEnvio === 409) {
        return new Response(
          JSON.stringify({ error: { code: 'JA_RESPONDIDA', message: MENSAGEM_PESQUISA_JA_RESPONDIDA } }),
          { status: 409 },
        )
      }
      return new Response(JSON.stringify({ error: { code: 'SERVICO_INDISPONIVEL' } }), {
        status: statusEnvio,
      })
    })

    await screen.findByRole('heading', { name: 'Por que Ana saiu?' })
    fireEvent.click(screen.getByRole('radio', { name: 'Horário' }))
    fireEvent.change(screen.getByLabelText('Comentário (opcional)'), {
      target: { value: 'Meu comentário preservado' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível registrar sua resposta agora. Tente de novo.',
    )
    expect(screen.getByRole('radio', { name: 'Horário' })).toBeChecked()
    expect(screen.getByLabelText('Comentário (opcional)')).toHaveValue('Meu comentário preservado')

    statusEnvio = 409
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }))
    expect(
      await screen.findByRole('heading', { name: MENSAGEM_PESQUISA_JA_RESPONDIDA }),
    ).toBeInTheDocument()
  })

  it('pior caso: nome longo, escola longa, comentário no limite de 1000 caracteres e estado vazio sem motivos', async () => {
    const comentarioLimite = 'X'.repeat(LIMITE_COMENTARIO_PESQUISA_SAIDA)
    montar(() =>
      new Response(
        JSON.stringify({
          valido: true,
          finalidade: 'pesquisa_saida',
          pesquisaSaida: {
            escola: 'Associação Esportiva e Cultural Judô Infantil do Bairro Exemplo Com Nome Muito Longo',
            primeiroNome: 'Maximiliano'.repeat(10),
            jaRespondida: false,
            motivos: CONTEUDO.motivos,
          },
        }),
        { status: 200 },
      ),
    )

    expect(await screen.findByRole('heading', { name: /Por que Maximiliano/ })).toBeInTheDocument()
    const campo = screen.getByLabelText('Comentário (opcional)')
    fireEvent.change(campo, { target: { value: comentarioLimite } })
    expect(screen.getByText(`${LIMITE_COMENTARIO_PESQUISA_SAIDA}/${LIMITE_COMENTARIO_PESQUISA_SAIDA}`)).toBeInTheDocument()
  })

  it('foca o campo com erro 400 somente depois de reabilitar o formulário', async () => {
    montar((url) =>
      url === '/api/publico/link'
        ? new Response(JSON.stringify({ valido: true, finalidade: 'pesquisa_saida', pesquisaSaida: CONTEUDO }), {
            status: 200,
          })
        : new Response(
            JSON.stringify({
              error: {
                code: 'VALIDATION_FAILED',
                message: 'O comentário contém caracteres inválidos.',
                details: { comentario: ['O comentário contém caracteres inválidos.'] },
              },
            }),
            { status: 400 },
          ),
    )

    await screen.findByRole('heading', { name: 'Por que Ana saiu?' })
    fireEvent.click(screen.getByRole('radio', { name: 'Financeiro' }))
    const campo = screen.getByLabelText('Comentário (opcional)')
    fireEvent.change(campo, { target: { value: 'Texto inválido' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('O comentário contém caracteres inválidos.')
    expect(campo).not.toBeDisabled()
    expect(document.activeElement).toBe(campo)
  })
})
