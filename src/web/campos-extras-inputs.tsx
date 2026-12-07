import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { CampoExtraDefinicao, ValoresCamposExtras } from '@/lib/campos-extras'

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function inicializarRascunhoCamposExtras(
  definicoes: readonly CampoExtraDefinicao[],
  valores: ValoresCamposExtras | undefined,
): Record<string, string> {
  const rascunho: Record<string, string> = {}
  for (const def of definicoes) {
    const valor = valores?.[def.chave]
    rascunho[def.chave] = valor === undefined ? '' : String(valor)
  }
  return rascunho
}

export function montarPayloadCamposExtras(
  definicoes: readonly CampoExtraDefinicao[],
  rascunho: Record<string, string>,
  opcoes: { incluirVaziosComoNull: boolean },
):
  | { ok: true; payload: Record<string, string | number | null> }
  | { ok: false; erros: Record<string, string>; primeiraChave: string } {
  const payload: Record<string, string | number | null> = {}
  const erros: Record<string, string> = {}
  let primeiraChave: string | null = null

  for (const def of definicoes) {
    const bruto = rascunho[def.chave] ?? ''
    const limpo = bruto.trim()

    if (!limpo) {
      if (opcoes.incluirVaziosComoNull) payload[def.chave] = null
      continue
    }

    if (def.tipo === 'numero') {
      const numero = Number(limpo.replace(',', '.'))
      if (!Number.isFinite(numero)) {
        erros[def.chave] = 'Informe um número válido.'
        primeiraChave ??= def.chave
        continue
      }
      payload[def.chave] = numero
      continue
    }

    payload[def.chave] = limpo
  }

  if (primeiraChave !== null) {
    return { ok: false, erros, primeiraChave }
  }
  return { ok: true, payload }
}

interface CamposExtrasInputsProps {
  definicoes: readonly CampoExtraDefinicao[]
  valores: Record<string, string>
  erros?: Record<string, string>
  prefixoId: string
  desabilitado?: boolean
  aoMudar: (chave: string, valor: string) => void
  aoRegistrarRef?: (chave: string, elemento: HTMLElement | null) => void
}

export function CamposExtrasInputs({
  definicoes,
  valores,
  erros,
  prefixoId,
  desabilitado = false,
  aoMudar,
  aoRegistrarRef,
}: CamposExtrasInputsProps) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {definicoes.map((def) => {
        const id = `${prefixoId}-${def.chave}`
        const erroId = `${id}-erro`
        const erro = erros?.[def.chave]
        const valor = valores[def.chave] ?? ''

        return (
          <div key={def.chave} className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={id} className="wrap-anywhere">
              {def.rotulo}
            </Label>

            {def.tipo === 'lista' ? (
              <select
                id={id}
                ref={(el) => aoRegistrarRef?.(def.chave, el)}
                className={CLASSE_SELECT}
                value={valor}
                disabled={desabilitado}
                aria-invalid={Boolean(erro)}
                aria-describedby={erro ? erroId : undefined}
                onChange={(e) => aoMudar(def.chave, e.target.value)}
              >
                <option value="">Não informado</option>
                {def.opcoes.map((opcao) => (
                  <option key={opcao} value={opcao}>
                    {opcao}
                  </option>
                ))}
              </select>
            ) : def.tipo === 'data' ? (
              <Input
                id={id}
                ref={(el) => aoRegistrarRef?.(def.chave, el)}
                type="date"
                value={valor}
                disabled={desabilitado}
                aria-invalid={Boolean(erro)}
                aria-describedby={erro ? erroId : undefined}
                onChange={(e) => aoMudar(def.chave, e.target.value)}
              />
            ) : def.tipo === 'numero' ? (
              <Input
                id={id}
                ref={(el) => aoRegistrarRef?.(def.chave, el)}
                type="number"
                inputMode="decimal"
                step={def.inteiro ? '1' : 'any'}
                value={valor}
                disabled={desabilitado}
                aria-invalid={Boolean(erro)}
                aria-describedby={erro ? erroId : undefined}
                onChange={(e) => aoMudar(def.chave, e.target.value)}
              />
            ) : (
              <Input
                id={id}
                ref={(el) => aoRegistrarRef?.(def.chave, el)}
                type="text"
                autoComplete="off"
                value={valor}
                disabled={desabilitado}
                aria-invalid={Boolean(erro)}
                aria-describedby={erro ? erroId : undefined}
                onChange={(e) => aoMudar(def.chave, e.target.value)}
              />
            )}

            {erro ? (
              <p id={erroId} role="alert" className="text-sm text-destructive wrap-anywhere">
                {erro}
              </p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
