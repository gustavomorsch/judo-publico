import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { resumirCriterio, type CriterioDoNivelDto, type CriterioNivelDto } from '@/lib/elegibilidade'
import type { NivelDto } from '@/lib/niveis'
import type { EspacoUsuario } from './espacos-api'
import { requisitarGraduacao } from './graduacao'
import { useTermos } from './use-termos'

export async function listarCriteriosApi(signal?: AbortSignal): Promise<CriterioDoNivelDto[]> {
  return (await requisitarGraduacao<{ criterios?: CriterioDoNivelDto[] }>('/api/niveis/criterios', { signal })).criterios ?? []
}

export const chaveCriterios = (espacoId: string) => ['niveis', espacoId, 'criterios'] as const

const CAMPOS = [
  { chave: 'mesesMinimos', min: 0, max: 120, obrigatorio: true },
  { chave: 'frequenciaMinima', min: 0, max: 100, obrigatorio: true },
  { chave: 'periodoFrequenciaMeses', min: 1, max: 24, obrigatorio: true },
  { chave: 'idadeMinima', min: 1, max: 100, obrigatorio: false },
] as const satisfies ReadonlyArray<{ chave: keyof CriterioNivelDto; min: number; max: number; obrigatorio: boolean }>

type ValoresCriterio = Record<keyof CriterioNivelDto, string>

function FormularioCriterio({
  espaco,
  nivel,
  atual,
  aoFechar,
}: {
  espaco: EspacoUsuario
  nivel: NivelDto
  atual: CriterioNivelDto | null
  aoFechar: (salvo: boolean) => void
}) {
  const { t } = useTermos(espaco)
  const queryClient = useQueryClient()
  const id = useId()
  const [valores, setValores] = useState<ValoresCriterio>({
    mesesMinimos: atual ? String(atual.mesesMinimos) : '',
    frequenciaMinima: atual ? String(atual.frequenciaMinima) : '',
    periodoFrequenciaMeses: atual ? String(atual.periodoFrequenciaMeses) : '',
    idadeMinima: atual?.idadeMinima ? String(atual.idadeMinima) : '',
  })
  const rotulos: Record<keyof CriterioNivelDto, string> = {
    mesesMinimos: `Tempo mínimo de ${t('nivel')} (meses)`,
    frequenciaMinima: 'Frequência mínima (%)',
    periodoFrequenciaMeses: 'Período da frequência (meses)',
    idadeMinima: 'Idade mínima (anos, opcional)',
  }
  const salvar = useMutation({
    mutationFn: (criterio: CriterioNivelDto) =>
      requisitarGraduacao<{ criterio: CriterioDoNivelDto }>(`/api/niveis/${encodeURIComponent(nivel.id)}/criterio`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(criterio),
      }),
    onSuccess: async ({ criterio }) => {
      queryClient.setQueryData<CriterioDoNivelDto[]>(chaveCriterios(espaco.id), (lista) =>
        lista?.map((item) => (item.nivelId === criterio.nivelId ? criterio : item)),
      )
      await queryClient.invalidateQueries({ queryKey: ['elegibilidade', espaco.id] })
      aoFechar(true)
    },
  })
  return (
    <form
      aria-label={`Critério de ${nivel.nome}`}
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(evento) => {
        evento.preventDefault()
        if (salvar.isPending) return
        salvar.mutate({
          mesesMinimos: Number(valores.mesesMinimos),
          frequenciaMinima: Number(valores.frequenciaMinima),
          periodoFrequenciaMeses: Number(valores.periodoFrequenciaMeses),
          idadeMinima: valores.idadeMinima === '' ? null : Number(valores.idadeMinima),
        })
      }}
    >
      {CAMPOS.map((campo) => (
        <div key={campo.chave} className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={`${id}-${campo.chave}`}>{rotulos[campo.chave]}</Label>
          <Input
            id={`${id}-${campo.chave}`}
            type="number"
            inputMode="numeric"
            step={1}
            min={campo.min}
            max={campo.max}
            required={campo.obrigatorio}
            disabled={salvar.isPending}
            value={valores[campo.chave]}
            onChange={(evento) => setValores((v) => ({ ...v, [campo.chave]: evento.target.value }))}
            className="min-h-11 min-w-0 max-w-full"
          />
        </div>
      ))}
      {salvar.isError ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {salvar.error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-auto min-h-11 max-w-full whitespace-normal" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando...' : 'Salvar critério'}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={salvar.isPending} onClick={() => aoFechar(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}

// Critério para a avaliação seguinte, dentro de cada nível em Configurações (NIV.3).
export function CriterioDoNivel({
  espaco,
  nivel,
  criterio,
  aoSalvar,
}: {
  espaco: EspacoUsuario
  nivel: NivelDto
  criterio: CriterioDoNivelDto
  aoSalvar: (mensagem: string) => void
}) {
  const { t } = useTermos(espaco)
  const [editando, setEditando] = useState(false)
  if (editando) {
    return (
      <FormularioCriterio
        espaco={espaco}
        nivel={nivel}
        atual={criterio.criterio}
        aoFechar={(salvo) => {
          setEditando(false)
          if (salvo) aoSalvar(`Critério de ${nivel.nome} salvo.`)
        }}
      />
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground wrap-anywhere">
        Critério para {t('avaliacao_progressao')}:{' '}
        {criterio.criterio ? resumirCriterio(criterio.criterio, t) : 'sem critério definido'}.
      </p>
      {criterio.inicial ? (
        <p className="self-start rounded bg-warning/20 px-2 py-0.5 text-xs font-medium text-foreground">
          Valor inicial, a conferir
        </p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-11 max-w-full whitespace-normal"
          aria-label={`${criterio.inicial ? 'Conferir' : 'Mudar'} critério de ${nivel.nome}`}
          onClick={() => setEditando(true)}
        >
          {criterio.inicial ? 'Conferir critério' : 'Mudar critério'}
        </Button>
      </div>
    </div>
  )
}
