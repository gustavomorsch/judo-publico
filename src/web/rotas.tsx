import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useParams,
  useRouterState,
  useSearch,
  type RouterHistory,
} from '@tanstack/react-router'
import { ArrowLeftRight, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  gerarLinkSuporteRahz,
  ROTULO_BOTAO_FALAR_RAHZ,
  ROTULO_TELA_GENERICO,
} from '@/lib/contato-rahz'
import type { FuncaoTradutorTermos } from '@/lib/dicionario'
import { CODIGO_SEGUNDO_FATOR_NECESSARIO } from '@/lib/segundo-fator'
import type { TermoChave } from '@/pacotes/tipos'
import {
  CHAVE_SESSAO,
  consultarSessao,
  encerrarSessaoApi,
  ErroApiAuth,
  ErroSemRede,
  limparDadosLocais,
  type UsuarioSessao,
} from './autenticacao'
import { esquecerDestinoLogin, guardarDestinoLogin } from './destino-login'
import { TelaEntrar } from './entrar'
import { TelaEspacos } from './espacos'
import { ConteudoHoje } from './hoje'
import { GuardaBloco, NavegacaoBlocos, resolverNomeRotaBloco, ROTAS_BLOCOS } from './blocos'
import type { PapelMembro } from '@/blocos/nucleo'
import { GuardaPapel, ProvaPapeis } from './prova-papeis'
import { useTermos } from './use-termos'
import {
  chaveEspacoAtivo,
  consultarEspacoAtivoApi,
  limparCacheDeEspacos,
  type EspacoUsuario,
  type RespostaEspacoAtivo,
} from './espacos-api'
import {
  contarItensNaoEnviadosUsuario,
  IndicadorFilaRodape,
  lerContextoLocal,
  ProvedorFila,
  salvarEspacoAtivoLocal,
  useFila,
  type ContextoLocalSalvo,
} from './fila'

import {
  ehModoStandalonePwa,
  iniciarCapturaInstalacaoPwa,
} from './instalacao-pwa'

const TelaDemoFilaPreguicosa = lazy(() => import('./demo-fila'))
const TelaDemoOperacaoPreguicosa = lazy(() => import('./demo-operacao'))
const ControleBlocosPreguicoso = lazy(() => import('./prova-blocos'))
const TelaLocaisPreguicosa = lazy(() => import('./locais'))
const TelaGraduacaoPreguicosa = lazy(() => import('./graduacao'))
const TelaMontarExamePreguicosa = lazy(() => import('./montar-exame'))
const TelaEventosPreguicosa = lazy(() => import('./eventos'))
const TelaEventoPreguicosa = lazy(() => import('./evento'))
const TelaEventoPresencaPreguicosa = lazy(() => import('./evento-presenca'))
const TelaNiveisPreguicosa = lazy(() => import('./niveis'))
const TelaImportacaoPreguicosa = lazy(() => import('./importacao'))
const TelaTermosPreguicosa = lazy(() => import('./termos'))
const TelaMensagensPreguicosa = lazy(() => import('./mensagens'))
const TelaMensagensEnviarPreguicosa = lazy(() => import('./mensagens-enviar'))
const TelaTermosPendentesPreguicosa = lazy(() => import('./termos-pendentes'))
const TelaOfertasPreguicosa = lazy(() => import('./ofertas'))
const TelaCategoriasPreguicosa = lazy(() => import('./categorias'))
const TelaContasPagarPreguicosa = lazy(() => import('./contas-pagar'))
const TelaPainelFinanceiroPreguicosa = lazy(() => import('./painel-financeiro'))
const TelaPainelClientesPreguicosa = lazy(() => import('./painel-clientes'))
const TelaMetasPreguicosa = lazy(() => import('./metas'))
const TelaResumoSemanaPreguicosa = lazy(() => import('./resumo-semana'))
const TelaDescontosPreguicosa = lazy(() => import('./descontos'))
const TelaFeriasEPausasPreguicosa = lazy(() => import('./ferias-e-pausas'))
const TelaCalendarioPreguicosa = lazy(() => import('./calendario'))
const TelaCobrancasPreguicosa = lazy(() => import('./cobrancas'))
const TelaCobrancasAtrasosPreguicosa = lazy(() => import('./cobrancas-atrasos'))
const TelaEquipePreguicosa = lazy(() => import('./equipe'))
const TelaGruposPreguicosa = lazy(() => import('./grupos'))
const TelaClientesPreguicosa = lazy(() => import('./clientes'))
const TelaClienteNovoPreguicosa = lazy(() => import('./cliente-novo'))
const TelaFichaPreguicosa = lazy(() => import('./ficha'))
const TelaChamadaPreguicosa = lazy(() => import('./chamada'))
const TelaPresencasSemRegistroPreguicosa = lazy(() => import('./presencas-sem-registro'))
const TelaDemoLinksPreguicosa = lazy(() => import('./demo-links'))
const TelaDemoGruposPreguicosa = lazy(() => import('./demo-grupos'))
const TelaDemoAgendaPreguicosa = lazy(() => import('./demo-agenda'))
const TelaLinkPublicoPreguicosa = lazy(() => import('./link-publico'))
const TelaAvaliacaoGeralPreguicosa = lazy(() => import('./avaliacao-geral'))
const TelaCampanhaAvaliacoesPreguicosa = lazy(() => import('./campanha-avaliacoes'))
const TelaInteressadosPreguicosa = lazy(() => import('./interessados'))
const TelaPendentesPreguicosa = lazy(() => import('./pendentes'))
const ConfiguracoesNomesPreguicoso = lazy(() => import('./configuracoes-nomes'))
const TelaMembrosPreguicosa = lazy(() => import('./membros'))
const TelaOrganizacoesPreguicosa = lazy(() => import('./organizacoes'))
const TelaDetalheOrganizacaoPreguicosa = lazy(() =>
  import('./organizacoes').then((modulo) => ({ default: modulo.TelaDetalheOrganizacao })),
)
const TelaListaEspacosRahzPreguicosa = lazy(() => import('./rahz-espacos'))
const TelaNovoEspacoRahzPreguicosa = lazy(() =>
  import('./rahz-espacos').then((modulo) => ({ default: modulo.TelaNovoEspacoRahz })),
)
const TelaSuporteEspacoRahzPreguicosa = lazy(() =>
  import('./rahz-espacos').then((modulo) => ({ default: modulo.TelaSuporteEspacoRahz })),
)
const TelaConexoesRahzPreguicosa = lazy(() => import('./rahz-conexoes'))
const TelaRotinasRahzPreguicosa = lazy(() => import('./rahz-rotinas'))
const TelaConfiguracoesAutomacoesPreguicosa = lazy(() => import('./configuracoes-automacoes'))
const TelaAprovarPreguicosa = lazy(() => import('./aprovar'))
const TelaRegistroAutomacoesPreguicosa = lazy(() => import('./registro-automacoes'))
const TelaAcessosRahzPreguicosa = lazy(() => import('./acessos-rahz'))
const TelaImplantacaoPreguicosa = lazy(() => import('./implantacao'))
const TelaInstalarPreguicosa = lazy(() => import('./instalar'))
const TelaSegundoFatorObrigatorioPreguicosa = lazy(() => import('./segundo-fator'))
const TelaConfiguracoesSegurancaPreguicosa = lazy(() =>
  import('./segundo-fator').then((modulo) => ({ default: modulo.TelaConfiguracoesSeguranca })),
)

