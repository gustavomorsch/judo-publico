import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  gerarLinkSuporteRahz,
  ROTULO_BOTAO_FALAR_RAHZ,
  ROTULO_TELA_GENERICO,
} from '@/lib/contato-rahz'
import { criarTradutorDoEspaco } from '@/lib/dicionario'
import { BLOCOS } from '@/pacotes/tipos'
import { NOMES_DEMO_FILA } from './demo-fila'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import {
  criarRoteador,
  NOMES_TELAS_POR_ROTA,
  resolverNomeTelaPorRota,
} from './rotas'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ESPACO_BASE: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000101',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

function montarApp(opcoes?: {
  caminho?: string
  autenticado?: boolean
  espaco?: EspacoUsuario | null
  demoBlocos?: boolean
}) {
  const autenticado = opcoes?.autenticado ?? true
  const espaco = opcoes?.espaco === undefined ? ESPACO_BASE : opcoes.espaco

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return autenticado
        ? json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Mestre Exemplo' } })
        : json({ error: { code: 'UNAUTHENTICATED' } }, 401)
    }
    if (url === '/api/espacos/ativo') {
      if (!espaco) {
        return json({ error: { code: 'ESPACO_NAO_SELECIONADO' } }, 409)
      }
      return json({
        espaco,
        membros: [{ nome: 'Mestre Exemplo', papel: espaco.papel }],
        demoBlocos: opcoes?.demoBlocos ?? true,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/espacos') {
      return json({ espacos: espaco ? [espaco] : [] })
    }
    if (url === '/api/teste/papeis') {
      return json({ error: { code: 'NOT_FOUND' } }, 404)
    }
    if (url === '/api/hoje') {
      return json({
        data: '2026-11-28',
        fuso: 'America/Sao_Paulo',
        espacoNome: espaco?.nome ?? 'Judô Exemplo',
        cartoes: [],
      })
    }
    if (url === '/api/locais') {
      return json({ locais: [] })
    }
    if (url === '/api/locais/organizacoes') {
      return json({ organizacoes: [] })
    }
    if (url === '/api/fila/demo-marcacao') {
      return json({ marcacoes: [] })
    }
    if (url.startsWith('/api/organizacoes/')) {
      return json({
        organizacao: {
          id: '019a0000-0000-7000-8000-000000000999',
          espacoId: ESPACO_BASE.id,
          nome: 'Colégio Secreto Alfa',
          tipo: 'parceira',
          observacao: null,
          criadoEm: '2026-11-01T12:00:00Z',
          atualizadoEm: '2026-11-01T12:00:00Z',
          contatos: [],
        },
      })
    }
    if (url === '/api/publico/link') {
      return json({ valido: true, finalidade: 'teste' })
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [opcoes?.caminho ?? '/hoje'] }),
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('botão Falar com a Rahz no menu e registro de nomes das rotas (NUC.8)', () => {
  it('toda rota autenticada registrada no roteador declara nome legível e rota desconhecida usa fallback', () => {
    const router = criarRoteador(createMemoryHistory({ initialEntries: ['/hoje'] }))
    const rotasPublicasOuRaiz = new Set(['__root__', '/entrar', '/l', '/l/', '/l/$token', '/e/$apelido/avaliar'])
    const t = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })

    const rotasSemNome: string[] = []
    for (const rotaId of Object.keys(router.routesById)) {
      if (rotasPublicasOuRaiz.has(rotaId)) continue
      if (!Object.hasOwn(NOMES_TELAS_POR_ROTA, rotaId)) {
        rotasSemNome.push(rotaId)
        continue
      }
      expect(resolverNomeTelaPorRota(rotaId, t).trim().length).toBeGreaterThan(0)
    }

    expect(rotasSemNome).toEqual([])
    expect(resolverNomeTelaPorRota('/rota-que-nao-existe', t)).toBe(ROTULO_TELA_GENERICO)
  })

  it('CA1: exibe "Falar com a Rahz" no menu Principal de Hoje e de tela de bloco (/locais), respeitando gênero do dicionário', async () => {
    montarApp({ caminho: '/hoje', espaco: { ...ESPACO_BASE, papel: 'equipe' } })

    expect(await screen.findByText('Nada marcado para hoje')).toBeVisible()
    const navHoje = screen.getByRole('navigation', { name: 'Principal' })
    const linkHoje = within(navHoje).getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    expect(linkHoje).toHaveAttribute(
      'href',
      gerarLinkSuporteRahz({ nomeTela: 'Hoje', nomeEspaco: 'Judô Exemplo', generoEspaco: 'f' }),
    )
    expect(linkHoje).toHaveAttribute('target', '_blank')
    expect(linkHoje).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('em tela de bloco (/locais) com espaço de gênero masculino no dicionário usa "do"', async () => {
    montarApp({
      caminho: '/locais',
      espaco: {
        ...ESPACO_BASE,
        nome: 'Clube Central',
        dicionario: {
          espaco: { singular: 'clube', plural: 'clubes', genero: 'm' },
        },
      },
    })

    expect(await screen.findByText('Clube Central')).toBeVisible()
    const nav = screen.getByRole('navigation', { name: 'Principal' })
    const link = within(nav).getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    expect(link).toHaveAttribute(
      'href',
      gerarLinkSuporteRahz({ nomeTela: 'Locais', nomeEspaco: 'Clube Central', generoEspaco: 'm' }),
    )
  })

  it('CA2 e CA3: em /demo/presenca monta "Olá, estou na tela Chamada da Judô Exemplo." sem nenhum nome de aluno da tela', async () => {
    montarApp({
      caminho: '/demo/presenca',
      espaco: { ...ESPACO_BASE, papel: 'rahz' },
      demoBlocos: true,
    })

    // Confirma que os nomes fictícios de alunos estão renderizados na tela de chamada.
    expect(await screen.findByText(NOMES_DEMO_FILA[0]!.nome)).toBeVisible()

    const nav = screen.getByRole('navigation', { name: 'Principal' })
    const link = within(nav).getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    const href = link.getAttribute('href') ?? ''
    expect(href).toBe(
      gerarLinkSuporteRahz({ nomeTela: 'Chamada', nomeEspaco: 'Judô Exemplo', generoEspaco: 'f' }),
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    const decodificado = decodeURIComponent(href)
    expect(decodificado).toContain('Olá, estou na tela Chamada da Judô Exemplo.')
    for (const item of NOMES_DEMO_FILA) {
      expect(href).not.toContain(item.nome)
      expect(decodificado).not.toContain(item.nome)
    }
  })

  it('CA3: em rota com parâmetro (/organizacoes/$id) e em tela sem espaço ativo (/espacos) nunca vaza dados da URL nem quebra mensagem', async () => {
    const idOrg = '019a0000-0000-7000-8000-000000000999'
    const { unmount } = render(<></>)
    unmount()

    montarApp({ caminho: `/organizacoes/${idOrg}` })
    expect(await screen.findByText('Colégio Secreto Alfa')).toBeVisible()

    const navOrg = screen.getByRole('navigation', { name: 'Principal' })
    const linkOrg = within(navOrg).getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    const hrefOrg = linkOrg.getAttribute('href') ?? ''
    expect(hrefOrg).toBe(
      gerarLinkSuporteRahz({
        nomeTela: 'Colégio parceiro',
        nomeEspaco: 'Judô Exemplo',
        generoEspaco: 'f',
      }),
    )
    expect(decodeURIComponent(hrefOrg)).not.toContain(idOrg)
    expect(decodeURIComponent(hrefOrg)).not.toContain('Colégio Secreto Alfa')
  })

  it('em tela autenticada sem espaço ativo (/espacos) mostra mensagem sem espaço; em /entrar e /l/:token não exibe o botão', async () => {
    montarApp({ caminho: '/espacos', espaco: null })
    const navEspacos = await screen.findByRole('navigation', { name: 'Principal' })
    const linkEspacos = within(navEspacos).getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    expect(linkEspacos).toHaveAttribute(
      'href',
      gerarLinkSuporteRahz({ nomeTela: 'Espaços', nomeEspaco: null, generoEspaco: 'f' }),
    )
  })

  it('não exibe "Falar com a Rahz" em telas sem sessão (/entrar e /l/:token)', async () => {
    montarApp({ caminho: '/entrar', autenticado: false, espaco: null })
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeVisible()
    expect(screen.queryByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })).toBeNull()
  })

  it('não exibe "Falar com a Rahz" na tela de link público (/l/:token)', async () => {
    montarApp({ caminho: '/l/token-demo-publico', autenticado: false, espaco: null })
    expect(await screen.findByRole('heading', { name: 'Página de teste do link pessoal' })).toBeVisible()
    expect(screen.queryByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })).toBeNull()
  })
})
