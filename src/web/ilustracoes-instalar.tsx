// Ilustrações esquemáticas próprias em SVG para o guia de instalação no Safari do iPhone (NUC.16).
// Carregadas apenas no chunk lazy de /instalar, sem imagens externas nem ícones copiados.

export function IlustracaoCompartilharIos() {
  return (
    <svg
      role="img"
      aria-label="Ilustração do botão Compartilhar na barra inferior do navegador, com um quadrado e uma seta apontando para cima"
      viewBox="0 0 280 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="h-auto w-full max-w-xs rounded-md border border-border bg-secondary/40 text-foreground"
    >
      {/* Barra inferior esquemática do navegador */}
      <rect x="12" y="20" width="256" height="56" rx="12" className="fill-background stroke-border" strokeWidth="1.5" />
      {/* Setas de navegação esquemáticas à esquerda */}
      <path d="M44 48 L36 48 M40 43 L35 48 L40 53" className="stroke-muted-foreground" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M74 48 L82 48 M78 43 L83 48 L78 53" className="stroke-muted-foreground" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {/* Destaque no botão central Compartilhar */}
      <circle cx="140" cy="48" r="22" className="fill-primary/15 stroke-primary" strokeWidth="2" />
      <rect x="131" y="45" width="18" height="14" rx="2.5" className="stroke-primary" strokeWidth="2" />
      <path d="M140 51 V36" className="stroke-primary" strokeWidth="2" strokeLinecap="round" />
      <path d="M135 41 L140 35 L145 41" className="stroke-primary" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {/* Controles esquemáticos à direita */}
      <rect x="196" y="41" width="16" height="14" rx="2" className="stroke-muted-foreground" strokeWidth="1.75" />
      <rect x="230" y="40" width="14" height="14" rx="2" className="stroke-muted-foreground" strokeWidth="1.75" />
      <rect x="234" y="44" width="14" height="14" rx="2" className="fill-background stroke-muted-foreground" strokeWidth="1.75" />
    </svg>
  )
}

export function IlustracaoAdicionarTelaInicialIos() {
  return (
    <svg
      role="img"
      aria-label="Ilustração da opção Adicionar à Tela de Início na lista do menu, com um quadrado contendo o sinal de mais"
      viewBox="0 0 280 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="h-auto w-full max-w-xs rounded-md border border-border bg-secondary/40 text-foreground"
    >
      {/* Linha superior esquemática discreta */}
      <rect x="16" y="10" width="248" height="18" rx="6" className="fill-background/70 stroke-border" strokeWidth="1" />
      <rect x="28" y="17" width="92" height="4" rx="2" className="fill-muted-foreground/40" />
      {/* Item em destaque: Adicionar à Tela de Início */}
      <rect x="16" y="34" width="248" height="48" rx="10" className="fill-background stroke-primary" strokeWidth="2" />
      <rect x="28" y="45" width="26" height="26" rx="6" className="fill-primary/15 stroke-primary" strokeWidth="2" />
      <path d="M41 52 V64 M35 58 H47" className="stroke-primary" strokeWidth="2" strokeLinecap="round" />
      <text
        x="66"
        y="63"
        className="fill-foreground"
        fontSize="13"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar à Tela de Início
      </text>
    </svg>
  )
}

export function IlustracaoConfirmarAdicionarIos() {
  return (
    <svg
      role="img"
      aria-label="Ilustração do topo da tela de confirmação com o botão Adicionar destacado no canto superior direito"
      viewBox="0 0 280 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="h-auto w-full max-w-xs rounded-md border border-border bg-secondary/40 text-foreground"
    >
      {/* Cartão superior esquemático */}
      <rect x="12" y="12" width="256" height="72" rx="12" className="fill-background stroke-border" strokeWidth="1.5" />
      <text
        x="26"
        y="36"
        className="fill-muted-foreground"
        fontSize="11"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Cancelar
      </text>
      {/* Botão Adicionar destacado */}
      <rect x="182" y="20" width="76" height="26" rx="8" className="fill-primary/15 stroke-primary" strokeWidth="2" />
      <text
        x="220"
        y="37"
        textAnchor="middle"
        className="fill-primary"
        fontSize="12"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar
      </text>
      {/* Prévia esquemática do ícone do app */}
      <rect x="26" y="54" width="22" height="22" rx="5" className="fill-primary" />
      <rect x="58" y="58" width="96" height="6" rx="3" className="fill-foreground/70" />
      <rect x="58" y="68" width="68" height="4" rx="2" className="fill-muted-foreground/50" />
    </svg>
  )
}
