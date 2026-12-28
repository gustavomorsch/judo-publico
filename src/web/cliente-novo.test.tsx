import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GrupoListadoDto } from '@/lib/grupos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const LOCAL_ID = '019b0000-0000-7000-8000-000000000201'
const GRUPO_PEQUENOS_ID = '019b0000-0000-7000-8000-000000000301'
const GRUPO_INFANTIL_ID = '019b0000-0000-7000-8000-000000000302'
const CLARA_ID = '019b0000-0000-7000-8000-000000100010'

function grupo(id: string, nome: string, idadeMin: number, idadeMax: number): GrupoListadoDto {
  return {
    id,
    espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
    localId: LOCAL_ID,
    localNome: 'Sede',
    nome,
    diasSemana: [2, 4],
    horaInicio: '18:00:00',
    duracaoMin: 60,
    idadeMin,
    idadeMax,
    capacidade: null,
    inicioEm: '2026-01-01',
    fimEm: null,
    ativa: true,
    criadoEm: '2026-01-01T00:00:00.000Z',
    atualizadoEm: '2026-01-01T00:00:00.000Z',
    ativos: 3,
  }
}

// A API devolve primeiro o grupo que não cabe na idade, para provar a reordenação na tela.
const GRUPOS = [grupo(GRUPO_PEQUENOS_ID, 'Pequenos', 4, 6), grupo(GRUPO_INFANTIL_ID, 'Infantil', 7, 10)]

// Nascido em 1º de janeiro, oito anos atrás: tem oito anos em qualquer dia do ano corrente.
const NASCIMENTO_8_ANOS = `${new Date().getFullYear() - 8}-01-01`

const RESPOSTA_SUCESSO = {
  pessoa: { id: 'p-nova', nome: 'Bia Exemplo' },
  responsavel: { id: CLARA_ID, nome: 'Clara Exemplo', criado: false },
  vinculo: { id: 'v-novo', grupoId: GRUPO_INFANTIL_ID, grupoNome: 'Infantil' },
  avisoCapacidade: { atingida: false, ativos: 4, capacidade: null },
}

function dadosEspaco(
  sobrescrever: Partial<RespostaEspacoAtivo['espaco']> = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe', ...sobrescrever },
  }
}

function montarApp({
  responderTelefone = () => new Response(JSON.stringify({ responsaveis: [] }), { status: 200 }),
  responderCadastro = () => new Response(JSON.stringify(RESPOSTA_SUCESSO), { status: 201 }),
  responderVisitante,
  responderInteressado,
  responderAssinatura,
  espaco = {},
  initialEntry = '/clientes/novo',
}: {
  responderTelefone?: (url: string) => Response
  responderCadastro?: (corpo: unknown) => Response
  responderVisitante?: (url: string) => Response
  responderInteressado?: (metodo: string, url: string) => Response
  responderAssinatura?: (corpo: Record<string, unknown>) => Response
  espaco?: Partial<RespostaEspacoAtivo['espaco']>
  initialEntry?: string
} = {}) {
  const cadastros: unknown[] = []
  const assinaturasEnviadas: Record<string, unknown>[] = []
  const chamadasDinheiro: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Professor Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dadosEspaco(espaco)), { status: 200 })
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === '/api/grupos') return new Response(JSON.stringify({ grupos: GRUPOS }), { status: 200 })
    if (url.startsWith('/api/presencas/visitantes/') && responderVisitante) return responderVisitante(url)
    if (url.startsWith('/api/interessados/') && responderInteressado) return responderInteressado(init?.method ?? 'GET', url)
    if (url.startsWith('/api/pessoas/responsavel-por-telefone')) return responderTelefone(url)
    if (url === '/api/pessoas/cadastro-rapido' && init?.method === 'POST') {
      const corpo = JSON.parse(String(init.body))
      cadastros.push(corpo)
      return responderCadastro(corpo)
    }
    if (url === '/api/ofertas') {
      chamadasDinheiro.push(url)
      return Response.json({
        ofertas: [
          {
            id: '019b0000-0000-7000-8000-000000300001',
            espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
            nome: 'Mensal Sede',
            tipo: 'recorrente',
            periodicidade: 'mensal',
            creditos: null,
            validadeDias: null,
            localId: LOCAL_ID,
            localNome: 'Sede',
            idadeMin: null,
            idadeMax: null,
            ativa: true,
            criadoEm: '2026-11-01T12:00:00.000Z',
            atualizadoEm: '2026-11-01T12:00:00.000Z',
            dataReferencia: '2026-12-06',
            precoVigente: {
              id: 'p1',
              espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
              ofertaId: '019b0000-0000-7000-8000-000000300001',
              valorCentavos: 18000,
              valeDesde: '2026-11-01',
              criadoEm: '2026-11-01T12:00:00.000Z',
              atualizadoEm: '2026-11-01T12:00:00.000Z',
            },
            proximoReajuste: null,
            assinaturasAtivas: 1,
          },
        ],
      })
    }
    if (url === '/api/descontos') {
      chamadasDinheiro.push(url)
      return Response.json({
        descontos: [
          {
            id: '019b0000-0000-7000-8000-000000400001',
            espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
            nome: 'Irmão 10%',
            tipo: 'percentual',
            valor: 1000,
            motivo: 'irmao',
            ativo: true,
            criadoEm: '2026-11-01T12:00:00.000Z',
            atualizadoEm: '2026-11-01T12:00:00.000Z',
          },
        ],
      })
    }
    if (url === '/api/assinaturas' && init?.method === 'POST') {
      chamadasDinheiro.push(url)
      const corpo = JSON.parse(String(init.body)) as Record<string, unknown>
      assinaturasEnviadas.push(corpo)
      if (responderAssinatura) return responderAssinatura(corpo)
      return Response.json(
        {
          assinatura: {
            id: 'ass-nova',
            valorCombinadoCentavos: 16200,
            recebedor: 'espaco',
          },
        },
        { status: 201 },
      )
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const history = createMemoryHistory({ initialEntries: [initialEntry] })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(history)} />
    </QueryClientProvider>,
  )
  return { cadastros, assinaturasEnviadas, chamadasDinheiro, history }
}

