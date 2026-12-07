import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { lerDiaLocal, type ItemFilaLocal } from './banco'
import {
  adicionarNaFila,
  descartarItensRecusadosEspaco,
  enviarFilaEspaco,
  resumirFilaLocal,
  type ResultadoEnvioFila,
  type ResumoFila,
} from './motor'

const RESUMO_INICIAL: ResumoFila = {
  pendentesEspaco: 0,
  pendentesOutroEspaco: 0,
  recusadosEspaco: 0,
  recusadosOutroEspaco: 0,
  totalNaoEnviadosUsuario: 0,
  temItemMaisDe24h: false,
  ultimoEnvioEm: null,
  proximaTentativaEm: null,
}

export interface ValorContextoFila {
  resumo: ResumoFila
  itensEspaco: ItemFilaLocal[]
  enviando: boolean
  adicionar: (tipo: string, dados: Record<string, unknown>) => Promise<ItemFilaLocal | null>
  adicionarEmLote: (tipo: string, itens: Array<Record<string, unknown>>) => Promise<ItemFilaLocal[]>
  enviarAgora: () => Promise<ResultadoEnvioFila | null>
  descartarRecusados: () => Promise<void>
  recarregarResumo: () => Promise<ItemFilaLocal[]>
}

const ContextoFila = createContext<ValorContextoFila>({
  resumo: RESUMO_INICIAL,
  itensEspaco: [],
  enviando: false,
  adicionar: async () => null,
  adicionarEmLote: async () => [],
  enviarAgora: async () => null,
  descartarRecusados: async () => undefined,
  recarregarResumo: async () => [],
})

interface PropsProvedorFila {
  usuarioId: string | null
  espacoId: string | null
  aoSessaoInvalida?: () => void
  aoEspacoDivergente?: () => void
  aoEnvioConcluido?: (resultado: ResultadoEnvioFila) => void
  children: ReactNode
}

