import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { esquemaRegrasMensagens, type RegrasMensagens } from '@/lib/regras-mensagens'

const horario = (minutos: number) => `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`
const minutos = (hora: string) => Number(hora.split(':')[0]) * 60 + Number(hora.split(':')[1])
async function requisitar(regras?: RegrasMensagens) {
  const resposta = await fetch('/api/comunicacao/regras-envio', {
    credentials: 'same-origin', method: regras ? 'PUT' : 'GET',
    ...(regras ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(regras) } : {}),
  })
  const dados = await resposta.json() as { regras?: RegrasMensagens; error?: { message: string } }
  if (!resposta.ok) throw new Error(dados.error?.message ?? 'Não foi possível carregar as regras.')
  return dados.regras ?? null
}
function Formulario({ regras, aoSalvar }: { regras: RegrasMensagens; aoSalvar: (r: RegrasMensagens) => Promise<unknown> }) {
  const [inicio, setInicio] = useState(horario(regras.silencioInicio))
  const [fim, setFim] = useState(horario(regras.silencioFim))
  const [limite, setLimite] = useState(String(regras.limiteSemanalMensagens))
  const [aviso, setAviso] = useState('')
  const salvar = useMutation({ mutationFn: async () => {
    const validado = esquemaRegrasMensagens.safeParse({ silencioInicio: minutos(inicio), silencioFim: minutos(fim), limiteSemanalMensagens: Number(limite) })
    if (!validado.success) throw new Error(validado.error.issues[0]?.message ?? 'Verifique os dados.')
    await aoSalvar(validado.data)
  }, onSuccess: () => setAviso('Regras de envio salvas.'), onMutate: () => setAviso('') })
  return <form className="flex min-w-0 flex-col gap-3" onSubmit={(e) => { e.preventDefault(); salvar.mutate() }}>
    <p className="text-sm text-muted-foreground">Horários no fuso da escola. O limite soma mensagens de todas as áreas, de segunda a domingo.</p>
    <Label htmlFor="silencio-inicio">Início do silêncio</Label>
    <Input id="silencio-inicio" type="time" required value={inicio} onChange={(e) => setInicio(e.target.value)} />
    <Label htmlFor="silencio-fim">Fim do silêncio</Label>
    <Input id="silencio-fim" type="time" required value={fim} onChange={(e) => setFim(e.target.value)} />
    <Label htmlFor="limite-semanal">Limite semanal por pessoa</Label>
    <Input id="limite-semanal" type="number" min={1} max={100} required value={limite} onChange={(e) => setLimite(e.target.value)} />
    {salvar.isError && <p role="alert">{salvar.error.message}</p>}
    {aviso && <p role="status">{aviso}</p>}
    <Button type="submit" disabled={salvar.isPending}>{salvar.isPending ? 'Salvando regras...' : 'Salvar regras de envio'}</Button>
  </form>
}
export function ConfiguracoesRegrasMensagens({ espacoId }: { espacoId: string }) {
  const cliente = useQueryClient()
  const chave = ['regras-mensagens', espacoId]
  const consulta = useQuery({ queryKey: chave, queryFn: () => requisitar() })
  return <section className="min-w-0 rounded-lg border p-4" aria-label="Regras de envio">
    <h2 className="mb-3 text-lg font-semibold">Regras de envio</h2>
    {consulta.isPending ? <p role="status">Carregando regras...</p>
      : consulta.isError ? <div role="alert"><p>{consulta.error.message}</p><Button onClick={() => void consulta.refetch()}>Tentar carregar regras novamente</Button></div>
      : !consulta.data ? <p>Nenhuma regra disponível para este espaço.</p>
      : <Formulario key={espacoId} regras={consulta.data} aoSalvar={async (r) => {
        const salvas = await requisitar(r)
        cliente.setQueryData(chave, salvas)
      }} />}
  </section>
}
