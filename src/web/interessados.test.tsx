import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InteressadoDto } from '@/lib/interessados'
import type { EspacoUsuario } from './espacos-api'
import TelaInteressados from './interessados'

const ESPACO: EspacoUsuario = {
  id: '01950000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas'],
  dicionario: {},
  camposExtrasPessoa: [],
}
const AULAS = [
  { compromissoId: 'aula-1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', dia: '2026-12-31', horaInicio: '18:00' },
  { compromissoId: 'aula-2', grupoId: 'g2', grupoNome: 'Juvenil', dia: '2026-12-30', horaInicio: '19:00' },
]
const LUCAS: InteressadoDto = {
  id: 'i1',
  etapa: 'experimental_marcada',
  responsavelNome: 'Marina Souza',
  responsavelNomeAConfirmar: false,
  telefone: '+5521988887777',
  tipoRelacao: 'mae',
  criancaNome: 'Lucas',
  criancaIdade: 7,
  origem: 'Indicação',
  proximaAcao: null,
  proximaAcaoEm: null,
  experimental: { compromissoId: 'aula-1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', dia: '2026-12-31', horaInicio: '18:00', semRegistro: false },
  pessoaId: null,
  naoInteressadoEm: null,
  criadoEm: '2026-12-26T12:00:00.000Z',
}

