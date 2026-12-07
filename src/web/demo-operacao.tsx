import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { EspacoUsuario } from './espacos-api'
import { capturarErroWeb, resolverAmbienteWeb } from './monitoramento'

export interface PropsTelaDemoOperacao {
  espaco: EspacoUsuario
  usuarioId?: string
  ambiente?: string
}

export function TelaDemoOperacao({ espaco, usuarioId, ambiente }: PropsTelaDemoOperacao) {
  const [estado, setEstado] = useState<string | null>(null)
  const [carregando, setCarregando] = useState(false)

  const ambienteAtual = ambiente ?? resolverAmbienteWeb()
  if (ambienteAtual === 'producao') {
    return <h1 className="text-2xl font-semibold">Página não encontrada</h1>
  }

  if (espaco.papel !== 'rahz') {
    return (
      <Card>
        <CardContent className="flex flex-col gap-3 pt-6">
          <ShieldAlert aria-hidden="true" className="size-8 text-destructive" />
          <h1 className="text-xl font-semibold">Acesso restrito a operadores</h1>
          <p className="text-sm text-muted-foreground">
            Esta tela de prova operacional está disponível apenas para o papel de operador da Rahz.
          </p>
        </CardContent>
      </Card>
    )
  }

  const dispararErroWeb = () => {
    capturarErroWeb(new Error('Erro controlado de prova nas telas.'), {
      codigo: 'ERRO_PROVA_WEB',
      rota: '/demo/operacao',
      espacoId: espaco.id,
      usuarioId,
    })
    setEstado('Erro controlado enviado pelo monitoramento das telas (sem dados pessoais).')
  }

  const dispararRotaProva = async (caminho: string, rotulo: string) => {
    setCarregando(true)
    setEstado(null)
    try {
      const resposta = await fetch(caminho, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      })
      setEstado(`${rotulo}: resposta HTTP ${resposta.status}.`)
    } catch {
      setEstado(`${rotulo}: não foi possível conectar ao servidor.`)
    } finally {
      setCarregando(false)
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Prova de avisos de operação</h1>
          <p className="text-sm text-muted-foreground">
            Mecanismos de prova disponíveis apenas fora de produção e para operador da Rahz.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Button type="button" variant="outline" onClick={dispararErroWeb} disabled={carregando}>
            Disparar erro de prova nas telas
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void dispararRotaProva('/api/admin/operacao/erro-teste', 'Erro de prova na API')}
            disabled={carregando}
          >
            Disparar erro de prova na API
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              void dispararRotaProva('/api/admin/operacao/erro-agendador-teste', 'Erro de prova no agendador')
            }
            disabled={carregando}
          >
            Disparar erro de prova no agendador
          </Button>
        </div>

        {estado ? (
          <p role="status" className="rounded-md border border-border bg-muted/50 p-3 text-sm text-foreground">
            {estado}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default TelaDemoOperacao
