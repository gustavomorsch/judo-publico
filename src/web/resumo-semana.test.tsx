import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MetaSemanaDto, NumeroSemanaDto, RespostaResumoSemanaDto } from '@/lib/resumo-semana'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

const ID = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`
const numero = (indicadorId: string, nome: string, extra: Partial<NumeroSemanaDto> = {}): NumeroSemanaDto => ({
  indicadorId, nome, unidade: 'numero', estado: 'ok', valor: 0, calculadoEm: null, ...extra,
})
const meta = (n: number, extra: Partial<MetaSemanaDto> = {}): MetaSemanaDto => ({
  metaId: ID(n),
  indicadorNome: 'Alunos ativos',
  unidade: 'numero',
  sentidoBom: 'subir',
  tipoRitmo: 'posicao',
  inicio: '2026-11-02',
  fim: '2026-12-31',
  valorAtual: 180,
  valorAlvo: 200,
  faltam: 20,
  ritmoNecessario: 13,
  ritmoAtual: 4,
  unidadeRitmo: 'mes',
  periodosRestantes: 2,
  situacao: 'abaixo_do_ritmo',
  disponibilidade: 'disponivel',
  semHistoricoNoPrazo: false,
  semHistorico: false,
  ...extra,
})
const criarDto = (extra: Partial<RespostaResumoSemanaDto> = {}): RespostaResumoSemanaDto => ({
  semana: '2026-S46',
  inicio: '2026-11-09',
  fim: '2026-11-15',
  referencia: '2026-11-15',
  emAndamento: false,
  fuso: 'America/Sao_Paulo',
  anterior: '2026-S45',
  proxima: '2026-S47',
  espacoCriadoDepois: false,
  numeros: [
    numero('pessoas.entradas', 'Entradas de alunos', { valor: 9 }),
    numero('presenca.frequencia_media', 'Frequência média', { unidade: 'percentual', valor: 82 }),
    numero('dinheiro.recebido', 'Recebido', { unidade: 'centavos', valor: 450_000 }),
    numero('dinheiro.em_atraso', 'Em atraso', { unidade: 'centavos', valor: 64_000 }),
    numero('retencao.em_risco', 'Alunos em risco', { valor: 6, calculadoEm: '2026-11-16T09:00:00.000Z' }),
  ],
  metas: { estado: 'ok', itens: [meta(1)] },
  sistema: { estado: 'ok', itens: [{ tipo: 'lembretes', total: 12 }, { tipo: 'cuidado', total: 3 }] },
  ...extra,
})

type Resposta = RespostaResumoSemanaDto | Response | Promise<Response>

function abrir(respostas: Resposta[], { papel = 'dono' as 'dono' | 'equipe', caminho = '/resumo/semana/2026-S46' } = {}) {
  const criarEspaco = (id: string, nome: string): EspacoUsuario => ({
    id, nome, papel, pacoteId: 'artes-marciais', pacoteVersao: '1.0.0', blocosLigados: [...BLOCOS], dicionario: {},
  })
  let ativo = criarEspaco(ID(500), 'Judô Exemplo')
  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })
  const chamadas: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/sessao') return json({ usuario: { id: ID(501), nome: 'Usuário Demo' } })
    if (url === '/api/espacos/ativo') {
      if (init?.method === 'POST') {
        const { espacoId } = JSON.parse(String(init.body)) as { espacoId: string }
        if (espacoId !== ID(600)) return json({ error: { code: 'FORBIDDEN', message: 'Você não tem acesso a esse espaço.' } }, 403)
        ativo = criarEspaco(espacoId, 'Outra escola')
        return json({ espaco: ativo })
      }
      return json({ espaco: ativo, membros: [{ nome: 'Usuário Demo', papel }], demoBlocos: false } satisfies RespostaEspacoAtivo)
    }
    if (url.startsWith('/api/resumo/')) {
      chamadas.push(url)
      const resposta = await respostas[Math.min(chamadas.length, respostas.length) - 1]!
      return resposta instanceof Response ? resposta : json(resposta)
    }
    return json({}, 404)
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))} />
    </QueryClientProvider>,
  )
  return { chamadas }
}
const recusa = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status })
const linhaDe = (nome: string) => screen.getByText(nome).closest('div')!

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('Resumo da semana (GES.6)', () => {
  it('carregando não parece vazio', async () => {
    abrir([new Promise<Response>(() => {})])
    expect(await screen.findByLabelText('Carregando resumo da semana')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText(/Nada foi registrado/)).not.toBeInTheDocument()
  })

  it('CA2 e CA3: mostra números, ritmo das metas e o que o sistema fez', async () => {
    abrir([criarDto()])
    expect(await screen.findByRole('heading', { name: 'Resumo da semana', level: 1 })).toBeVisible()
    expect(screen.getByText('09/11/2026 a 15/11/2026')).toBeVisible()
    expect(linhaDe('Entradas de alunos')).toHaveTextContent('9')
    expect(linhaDe('Frequência média')).toHaveTextContent('82%')
    expect(linhaDe('Recebido').textContent).toMatch(/R\$\s4\.500,00/)
    expect(linhaDe('Em atraso').textContent).toMatch(/R\$\s640,00.*No fim de 15\/11\/2026/)
    expect(linhaDe('Alunos em risco')).toHaveTextContent('Situação de 16/11/2026 06:00')

    const metas = screen.getByRole('list', { name: 'Ritmo das metas' })
    expect(within(metas).getByText('Abaixo do ritmo')).toBeVisible()
    expect(metas).toHaveTextContent('180 · meta 200 · prazo 31/12/2026')
    expect(metas).toHaveTextContent('precisa crescer 13 por mês; está em 4 por mês')

    const sistema = screen.getByRole('list', { name: 'O que o sistema fez por você' })
    expect(within(sistema).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '12 lembretes de pagamento',
      '3 mensagens de cuidado',
    ])
    expect(screen.getByRole('link', { name: 'Semana anterior' })).toHaveAttribute('href', '/resumo/semana/2026-S45')
    expect(screen.getByRole('link', { name: 'Próxima semana' })).toHaveAttribute('href', '/resumo/semana/2026-S47')
    // Não existe ainda: a tela não promete o número.
    expect(screen.queryByText(/horário de aula/)).not.toBeInTheDocument()
  })

  it('vazio diz que nada foi registrado, sem parecer erro', async () => {
    abrir([criarDto({
      numeros: [numero('pessoas.entradas', 'Entradas de alunos'), numero('presenca.frequencia_media', 'Frequência média', { estado: 'sem_dados', valor: null })],
      metas: { estado: 'ok', itens: [] },
      sistema: { estado: 'ok', itens: [] },
      proxima: null,
    })])
    expect(await screen.findByText('Nada foi registrado nessa semana.')).toBeVisible()
    expect(linhaDe('Frequência média')).toHaveTextContent('Sem dados')
    expect(screen.getByText('Nenhuma meta estava ativa nessa semana.')).toBeVisible()
    expect(screen.getByText(/Nenhuma mensagem preparada pelo sistema/)).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Próxima semana' })).not.toBeInTheDocument()
  })

  it('a parte que falha aparece como erro e as outras continuam', async () => {
    const { chamadas } = abrir([
      criarDto({
        numeros: [
          numero('pessoas.entradas', 'Entradas de alunos', { estado: 'erro', valor: null }),
          numero('dinheiro.em_atraso', 'Em atraso', { unidade: 'centavos', estado: 'sem_historico', valor: null }),
        ],
        metas: { estado: 'erro' },
        sistema: { estado: 'erro' },
      }),
      criarDto(),
    ])
    expect(await screen.findByText('Não foi possível calcular')).toBeVisible()
    expect(linhaDe('Em atraso')).toHaveTextContent('Sem histórico')
    expect(screen.queryByText('Nada foi registrado nessa semana.')).not.toBeInTheDocument()
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Não foi possível calcular as metas dessa semana.',
      'Não foi possível contar o que o sistema fez nessa semana.',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Calcular de novo' }))
    expect(await screen.findByText('12 lembretes de pagamento')).toBeVisible()
    expect(chamadas).toHaveLength(2)
  })

  it('erro geral deixa tentar de novo; semana recusada leva à última completa', async () => {
    abrir([recusa(500, 'Falha temporária.'), criarDto()])
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('12 lembretes de pagamento')).toBeVisible()
  })

  it('semana futura ou inválida mostra o motivo e o caminho para a última', async () => {
    const { chamadas } = abrir([recusa(400, 'Essa semana ainda não começou.'), criarDto()], { caminho: '/resumo/semana/2027-S20' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Essa semana ainda não começou.')
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Ver a última semana completa' }))
    expect(await screen.findByText('12 lembretes de pagamento')).toBeVisible()
    expect(chamadas).toEqual(['/api/resumo/semana/2027-S20', '/api/resumo/semana/ultima'])
  })

  it('não diz "hoje" sobre uma semana passada, e avisa semana em andamento, espaço novo e meta sem histórico', async () => {
    abrir([criarDto({
      referencia: '2026-11-11',
      emAndamento: true,
      espacoCriadoDepois: true,
      metas: { estado: 'ok', itens: [
        meta(1, { situacao: 'comecou_hoje', ritmoAtual: null }),
        meta(2, { indicadorNome: 'Alunos em dia', unidade: 'percentual', valorAlvo: 90, valorAtual: null, situacao: 'sem_dados', semHistorico: true }),
      ] },
    })])
    expect(await screen.findByText('Semana em andamento, com números até 11/11/2026.')).toBeVisible()
    expect(screen.getByText(/entrou no sistema depois dessa semana/)).toBeVisible()
    const metas = screen.getByRole('list', { name: 'Ritmo das metas' })
    expect(within(metas).getByText('Começou em 11/11/2026')).toBeVisible()
    expect(within(metas).getByText('Sem histórico')).toBeVisible()
    expect(metas).toHaveTextContent('Meta de 90% até 31/12/2026.')
    expect(metas.textContent).not.toMatch(/hoje/i)
  })

  it('link de outro espaço não mostra números do espaço aberto: pede a troca e só então carrega', async () => {
    const { chamadas } = abrir([criarDto()], { caminho: `/resumo/semana/2026-S46?espaco=${ID(600)}` })
    expect(await screen.findByRole('heading', { name: 'Este resumo é de outro espaço' })).toBeVisible()
    expect(screen.getByText('Agora você está em Judô Exemplo.')).toBeVisible()
    expect(chamadas).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Trocar e abrir o resumo' }))
    expect(await screen.findByText('12 lembretes de pagamento')).toBeVisible()
    expect(chamadas).toEqual(['/api/resumo/semana/2026-S46'])
  })

  it('link de espaço sem acesso mostra o motivo', async () => {
    const { chamadas } = abrir([criarDto()], { caminho: `/resumo/semana/2026-S46?espaco=${ID(700)}` })
    fireEvent.click(await screen.findByRole('button', { name: 'Trocar e abrir o resumo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Você não tem acesso a esse espaço.')
    expect(chamadas).toEqual([])
  })

  it('dono vê o caminho no menu; equipe não vê o menu nem abre a página', async () => {
    abrir([criarDto()])
    expect(await screen.findByRole('link', { name: 'Resumo da semana' })).toHaveAttribute('href', '/resumo/semana')
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    const { chamadas } = abrir([criarDto()], { papel: 'equipe' })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Resumo da semana' })).not.toBeInTheDocument()
    expect(chamadas).toEqual([])
  })
})
