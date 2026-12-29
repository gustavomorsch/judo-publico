import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { ConteudoAceiteLinkDto } from '@/lib/documentos'
import type { FinalidadeLink, RespostaResolucaoLink } from '@/lib/links'
import type { ConteudoPesquisaSaidaLinkDto } from '@/lib/pesquisa-saida'
import type { ConteudoAvaliacaoPublicaDto } from '@/lib/reputacao'
import { TelaAceiteLink } from './aceite-link'
import { TelaAvaliacaoPublica } from './avaliacao-publica'
import { TelaPesquisaSaidaLink } from './pesquisa-saida-link'

const TelaPaginaResponsavel = lazy(() => import('./pagina-responsavel'))

type EstadoLink =
  | { tipo: 'carregando' }
  | { tipo: 'invalido' }
  | { tipo: 'limite' }
  | { tipo: 'erro' }
  | {
      tipo: 'valido'
      finalidade: FinalidadeLink
      paginaResponsavel?: RespostaResolucaoLink['paginaResponsavel']
      aceite?: ConteudoAceiteLinkDto
      pesquisaSaida?: ConteudoPesquisaSaidaLinkDto
      avaliacao?: ConteudoAvaliacaoPublicaDto
    }

export function TelaLinkPublico({ tokenInicial }: { tokenInicial?: string }) {
  // Captura o token uma única vez em memória para sobreviver à limpeza da URL.
  const tokenLimpo = tokenInicial?.trim() ?? ''
  const tokenRef = useRef<string>(tokenLimpo)
  // Cópia estável para a tela de aceite (DOC.2), que reenvia o token no corpo de cada aceite.
  const [tokenAceite] = useState(tokenLimpo)
  const [estado, setEstado] = useState<EstadoLink>(() =>
    tokenLimpo ? { tipo: 'carregando' } : { tipo: 'invalido' },
  )

  const resolver = useCallback(async (signal?: AbortSignal) => {
    const token = tokenRef.current
    if (!token) {
      setEstado({ tipo: 'invalido' })
      return
    }

    setEstado({ tipo: 'carregando' })
    try {
      const resposta = await fetch('/api/publico/link', {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal,
      })

      if (signal?.aborted) return

      if (resposta.status === 404) {
        setEstado({ tipo: 'invalido' })
        return
      }
      if (resposta.status === 429) {
        setEstado({ tipo: 'limite' })
        return
      }
      if (!resposta.ok) {
        setEstado({ tipo: 'erro' })
        return
      }

      const dados = (await resposta.json()) as Partial<RespostaResolucaoLink>
      if (dados.valido === true && dados.finalidade) {
        setEstado({
          tipo: 'valido',
          finalidade: dados.finalidade,
          paginaResponsavel: dados.paginaResponsavel,
          aceite: dados.aceite,
          pesquisaSaida: dados.pesquisaSaida,
          avaliacao: dados.avaliacao,
        })
        return
      }
      setEstado({ tipo: 'invalido' })
    } catch {
      if (signal?.aborted) return
      setEstado({ tipo: 'erro' })
    }
  }, [])

  useEffect(() => {
    // Tira o token da barra de endereço antes de falar com a API.
    if (typeof window !== 'undefined' && window.location.pathname !== '/l') {
      window.history.replaceState(null, '', '/l')
    }

    if (!tokenRef.current) {
      setEstado({ tipo: 'invalido' })
      return
    }

    const controlador = new AbortController()
    void resolver(controlador.signal)
    return () => {
      controlador.abort()
    }
  }, [resolver])

  if (estado.tipo === 'carregando') {
    return (
      <Card aria-busy="true" aria-label="Verificando link" className="min-w-0">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'invalido') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-3 pt-6">
          <h1 className="text-2xl font-semibold">Link inválido ou expirado</h1>
          <p className="text-sm text-muted-foreground">
            Este link não está mais disponível. Peça um novo link diretamente para a escola.
          </p>
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'limite') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-3 pt-6">
          <h1 className="text-2xl font-semibold">Muitas tentativas</h1>
          <p className="text-sm text-muted-foreground">
            Aguarde um minuto antes de tentar abrir este link novamente.
          </p>
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'erro') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-2xl font-semibold">Não foi possível abrir o link</h1>
          <p className="text-sm text-muted-foreground">
            Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.
          </p>
          <div>
            <Button type="button" className="min-h-11" onClick={() => void resolver()}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  if (estado.finalidade === 'pagina_responsavel' && estado.paginaResponsavel) {
    return <Suspense fallback={<p role="status">Carregando acompanhamento...</p>}>
      <TelaPaginaResponsavel token={tokenAceite} conteudo={estado.paginaResponsavel} aoLinkInvalido={() => setEstado({ tipo: 'invalido' })} />
    </Suspense>
  }

  if (estado.finalidade === 'aceite' && estado.aceite) {
    return (
      <TelaAceiteLink
        token={tokenAceite}
        conteudo={estado.aceite}
        aoLinkInvalido={() => setEstado({ tipo: 'invalido' })}
      />
    )
  }

  if (estado.finalidade === 'pesquisa_saida' && estado.pesquisaSaida) {
    return (
      <TelaPesquisaSaidaLink
        token={tokenAceite}
        conteudo={estado.pesquisaSaida}
        aoLinkInvalido={() => setEstado({ tipo: 'invalido' })}
      />
    )
  }

  if (estado.finalidade === 'avaliacao' && estado.avaliacao) {
    return (
      <TelaAvaliacaoPublica
        modo="pessoal"
        token={tokenAceite}
        conteudo={estado.avaliacao}
        aoIndisponivel={() => setEstado({ tipo: 'invalido' })}
      />
    )
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex flex-col gap-3 pt-6">
        <h1 className="text-2xl font-semibold">
          {estado.finalidade === 'teste' ? 'Página de teste do link pessoal' : 'Link pessoal validado'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {estado.finalidade === 'teste'
            ? 'Seu link de demonstração foi validado sem necessidade de conta ou senha.'
            : 'Seu link pessoal foi validado com sucesso.'}
        </p>
      </CardContent>
    </Card>
  )
}

export default TelaLinkPublico