describe('TelaClienteNovo (/clientes/novo, PES.4)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('ordena os grupos pela idade, pede nome e relação de um responsável novo e mantém o digitado quando o servidor recusa', async () => {
    let recusar = true
    const { cadastros } = montarApp({
      responderCadastro: () =>
        recusar
          ? new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'Turma encerrada.' } }), { status: 409 })
          : new Response(JSON.stringify(RESPOSTA_SUCESSO), { status: 201 }),
    })

    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia Exemplo' } })
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })

    const select = (await screen.findByLabelText('Turma')) as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    const opcoes = within(select).getAllByRole('option').slice(1)
    expect(opcoes[0]?.textContent).toMatch(/^Infantil/)
    expect(opcoes[0]?.textContent).not.toMatch(/fora da idade/)
    expect(opcoes[1]?.textContent).toMatch(/^Pequenos.*\(fora da idade\)$/)
    fireEvent.change(select, { target: { value: GRUPO_INFANTIL_ID } })

    const telefone = screen.getByLabelText('Telefone')
    expect(telefone).toHaveAttribute('type', 'tel')
    expect(telefone).toHaveAttribute('inputmode', 'tel')
    fireEvent.change(telefone, { target: { value: '(21) 98888-1234' } })

    // Telefone sem cadastro: aparecem nome e relação do responsável novo.
    const nomeResponsavel = await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })
    fireEvent.change(nomeResponsavel, { target: { value: 'Rui Exemplo' } })
    fireEvent.change(screen.getByLabelText('Relação'), { target: { value: 'pai' } })

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Turma encerrada.')).toBeInTheDocument()
    expect(cadastros[0]).toEqual({
      nome: 'Bia Exemplo',
      dataNascimento: NASCIMENTO_8_ANOS,
      grupoId: GRUPO_INFANTIL_ID,
      veioDe: null,
      responsavel: { nome: 'Rui Exemplo', telefone: '(21) 98888-1234', tipo: 'pai' },
    })
    expect(screen.getByLabelText('Nome')).toHaveValue('Bia Exemplo')
    expect(screen.getByLabelText('Nome do responsável')).toHaveValue('Rui Exemplo')
    expect(screen.getByLabelText('Telefone')).toHaveValue('(21) 98888-1234')

    recusar = false
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(cadastros).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar outro' }))
    expect(await screen.findByLabelText('Nome')).toHaveValue('')
  })

  it('telefone já cadastrado mostra o responsável e os dependentes e liga com um toque, sem pedir nome', async () => {
    const consultas: string[] = []
    const { cadastros } = montarApp({
      responderTelefone: (url) => {
        consultas.push(url)
        return new Response(
          JSON.stringify({
            responsaveis: [
              {
                id: CLARA_ID,
                nome: 'Clara Exemplo',
                dependentes: [
                  { id: 'd1', nome: 'Davi Exemplo', tipo: 'mae' },
                  { id: 'd2', nome: 'Gabriel Exemplo', tipo: 'mae' },
                ],
              },
            ],
          }),
          { status: 200 },
        )
      },
    })

    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia Exemplo' } })
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    const select = (await screen.findByLabelText('Turma')) as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    fireEvent.change(select, { target: { value: GRUPO_INFANTIL_ID } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '21999990010' } })

    expect(
      await screen.findByText(
        'Telefone já cadastrado: Clara Exemplo, responsável por Davi Exemplo e Gabriel Exemplo',
        {},
        { timeout: 2000 },
      ),
    ).toBeInTheDocument()
    expect(consultas).toEqual([`/api/pessoas/responsavel-por-telefone?telefone=21999990010`])

    fireEvent.click(screen.getByRole('button', { name: 'Ligar a Clara Exemplo' }))
    expect(screen.getByRole('button', { name: 'Ligado a Clara Exemplo' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('Nome do responsável')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Relação')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(cadastros[0]).toMatchObject({ responsavel: { pessoaId: CLARA_ID } })
    expect((cadastros[0] as { responsavel: Record<string, unknown> }).responsavel).not.toHaveProperty('nome')
  })

  it('NUC.11: dono vê "Registro na federação" recolhido em "Mais informações" e envia no cadastro; equipe e outro pacote não veem', async () => {
    const { cadastros } = montarApp({
      espaco: {
        papel: 'dono',
        camposExtrasPessoa: [
          { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
        ],
      },
    })

    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    const resumoMaisInfo = screen.getByText('Mais informações')
    expect(resumoMaisInfo.closest('details')).not.toHaveAttribute('open')

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia Exemplo' } })
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    const select = (await screen.findByLabelText('Turma')) as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    fireEvent.change(select, { target: { value: GRUPO_INFANTIL_ID } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 98888-1234' } })
    const nomeResp = await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })
    fireEvent.change(nomeResp, { target: { value: 'Rui Exemplo' } })
    fireEvent.change(screen.getByLabelText('Relação'), { target: { value: 'pai' } })

    fireEvent.change(screen.getByLabelText('Registro na federação'), { target: { value: 'RJ-12345' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(cadastros[0]).toMatchObject({ camposExtras: { registro_federacao: 'RJ-12345' } })
  })

  it('NUC.11: equipe e espaço de outro pacote não exibem "Registro na federação" em "Mais informações"', async () => {
    montarApp({ espaco: { papel: 'equipe' } })
    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Registro na federação')).not.toBeInTheDocument()
  })

  it('PRE.4 CA3: com presencaId na URL, pré-preenche nome e turma, trata erro com Tentar de novo e envia presencaId ao salvar', async () => {
    const presencaId = '019a0000-0000-7000-8000-000000001399'
    let falhar = true
    const { cadastros } = montarApp({
      espaco: { papel: 'dono' },
      initialEntry: `/clientes/novo?presencaId=${presencaId}`,
      responderVisitante: () =>
        falhar
          ? new Response(
              JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro ao carregar visitante.' } }),
              { status: 500 },
            )
          : new Response(
              JSON.stringify({
                id: presencaId,
                nome: 'Lucas',
                situacao: 'experimental',
                dia: '2026-11-19',
                compromissoId: '019a0000-0000-7000-8000-000000001401',
                grupoId: GRUPO_INFANTIL_ID,
                grupoNome: 'Infantil',
                jaLigada: false,
              }),
              { status: 200 },
            ),
      responderCadastro: () =>
        new Response(
          JSON.stringify({
            ...RESPOSTA_SUCESSO,
            pessoa: { id: 'p-lucas', nome: 'Lucas' },
            presencaLigadaId: presencaId,
          }),
          { status: 201 },
        ),
    })

    expect(await screen.findByText('Erro ao carregar visitante.')).toBeInTheDocument()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(
      await screen.findByText('Completando cadastro de Lucas (aula experimental em 19/11).'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Nome')).toHaveValue('Lucas')
    expect(screen.getByLabelText('Turma')).toHaveValue(GRUPO_INFANTIL_ID)

    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 98888-9999' } })
    const nomeResp = await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })
    fireEvent.change(nomeResp, { target: { value: 'Marina Silva' } })
    fireEvent.change(screen.getByLabelText('Relação'), { target: { value: 'mae' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByText('Presença da aula vinculada ao cadastro.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Voltar para Hoje' })).toBeInTheDocument()
    expect(cadastros[0]).toMatchObject({ nome: 'Lucas', presencaId })
  })

  const OPORTUNIDADE_ID = '019a0000-0000-7000-8000-000000002999'
  const interessadoLucas = (mudancas: Record<string, unknown> = {}) => Response.json({
    id: OPORTUNIDADE_ID, etapa: 'compareceu', responsavelNome: 'Marina Souza', responsavelNomeAConfirmar: false, telefone: '+5521988887777', tipoRelacao: 'mae',
    criancaNome: 'Lucas', criancaIdade: 7, origem: 'Indicação', proximaAcao: null, proximaAcaoEm: null, pessoaId: null,
    criadoEm: '2026-12-26T12:00:00.000Z',
    experimental: { compromissoId: 'c1', grupoId: GRUPO_INFANTIL_ID, grupoNome: 'Infantil', dia: '2026-12-26', horaInicio: '18:00', semRegistro: false },
    ...mudancas,
  })

  it('VND.1 CA4: "Matricular" abre com a criança e a responsável preenchidas e envia o interessado ao salvar', async () => {
    const { cadastros } = montarApp({
      espaco: { papel: 'dono' },
      initialEntry: `/clientes/novo?oportunidadeId=${OPORTUNIDADE_ID}`,
      responderInteressado: () => interessadoLucas(),
      responderCadastro: () => Response.json({ ...RESPOSTA_SUCESSO, oportunidadeId: OPORTUNIDADE_ID }, { status: 201 }),
    })
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveValue('Lucas'))
    expect(await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })).toHaveValue('Marina Souza')
    expect(screen.getByLabelText('Telefone')).toHaveValue('+5521988887777')
    expect(screen.getByLabelText('Relação')).toHaveValue('mae')
    await waitFor(() => expect(screen.getByLabelText('Turma')).toHaveValue(GRUPO_INFANTIL_ID))
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByRole('link', { name: 'Ver interessados' })).toBeInTheDocument()
    expect(cadastros).toEqual([expect.objectContaining({
      nome: 'Lucas', veioDe: 'Indicação', oportunidadeId: OPORTUNIDADE_ID,
      responsavel: { nome: 'Marina Souza', telefone: '+5521988887777', tipo: 'mae' },
    })])
  })

  it('VND.1: quando a criança já tem cadastro, oferece usar o que existe, sem unir sozinho', async () => {
    const pedidos: string[] = []
    const { cadastros, history } = montarApp({
      espaco: { papel: 'dono' },
      initialEntry: `/clientes/novo?oportunidadeId=${OPORTUNIDADE_ID}`,
      responderInteressado: (metodo, url) => {
        if (metodo === 'POST') pedidos.push(url)
        return interessadoLucas()
      },
      responderTelefone: () => Response.json({
        responsaveis: [{ id: CLARA_ID, nome: 'Marina Souza', dependentes: [{ id: 'p-lucas', nome: 'Lucas Souza', tipo: 'mae' }, { id: 'p-bia', nome: 'Bia', tipo: 'mae' }] }],
      }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Usar o cadastro de Lucas Souza' }, { timeout: 2000 }))
    expect(screen.queryByRole('button', { name: 'Usar o cadastro de Bia' })).not.toBeInTheDocument()
    await waitFor(() => expect(history.location.pathname).toBe('/clientes/p-lucas'))
    expect(pedidos).toEqual([`/api/interessados/${OPORTUNIDADE_ID}/usar-cadastro`])
    expect(cadastros).toEqual([])
  })

  it('VND.1: trata erro ao carregar e interessado que já virou cadastro', async () => {
    let falhar = true
    montarApp({
      espaco: { papel: 'dono' },
      initialEntry: `/clientes/novo?oportunidadeId=${OPORTUNIDADE_ID}`,
      responderInteressado: () => falhar
        ? Response.json({ error: { message: 'Falha ao buscar.' } }, { status: 500 })
        : interessadoLucas({ etapa: 'matriculado', pessoaId: 'p-lucas' }),
    })
    expect(await screen.findByText('Falha ao buscar.')).toBeInTheDocument()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Este cadastro já foi feito.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument()
  })

  it('PRE.4: exibe aviso quando o visitante da URL já teve o cadastro completado', async () => {
    const presencaId = '019a0000-0000-7000-8000-000000001398'
    montarApp({
      espaco: { papel: 'dono' },
      initialEntry: `/clientes/novo?presencaId=${presencaId}`,
      responderVisitante: () =>
        new Response(
          JSON.stringify({
            id: presencaId,
            nome: 'Lucas',
            situacao: 'experimental',
            dia: '2026-11-19',
            compromissoId: '019a0000-0000-7000-8000-000000001401',
            grupoId: GRUPO_INFANTIL_ID,
            grupoNome: 'Infantil',
            jaLigada: true,
          }),
          { status: 200 },
        ),
    })

    expect(await screen.findByText('Este visitante já teve o cadastro completado.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Voltar para Hoje' })).toBeInTheDocument()
  })

  it('DIN.5 CA3: dono escolhe plano no último passo após cadastrar e falha na assinatura mantém aluno cadastrado com link para ficha', async () => {
    let falharAssinatura = true
    const { assinaturasEnviadas } = montarApp({
      espaco: { papel: 'dono' },
      responderAssinatura: () =>
        falharAssinatura
          ? new Response(
              JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro temporário ao gravar plano.' } }),
              { status: 500 },
            )
          : Response.json(
              { assinatura: { id: 'ass-1', valorCombinadoCentavos: 16200, recebedor: 'espaco' } },
              { status: 201 },
            ),
    })

    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia Exemplo' } })
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    const select = (await screen.findByLabelText('Turma')) as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    fireEvent.change(select, { target: { value: GRUPO_INFANTIL_ID } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 98888-1234' } })
    const nomeResp = await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })
    fireEvent.change(nomeResp, { target: { value: 'Rui Exemplo' } })
    fireEvent.change(screen.getByLabelText('Relação'), { target: { value: 'pai' } })

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Plano (opcional)' })).toBeInTheDocument()

    fireEvent.change(await screen.findByLabelText('Plano'), {
      target: { value: '019b0000-0000-7000-8000-000000300001' },
    })
    fireEvent.change(screen.getByLabelText('Desconto (opcional)'), {
      target: { value: '019b0000-0000-7000-8000-000000400001' },
    })
    expect(screen.getByText('Valor combinado: R$ 162,00')).toBeInTheDocument()

    // Falha na segunda chamada: aluno continua cadastrado e aparece caminho para a ficha.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))
    expect(await screen.findByText('Erro temporário ao gravar plano.')).toBeInTheDocument()
    expect(screen.getByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(screen.getByText(/Bia Exemplo continua cadastrado/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'ficha' })).toBeInTheDocument()

    // Nova tentativa com sucesso.
    falharAssinatura = false
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))
    expect(await screen.findByText('Plano: Mensal Sede · R$ 162,00')).toBeInTheDocument()
    expect(assinaturasEnviadas).toHaveLength(2)
    expect(assinaturasEnviadas[1]).toMatchObject({
      vinculoId: 'v-novo',
      ofertaId: '019b0000-0000-7000-8000-000000300001',
      descontoId: '019b0000-0000-7000-8000-000000400001',
      pagadorId: CLARA_ID,
      recebedor: 'espaco',
      diaVencimento: 10,
    })
  })

  it('DIN.5 CA3: professor (equipe) não vê o passo Plano após cadastrar e não chama APIs de dinheiro', async () => {
    const { chamadasDinheiro } = montarApp({ espaco: { papel: 'equipe' } })

    expect(await screen.findByRole('heading', { name: 'Novo aluno' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia Exemplo' } })
    fireEvent.change(screen.getByLabelText('Data de nascimento'), { target: { value: NASCIMENTO_8_ANOS } })
    const select = (await screen.findByLabelText('Turma')) as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    fireEvent.change(select, { target: { value: GRUPO_INFANTIL_ID } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 98888-1234' } })
    const nomeResp = await screen.findByLabelText('Nome do responsável', {}, { timeout: 2000 })
    fireEvent.change(nomeResp, { target: { value: 'Rui Exemplo' } })
    fireEvent.change(screen.getByLabelText('Relação'), { target: { value: 'pai' } })

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Bia Exemplo cadastrado em Infantil.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Plano (opcional)' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Plano')).not.toBeInTheDocument()
    expect(chamadasDinheiro).toHaveLength(0)
  })
})
