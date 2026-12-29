import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PAGINA_RESPONSAVEL_CENARIOS } from '../../tests/fixtures/pagina-responsavel.pior-caso'
import { TelaLinkPublico } from './link-publico'
import { TelaPaginaResponsavel } from './pagina-responsavel'

function montar(cenario: keyof typeof PAGINA_RESPONSAVEL_CENARIOS = 'pior') {
  const token = crypto.randomUUID()
  const invalido = vi.fn()
  render(<TelaPaginaResponsavel token={token} conteudo={PAGINA_RESPONSAVEL_CENARIOS[cenario]} aoLinkInvalido={invalido} />)
  return { token, invalido }
}
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, '', '/') })

describe('COM.10, tela e preferências', () => {
  it.each(['chuva', 'remarcada', 'feriado'] as const)('CA3: %s não anuncia a data cancelada com horário na grade habitual', (motivoCancelamento) => {
    const base = PAGINA_RESPONSAVEL_CENARIOS.um
    const crianca = base.criancas[0]!
    render(<TelaPaginaResponsavel token={crypto.randomUUID()} conteudo={{ ...base, criancas: [{ ...crianca,
      compromissos: crianca.compromissos!.map((c) => ({ ...c, motivoCancelamento })),
    }] }} aoLinkInvalido={vi.fn()} />)
    expect(screen.getByText('Horários habituais da semana')).toBeVisible()
    expect(screen.getByText('Quarta, 16:00 (60 min)')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/30\/12\/2026,\s*16:00/)
    expect(screen.getByText(motivoCancelamento === 'remarcada' ? 'Cancelada: remarcada para outro dia' : `Cancelada: ${motivoCancelamento}`)).toBeVisible()
  })

  it.each(['vazio','um','pior','muitos'] as const)('pior caso %s: conteúdo legível, ações presentes, singular e ausências corretos', (cenario) => {
    montar(cenario)
    expect(screen.getByRole('heading', { name: 'Acompanhamento da família' })).toBeVisible()
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
    expect(screen.queryByRole('link', { name: 'Falar com a escola' })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
    if (cenario === 'vazio') expect(screen.getByRole('status')).toHaveTextContent('Nenhuma matrícula aberta vinculada a você.')
    else {
      expect(screen.getAllByText('Cancelada: chuva')).toHaveLength(PAGINA_RESPONSAVEL_CENARIOS[cenario].criancas.length)
      expect(screen.getAllByText(/1 mês nesse período/).length).toBeGreaterThan(0)
      expect(screen.getAllByText('Frequência no mês: 7 de 8 (88%)').length).toBeGreaterThan(0)
    }
    if (cenario === 'pior') {
      const lu = screen.getByRole('region', { name: 'Lu' })
      expect(within(lu).getByText('Ainda sem registro de faixa.')).toBeVisible()
      expect(within(lu).getByText('Nenhuma aula realizada neste mês.')).toBeVisible()
      expect(lu).not.toHaveTextContent('0%')
    }
  })

  it('CA4: checkbox de aniversário envia só token, tipo e recebe; permite desligar e religar', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const corpo = JSON.parse(String(init?.body)) as { recebe: boolean }
      return Response.json({ preferencia: { tipo: 'aniversario', recebe: corpo.recebe, canal: 'link', alteradoEm: '2026-12-29T12:00:00Z' } })
    })
    const { token } = montar()
    const checkbox = screen.getByRole('checkbox', { name: 'Aniversário' })
    fireEvent.click(checkbox)
    expect(await screen.findByText('Preferência salva.')).toBeVisible()
    expect(checkbox).not.toBeChecked()
    expect(fetch).toHaveBeenCalledWith('/api/publico/responsavel/preferencias', expect.objectContaining({
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', body: JSON.stringify({ token, tipo: 'aniversario', recebe: false }),
    }))
    fireEvent.click(checkbox)
    expect(await screen.findByText('Preferência salva.')).toBeVisible()
    expect(checkbox).toBeChecked()
  })

  it('falha visível mantém preferência antiga e permite tentar de novo; 404 fecha a página', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Sem conexão')).mockResolvedValueOnce(new Response('{}', { status: 404 }))
    const { invalido } = montar()
    const checkbox = screen.getByRole('checkbox', { name: 'Aniversário' })
    fireEvent.click(checkbox)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível salvar')
    expect(checkbox).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await vi.waitFor(() => expect(invalido).toHaveBeenCalledOnce())
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('usa dicionário, marca e WhatsApp da escola; seções desligadas não são renderizadas', () => {
    const conteudo = { ...PAGINA_RESPONSAVEL_CENARIOS.um, whatsapp: 'https://wa.me/5500000000000',
      marca: { logo: 'https://marca.example/logo.svg', corPrincipal: '#123456' },
      dicionario: { grupo: { singular: 'Oficina', plural: 'Oficinas', genero: 'f' as const } },
      criancas: [{ id: 'uma', primeiroNome: 'Íris' }] }
    render(<TelaPaginaResponsavel token={crypto.randomUUID()} conteudo={conteudo} aoLinkInvalido={vi.fn()} />)
    expect(screen.getByRole('img', { name: `Marca de ${conteudo.escola}` })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Falar com a escola' })).toHaveAttribute('href', conteudo.whatsapp)
    expect(screen.queryByText('Frequência do mês')).not.toBeInTheDocument()
    expect(screen.queryByText('Faixa atual')).not.toBeInTheDocument()
  })

  it('dicionário personaliza matrícula, escola e a concordância do cancelamento', () => {
    const dicionario = {
      vinculo: { singular: 'registro', plural: 'registros', genero: 'm' as const },
      espaco: { singular: 'centro', plural: 'centros', genero: 'm' as const },
      compromisso: { singular: 'encontro', plural: 'encontros', genero: 'm' as const },
    }
    const montagem = render(<TelaPaginaResponsavel token={crypto.randomUUID()} conteudo={{ ...PAGINA_RESPONSAVEL_CENARIOS.vazio, dicionario, whatsapp: 'https://wa.me/5500000000000' }} aoLinkInvalido={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('Nenhum registro aberto vinculado a você.')
    expect(screen.getByRole('link', { name: 'Falar com o centro' })).toBeVisible()
    montagem.unmount()
    render(<TelaPaginaResponsavel token={crypto.randomUUID()} conteudo={{ ...PAGINA_RESPONSAVEL_CENARIOS.um, dicionario }} aoLinkInvalido={vi.fn()} />)
    expect(screen.getByText('Cancelado: chuva')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Encontros: próximos 7 dias' })).toBeVisible()
  })

  it('quatro estados na entrada, limpa URL antes da API e não persiste token; recarregar /l fica inválido', async () => {
    const token = crypto.randomUUID()
    window.history.replaceState(null, '', `/l/${token}`)
    const local = vi.spyOn(Storage.prototype, 'setItem')
    let concluir: (res: Response) => void = () => {}
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      expect(window.location.pathname).toBe('/l')
      return new Promise<Response>((resolve) => { concluir = resolve })
    })
    const montagem = render(<TelaLinkPublico tokenInicial={token} />)
    expect(screen.getByLabelText('Verificando link')).toHaveAttribute('aria-busy', 'true')
    concluir(Response.json({ valido: true, finalidade: 'pagina_responsavel', paginaResponsavel: PAGINA_RESPONSAVEL_CENARIOS.vazio }))
    expect(await screen.findByText('Nenhuma matrícula aberta vinculada a você.')).toBeVisible()
    expect(local).not.toHaveBeenCalled()
    montagem.unmount()
    render(<TelaLinkPublico />)
    expect(screen.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible()
    expect(fetch).toHaveBeenCalledOnce()
  })
})
