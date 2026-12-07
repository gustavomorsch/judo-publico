import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { PapelMembro } from '@/blocos/nucleo'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'

export function GuardaPapel({ espaco, papelMinimo, children }: {
  espaco: EspacoUsuario; papelMinimo: PapelMembro; children: ReactNode
}) {
  const { pode } = usePapel(espaco)
  if (!pode(papelMinimo)) return (
    <Card><CardContent className="flex flex-col gap-4 pt-6">
      <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
      <Link to="/hoje" className="inline-flex min-h-11 items-center text-primary underline">Voltar para Hoje</Link>
    </CardContent></Card>
  )
  return <>{children}</>
}

function useDisponibilidadeTeste(espaco: EspacoUsuario, enabled = true) {
  return useQuery({
    queryKey: ['teste-papeis', espaco.id],
    enabled,
    retry: false,
    queryFn: async ({ signal }) => {
      const resposta = await fetch('/api/teste/papeis', { credentials: 'same-origin', signal })
      if (resposta.status === 404) return false
      if (!resposta.ok) throw new Error('Não foi possível verificar a disponibilidade do teste.')
      return (await resposta.json() as { disponivel?: boolean }).disponivel === true
    },
  })
}

export function NavegacaoPapeis({ espaco }: { espaco: EspacoUsuario }) {
  const { pode } = usePapel(espaco)
  const teste = useDisponibilidadeTeste(espaco, pode('dono'))
  return <nav aria-label="Funções do espaço" className="flex flex-col gap-2">
    {pode('rahz') ? <>
      <Link to="/demo/fila" className="inline-flex min-h-11 items-center text-primary underline">Demonstração da fila</Link>
      <Link to="/demo/operacao" className="inline-flex min-h-11 items-center text-primary underline">Prova de operação</Link>
    </> : null}
    {pode('dono') && teste.data === true ?
      <Link to="/teste/papeis/dono" className="inline-flex min-h-11 items-center text-primary underline">Prova de acesso do dono</Link> : null}
  </nav>
}

function CarregandoProva() {
  return <Card aria-busy="true" aria-label="Carregando prova de acesso"><CardContent className="flex flex-col gap-3 pt-6">
    <div className="h-7 w-40 max-w-full animate-pulse rounded bg-muted" />
    <div className="h-4 w-full animate-pulse rounded bg-muted" />
  </CardContent></Card>
}

function ErroProva({ tentar }: { tentar: () => void }) {
  return <Card><CardContent className="flex flex-col gap-4 pt-6">
    <h1 className="text-xl font-semibold">Não foi possível carregar a prova de acesso</h1>
    <Button onClick={tentar}>Tentar de novo</Button>
  </CardContent></Card>
}

// Este componente só é montado dentro da guarda, portanto a consulta não inicia na negação.
function DadosProvaDono({ espaco }: { espaco: EspacoUsuario }) {
  const consulta = useQuery({
    queryKey: ['prova-dono', espaco.id], retry: false,
    queryFn: async ({ signal }) => {
      const resposta = await fetch('/api/teste/papeis/dono', { credentials: 'same-origin', signal })
      if (resposta.status === 403) return { negado: true, mensagem: '' }
      if (resposta.status === 404) return { ausente: true, mensagem: '' }
      if (!resposta.ok) throw new Error('Não foi possível carregar a prova de acesso.')
      return await resposta.json() as { mensagem: string; negado?: boolean; ausente?: boolean }
    },
  })
  if (consulta.isPending) return <CarregandoProva />
  if (consulta.isError) return <ErroProva tentar={() => void consulta.refetch()} />
  if (consulta.data.negado) return <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
  if (consulta.data.ausente) return <h1 className="text-xl font-semibold">Página não encontrada</h1>
  return <Card><CardContent className="flex flex-col gap-4 pt-6">
    <h1 className="text-xl font-semibold">Prova de acesso do dono</h1>
    <p>{consulta.data.mensagem || 'Nenhum conteúdo de teste disponível.'}</p>
  </CardContent></Card>
}

export function ProvaPapeis({ espaco }: { espaco: EspacoUsuario }) {
  const teste = useDisponibilidadeTeste(espaco)
  if (teste.isPending) return <CarregandoProva />
  if (teste.isError) return <ErroProva tentar={() => void teste.refetch()} />
  if (!teste.data) return <h1 className="text-xl font-semibold">Página não encontrada</h1>
  return <GuardaPapel espaco={espaco} papelMinimo="dono"><DadosProvaDono espaco={espaco} /></GuardaPapel>
}
