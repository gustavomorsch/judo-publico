import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { BLOCOS, type BlocoId } from '@/pacotes/tipos'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { alterarBlocoApi, chaveEspacoAtivo, type EspacoUsuario, type RespostaEspacoAtivo } from './espacos-api'
import { obterRotuloBloco } from './blocos'
import { useBloco } from './use-bloco'
import { useTermos } from './use-termos'

export function ControleBlocos({ espaco, aoAtualizar }: {
  espaco: EspacoUsuario
  aoAtualizar: (espaco: EspacoUsuario) => void
}) {
  const queryClient = useQueryClient()
  const { ligado } = useBloco(espaco)
  const { t } = useTermos(espaco)
  const [confirmacao, setConfirmacao] = useState('')
  const montado = useRef(false)
  useEffect(() => {
    montado.current = true
    return () => { montado.current = false }
  }, [])
  const mutacao = useMutation({
    mutationFn: ({ bloco, ligar }: { bloco: BlocoId; ligar: boolean }) => alterarBlocoApi(bloco, ligar),
    onMutate: () => setConfirmacao(''),
    onSuccess: async (dados, { bloco, ligar }) => {
      // A resposta pode chegar depois da troca de espaço ou da revogação do papel.
      if (!montado.current) return
      // Não invalida dados restritos enquanto o contexto antigo ainda os autorizaria.
      await queryClient.cancelQueries({ queryKey: ['espaco-ativo'] })
      if (!montado.current) return
      const atualizado = { ...espaco, blocosLigados: dados.blocosLigados }
      queryClient.setQueriesData<RespostaEspacoAtivo>({ queryKey: ['espaco-ativo'] }, (anterior) =>
        anterior?.espaco.id === espaco.id ? { ...anterior, espaco: atualizado } : anterior)
      aoAtualizar(atualizado)
      const rotulo = obterRotuloBloco(bloco, t)
      setConfirmacao(`Bloco ${rotulo} ${ligar ? 'ligado' : 'desligado'}. Os dados foram preservados.`)
      await queryClient.invalidateQueries({ queryKey: chaveEspacoAtivo(espaco.id) })
    },
  })

  return <Card className="min-w-0 wrap-anywhere"><CardContent className="flex flex-col gap-4 pt-6">
    <h1 className="text-2xl font-semibold">Blocos do espaço</h1>
    <p className="text-sm text-muted-foreground">Ligue ou desligue blocos de {espaco.nome}. Desligar oculta o acesso, sem apagar dados.</p>
    {!espaco.blocosLigados ? <p className="text-sm text-warning">Configuração indisponível. Os blocos ficam bloqueados até serem configurados.</p> : null}
    {confirmacao ? <p role="status" className="text-sm text-success">{confirmacao}</p> : null}
    {mutacao.isError ? <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      <p>Não foi possível alterar o bloco. A configuração anterior foi mantida.</p>
      <Button variant="outline" className="min-h-11 self-start" onClick={() => mutacao.variables && mutacao.mutate(mutacao.variables)}>Tentar de novo</Button>
    </div> : null}
    <ul aria-label="Blocos disponíveis" className="flex flex-col gap-3">
      {BLOCOS.map((bloco) => {
        const rotulo = obterRotuloBloco(bloco, t)
        return <li key={bloco} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
          <span className="min-w-0 flex-1 wrap-anywhere">{rotulo}<span className="block text-sm text-muted-foreground">{bloco === 'nucleo' ? 'Obrigatório para administrar o espaço' : ligado(bloco) ? 'Ligado' : 'Desligado'}</span></span>
          <Button variant="outline" className="min-h-11 min-w-0 max-w-full shrink-0 whitespace-normal wrap-anywhere" disabled={bloco === 'nucleo' || mutacao.isPending}
            aria-label={bloco === 'nucleo' ? 'Núcleo obrigatório' : `${ligado(bloco) ? 'Desligar' : 'Ligar'} ${rotulo}`}
            onClick={() => mutacao.mutate({ bloco, ligar: !ligado(bloco) })}>
            {bloco === 'nucleo' ? 'Obrigatório' : mutacao.isPending && mutacao.variables.bloco === bloco ? 'Salvando...' : ligado(bloco) ? 'Desligar' : 'Ligar'}
          </Button>
        </li>
      })}
    </ul>
  </CardContent></Card>
}

export default ControleBlocos