export function ProvedorFila({
  usuarioId,
  espacoId,
  aoSessaoInvalida,
  aoEspacoDivergente,
  aoEnvioConcluido,
  children,
}: PropsProvedorFila) {
  useEffect(() => {
    if (!espacoId) return
    const expirar = () => { void lerDiaLocal(espacoId).catch(() => undefined) }
    expirar()
    const timer = setInterval(expirar, 30_000)
    document.addEventListener('visibilitychange', expirar)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', expirar) }
  }, [usuarioId, espacoId])

  const [resumo, setResumo] = useState<ResumoFila>(RESUMO_INICIAL)
  const [itensEspaco, setItensEspaco] = useState<ItemFilaLocal[]>([])
  const [enviando, setEnviando] = useState(false)
  const timerBackoff = useRef<ReturnType<typeof setTimeout> | null>(null)
  const montarRef = useRef(true)
  const reconexaoPendente = useRef(false)

  useEffect(() => {
    montarRef.current = true
    return () => {
      montarRef.current = false
      if (timerBackoff.current) {
        clearTimeout(timerBackoff.current)
        timerBackoff.current = null
      }
    }
  }, [])

  const recarregarResumo = useCallback(async (): Promise<ItemFilaLocal[]> => {
    if (!usuarioId) {
      if (montarRef.current) {
        setResumo(RESUMO_INICIAL)
        setItensEspaco([])
      }
      return []
    }
    const estado = await resumirFilaLocal({ usuarioId, espacoId })
    if (montarRef.current) {
      setResumo(estado.resumo)
      setItensEspaco(estado.itensEspaco)
    }
    return estado.itensEspaco
  }, [usuarioId, espacoId])

  const dispararEnvio = useCallback(
    async (forcarAgora: boolean): Promise<ResultadoEnvioFila | null> => {
      if (!usuarioId || !espacoId) return null
      if (typeof navigator !== 'undefined' && navigator.onLine === false && !forcarAgora) {
        await recarregarResumo()
        return null
      }

      if (montarRef.current) setEnviando(true)
      try {
        const resultado = await enviarFilaEspaco({
          usuarioId,
          espacoId,
          forcarAgora,
          aguardarTrava: forcarAgora,
        })
        await recarregarResumo()

        if (resultado.sessaoInvalida) {
          aoSessaoInvalida?.()
        } else if (resultado.espacoDivergente) {
          aoEspacoDivergente?.()
        } else if (resultado.aceitos > 0 || resultado.repetidos > 0 || resultado.recusados > 0) {
          aoEnvioConcluido?.(resultado)
        }
        return resultado
      } finally {
        if (montarRef.current) setEnviando(false)
      }
    },
    [usuarioId, espacoId, recarregarResumo, aoSessaoInvalida, aoEspacoDivergente, aoEnvioConcluido],
  )

  const adicionar = useCallback(
    async (tipo: string, dados: Record<string, unknown>): Promise<ItemFilaLocal | null> => {
      if (!usuarioId || !espacoId) return null
      const item = await adicionarNaFila({ tipo, espacoId, usuarioId, dados })
      await recarregarResumo()
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void dispararEnvio(false)
      }
      return item
    },
    [usuarioId, espacoId, recarregarResumo, dispararEnvio],
  )

  const adicionarEmLote = useCallback(
    async (tipo: string, itens: Array<Record<string, unknown>>): Promise<ItemFilaLocal[]> => {
      if (!usuarioId || !espacoId || itens.length === 0) return []
      const criados: ItemFilaLocal[] = []
      for (const dados of itens) {
        criados.push(await adicionarNaFila({ tipo, espacoId, usuarioId, dados }))
      }
      await recarregarResumo()
      return criados
    },
    [usuarioId, espacoId, recarregarResumo],
  )

  const enviarAgora = useCallback(() => dispararEnvio(true), [dispararEnvio])

  const descartarRecusados = useCallback(async () => {
    if (!usuarioId || !espacoId) return
    await descartarItensRecusadosEspaco(usuarioId, espacoId)
    await recarregarResumo()
  }, [usuarioId, espacoId, recarregarResumo])

  // Ao abrir o app ou trocar de usuário/espaço: carrega resumo e tenta enviar se houver sinal.
  useEffect(() => {
    void recarregarResumo().then(() => {
      if (usuarioId && espacoId && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const forcar = reconexaoPendente.current
        void dispararEnvio(forcar).then(() => { reconexaoPendente.current = false })
      }
    })
  }, [usuarioId, espacoId, recarregarResumo, dispararEnvio])

  // Gatilhos de evento online e retorno à aba (visibilitychange).
  useEffect(() => {
    if (typeof window === 'undefined') return

    const aoVoltarOnline = () => {
      // O evento pode chegar antes de a revalidação restaurar usuário e espaço.
      reconexaoPendente.current = true
      if (usuarioId && espacoId) {
        void dispararEnvio(true).then(() => { reconexaoPendente.current = false })
      }
    }
    const aoMudarVisibilidade = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void dispararEnvio(false)
      }
    }

    window.addEventListener('online', aoVoltarOnline)
    document.addEventListener('visibilitychange', aoMudarVisibilidade)
    return () => {
      window.removeEventListener('online', aoVoltarOnline)
      document.removeEventListener('visibilitychange', aoMudarVisibilidade)
    }
  }, [usuarioId, espacoId, dispararEnvio])

  // Timer único para próxima tentativa de backoff (sem laço apertado).
  useEffect(() => {
    if (timerBackoff.current) {
      clearTimeout(timerBackoff.current)
      timerBackoff.current = null
    }
    if (!usuarioId || !espacoId || resumo.pendentesEspaco === 0 || resumo.proximaTentativaEm === null) {
      return
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return
    }

    const espera = Math.max(resumo.proximaTentativaEm - Date.now(), 500)
    timerBackoff.current = setTimeout(() => {
      void dispararEnvio(false)
    }, espera)

    return () => {
      if (timerBackoff.current) {
        clearTimeout(timerBackoff.current)
        timerBackoff.current = null
      }
    }
  }, [usuarioId, espacoId, resumo.pendentesEspaco, resumo.proximaTentativaEm, dispararEnvio])

  return (
    <ContextoFila.Provider
      value={{
        resumo,
        itensEspaco,
        enviando,
        adicionar,
        adicionarEmLote,
        enviarAgora,
        descartarRecusados,
        recarregarResumo,
      }}
    >
      {children}
    </ContextoFila.Provider>
  )
}

export function useFila(): ValorContextoFila {
  return useContext(ContextoFila)
}