interface ValorContextoEspacoWeb {
  usuarioAtivo: UsuarioSessao | null
  espacoAtivo: EspacoUsuario | null
  espacoAtivoId: string | null
  demoBlocos: boolean
  definirEspacoAtivo: (espaco: EspacoUsuario | null) => void
  definirDemoBlocos: (demoBlocos: boolean) => void
  definirContextoOffline: (contexto: ContextoLocalSalvo | null) => void
}

const ContextoEspacoWeb = createContext<ValorContextoEspacoWeb>({
  usuarioAtivo: null,
  espacoAtivo: null,
  espacoAtivoId: null,
  demoBlocos: false,
  definirEspacoAtivo: () => undefined,
  definirDemoBlocos: () => undefined,
  definirContextoOffline: () => undefined,
})

export type DefinicaoNomeTela =
  | { label: string; termoLabel?: undefined; termoPlural?: undefined; termoPrefixo?: undefined }
  | { termoLabel: TermoChave; termoPlural?: boolean; termoPrefixo?: string; label?: undefined }

// Rotas fixas autenticadas fora de ROTAS_BLOCOS; o teste de cobertura falha se uma nova rota ficar sem nome.
export const NOMES_TELAS_FIXAS: Readonly<Record<string, DefinicaoNomeTela>> = {
  '/importar': { label: 'Importar' },
  '/': { label: 'Hoje' },
  '/hoje': { label: 'Hoje' },
  '/espacos': { label: 'Espaços' },
  '/organizacoes/$id': { termoLabel: 'organizacao', termoPlural: false },
  '/compromissos/$id/chamada': { termoLabel: 'presenca', termoPlural: false },
  '/presencas/sem-registro': { termoLabel: 'presenca', termoPlural: false },
  '/rahz/espacos': { label: 'Espaços da Rahz' },
  '/rahz/espacos/novo': { label: 'Novo espaço' },
  '/rahz/espacos/$id/suporte': { label: 'Acesso de suporte' },
  '/rahz/espacos/$id/conexoes': { label: 'Conexões' },
  '/rahz/rotinas': { label: 'Rotinas da Rahz' },
  '/seguranca/segundo-fator': { label: 'Segundo fator' },
  '/clientes/novo': { termoLabel: 'cliente' },
  '/clientes/$id': { termoLabel: 'cliente' },
  '/cobrancas/atrasos': { label: 'Atrasos e acordos' },
  '/instalar': { label: 'Instalar o app' },
  '/eventos/$id': { termoLabel: 'evento' },
  '/eventos/$id/presenca': { label: 'Presença' },
  '/resumo/semana/$semana': { label: 'Resumo da semana' },
}

export const NOMES_TELAS_POR_ROTA: Readonly<Record<string, DefinicaoNomeTela>> = {
  ...NOMES_TELAS_FIXAS,
  ...Object.fromEntries(
    ROTAS_BLOCOS.map((rota) => [
      rota.caminho,
      rota.termoLabel
        ? { termoLabel: rota.termoLabel, termoPlural: rota.termoPlural, termoPrefixo: rota.termoPrefixo }
        : { label: rota.label },
    ]),
  ),
}

export function resolverNomeTelaPorRota(
  routeId: string | undefined,
  t: FuncaoTradutorTermos,
): string {
  if (!routeId || !Object.hasOwn(NOMES_TELAS_POR_ROTA, routeId)) {
    return ROTULO_TELA_GENERICO
  }
  return resolverNomeRotaBloco(NOMES_TELAS_POR_ROTA[routeId]!, t)
}

