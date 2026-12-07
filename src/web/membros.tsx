import { Card, CardContent } from '@/components/ui/card'
import { ROTULOS_PAPEL } from '@/lib/validacao-espaco'
import type { EspacoUsuario, MembroEspaco } from './espacos-api'

export function TelaMembros({
  espaco,
  membros,
}: {
  espaco: EspacoUsuario
  membros: MembroEspaco[]
}) {
  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Membros</h1>
          <p className="text-sm text-muted-foreground">
            Espaço ativo: <span className="font-medium text-foreground">{espaco.nome}</span> ({ROTULOS_PAPEL[espaco.papel]}).
          </p>
        </div>

        <section aria-label="Membros do espaço" className="flex flex-col gap-2 border-t border-border pt-4">
          <h2 className="text-sm font-semibold text-muted-foreground">Membros deste espaço</h2>
          {membros.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum membro encontrado neste espaço.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {membros.map((membro, indice) => (
                <li
                  key={`${membro.nome}-${membro.papel}-${indice}`}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
                >
                  <span className="min-w-0 flex-1 wrap-anywhere font-medium text-foreground">
                    {membro.nome}
                  </span>
                  <span className="shrink-0 text-muted-foreground">{ROTULOS_PAPEL[membro.papel]}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  )
}

export default TelaMembros
