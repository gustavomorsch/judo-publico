import { useQuery } from '@tanstack/react-query'
import { Check, CloudOff, Clock, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { useFila } from './fila'

export interface ItemDemoFila {
  codigo: string
  nome: string
}

// 10 nomes fictícios fixos no código da tela (nenhum dado real gravado no IndexedDB nem no banco).
export const NOMES_DEMO_FILA: ReadonlyArray<ItemDemoFila> = [
  { codigo: 'demo-01', nome: 'Lucas Oliveira' },
  { codigo: 'demo-02', nome: 'Sofia Mendes' },
  { codigo: 'demo-03', nome: 'Mateus Costa' },
  { codigo: 'demo-04', nome: 'Helena Duarte' },
  { codigo: 'demo-05', nome: 'Gabriel Rocha' },
  { codigo: 'demo-06', nome: 'Laura Almeida' },
  { codigo: 'demo-07', nome: 'Pedro Ribeiro' },
  { codigo: 'demo-08', nome: 'Manuela Nunes' },
  { codigo: 'demo-09', nome: 'Arthur Carvalho' },
  { codigo: 'demo-10', nome: 'Alice Teixeira' },
]

export const TIPO_DEMO_MARCACAO = 'demo-marcacao'

export interface MarcacaoDemoServidor {
  id: string
  itemCodigo: string
  marcado: boolean
  marcadoEm: string
}

export function chaveDemoMarcacoes(espacoId: string) {
  return ['demo-marcacoes', espacoId] as const
}

async function listarDemoMarcacoesApi(): Promise<MarcacaoDemoServidor[]> {
  let resposta: Response
  try {
    resposta = await fetch('/api/fila/demo-marcacao', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw new ErroApiAuth(resposta.status, 'INTERNAL', 'Não foi possível carregar as marcações salvas.')
  }

  const dados = (await resposta.json()) as { marcacoes: MarcacaoDemoServidor[] }
  return dados.marcacoes
}

export interface PropsTelaDemoFila {
  espaco: EspacoUsuario
  modoSemRede: boolean
}

export function TelaDemoFila({ espaco, modoSemRede }: PropsTelaDemoFila) {
  const { itensEspaco, adicionar } = useFila()

  const consulta = useQuery({
    queryKey: chaveDemoMarcacoes(espaco.id),
    queryFn: listarDemoMarcacoesApi,
    enabled: espaco.papel === 'rahz',
    retry: false,
    networkMode: 'always',
  })

  if (espaco.papel !== 'rahz') {
    return (
      <Card>
        <CardContent className="flex flex-col gap-3 pt-6">
          <ShieldAlert aria-hidden="true" className="size-8 text-destructive" />
          <h1 className="text-xl font-semibold">Acesso restrito a operadores</h1>
          <p className="text-sm text-muted-foreground">
            Esta tela de demonstração está disponível apenas para o papel de operador da Rahz.
          </p>
        </CardContent>
      </Card>
    )
  }

  const semSinalAgora =
    modoSemRede || (consulta.isError && consulta.error instanceof ErroSemRede)
  const erroRealServidor =
    consulta.isError && !(consulta.error instanceof ErroSemRede)

  const marcacoesSalvas = consulta.data ?? []
  const codigosNoBanco = new Set(marcacoesSalvas.map((m) => m.itemCodigo))
  const codigosPendentes = new Set(
    itensEspaco
      .filter((item) => item.tipo === TIPO_DEMO_MARCACAO && item.situacao === 'pendente')
      .map((item) => String(item.dados.itemCodigo ?? '')),
  )
  const codigosRecusados = new Set(
    itensEspaco
      .filter((item) => item.tipo === TIPO_DEMO_MARCACAO && item.situacao === 'recusado')
      .map((item) => String(item.dados.itemCodigo ?? '')),
  )

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Demonstração da fila</h1>
          <p className="text-sm text-muted-foreground">
            Toque nos nomes para registrar marcações com ou sem sinal. Salvas no banco:{' '}
            <span className="font-medium text-foreground">{marcacoesSalvas.length}</span>.
          </p>
        </div>

        {semSinalAgora ? (
          <p
            role="status"
            className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-foreground"
          >
            <CloudOff aria-hidden="true" className="size-4 shrink-0 text-warning" />
            <span>Sem sinal. As marcações ficam guardadas no celular até a conexão voltar.</span>
          </p>
        ) : null}

        {erroRealServidor ? (
          <div role="alert" className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            <p>Não foi possível carregar as marcações salvas no servidor.</p>
            <div>
              <Button variant="outline" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </div>
        ) : null}

        {consulta.isPending && !semSinalAgora ? (
          <div aria-busy="true" aria-label="Carregando lista de demonstração" className="flex flex-col gap-2">
            <div className="h-12 w-full animate-pulse rounded-md bg-muted" />
            <div className="h-12 w-full animate-pulse rounded-md bg-muted" />
            <div className="h-12 w-full animate-pulse rounded-md bg-muted" />
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {NOMES_DEMO_FILA.map((item) => {
              const noBanco = codigosNoBanco.has(item.codigo)
              const pendente = codigosPendentes.has(item.codigo)
              const recusado = codigosRecusados.has(item.codigo)

              return (
                <li key={item.codigo}>
                  <Button
                    type="button"
                    variant="outline"
                    className={`flex min-h-12 w-full items-center justify-between gap-2 px-4 py-3 text-left ${
                      noBanco || pendente ? 'bg-secondary text-secondary-foreground' : ''
                    }`}
                    onClick={() => {
                      void adicionar(TIPO_DEMO_MARCACAO, {
                        itemCodigo: item.codigo,
                        marcado: true,
                        marcadoEm: new Date().toISOString(),
                      })
                    }}
                  >
                    <span className="min-w-0 truncate font-medium text-foreground">{item.nome}</span>
                    {pendente ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-warning">
                        <Clock aria-hidden="true" className="size-4" />
                        Esperando envio
                      </span>
                    ) : recusado ? (
                      <span className="shrink-0 text-xs font-medium text-destructive">Recusado</span>
                    ) : noBanco ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-success">
                        <Check aria-hidden="true" className="size-4" />
                        Salvo no banco
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground">Marcar</span>
                    )}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export default TelaDemoFila
