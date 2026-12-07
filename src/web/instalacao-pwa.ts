// Captura precoce do evento beforeinstallprompt e detecção de modo standalone (NUC.16).

export interface EventoInstalacaoPwa extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>
}

export interface EstadoInstalacaoPwa {
  temPromptInstalacao: boolean
  instaladoNestaSessao: boolean
  standalone: boolean
}

let promptDiferido: EventoInstalacaoPwa | null = null
let instaladoNestaSessao = false
let ouvintesRegistrados = false
const assinantes = new Set<() => void>()

export function ehModoStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  const porMedia =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  const porIos = (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  return porMedia || porIos
}

let snapshotAtual: EstadoInstalacaoPwa = {
  temPromptInstalacao: false,
  instaladoNestaSessao: false,
  standalone: false,
}

function atualizarSnapshot(): void {
  const proximo: EstadoInstalacaoPwa = {
    temPromptInstalacao: promptDiferido !== null,
    instaladoNestaSessao,
    standalone: ehModoStandalonePwa(),
  }
  if (
    proximo.temPromptInstalacao === snapshotAtual.temPromptInstalacao &&
    proximo.instaladoNestaSessao === snapshotAtual.instaladoNestaSessao &&
    proximo.standalone === snapshotAtual.standalone
  ) {
    return
  }
  snapshotAtual = proximo
  for (const ouvir of assinantes) {
    ouvir()
  }
}

function aoReceberBeforeInstallPrompt(evento: Event): void {
  const candidato = evento as Partial<EventoInstalacaoPwa>
  if (typeof candidato.prompt !== 'function') return
  evento.preventDefault()
  promptDiferido = candidato as EventoInstalacaoPwa
  atualizarSnapshot()
}

function aoReceberAppInstalled(): void {
  promptDiferido = null
  instaladoNestaSessao = true
  atualizarSnapshot()
}

function aoMudarDisplayMode(): void {
  atualizarSnapshot()
}

export function iniciarCapturaInstalacaoPwa(): void {
  if (typeof window === 'undefined') return
  atualizarSnapshot()
  if (ouvintesRegistrados) return
  ouvintesRegistrados = true
  window.addEventListener('beforeinstallprompt', aoReceberBeforeInstallPrompt)
  window.addEventListener('appinstalled', aoReceberAppInstalled)
  if (typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(display-mode: standalone)')
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', aoMudarDisplayMode)
    }
  }
}

export function obterEstadoInstalacaoPwa(): EstadoInstalacaoPwa {
  atualizarSnapshot()
  return snapshotAtual
}

export function assinarEstadoInstalacaoPwa(ouvir: () => void): () => void {
  iniciarCapturaInstalacaoPwa()
  assinantes.add(ouvir)
  return () => {
    assinantes.delete(ouvir)
  }
}

export function consumirPromptInstalacaoPwa(): EventoInstalacaoPwa | null {
  const atual = promptDiferido
  promptDiferido = null
  atualizarSnapshot()
  return atual
}

export function resetarEstadoInstalacaoPwa(): void {
  promptDiferido = null
  instaladoNestaSessao = false
  if (typeof window !== 'undefined' && ouvintesRegistrados) {
    window.removeEventListener('beforeinstallprompt', aoReceberBeforeInstallPrompt)
    window.removeEventListener('appinstalled', aoReceberAppInstalled)
    if (typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(display-mode: standalone)')
      if (typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', aoMudarDisplayMode)
      }
    }
    ouvintesRegistrados = false
  }
  snapshotAtual = {
    temPromptInstalacao: false,
    instaladoNestaSessao: false,
    standalone: ehModoStandalonePwa(),
  }
}