type Resposta = (corpo: Record<string, unknown>) => Response | Promise<Response>
function montar(respostas: Record<string, Resposta>, espaco = ESPACO) {
  const pedidos: Array<{ chave: string; corpo: Record<string, unknown> }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const chave = `${init?.method ?? 'GET'} ${String(url).replace('/api/interessados', '')}`
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    pedidos.push({ chave, corpo })
    const resposta = respostas[chave]
    if (resposta) return resposta(corpo)
    if (chave === 'GET /datas') return Response.json(AULAS)
    return Response.json({
      hojeLocal: '2026-12-26',
      fuso: 'America/Sao_Paulo',
      itens: [],
      temMais: false,
      contagens: { abertos: 0, encerrados: 0, naoInteressados: 0 },
    })
  })
  const raiz = createRootRoute()
  const rota = (path: string, component: () => React.ReactNode) => createRoute({ getParentRoute: () => raiz, path, component })
  const router = createRouter({
    routeTree: raiz.addChildren([
      rota('/', () => <TelaInteressados espaco={espaco} />),
      rota('/clientes/novo', () => <p>Cadastro</p>),
      rota('/clientes/$id', () => <p>Ficha</p>),
      rota('/grupos', () => <p>Grupos</p>),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  )
  return pedidos
}
const lista = (
  ...itens: InteressadoDto[]
) => () =>
  Response.json({
    hojeLocal: '2026-12-26',
    fuso: 'America/Sao_Paulo',
    itens,
    temMais: false,
    contagens: { abertos: itens.length, encerrados: 0, naoInteressados: 0 },
  })

afterEach(() => { vi.restoreAllMocks() })

describe('TelaInteressados (VND.1)', () => {
  it('mostra carregando, erro com nova tentativa e vazio, sem confundir erro com lista vazia', async () => {
    let falhar = true
    montar({
      'GET ?situacao=abertos': async () => {
        await new Promise((resolver) => setTimeout(resolver, 20))
        return falhar
          ? Response.json({ error: { message: 'Banco fora do ar.' } }, { status: 500 })
          : Response.json({ hojeLocal: '2026-12-26', itens: [], temMais: false })
      },
    })
    expect(await screen.findByLabelText('Carregando interessados')).toHaveAttribute('aria-busy', 'true')
    expect(await screen.findByText('Banco fora do ar.')).toBeInTheDocument()
    expect(screen.queryByText('Nenhum interessado em andamento.')).not.toBeInTheDocument()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum interessado em andamento.')).toBeInTheDocument()
  })

  it('CA1: cadastra Marina, mãe do Lucas, 7 anos, com turma e dia da experimental', async () => {
    const pedidos = montar({ 'POST ': () => Response.json(LUCAS, { status: 201 }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Novo interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findAllByText('Informe o nome.')).toHaveLength(2)
    await waitFor(() => expect(screen.getByLabelText('Nome do responsável')).toHaveFocus())
    expect(pedidos.some((p) => p.chave === 'POST ')).toBe(false)

    const preencher = (rotulo: string, valor: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } })
    preencher('Nome do responsável', 'Marina')
    preencher('Telefone', '(21) 98888-7777')
    preencher('Relação (opcional)', 'mae')
    preencher('Nome da criança', 'Lucas')
    preencher('Idade (anos)', '7')
    preencher('Origem', 'Indicação')
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g1' } })
    expect(within(screen.getByLabelText('Dia')).getAllByRole('option')).toHaveLength(2)
    preencher('Dia', 'aula-1')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText(/Lucas: experimental marcada para/)).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST ')?.corpo).toEqual({
      responsavelNome: 'Marina', telefone: '(21) 98888-7777', tipoRelacao: 'mae', criancaNome: 'Lucas', criancaIdade: 7,
      origem: 'Indicação', compromissoId: 'aula-1',
    })
  })

  it('erro do servidor aparece no campo e mantém o que foi digitado', async () => {
    montar({
      'POST ': () => Response.json(
        { error: { message: 'Informe um telefone válido.', details: { telefone: ['Informe um telefone válido.'] } } },
        { status: 400 },
      ),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Novo interessado' }))
    for (const [rotulo, valor] of [
      ['Nome do responsável', 'Marina'], ['Telefone', '123'], ['Nome da criança', 'Lucas'], ['Idade (anos)', '7'], ['Origem', 'Site'],
    ] as const) fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByLabelText('Telefone')).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByLabelText('Nome da criança')).toHaveValue('Lucas')
  })

  it('CA4 e CA5: "Matricular" leva o interessado ao cadastro e a falta oferece "Remarcar"', async () => {
    const pedidos = montar({
      'GET ?situacao=abertos': lista({ ...LUCAS, etapa: 'nao_compareceu', proximaAcao: 'remarcar', proximaAcaoEm: '2027-01-01' }),
      'POST /i1/experimental': () => Response.json(LUCAS),
    })
    expect(await screen.findByText('Não compareceu')).toBeInTheDocument()
    expect(screen.getByText('Próxima ação: Remarcar')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Matricular' })).toHaveAttribute('href', '/clientes/novo?oportunidadeId=i1')
    fireEvent.click(screen.getByRole('button', { name: 'Remarcar' }))
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g2' } })
    fireEvent.change(screen.getByLabelText('Dia'), { target: { value: 'aula-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar data' }))
    expect(await screen.findByText('Lucas: experimental marcada.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST /i1/experimental')?.corpo).toEqual({ compromissoId: 'aula-2' })
  })

  it('avisa quando o dia passou sem registro e leva à chamada', async () => {
    montar({ 'GET ?situacao=abertos': lista({ ...LUCAS, experimental: { ...LUCAS.experimental!, semRegistro: true } }) })
    expect(await screen.findByRole('link', { name: 'Abrir a chamada' })).toHaveAttribute('href', '/compromissos/aula-1/chamada')
  })

  it('só apaga depois de confirmar', async () => {
    const pedidos = montar({
      'GET ?situacao=abertos': lista(LUCAS),
      'POST /i1/apagar': () => Response.json({ id: 'i1' }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Apagar dados', hidden: true }))
    expect(pedidos.some((p) => p.chave.endsWith('/apagar'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }))
    expect(await screen.findByText('Dados apagados.')).toBeInTheDocument()
  })

  it('a Rahz em suporte não vê "Apagar dados"', async () => {
    montar({ 'GET ?situacao=abertos': lista(LUCAS) }, { ...ESPACO, papel: 'rahz' })
    expect(await screen.findByRole('heading', { name: 'Lucas, 7 anos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apagar dados', hidden: true })).not.toBeInTheDocument()
  })

  it('ATD.2: mostra interessado do WhatsApp com "a confirmar" e "Responder", permite confirmar, editar sem criança, marcar respondido e seguir para experimental', async () => {
    const WHATSAPP: InteressadoDto = {
      id: 'i-wa',
      etapa: 'novo',
      responsavelNome: 'Fernanda Perfil',
      responsavelNomeAConfirmar: true,
      telefone: '+5521988880001',
      tipoRelacao: null,
      criancaNome: null,
      criancaIdade: null,
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
      experimental: null,
      pessoaId: null,
      naoInteressadoEm: null,
      criadoEm: '2026-12-26T15:00:00.000Z',
    }
    const pedidos = montar({
      'GET ?situacao=abertos': lista(WHATSAPP),
      'PATCH /i-wa': () => Response.json({ ...WHATSAPP, responsavelNomeAConfirmar: false }),
      'POST /i-wa/respondido': () => Response.json({ ...WHATSAPP, proximaAcao: 'marcar_experimental' }),
      'POST /i-wa/experimental': () => Response.json({ ...WHATSAPP, etapa: 'experimental_marcada', criancaNome: 'Pedro', proximaAcao: null }),
    })

    expect(await screen.findByText('a confirmar')).toBeInTheDocument()
    expect(screen.getByText('Origem: WhatsApp')).toBeInTheDocument()
    expect(screen.getByText('Próxima ação: Responder')).toBeInTheDocument()

    // Confirmar nome em 1 toque
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar nome' }))
    expect(await screen.findByText('Nome confirmado.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'PATCH /i-wa')?.corpo).toEqual({ responsavelNomeAConfirmar: false })

    // Marcar como respondido
    fireEvent.click(screen.getByRole('button', { name: 'Já respondi' }))
    expect(await screen.findByText('Resposta anotada como feita.')).toBeInTheDocument()
    expect(pedidos.some((p) => p.chave === 'POST /i-wa/respondido')).toBe(true)

    // Mudar só a origem na edição NÃO envia responsavelNome e não confirma o nome sem querer
    fireEvent.click(screen.getByRole('button', { name: 'Editar', hidden: true }))
    fireEvent.change(screen.getByLabelText('Origem'), { target: { value: 'Instagram' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Dados atualizados.')).toBeInTheDocument()
    expect(pedidos.filter((p) => p.chave === 'PATCH /i-wa').at(-1)?.corpo).toEqual({
      origem: 'Instagram',
    })

    // Editar apenas o nome do responsável sem preencher criança ou idade
    fireEvent.click(screen.getByRole('button', { name: 'Editar', hidden: true }))
    fireEvent.change(screen.getByLabelText('Nome do responsável'), { target: { value: 'Fernanda Confirmada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Dados atualizados.')).toBeInTheDocument()
    expect(pedidos.filter((p) => p.chave === 'PATCH /i-wa').at(-1)?.corpo).toEqual({
      responsavelNome: 'Fernanda Confirmada',
    })

    // Seguir direto para a experimental preenchendo o nome da criança inline
    fireEvent.click(screen.getByRole('button', { name: 'Marcar experimental' }))
    fireEvent.change(screen.getByLabelText('Nome da criança'), { target: { value: 'Pedro' } })
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g1' } })
    fireEvent.change(screen.getByLabelText('Dia'), { target: { value: 'aula-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar data' }))
    expect(await screen.findByText('Pedro: experimental marcada.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST /i-wa/experimental')?.corpo).toEqual({
      compromissoId: 'aula-1',
      criancaNome: 'Pedro',
    })
  })

  it('ATD.2 pior caso: nome de perfil com 120 caracteres sem espaço, texto com tags HTML e interessado sem nome', async () => {
    const nomeLongoSemEspaco = 'A'.repeat(120)
    const nomeHtml = ['<', 'script>alert(1)<', '/script> Maria'].join('')
    montar({
      'GET ?situacao=abertos': lista(
        {
          id: 'i-longo',
          etapa: 'novo',
          responsavelNome: nomeLongoSemEspaco,
          responsavelNomeAConfirmar: true,
          telefone: '+5521988880002',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          naoInteressadoEm: null,
          criadoEm: '2026-12-26T15:00:00.000Z',
        },
        {
          id: 'i-html',
          etapa: 'novo',
          responsavelNome: nomeHtml,
          responsavelNomeAConfirmar: true,
          telefone: '+5521988880003',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          naoInteressadoEm: null,
          criadoEm: '2026-12-26T15:01:00.000Z',
        },
        {
          id: 'i-sem-nome',
          etapa: 'novo',
          responsavelNome: null,
          responsavelNomeAConfirmar: false,
          telefone: '+5521988880004',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          naoInteressadoEm: null,
          criadoEm: '2026-12-26T15:02:00.000Z',
        },
      ),
    })

    expect(await screen.findByText(nomeLongoSemEspaco)).toBeInTheDocument()
    expect(screen.getByText(nomeHtml)).toBeInTheDocument()
    expect(document.querySelector('script')).toBeNull()
    expect(screen.getByText('Responsável sem nome', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('a confirmar')).toHaveLength(2)
  })

  it('ATD.8: botão "Não é interessado" aparece só quando permitido, mostra aviso com Desfazer e avisa em conflito 409', async () => {
    const waPermitido: InteressadoDto = {
      id: 'i-wa-ok',
      etapa: 'novo',
      responsavelNome: 'Fornecedor X',
      responsavelNomeAConfirmar: true,
      telefone: '+5521988889901',
      tipoRelacao: null,
      criancaNome: null,
      criancaIdade: null,
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-28',
      experimental: null,
      pessoaId: null,
      naoInteressadoEm: null,
      criadoEm: '2026-12-28T13:00:00.000Z',
    }
    const waComCrianca: InteressadoDto = { ...waPermitido, id: 'i-wa-crianca', criancaNome: 'Pedro' }
    const indicacao: InteressadoDto = { ...waPermitido, id: 'i-indicacao', origem: 'Indicação', responsavelNome: 'Outro' }

    let conflitoNoDesfazer = false
    const pedidos = montar({
      'GET ?situacao=abertos': () =>
        Response.json({
          hojeLocal: '2026-12-28',
          fuso: 'America/Sao_Paulo',
          itens: [waPermitido, waComCrianca, indicacao],
          temMais: false,
          contagens: { abertos: 3, encerrados: 0, naoInteressados: 0 },
        }),
      'POST /i-wa-ok/nao-interessado': () =>
        Response.json({ ...waPermitido, etapa: 'perdido', responsavelNome: null, naoInteressadoEm: '2026-12-28T14:30:00.000Z' }),
      'POST /i-wa-ok/voltar': () =>
        conflitoNoDesfazer
          ? Response.json({ error: { message: 'Já existe outro interessado aberto com este telefone.' } }, { status: 409 })
          : Response.json({ ...waPermitido, etapa: 'novo', naoInteressadoEm: null }),
    })

    // Só o cartão permitido (WhatsApp, novo, sem criança) mostra o botão.
    const botoesDescartar = await screen.findAllByRole('button', { name: 'Não é interessado' })
    expect(botoesDescartar).toHaveLength(1)

    // Ao marcar, mostra aviso de sucesso com foco e botão Desfazer.
    fireEvent.click(botoesDescartar[0]!)
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Contato tirado da lista de interessados.')
    await waitFor(() => expect(status).toHaveFocus())

    // Desfazer com erro 409 avisa na tela.
    conflitoNoDesfazer = true
    fireEvent.click(within(status).getByRole('button', { name: 'Desfazer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Já existe outro interessado aberto com este telefone.')

    // Desfazer com sucesso chama POST /:id/voltar e avisa que nome, relação e idade anteriores não são restaurados.
    conflitoNoDesfazer = false
    fireEvent.click(within(status).getByRole('button', { name: 'Desfazer' }))
    expect(
      await screen.findByText('Contato voltou para a lista. Nome, relação e idade anteriores não são restaurados.'),
    ).toBeInTheDocument()
    expect(pedidos.filter((p) => p.chave === 'POST /i-wa-ok/voltar')).toHaveLength(2)
  })

  it('ATD.8: terceiro filtro "Não são interessados" mostra contagens, telefone, origem, data no fuso, Voltar, aviso em Apagar dados e 4 estados', async () => {
    const marcado: InteressadoDto = {
      id: 'i-desc-1',
      etapa: 'perdido',
      responsavelNome: null,
      responsavelNomeAConfirmar: false,
      telefone: '+5521988889955',
      tipoRelacao: null,
      criancaNome: null,
      criancaIdade: null,
      origem: 'WhatsApp',
      proximaAcao: null,
      proximaAcaoEm: null,
      experimental: null,
      pessoaId: null,
      naoInteressadoEm: '2026-12-28T17:30:00.000Z',
      criadoEm: '2026-12-28T13:00:00.000Z',
    }
    let estadoTerceiro: 'erro' | 'vazio' | 'cheio' = 'erro'
    const pedidos = montar({
      'GET ?situacao=abertos': () =>
        Response.json({
          hojeLocal: '2026-12-28',
          fuso: 'America/Sao_Paulo',
          itens: [],
          temMais: false,
          contagens: { abertos: 0, encerrados: 2, naoInteressados: 1 },
        }),
      'GET ?situacao=nao_interessados': async () => {
        await new Promise((r) => setTimeout(r, 15))
        if (estadoTerceiro === 'erro') {
          return Response.json({ error: { message: 'Falha ao buscar descartados.' } }, { status: 500 })
        }
        return Response.json({
          hojeLocal: '2026-12-28',
          fuso: 'America/Sao_Paulo',
          itens: estadoTerceiro === 'cheio' ? [marcado] : [],
          temMais: estadoTerceiro === 'cheio',
          contagens: { abertos: 0, encerrados: 2, naoInteressados: estadoTerceiro === 'cheio' ? 1 : 0 },
        })
      },
      'POST /i-desc-1/voltar': () =>
        Response.json({ error: { message: 'Já existe outro interessado aberto com este telefone.' } }, { status: 409 }),
      'POST /i-desc-1/apagar': () => Response.json({ id: 'i-desc-1' }),
    })

    // Confere as contagens nos três filtros.
    expect(await screen.findByRole('button', { name: 'Em andamento (0)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Encerrados (2)' })).toBeInTheDocument()
    const botaoTerceiro = screen.getByRole('button', { name: 'Não são interessados (1)' })
    fireEvent.click(botaoTerceiro)

    // Estado carregando e erro com Tentar de novo.
    expect(await screen.findByLabelText('Carregando contatos descartados')).toHaveAttribute('aria-busy', 'true')
    expect(await screen.findByText('Falha ao buscar descartados.')).toBeInTheDocument()

    // Estado vazio.
    estadoTerceiro = 'vazio'
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum contato marcado como não interessado.')).toBeInTheDocument()

    // Estado cheio: telefone, origem, data no fuso (17:30 UTC = 14:30 America/Sao_Paulo), Voltar e Apagar dados.
    estadoTerceiro = 'cheio'
    fireEvent.click(screen.getByRole('button', { name: 'Em andamento (0)' }))
    fireEvent.click(screen.getByRole('button', { name: /Não são interessados/ }))
    expect(await screen.findByRole('link', { name: '(21) 98888-9955' })).toHaveAttribute('href', 'tel:+5521988889955')
    expect(screen.getByText('Origem: WhatsApp')).toBeInTheDocument()
    expect(screen.getByText('Marcado em: 28/12/2026 14:30')).toBeInTheDocument()
    // Aviso de lista cheia no terceiro filtro só informa os mais recentes, sem mandar apagar registros.
    expect(screen.getByText('A lista mostra os 1 mais recentes.')).toBeInTheDocument()
    expect(screen.queryByText(/Apague os registros antigos/)).not.toBeInTheDocument()

    // Erro 409 ao voltar aparece no cartão.
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para a lista' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Já existe outro interessado aberto com este telefone.')

    // Confirmação de "Apagar dados" avisa antes que o número pode voltar à lista se escrever de novo.
    fireEvent.click(screen.getByRole('button', { name: 'Apagar dados' }))
    expect(
      screen.getByText(/Se este número escrever de novo no WhatsApp, ele poderá voltar para a lista de interessados/),
    ).toBeInTheDocument()
    expect(pedidos.some((p) => p.chave === 'POST /i-desc-1/apagar')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }))
    expect(await screen.findByText('Dados apagados.')).toBeInTheDocument()
    expect(pedidos.some((p) => p.chave === 'POST /i-desc-1/apagar')).toBe(true)
  })
})