function LayoutPrincipal() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const ehLinkPublico = useRouterState({
    select: (estado) =>
      estado.location.pathname === '/l' ||
      estado.location.pathname.startsWith('/l/') ||
      estado.location.pathname === '/e' ||
      estado.location.pathname.startsWith('/e/'),
  })
  const routeIdAtiva = useRouterState({
    select: (estado) => estado.matches.at(-1)?.routeId,
  })
  const [erroSair, setErroSair] = useState<string | null>(null)
  const [espacoAtivo, setEspacoAtivo] = useState<EspacoUsuario | null>(null)
  const [demoBlocos, setDemoBlocos] = useState(false)
  const [contextoOffline, setContextoOffline] = useState<ContextoLocalSalvo | null>(null)
  const [avisoSairItens, setAvisoSairItens] = useState<number | null>(null)

  const sessao = useQuery({
    queryKey: CHAVE_SESSAO,
    queryFn: consultarSessao,
    enabled: !ehLinkPublico,
    retry: false,
    staleTime: 30_000,
    networkMode: 'always',
  })

  // Captura beforeinstallprompt desde o carregamento inicial para não perder o evento antes de abrir /instalar.
  useEffect(() => {
    if (ehLinkPublico) return
    iniciarCapturaInstalacaoPwa()
  }, [ehLinkPublico])

  // Revalida sessão e espaço ativo automaticamente ao recuperar rede ou voltar à aba.
  useEffect(() => {
    if (typeof window === 'undefined' || ehLinkPublico) return
    const revalidar = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      void queryClient.invalidateQueries({ queryKey: CHAVE_SESSAO })
      void queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] })
    }
    const aoVisibilidade = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        revalidar()
      }
    }
    window.addEventListener('online', revalidar)
    document.addEventListener('visibilitychange', aoVisibilidade)
    return () => {
      window.removeEventListener('online', revalidar)
      document.removeEventListener('visibilitychange', aoVisibilidade)
    }
  }, [queryClient, ehLinkPublico])

  const usuarioAtivo = useMemo<UsuarioSessao | null>(() => {
    if (sessao.data) return sessao.data
    if (sessao.isError && sessao.error instanceof ErroSemRede && contextoOffline) {
      return { id: contextoOffline.usuarioId, nome: contextoOffline.nome }
    }
    return null
  }, [sessao.data, sessao.isError, sessao.error, contextoOffline])

  const espacoVisivel: EspacoUsuario | null = sessao.data
    ? espacoAtivo
    : usuarioAtivo && contextoOffline?.espacoAtivo
      ? contextoOffline.espacoAtivo
      : null

  const demoBlocosVisivel = sessao.data
    ? demoBlocos
    : contextoOffline?.demoBlocos === true

  const { t, dicionario } = useTermos(espacoVisivel)
  const linkSuporteRahz = useMemo(
    () =>
      gerarLinkSuporteRahz({
        nomeTela: resolverNomeTelaPorRota(routeIdAtiva, t),
        nomeEspaco: espacoVisivel?.nome ?? null,
        generoEspaco: dicionario.espaco.genero,
      }),
    [routeIdAtiva, t, espacoVisivel?.nome, dicionario.espaco.genero],
  )

  // Detecta abertura da PWA em modo instalado (display-mode: standalone) e registra uma vez por usuário e espaço.
  useEffect(() => {
    if (!usuarioAtivo?.id || !espacoVisivel?.id || ehLinkPublico) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    if (!ehModoStandalonePwa()) return

    const chave = `rahz:app-instalado:${usuarioAtivo.id}:${espacoVisivel.id}`
    try {
      if (window.sessionStorage.getItem(chave) === '1') return
    } catch {
      // Continua mesmo sem sessionStorage; o banco garante idempotência.
    }

    let cancelado = false
    void fetch('/api/nucleo/app-instalado', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(async (resposta) => {
        if (!resposta.ok || cancelado) return
        try {
          window.sessionStorage.setItem(chave, '1')
        } catch {
          // Ignora indisponibilidade de sessionStorage.
        }
        const dados = (await resposta.json().catch(() => null)) as { registrado?: boolean } | null
        if (dados?.registrado && !cancelado) {
          void queryClient.invalidateQueries({ queryKey: ['hoje', espacoVisivel.id] })
          void queryClient.invalidateQueries({ queryKey: ['implantacao', espacoVisivel.id] })
        }
      })
      .catch(() => undefined)

    return () => {
      cancelado = true
    }
  }, [usuarioAtivo?.id, espacoVisivel?.id, ehLinkPublico, queryClient])

  const mutacaoSair = useMutation({
    mutationFn: async () => {
      await encerrarSessaoApi()
      await limparDadosLocais()
    },
    onSuccess: () => {
      esquecerDestinoLogin()
      setErroSair(null)
      setAvisoSairItens(null)
      setEspacoAtivo(null)
      setDemoBlocos(false)
      setContextoOffline(null)
      queryClient.clear()
      queryClient.setQueryData(CHAVE_SESSAO, null)
      void navigate({ to: '/entrar', replace: true })
    },
    onError: () => {
      setErroSair('Não foi possível sair agora. Tente novamente.')
    },
  })

  const aoClicarSair = useCallback(async () => {
    setErroSair(null)
    if (usuarioAtivo) {
      const pendentes = await contarItensNaoEnviadosUsuario(usuarioAtivo.id)
      if (pendentes > 0) {
        setAvisoSairItens(pendentes)
        return
      }
    }
    mutacaoSair.mutate()
  }, [usuarioAtivo, mutacaoSair])

  const aoSessaoInvalidaFila = useCallback(() => {
    setEspacoAtivo(null)
    setDemoBlocos(false)
    setContextoOffline(null)
    queryClient.setQueryData(CHAVE_SESSAO, null)
    void navigate({ to: '/entrar', replace: true })
  }, [navigate, queryClient])

  const aoEspacoDivergenteFila = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] })
  }, [queryClient])

  const aoEnvioConcluidoFila = useCallback(() => {
    if (espacoVisivel) {
      void queryClient.invalidateQueries({ queryKey: ['demo-marcacoes', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['presenca-compromisso', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['presenca-sem-registro', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['presenca-frequencia', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['presenca-grupos-frequencia', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['agenda-semana', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['hoje', espacoVisivel.id] })
      void queryClient.invalidateQueries({ queryKey: ['implantacao', espacoVisivel.id] })
      // O resultado de um evento muda o nível de quem foi aprovado e a lista guardada no celular (EVT.4).
      for (const chave of ['eventos', 'progressoes', 'graduacao', 'ficha', 'preparo-dia']) {
        void queryClient.invalidateQueries({ queryKey: [chave, espacoVisivel.id] })
      }
    }
  }, [espacoVisivel, queryClient])

  if (ehLinkPublico) {
    return (
      <div className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-4 py-6">
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    )
  }

  return (
    <ContextoEspacoWeb.Provider
      value={{
        usuarioAtivo,
        espacoAtivo: espacoVisivel,
        espacoAtivoId: espacoVisivel?.id ?? null,
        demoBlocos: demoBlocosVisivel,
        definirEspacoAtivo: setEspacoAtivo,
        definirDemoBlocos: setDemoBlocos,
        definirContextoOffline: setContextoOffline,
      }}
    >
      <ProvedorFila
        usuarioId={usuarioAtivo?.id ?? null}
        espacoId={espacoVisivel?.id ?? null}
        aoSessaoInvalida={aoSessaoInvalidaFila}
        aoEspacoDivergente={aoEspacoDivergenteFila}
        aoEnvioConcluido={aoEnvioConcluidoFila}
      >
        <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-6 p-4 sm:p-6">
          <header className="flex flex-col gap-2 border-b border-border pb-3">
            {espacoVisivel?.modoSuporte ? (
              <div
                role="status"
                className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm font-medium text-foreground wrap-anywhere"
              >
                Modo suporte: {espacoVisivel.nome}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link to="/hoje" className="inline-flex min-h-11 items-center font-semibold">
                Rahz Escola
              </Link>
              {usuarioAtivo ? (
                <nav aria-label="Principal" className="flex flex-wrap items-center gap-2">
                  <Link to="/hoje" className="inline-flex min-h-11 items-center px-1 text-primary underline-offset-4 hover:underline">
                    Hoje
                  </Link>
                  <a
                    href={linkSuporteRahz}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 max-w-full items-center px-1 text-primary underline-offset-4 hover:underline wrap-anywhere"
                  >
                    {ROTULO_BOTAO_FALAR_RAHZ}
                  </a>
                  <Button
                    variant="outline"
                    onClick={() => void aoClicarSair()}
                    disabled={mutacaoSair.isPending}
                  >
                    <LogOut aria-hidden="true" className="size-4" />
                    {mutacaoSair.isPending ? 'Saindo...' : 'Sair'}
                  </Button>
                </nav>
              ) : null}
            </div>
            {espacoVisivel ? (
              <>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-secondary px-3 py-1.5 text-sm">
                  <span title={espacoVisivel.nome} className="min-w-0 flex-1 truncate font-medium text-secondary-foreground">
                    {espacoVisivel.nome}
                  </span>
                  <Link
                    to="/espacos"
                    className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-1.5 text-primary underline-offset-4 hover:underline"
                  >
                    <ArrowLeftRight aria-hidden="true" className="size-4 shrink-0" />
                    <span className="min-w-0 wrap-anywhere">Trocar espaço</span>
                  </Link>
                </div>
                <NavegacaoBlocos espaco={espacoVisivel} demoBlocos={demoBlocosVisivel} />
              </>
            ) : null}
          </header>

          {avisoSairItens !== null ? (
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="titulo-aviso-sair"
              className="flex flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm"
            >
              <h2 id="titulo-aviso-sair" className="font-semibold text-foreground">
                Confirmar saída
              </h2>
              <p className="text-foreground">
                {avisoSairItens === 1
                  ? 'Há 1 item sem envio. Se sair agora, ele será apagado.'
                  : `Há ${avisoSairItens} itens sem envio. Se sair agora, eles serão apagados.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setAvisoSairItens(null)}
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 border-destructive/50 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  disabled={mutacaoSair.isPending}
                  onClick={() => mutacaoSair.mutate()}
                >
                  {mutacaoSair.isPending ? 'Saindo...' : 'Sair e apagar'}
                </Button>
              </div>
            </div>
          ) : null}

          {erroSair ? (
            <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {erroSair}
            </p>
          ) : null}

          <main className="min-w-0 flex-1">
            <Outlet />
          </main>

          <IndicadorFilaRodape ativo={Boolean(usuarioAtivo && espacoVisivel)} />
        </div>
      </ProvedorFila>
    </ContextoEspacoWeb.Provider>
  )
}

function RotaAutenticada({
  children,
  permiteSemRede = false,
  permitirSemSegundoFator = false,
}: {
  children: ReactNode
  permiteSemRede?: boolean
  permitirSemSegundoFator?: boolean
}) {
  const navigate = useNavigate()
  const { definirContextoOffline } = useContext(ContextoEspacoWeb)

  const sessao = useQuery({
    queryKey: CHAVE_SESSAO,
    queryFn: consultarSessao,
    retry: false,
    staleTime: 30_000,
    networkMode: 'always',
  })

  const erroDeRede = sessao.isError && sessao.error instanceof ErroSemRede

  const consultaLocal = useQuery({
    queryKey: ['contexto-local-offline'],
    queryFn: lerContextoLocal,
    enabled: permiteSemRede && erroDeRede,
    retry: false,
    networkMode: 'always',
  })

  useEffect(() => {
    if (permiteSemRede && erroDeRede && consultaLocal.data) {
      definirContextoOffline(consultaLocal.data)
    }
  }, [permiteSemRede, erroDeRede, consultaLocal.data, definirContextoOffline])

  const precisaSegundoFator =
    !permitirSemSegundoFator &&
    Boolean(sessao.data?.exigeSegundoFator && !sessao.data?.segundoFatorVerificado)

  // Quem acabou de sair não volta para cá no próximo login: o destino é só de quem abriu o link sem estar logado.
  const jaEntrou = useRef(false)
  useEffect(() => {
    if (sessao.data) jaEntrou.current = true
    if (!sessao.isPending && !sessao.isError && sessao.data === null) {
      if (!jaEntrou.current) guardarDestinoLogin()
      void navigate({ to: '/entrar', replace: true })
      return
    }
    if (!sessao.isPending && !sessao.isError && precisaSegundoFator) {
      guardarDestinoLogin()
      void navigate({ to: '/seguranca/segundo-fator', replace: true })
    }
  }, [sessao.isPending, sessao.isError, sessao.data, precisaSegundoFator, navigate])

  if (sessao.isPending || (permiteSemRede && erroDeRede && consultaLocal.isPending)) {
    return (
      <Card aria-busy="true" aria-label="Carregando sessão">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-40 animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (permiteSemRede && erroDeRede && consultaLocal.data) {
    return <>{children}</>
  }

  if (sessao.isError) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível verificar sua sessão</h1>
          <p className="text-muted-foreground">
            Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.
          </p>
          <div>
            <Button onClick={() => void sessao.refetch()}>Tentar de novo</Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  if (!sessao.data || precisaSegundoFator) {
    return null
  }

  return <>{children}</>
}

function ConteudoComEspaco({
  children,
  permiteSemRede = false,
  papelMinimo = 'equipe',
}: {
  children: (dados: RespostaEspacoAtivo & { modoSemRede: boolean }) => ReactNode
  permiteSemRede?: boolean
  papelMinimo?: PapelMembro
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { usuarioAtivo, espacoAtivoId, definirEspacoAtivo, definirDemoBlocos, definirContextoOffline } = useContext(ContextoEspacoWeb)

  const consulta = useQuery({
    queryKey: chaveEspacoAtivo(espacoAtivoId),
    queryFn: async () => {
      const dados = await consultarEspacoAtivoApi()
      // O preparo do dia só começa depois de o escopo local estar persistido.
      if (usuarioAtivo) await salvarEspacoAtivoLocal(usuarioAtivo, dados.espaco, dados.demoBlocos === true)
      return dados
    },
    retry: false,
    networkMode: 'always',
  })

  const erroDeRede = consulta.isError && consulta.error instanceof ErroSemRede

  const consultaLocal = useQuery({
    queryKey: ['contexto-local-offline'],
    queryFn: lerContextoLocal,
    enabled: permiteSemRede && erroDeRede,
    retry: false,
    networkMode: 'always',
  })

  useEffect(() => {
    if (consulta.data?.espaco) {
      queryClient.setQueryData(chaveEspacoAtivo(consulta.data.espaco.id), consulta.data)
      definirEspacoAtivo(consulta.data.espaco)
      definirDemoBlocos(consulta.data.demoBlocos === true)
    }
  }, [consulta.data, definirDemoBlocos, definirEspacoAtivo, queryClient, usuarioAtivo])

  useEffect(() => {
    if (permiteSemRede && erroDeRede && consultaLocal.data) {
      definirContextoOffline(consultaLocal.data)
    }
  }, [permiteSemRede, erroDeRede, consultaLocal.data, definirContextoOffline])

  useEffect(() => {
    if (!consulta.isError) return
    const erro = consulta.error
    if (erro instanceof ErroApiAuth && erro.status === 401) {
      definirEspacoAtivo(null)
      definirContextoOffline(null)
      queryClient.setQueryData(CHAVE_SESSAO, null)
      void navigate({ to: '/entrar', replace: true })
      return
    }
    if (erro instanceof ErroApiAuth && erro.status === 403 && erro.code === CODIGO_SEGUNDO_FATOR_NECESSARIO) {
      guardarDestinoLogin()
      definirEspacoAtivo(null)
      void navigate({ to: '/seguranca/segundo-fator', replace: true })
      return
    }
    if (erro instanceof ErroApiAuth && (erro.status === 403 || erro.status === 409)) {
      guardarDestinoLogin()
      definirEspacoAtivo(null)
      void limparCacheDeEspacos(queryClient).then(() => {
        void navigate({ to: '/espacos', replace: true })
      })
    }
  }, [consulta.isError, consulta.error, definirEspacoAtivo, definirContextoOffline, navigate, queryClient])

  if (consulta.isPending || (permiteSemRede && erroDeRede && consultaLocal.isPending)) {
    return (
      <Card aria-busy="true" aria-label="Carregando espaço ativo">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (permiteSemRede && erroDeRede && consultaLocal.data?.espacoAtivo) {
    return (
      <GuardaPapel espaco={consultaLocal.data.espacoAtivo} papelMinimo={papelMinimo}>
        {children({
          espaco: consultaLocal.data.espacoAtivo,
          membros: [],
          demoBlocos: consultaLocal.data.demoBlocos === true,
          modoSemRede: true,
        })}
      </GuardaPapel>
    )
  }

  if (consulta.isError) {
    const erro = consulta.error
    if (erro instanceof ErroApiAuth && (erro.status === 401 || erro.status === 403 || erro.status === 409)) {
      return null
    }
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível carregar o espaço ativo</h1>
          <p className="text-muted-foreground">
            Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.
          </p>
          <div>
            <Button onClick={() => void consulta.refetch()}>Tentar de novo</Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  return <GuardaPapel espaco={consulta.data.espaco} papelMinimo={papelMinimo}>
    {children({ ...consulta.data, modoSemRede: false })}
  </GuardaPapel>
}

function TelaHoje() {
  return (
    <RotaAutenticada permiteSemRede>
      <ConteudoComEspaco permiteSemRede>
        {({ espaco, modoSemRede }) => (
          <ConteudoHoje espaco={espaco} modoSemRede={modoSemRede} endpoint="/api/hoje" />
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDemoHoje() {
  const cenarioDemo = useRouterState({
    select: (estado) => {
      const busca = estado.location.searchStr ?? ''
      const params = new URLSearchParams(busca.startsWith('?') ? busca.slice(1) : busca)
      return params.get('cenario') ?? undefined
    },
  })
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco, demoBlocos, modoSemRede }) => (
          <GuardaBloco espaco={espaco} bloco="nucleo" demoBlocos={demoBlocos} demo>
            <ConteudoHoje
              espaco={espaco}
              modoSemRede={modoSemRede}
              endpoint="/api/demo/hoje"
              cenarioDemo={cenarioDemo}
            />
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaMembros() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco, membros }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando membros">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-12 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaMembrosPreguicosa espaco={espaco} membros={membros} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDemoFila({ rota }: { rota: (typeof ROTAS_BLOCOS)[number] }) {
  return (
    <RotaAutenticada permiteSemRede>
      <ConteudoComEspaco permiteSemRede papelMinimo={rota.caminho === '/demo/fila' ? rota.papelMinimo : 'equipe'}>
        {({ espaco, modoSemRede, demoBlocos }) => (
          <GuardaBloco espaco={espaco} bloco={rota.bloco} demoBlocos={demoBlocos} demo={rota.demo === true}>
            <GuardaPapel espaco={espaco} papelMinimo={rota.papelMinimo}>
              <p className="mb-4 text-sm text-muted-foreground">Demonstração técnica de presença</p>
              <Suspense
                fallback={
                  <Card aria-busy="true" aria-label="Carregando demonstração da fila">
                    <CardContent className="flex flex-col gap-3 pt-6">
                      <div className="h-7 w-48 animate-pulse rounded bg-muted" />
                      <div className="h-12 w-full animate-pulse rounded bg-muted" />
                    </CardContent>
                  </Card>
                }
              >
                <TelaDemoFilaPreguicosa espaco={espaco} modoSemRede={modoSemRede} />
              </Suspense>
            </GuardaPapel>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaControleBlocos() {
  const { definirEspacoAtivo } = useContext(ContextoEspacoWeb)
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="rahz">
    {({ espaco }) => <Suspense fallback={<Card aria-busy="true" aria-label="Carregando blocos"><CardContent className="flex flex-col gap-3 pt-6">
      <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
      <div className="h-12 w-full animate-pulse rounded bg-muted" />
    </CardContent></Card>}>
      <ControleBlocosPreguicoso key={espaco.id} espaco={espaco} aoAtualizar={definirEspacoAtivo} />
    </Suspense>}
  </ConteudoComEspaco></RotaAutenticada>
}

function PaginaConfiguracoesNomes() {
  const { usuarioAtivo, definirEspacoAtivo } = useContext(ContextoEspacoWeb)
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando configurações de nomes">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-16 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <ConfiguracoesNomesPreguicoso
              key={espaco.id}
              espaco={espaco}
              aoAtualizar={(atualizado) => {
                definirEspacoAtivo(atualizado)
                if (usuarioAtivo) {
                  void salvarEspacoAtivoLocal(usuarioAtivo, atualizado, demoBlocos === true)
                }
              }}
            />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDemoOperacao() {
  const { usuarioAtivo } = useContext(ContextoEspacoWeb)
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="rahz">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando prova de operação">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-48 animate-pulse rounded bg-muted" />
                  <div className="h-12 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaDemoOperacaoPreguicosa espaco={espaco} usuarioId={usuarioAtivo?.id} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaProvaPapeis() {
  return <RotaAutenticada><ConteudoComEspaco>
    {({ espaco }) => <ProvaPapeis espaco={espaco} />}
  </ConteudoComEspaco></RotaAutenticada>
}

function PaginaLocais() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="agenda">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando locais">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-16 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaLocaisPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaGraduacao() {
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="dono">{({ espaco }) => <GuardaBloco espaco={espaco} bloco="niveis"><Suspense fallback={<p aria-busy="true">Carregando graduação...</p>}><TelaGraduacaoPreguicosa key={espaco.id} espaco={espaco} /></Suspense></GuardaBloco>}</ConteudoComEspaco></RotaAutenticada>
}

function PaginaMontarExame() {
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="equipe">{({ espaco }) => <GuardaBloco espaco={espaco} bloco="niveis"><Suspense fallback={<p aria-busy="true">Carregando...</p>}><TelaMontarExamePreguicosa key={espaco.id} espaco={espaco} /></Suspense></GuardaBloco>}</ConteudoComEspaco></RotaAutenticada>
}

function PaginaEventos() {
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="equipe">{({ espaco }) => <Suspense fallback={<p aria-busy="true">Carregando...</p>}><TelaEventosPreguicosa key={espaco.id} espaco={espaco} /></Suspense>}</ConteudoComEspaco></RotaAutenticada>
}

function PaginaEvento() {
  const { id } = eventoRota.useParams()
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="equipe">{({ espaco }) => <Suspense fallback={<p aria-busy="true">Carregando...</p>}><TelaEventoPreguicosa key={`${espaco.id}-${id}`} espaco={espaco} id={id} /></Suspense>}</ConteudoComEspaco></RotaAutenticada>
}

// Abre sem rede com a lista guardada no celular (EVT.4).
function PaginaEventoPresenca() {
  const { id } = eventoPresencaRota.useParams()
  const fila = useFila()
  return <RotaAutenticada permiteSemRede><ConteudoComEspaco permiteSemRede papelMinimo="dono">{({ espaco }) => <Suspense fallback={<p aria-busy="true">Carregando...</p>}><TelaEventoPresencaPreguicosa key={`${espaco.id}-${id}`} espaco={espaco} id={id} fila={fila} /></Suspense>}</ConteudoComEspaco></RotaAutenticada>
}

function PaginaNiveis() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="niveis">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando a escala">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaNiveisPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaConfiguracoesMensagens() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando os modelos de mensagem">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaMensagensPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaMensagensEnviar() {
  const origemFiltro = useRouterState({
    select: (estado) => {
      const busca = estado.location.searchStr ?? ''
      const params = new URLSearchParams(busca.startsWith('?') ? busca.slice(1) : busca)
      const valor = params.get('origem')?.trim()
      return valor || undefined
    },
  })
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando mensagens">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-28 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaMensagensEnviarPreguicosa
              key={`${espaco.id}:${origemFiltro ?? ''}`}
              espaco={espaco}
              demoBlocos={demoBlocos}
              origemFiltro={origemFiltro}
            />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaTermos() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="documentos">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando os termos">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaTermosPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCobrancas() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando lista">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaCobrancasPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCobrancasAtrasos() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando atrasos">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaCobrancasAtrasosPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCobrancasLembretes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando lembretes">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-28 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaMensagensEnviarPreguicosa
                key={`${espaco.id}:dinheiro`}
                espaco={espaco}
                demoBlocos={demoBlocos}
                origemFiltro="dinheiro"
              />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaOfertas() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando lista">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaOfertasPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDescontos() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando os descontos">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaDescontosPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCategorias() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando as categorias">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaCategoriasPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaContasPagar() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando contas a pagar">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaContasPagarPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaPainelFinanceiro() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando painel financeiro">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaPainelFinanceiroPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaPainelClientes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando painel">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaPainelClientesPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

// Sem semana no caminho, abre a última completa.
function PaginaResumoSemana() {
  const { semana = 'ultima' } = useParams({ strict: false }) as { semana?: string }
  const { espaco: espacoLink } = useSearch({ strict: false }) as { espaco?: unknown }
  const { definirEspacoAtivo } = useContext(ContextoEspacoWeb)
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando resumo da semana">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaResumoSemanaPreguicosa
              key={`${espaco.id}-${semana}`}
              espaco={espaco}
              semana={semana}
              espacoLink={typeof espacoLink === 'string' ? espacoLink : null}
              aoTrocarEspaco={definirEspacoAtivo}
            />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaMetas() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando metas">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaMetasPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCampanhaAvaliacoes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando campanha de avaliações">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaCampanhaAvaliacoesPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaInteressados() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando a lista">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaInteressadosPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaFeriasEPausas() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="dinheiro">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando férias e pausas">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaFeriasEPausasPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaCalendario() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="agenda">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando calendário">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaCalendarioPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaTermosPendentes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="documentos">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando pendências de aceite">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaTermosPendentesPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaGrupos() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="agenda">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando a grade">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-20 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaGruposPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaClientes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando lista">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-20 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaClientesPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaClienteNovo() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando cadastro">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-40 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaClienteNovoPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaFicha() {
  const { id } = fichaRota.useParams()
  return (
    <RotaAutenticada>
      <ConteudoComEspaco>
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando a ficha">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaFichaPreguicosa key={`${espaco.id}:${id}`} espaco={espaco} pessoaId={id} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaEquipe() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="equipe">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando equipe">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-20 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaEquipePreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaOrganizacoes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando organizações">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-16 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaOrganizacoesPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDetalheOrganizacao() {
  const { id } = organizacaoDetalheRota.useParams()
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="pessoas">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando organização">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-20 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaDetalheOrganizacaoPreguicosa key={`${espaco.id}:${id}`} espaco={espaco} organizacaoId={id} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaEspacos() {
  const { usuarioAtivo, definirEspacoAtivo, definirDemoBlocos, definirContextoOffline } = useContext(ContextoEspacoWeb)
  return (
    <RotaAutenticada>
      <TelaEspacos
        aoIniciarTroca={() => { definirEspacoAtivo(null); definirDemoBlocos(false); definirContextoOffline(null) }}
        aoSelecionarEspaco={(espaco) => {
          definirEspacoAtivo(espaco)
          if (usuarioAtivo) {
            void salvarEspacoAtivoLocal(usuarioAtivo, espaco)
          }
        }}
      />
    </RotaAutenticada>
  )
}

function TelaNaoEncontrada() {
  return (
    <RotaAutenticada>
      <h1 className="text-2xl font-semibold">Página não encontrada</h1>
    </RotaAutenticada>
  )
}

const raiz = createRootRoute({
  component: LayoutPrincipal,
  notFoundComponent: TelaNaoEncontrada,
})

const inicio = createRoute({
  getParentRoute: () => raiz,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/hoje' })
  },
})

const hoje = createRoute({
  getParentRoute: () => raiz,
  path: '/hoje',
  component: TelaHoje,
})

const espacosRota = createRoute({
  getParentRoute: () => raiz,
  path: '/espacos',
  component: PaginaEspacos,
})

function PaginaDemoLinks() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <GuardaBloco espaco={espaco} bloco="nucleo" demoBlocos={demoBlocos} demo>
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando links de demonstração">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-12 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaDemoLinksPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDemoGrupos() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <GuardaBloco espaco={espaco} bloco="agenda" demoBlocos={demoBlocos} demo>
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando demonstração de grupos">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-16 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaDemoGruposPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaDemoAgenda() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="equipe">
        {({ espaco, demoBlocos }) => (
          <GuardaBloco espaco={espaco} bloco="agenda" demoBlocos={demoBlocos} demo>
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando agenda de demonstração">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-16 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaDemoAgendaPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function GuardaOperadorRahz({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { usuarioAtivo } = useContext(ContextoEspacoWeb)

  const consulta = useQuery({
    queryKey: ['rahz-acesso', usuarioAtivo?.id ?? 'anonimo'],
    retry: false,
    queryFn: async ({ signal }) => {
      let resposta: Response
      try {
        resposta = await fetch('/api/rahz/acesso', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal,
        })
      } catch (erro) {
        if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
        throw new ErroSemRede()
      }

      if (resposta.status === 403) {
        try {
          const corpo = (await resposta.json()) as { error?: { code?: string } }
          if (corpo.error?.code === CODIGO_SEGUNDO_FATOR_NECESSARIO) {
            return { autorizado: false, exigeSegundoFator: true }
          }
        } catch {
          // Segue como 403 comum.
        }
        return { autorizado: false, exigeSegundoFator: false }
      }
      if (!resposta.ok) {
        throw new ErroApiAuth(resposta.status, 'INTERNAL', 'Não foi possível verificar seu acesso.')
      }
      const dados = (await resposta.json()) as { operador?: boolean }
      return { autorizado: dados.operador === true, exigeSegundoFator: false }
    },
  })

  useEffect(() => {
    if (consulta.data?.exigeSegundoFator) {
      void navigate({ to: '/seguranca/segundo-fator', replace: true })
    }
  }, [consulta.data?.exigeSegundoFator, navigate])

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Verificando acesso de operador">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível verificar seu acesso</h1>
          <p className="text-muted-foreground">
            {consulta.error instanceof ErroSemRede
              ? 'Sem conexão com a internet no momento.'
              : 'Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.'}
          </p>
          <div>
            <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  if (consulta.data.exigeSegundoFator) {
    return null
  }

  if (!consulta.data.autorizado) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
          <Link to="/hoje" className="inline-flex min-h-11 items-center text-primary underline">
            Voltar para Hoje
          </Link>
        </CardContent>
      </Card>
    )
  }

  return <>{children}</>
}

function PaginaRahzEspacos() {
  return (
    <RotaAutenticada>
      <GuardaOperadorRahz>
        <Suspense
          fallback={
            <Card aria-busy="true" aria-label="Carregando espaços da Rahz">
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-16 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          }
        >
          <TelaListaEspacosRahzPreguicosa />
        </Suspense>
      </GuardaOperadorRahz>
    </RotaAutenticada>
  )
}

function PaginaRahzNovoEspaco() {
  return (
    <RotaAutenticada>
      <GuardaOperadorRahz>
        <Suspense
          fallback={
            <Card aria-busy="true" aria-label="Carregando formulário de novo espaço">
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-16 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          }
        >
          <TelaNovoEspacoRahzPreguicosa />
        </Suspense>
      </GuardaOperadorRahz>
    </RotaAutenticada>
  )
}

function PaginaLinkPublico() {
  const pathname = useRouterState({ select: (estado) => estado.location.pathname })
  const tokenInicial = pathname.startsWith('/l/') ? decodeURIComponent(pathname.slice(3)) : ''
  return (
    <Suspense
      fallback={
        <Card aria-busy="true" aria-label="Verificando link">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      }
    >
      <TelaLinkPublicoPreguicosa tokenInicial={tokenInicial} />
    </Suspense>
  )
}

function PaginaAvaliacaoGeral() {
  const { apelido } = avaliacaoGeralRota.useParams()
  return (
    <Suspense
      fallback={
        <Card aria-busy="true" aria-label="Carregando página de avaliação">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      }
    >
      <TelaAvaliacaoGeralPreguicosa apelido={apelido} />
    </Suspense>
  )
}

function PaginaImplantacao() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco, demoBlocos }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando passos da implantação">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-20 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaImplantacaoPreguicosa key={espaco.id} espaco={espaco} demoBlocos={demoBlocos} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaRahzSuporteEspaco() {
  const { id } = rahzSuporteEspacoRota.useParams()
  return (
    <RotaAutenticada>
      <GuardaOperadorRahz>
        <Suspense
          fallback={
            <Card aria-busy="true" aria-label="Carregando acesso de suporte">
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-16 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          }
        >
          <TelaSuporteEspacoRahzPreguicosa espacoId={id} />
        </Suspense>
      </GuardaOperadorRahz>
    </RotaAutenticada>
  )
}

function PaginaRahzConexoes() {
  const { id } = rahzConexoesRota.useParams()
  return (
    <RotaAutenticada>
      <GuardaOperadorRahz>
        <Suspense
          fallback={
            <Card aria-busy="true" aria-label="Carregando conexões">
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-24 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          }
        >
          <TelaConexoesRahzPreguicosa key={id} espacoId={id} />
        </Suspense>
      </GuardaOperadorRahz>
    </RotaAutenticada>
  )
}

function PaginaAcessosRahz() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando acessos da Rahz">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-20 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaAcessosRahzPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaConfiguracoesAutomacoes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando automações">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-20 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaConfiguracoesAutomacoesPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaAprovar() {
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="dono">
    {({ espaco }) => <Suspense fallback={<Card aria-busy="true" aria-label="Carregando aprovações"><CardContent className="pt-6"><div className="h-32 animate-pulse rounded bg-muted" /></CardContent></Card>}>
      <TelaAprovarPreguicosa key={espaco.id} espaco={espaco} />
    </Suspense>}
  </ConteudoComEspaco></RotaAutenticada>
}

function PaginaRegistroAutomacoes() {
  return <RotaAutenticada><ConteudoComEspaco papelMinimo="dono">
    {({ espaco }) => <Suspense fallback={<Card aria-busy="true" aria-label="Carregando registro"><CardContent className="pt-6"><div className="h-32 animate-pulse rounded bg-muted" /></CardContent></Card>}>
      <TelaRegistroAutomacoesPreguicosa key={espaco.id} espaco={espaco} />
    </Suspense>}
  </ConteudoComEspaco></RotaAutenticada>
}

function PaginaRahzRotinas() {
  return (
    <RotaAutenticada>
      <GuardaOperadorRahz>
        <Suspense
          fallback={
            <Card aria-busy="true" aria-label="Carregando rotinas da Rahz">
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-20 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          }
        >
          <TelaRotinasRahzPreguicosa />
        </Suspense>
      </GuardaOperadorRahz>
    </RotaAutenticada>
  )
}

function PaginaConfiguracoesSeguranca() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {() => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando configurações de segurança">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-20 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaConfiguracoesSegurancaPreguicosa />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaSegundoFatorObrigatorio() {
  return (
    <RotaAutenticada permitirSemSegundoFator>
      <Suspense
        fallback={
          <Card aria-busy="true" aria-label="Carregando configuração do segundo fator">
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
              <div className="h-24 w-full animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        }
      >
        <TelaSegundoFatorObrigatorioPreguicosa />
      </Suspense>
    </RotaAutenticada>
  )
}

function PaginaChamada() {
  const { id } = compromissoChamadaRota.useParams()
  const fila = useFila()
  return (
    <RotaAutenticada permiteSemRede>
      <ConteudoComEspaco permiteSemRede papelMinimo="equipe">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="presenca">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando lista">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-20 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaChamadaPreguicosa
                key={`${espaco.id}:${id}`}
                espaco={espaco}
                compromissoId={id}
                fila={fila}
              />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaPresencasSemRegistro() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <GuardaBloco espaco={espaco} bloco="presenca">
            <Suspense
              fallback={
                <Card aria-busy="true" aria-label="Carregando pendências">
                  <CardContent className="flex flex-col gap-3 pt-6">
                    <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                    <div className="h-24 w-full animate-pulse rounded bg-muted" />
                  </CardContent>
                </Card>
              }
            >
              <TelaPresencasSemRegistroPreguicosa key={espaco.id} espaco={espaco} />
            </Suspense>
          </GuardaBloco>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaInstalar() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="equipe">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando instruções de instalação">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaInstalarPreguicosa espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

function PaginaPendentes() {
  return (
    <RotaAutenticada>
      <ConteudoComEspaco papelMinimo="dono">
        {({ espaco }) => (
          <Suspense
            fallback={
              <Card aria-busy="true" aria-label="Carregando pendentes">
                <CardContent className="flex flex-col gap-3 pt-6">
                  <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
                  <div className="h-24 w-full animate-pulse rounded bg-muted" />
                </CardContent>
              </Card>
            }
          >
            <TelaPendentesPreguicosa key={espaco.id} espaco={espaco} />
          </Suspense>
        )}
      </ConteudoComEspaco>
    </RotaAutenticada>
  )
}

const componentesBlocos = {
  'controle-blocos': PaginaControleBlocos,
  'configuracoes-nomes': PaginaConfiguracoesNomes,
  'configuracoes-mensagens': PaginaConfiguracoesMensagens,
  'mensagens-enviar': PaginaMensagensEnviar,
  'configuracoes-seguranca': PaginaConfiguracoesSeguranca,
  'configuracoes-automacoes': PaginaConfiguracoesAutomacoes,
  'registro-automacoes': PaginaRegistroAutomacoes,
  'aprovar': PaginaAprovar,
  'acessos-rahz': PaginaAcessosRahz,
  implantacao: PaginaImplantacao,
  'demo-operacao': PaginaDemoOperacao,
  'demo-links': PaginaDemoLinks,
  'demo-grupos': PaginaDemoGrupos,
  'demo-agenda': PaginaDemoAgenda,
  'demo-hoje': PaginaDemoHoje,
  membros: PaginaMembros,
  'prova-papeis': PaginaProvaPapeis,
  locais: PaginaLocais,
  niveis: PaginaNiveis,
  graduacao: PaginaGraduacao,
  'montar-exame': PaginaMontarExame,
  termos: PaginaTermos,
  'termos-pendentes': PaginaTermosPendentes,
  equipe: PaginaEquipe,
  grupos: PaginaGrupos,
  clientes: PaginaClientes,
  organizacoes: PaginaOrganizacoes,
  ofertas: PaginaOfertas,
  descontos: PaginaDescontos,
  categorias: PaginaCategorias,
  'contas-pagar': PaginaContasPagar,
  'painel-financeiro': PaginaPainelFinanceiro,
  'painel-clientes': PaginaPainelClientes,
  metas: PaginaMetas,
  'resumo-semana': PaginaResumoSemana,
  'campanha-avaliacoes': PaginaCampanhaAvaliacoes,
  eventos: PaginaEventos,
  interessados: PaginaInteressados,
  pendentes: PaginaPendentes,
  cobrancas: PaginaCobrancas,
  'cobrancas-lembretes': PaginaCobrancasLembretes,
  'ferias-e-pausas': PaginaFeriasEPausas,
  calendario: PaginaCalendario,
}

const rotasBlocos = ROTAS_BLOCOS.map((rota) => createRoute({
  getParentRoute: () => raiz,
  path: rota.caminho,
  component: () => {
    if (rota.tela === 'demo-fila') return <PaginaDemoFila rota={rota} />
    const Componente = componentesBlocos[rota.tela]
    return <Componente />
  },
}))

const organizacaoDetalheRota = createRoute({
  getParentRoute: () => raiz,
  path: '/organizacoes/$id',
  component: PaginaDetalheOrganizacao,
})

const compromissoChamadaRota = createRoute({
  getParentRoute: () => raiz,
  path: '/compromissos/$id/chamada',
  component: PaginaChamada,
})

const presencasSemRegistroRota = createRoute({
  getParentRoute: () => raiz,
  path: '/presencas/sem-registro',
  component: PaginaPresencasSemRegistro,
})

const rahzEspacosRota = createRoute({
  getParentRoute: () => raiz,
  path: '/rahz/espacos',
  component: PaginaRahzEspacos,
})

const rahzNovoEspacoRota = createRoute({
  getParentRoute: () => raiz,
  path: '/rahz/espacos/novo',
  component: PaginaRahzNovoEspaco,
})

const rahzSuporteEspacoRota = createRoute({
  getParentRoute: () => raiz,
  path: '/rahz/espacos/$id/suporte',
  component: PaginaRahzSuporteEspaco,
})

const rahzConexoesRota = createRoute({
  getParentRoute: () => raiz,
  path: '/rahz/espacos/$id/conexoes',
  component: PaginaRahzConexoes,
})

const rahzRotinasRota = createRoute({
  getParentRoute: () => raiz,
  path: '/rahz/rotinas',
  component: PaginaRahzRotinas,
})

const segurancaSegundoFatorRota = createRoute({
  getParentRoute: () => raiz,
  path: '/seguranca/segundo-fator',
  component: PaginaSegundoFatorObrigatorio,
})

const clienteNovoRota = createRoute({
  getParentRoute: () => raiz,
  path: '/clientes/novo',
  component: PaginaClienteNovo,
})

const fichaRota = createRoute({
  getParentRoute: () => raiz,
  path: '/clientes/$id',
  component: PaginaFicha,
})

const eventoRota = createRoute({
  getParentRoute: () => raiz,
  path: '/eventos/$id',
  component: PaginaEvento,
})

const resumoSemanaRota = createRoute({
  getParentRoute: () => raiz,
  path: '/resumo/semana/$semana',
  component: PaginaResumoSemana,
})

const eventoPresencaRota = createRoute({
  getParentRoute: () => raiz,
  path: '/eventos/$id/presenca',
  component: PaginaEventoPresenca,
})

const cobrancasAtrasosRota = createRoute({
  getParentRoute: () => raiz,
  path: '/cobrancas/atrasos',
  component: PaginaCobrancasAtrasos,
})

const importarRota = createRoute({
  getParentRoute: () => raiz,
  path: '/importar',
  component: () => <RotaAutenticada><ConteudoComEspaco papelMinimo="dono">{({ espaco }) => <Suspense fallback={<p>Carregando importação...</p>}><TelaImportacaoPreguicosa key={espaco.id} espaco={espaco} /></Suspense>}</ConteudoComEspaco></RotaAutenticada>,
})

const instalarRota = createRoute({
  getParentRoute: () => raiz,
  path: '/instalar',
  component: PaginaInstalar,
})

const entrar = createRoute({
  getParentRoute: () => raiz,
  path: '/entrar',
  component: TelaEntrar,
})

const linkPublicoRaiz = createRoute({
  getParentRoute: () => raiz,
  path: '/l',
  component: PaginaLinkPublico,
})

const linkPublicoSemToken = createRoute({
  getParentRoute: () => linkPublicoRaiz,
  path: '/',
  component: () => null,
})

const linkPublicoComToken = createRoute({
  getParentRoute: () => linkPublicoRaiz,
  path: '$token',
  component: () => null,
})

const avaliacaoGeralRota = createRoute({
  getParentRoute: () => raiz,
  path: '/e/$apelido/avaliar',
  component: PaginaAvaliacaoGeral,
})

const arvore = raiz.addChildren([
  importarRota,
  inicio,
  hoje,
  espacosRota,
  ...rotasBlocos,
  organizacaoDetalheRota,
  compromissoChamadaRota,
  presencasSemRegistroRota,
  rahzEspacosRota,
  rahzNovoEspacoRota,
  rahzSuporteEspacoRota,
  rahzConexoesRota,
  rahzRotinasRota,
  segurancaSegundoFatorRota,
  instalarRota,
  clienteNovoRota,
  fichaRota,
  eventoRota,
  eventoPresencaRota,
  resumoSemanaRota,
  cobrancasAtrasosRota,
  entrar,
  linkPublicoRaiz.addChildren([linkPublicoSemToken, linkPublicoComToken]),
  avaliacaoGeralRota,
])

export function criarRoteador(history?: RouterHistory) {
  return createRouter({ routeTree: arvore, history })
}
