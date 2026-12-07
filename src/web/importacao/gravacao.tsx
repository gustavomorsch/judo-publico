import { uuidv7 } from 'uuidv7'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { prepararGravacaoImportacao, type DecisaoImportacao, type EntradaGravarImportacao, type LinhaImportacao, type ResultadoGravarImportacao } from '@/lib/importacao'
import { useTermos } from '../use-termos'
import type { EspacoUsuario } from '../espacos-api'

export function GravacaoImportacao({ linhas, decisoes, bloqueada, arquivo, espaco, aoIniciar }: {
  linhas: LinhaImportacao[]; decisoes: Record<string, DecisaoImportacao>; bloqueada: boolean;
  arquivo: string; espaco?: EspacoUsuario; aoIniciar: (iniciada: boolean) => void;
}) {
  const { t } = useTermos(espaco)
  const cache = useQueryClient()
  const sessao = useRef<{ id: string; linhas: EntradaGravarImportacao['linhas']; inicioEm?: string } | null>(null)
  const trava = useRef(false)
  const controlador = useRef<AbortController | null>(null)
  useEffect(() => {
    const atual = new AbortController(); controlador.current = atual
    return () => atual.abort()
  }, [espaco?.id])
  const [inicioEm, setInicioEm] = useState('')
  const [resultado, setResultado] = useState<ResultadoGravarImportacao | null>(null)
  const [iniciada, setIniciada] = useState(false)
  const gravar = useMutation({ mutationFn: async () => {
    if (trava.current) return
    trava.current = true
    try {
      if (!sessao.current) sessao.current = { id: uuidv7(), linhas: prepararGravacaoImportacao(linhas, decisoes), inicioEm: inicioEm || undefined }
      const atual = sessao.current
      setIniciada(true); aoIniciar(true)
      let inicio = resultado?.resumo.processadas ?? 0
      while (inicio < atual.linhas.length) {
        const resposta = await fetch('/api/importacoes/gravar', { method: 'POST', credentials: 'same-origin', signal: controlador.current?.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: atual.id, espacoId: espaco?.id, arquivo, total: atual.linhas.length, inicio, inicioEm: atual.inicioEm, linhas: atual.linhas.slice(inicio, inicio + 50) }) })
        if (!resposta.ok) {
          // Uma recusa explícita no primeiro lote não confirmou nenhuma gravação.
          // Erro de rede/500 preserva a sessão, pois a resposta pode ter se perdido.
          if ((resposta.status === 400 || resposta.status === 409) && inicio === 0) {
            sessao.current = null; setIniciada(false); aoIniciar(false)
          }
          throw new Error('Falha na gravação')
        }
        const dados = await resposta.json() as ResultadoGravarImportacao
        setResultado(dados)
        inicio = dados.resumo.processadas
      }
      // As consultas de pessoas e ficha devem refletir os novos cadastros.
      await cache.invalidateQueries()
    } finally { trava.current = false }
  } })
  const total = linhas.filter((l) => !decisoes[l.id]?.descartada).length
  const processadas = resultado?.resumo.processadas ?? 0
  return <section aria-label="Gravar importação" className="min-w-0 space-y-3 break-words">
    {!iniciada && <label className="block">Início das matrículas (opcional)<input className="block max-w-full rounded-md border border-input bg-background p-2" id="inicio-matriculas-importacao" type="date" value={inicioEm} onChange={(e) => setInicioEm(e.target.value)} /><span className="text-sm text-muted-foreground">Se vazio, usa o dia de hoje no fuso do espaço.</span></label>}
    {iniciada && <><progress className="w-full accent-primary" aria-label="Progresso da importação" max={total} value={processadas} /><p role="status">{processadas.toLocaleString('pt-BR')} de {total.toLocaleString('pt-BR')} linhas gravadas.</p></>}
    {gravar.isError && <p role="alert">{iniciada ? 'Não foi possível confirmar este lote. Toque em Continuar para retomar sem duplicar os anteriores. Mantenha esta página aberta.' : 'O primeiro lote foi recusado. Confira as decisões e a data de início, seus dados continuam aqui.'}</p>}
    {resultado?.concluida ? <div role="status"><h2 className="font-semibold">Importação concluída</h2><p>{resultado.resumo.clientes.toLocaleString('pt-BR')} {t('cliente', { plural: resultado.resumo.clientes !== 1 })}, {resultado.resumo.responsaveis.toLocaleString('pt-BR')} {resultado.resumo.responsaveis === 1 ? 'responsável' : 'responsáveis'}, {resultado.resumo.matriculas.toLocaleString('pt-BR')} {resultado.resumo.matriculas === 1 ? 'matrícula' : 'matrículas'}</p><p>As linhas da planilha foram removidas do banco.</p></div>
      : <Button disabled={gravar.isPending || (!iniciada && (bloqueada || !total))} onClick={() => gravar.mutate()}>{gravar.isPending ? 'Gravando...' : iniciada ? 'Continuar' : 'Gravar'}</Button>}
  </section>
}
