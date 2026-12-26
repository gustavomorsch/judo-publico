import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  normalizarApelidoEspaco,
  type ConteudoAvaliacaoPublicaDto,
} from '@/lib/reputacao'
import { TelaAvaliacaoPublica } from './avaliacao-publica'

type EstadoPaginaGeral =
  | { tipo: 'carregando' }
  | { tipo: 'nao_encontrado' }
  | { tipo: 'limite' }
  | { tipo: 'erro' }
  | { tipo: 'pronto'; conteudo: ConteudoAvaliacaoPublicaDto }

export function TelaAvaliacaoGeral({ apelido }: { apelido: string }) {
  const apelidoLimpo = normalizarApelidoEspaco(apelido)
  const [tentativa, setTentativa] = useState(0)
  const [estado, setEstado] = useState<EstadoPaginaGeral>(() =>
    apelidoLimpo ? { tipo: 'carregando' } : { tipo: 'nao_encontrado' },
  )

  useEffect(() => {
    if (!apelidoLimpo) return
    const controlador = new AbortController()
    let ativo = true

    async function buscar() {
      try {
        const resposta = await fetch('/api/publico/avaliacao/contexto', {
          method: 'POST',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apelido: apelidoLimpo }),
          signal: controlador.signal,
        })

        if (!ativo || controlador.signal.aborted) return

        if (resposta.status === 404) {
          setEstado({ tipo: 'nao_encontrado' })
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

        const dados = (await resposta.json()) as { avaliacao?: ConteudoAvaliacaoPublicaDto }
        if (dados.avaliacao) {
          setEstado({ tipo: 'pronto', conteudo: dados.avaliacao })
          return
        }
        setEstado({ tipo: 'nao_encontrado' })
      } catch {
        if (!ativo || controlador.signal.aborted) return
        setEstado({ tipo: 'erro' })
      }
    }

    void buscar()
    return () => {
      ativo = false
      controlador.abort()
    }
  }, [apelidoLimpo, tentativa])

  function tentarNovamente() {
    setEstado({ tipo: 'carregando' })
    setTentativa((atual) => atual + 1)
  }

  if (estado.tipo === 'carregando') {
    return (
      <Card aria-busy="true" aria-label="Carregando página de avaliação" className="min-w-0">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'nao_encontrado') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-3 pt-6">
          <h1 className="text-2xl font-semibold text-foreground">
            Página de avaliação não encontrada
          </h1>
          <p className="text-sm text-muted-foreground">
            Confira o endereço informado ou peça um novo link de avaliação.
          </p>
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'limite') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-3 pt-6">
          <h1 className="text-2xl font-semibold text-foreground">Muitas tentativas</h1>
          <p className="text-sm text-muted-foreground">
            Aguarde um minuto antes de tentar abrir esta página novamente.
          </p>
        </CardContent>
      </Card>
    )
  }

  if (estado.tipo === 'erro') {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="flex flex-col gap-4 pt-6">
          <h1 className="text-2xl font-semibold text-foreground">
            Não foi possível abrir a página de avaliação
          </h1>
          <p className="text-sm text-muted-foreground">
            Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.
          </p>
          <div>
            <Button type="button" className="min-h-11" onClick={tentarNovamente}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <TelaAvaliacaoPublica
      modo="geral"
      apelido={apelidoLimpo}
      conteudo={estado.conteudo}
      aoIndisponivel={() => setEstado({ tipo: 'nao_encontrado' })}
    />
  )
}

export default TelaAvaliacaoGeral
