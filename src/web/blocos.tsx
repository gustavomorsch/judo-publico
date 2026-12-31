import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { PapelMembro } from '@/blocos/nucleo'
import { obterRotuloBloco, type FuncaoTradutorTermos } from '@/lib/dicionario'
import { BLOCOS, type BlocoId, type TermoChave } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'
import { useBloco } from './use-bloco'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

export { obterRotuloBloco }

type RotaBloco = {
  caminho: string
  papelMinimo: PapelMembro
  tela:
    | 'demo-fila'
    | 'controle-blocos'
    | 'demo-operacao'
    | 'prova-papeis'
    | 'locais'
    | 'organizacoes'
    | 'demo-links'
    | 'demo-grupos'
    | 'demo-agenda'
    | 'demo-hoje'
    | 'membros'
    | 'configuracoes-nomes'
    | 'configuracoes-mensagens'
    | 'mensagens-enviar'
    | 'configuracoes-seguranca'
    | 'configuracoes-automacoes'
    | 'registro-automacoes'
    | 'aprovar'
    | 'acessos-rahz'
    | 'implantacao'
    | 'niveis'
    | 'graduacao'
    | 'montar-exame'
    | 'termos'
    | 'termos-pendentes'
    | 'grupos'
    | 'clientes'
    | 'equipe'
    | 'ofertas'
    | 'descontos'
    | 'cobrancas'
    | 'cobrancas-lembretes'
    | 'ferias-e-pausas'
    | 'calendario'
    | 'categorias'
    | 'contas-pagar'
    | 'painel-financeiro'
    | 'painel-clientes'
    | 'metas'
    | 'resumo-semana'
    | 'campanha-avaliacoes'
    | 'eventos'
    | 'interessados'
    | 'pendentes'
  demo?: boolean
  disponibilidade?: 'papeis'
} & (
  | { label: string; termoLabel?: undefined; termoPlural?: undefined; termoPrefixo?: undefined; sufixoDemo?: undefined }
  | { termoLabel: TermoChave; termoPlural?: boolean; termoPrefixo?: string; sufixoDemo?: boolean; label?: undefined }
)

// Blocos sem tela implementada não oferecem rotas fictícias.
export const REGISTRO_BLOCOS = {
  nucleo: { rotas: [
    { caminho: '/implantacao', label: 'Implantação', papelMinimo: 'dono', tela: 'implantacao' },
    { caminho: '/pendentes', label: 'Pendentes', papelMinimo: 'dono', tela: 'pendentes' },
    { caminho: '/metas', label: 'Metas', papelMinimo: 'dono', tela: 'metas' },
    { caminho: '/resumo/semana', label: 'Resumo da semana', papelMinimo: 'dono', tela: 'resumo-semana' },
    { caminho: '/eventos', termoLabel: 'evento', termoPlural: true, papelMinimo: 'equipe', tela: 'eventos' },
    { caminho: '/avaliacoes/campanha', label: 'Campanha de avaliações', papelMinimo: 'dono', tela: 'campanha-avaliacoes' },
    { caminho: '/mensagens', label: 'Mensagens a enviar', papelMinimo: 'dono', tela: 'mensagens-enviar' },
    { caminho: '/membros', label: 'Membros', papelMinimo: 'equipe', tela: 'membros' },
    { caminho: '/configuracoes/nomes', label: 'Configurações > Nomes', papelMinimo: 'dono', tela: 'configuracoes-nomes' },
    { caminho: '/configuracoes/mensagens', label: 'Configurações > Mensagens', papelMinimo: 'dono', tela: 'configuracoes-mensagens' },
    { caminho: '/configuracoes/seguranca', label: 'Configurações > Segurança', papelMinimo: 'dono', tela: 'configuracoes-seguranca' },
    { caminho: '/configuracoes/automacoes', label: 'Configurações > Automações', papelMinimo: 'dono', tela: 'configuracoes-automacoes' },
    { caminho: '/aprovar', label: 'Aprovar', papelMinimo: 'dono', tela: 'aprovar' },
    { caminho: '/configuracoes/automacoes/registro', label: 'Configurações > Automações > Registro', papelMinimo: 'dono', tela: 'registro-automacoes' },
    { caminho: '/configuracoes/acessos-rahz', label: 'Configurações > Acessos da Rahz', papelMinimo: 'dono', tela: 'acessos-rahz' },
    { caminho: '/nucleo/blocos', label: 'Blocos do espaço', papelMinimo: 'rahz', tela: 'controle-blocos' },
    { caminho: '/demo/hoje', label: 'Prova do Hoje', papelMinimo: 'equipe', demo: true, tela: 'demo-hoje' },
    { caminho: '/demo/operacao', label: 'Prova de operação', papelMinimo: 'rahz', tela: 'demo-operacao' },
    { caminho: '/demo/links', label: 'Links de demonstração', papelMinimo: 'dono', demo: true, tela: 'demo-links' },
    { caminho: '/teste/papeis/dono', label: 'Prova de acesso do dono', papelMinimo: 'dono', tela: 'prova-papeis', disponibilidade: 'papeis' },
  ] },
  pessoas: { rotas: [
    { caminho: '/clientes', termoLabel: 'cliente', termoPlural: true, papelMinimo: 'equipe', tela: 'clientes' },
    { caminho: '/interessados', termoLabel: 'oportunidade', termoPlural: true, papelMinimo: 'dono', tela: 'interessados' },
    { caminho: '/painel/clientes', termoLabel: 'cliente', termoPlural: true, termoPrefixo: 'Painel de', papelMinimo: 'dono', tela: 'painel-clientes' },
    { caminho: '/organizacoes', termoLabel: 'organizacao', termoPlural: true, papelMinimo: 'dono', tela: 'organizacoes' },
  ] },
  agenda: { rotas: [
    { caminho: '/locais', label: 'Locais', papelMinimo: 'equipe', tela: 'locais' },
    { caminho: '/grupos', termoLabel: 'grupo', termoPlural: true, papelMinimo: 'equipe', tela: 'grupos' },
    { caminho: '/demo/grupos', termoLabel: 'grupo', termoPlural: true, sufixoDemo: true, papelMinimo: 'dono', demo: true, tela: 'demo-grupos' },
    { caminho: '/demo/agenda', label: 'Agenda (demonstração)', papelMinimo: 'equipe', demo: true, tela: 'demo-agenda' },
    { caminho: '/configuracoes/calendario', label: 'Configurações > Calendário', papelMinimo: 'dono', tela: 'calendario' },
  ] },
  // As telas importam só este registro, nunca o index.ts do bloco (que leva tabela e serviço do servidor).
  presenca: { rotas: [
    { caminho: '/demo/presenca', termoLabel: 'presenca', papelMinimo: 'rahz', demo: true, tela: 'demo-fila' },
    { caminho: '/demo/fila', label: 'Demonstração da fila', papelMinimo: 'rahz', demo: true, tela: 'demo-fila' },
  ] },
  niveis: { rotas: [
    { caminho: '/graduacoes', label: 'Registrar graduação', papelMinimo: 'dono', tela: 'graduacao' },
    { caminho: '/graduacoes/montar-exame', termoLabel: 'avaliacao_progressao', termoPrefixo: 'Montar', papelMinimo: 'equipe', tela: 'montar-exame' },
    { caminho: '/configuracoes/niveis', termoLabel: 'nivel', termoPlural: true, papelMinimo: 'dono', tela: 'niveis' },
  ] },
  documentos: { rotas: [
    { caminho: '/termos/pendentes', label: 'Termos pendentes', papelMinimo: 'dono', tela: 'termos-pendentes' },
    { caminho: '/configuracoes/termos', label: 'Configurações > Termos', papelMinimo: 'dono', tela: 'termos' },
  ] },
  equipe: { rotas: [
    { caminho: '/equipe', label: 'Equipe', papelMinimo: 'dono', tela: 'equipe' },
  ] },
  dinheiro: { rotas: [
    { caminho: '/painel/financeiro', label: 'Painel', papelMinimo: 'dono', tela: 'painel-financeiro' },
    { caminho: '/cobrancas', termoLabel: 'cobranca', termoPlural: true, papelMinimo: 'dono', tela: 'cobrancas' },
    { caminho: '/cobrancas/lembretes', label: 'Lembretes de hoje', papelMinimo: 'dono', tela: 'cobrancas-lembretes' },
    { caminho: '/contas', label: 'Contas a pagar', papelMinimo: 'dono', tela: 'contas-pagar' },
    { caminho: '/ofertas', termoLabel: 'oferta', termoPlural: true, papelMinimo: 'dono', tela: 'ofertas' },
    { caminho: '/configuracoes/categorias', label: 'Configurações > Categorias', papelMinimo: 'dono', tela: 'categorias' },
    { caminho: '/configuracoes/descontos', label: 'Configurações > Descontos', papelMinimo: 'dono', tela: 'descontos' },
    { caminho: '/configuracoes/ferias-e-pausas', label: 'Configurações > Férias e pausas', papelMinimo: 'dono', tela: 'ferias-e-pausas' },
  ] },
} as const satisfies Record<BlocoId, { rotas: readonly RotaBloco[] }>

type CaminhoRegistrado = (typeof REGISTRO_BLOCOS)[BlocoId]['rotas'][number]['caminho']

export const ROTAS_BLOCOS = BLOCOS.flatMap((bloco) => {
  const rotas: readonly (RotaBloco & { caminho: CaminhoRegistrado })[] = REGISTRO_BLOCOS[bloco].rotas
  return rotas.map((rota) => ({ ...rota, bloco }))
})

export type DefinicaoRotuloRota =
  | { label: string; termoLabel?: undefined; termoPlural?: undefined; termoPrefixo?: undefined }
  | { termoLabel: TermoChave; termoPlural?: boolean; termoPrefixo?: string; label?: undefined }

export function resolverNomeRotaBloco(
  rota: DefinicaoRotuloRota,
  t: FuncaoTradutorTermos,
): string {
  if (rota.termoPrefixo) return `${rota.termoPrefixo} ${t(rota.termoLabel, { plural: rota.termoPlural })}`
  return rota.termoLabel
    ? t(rota.termoLabel, { plural: rota.termoPlural, maiuscula: true })
    : rota.label
}

export function NavegacaoBlocos({ espaco, demoBlocos }: { espaco: EspacoUsuario; demoBlocos?: boolean }) {
  const { pode } = usePapel(espaco)
  const { ligado } = useBloco(espaco)
  const { t } = useTermos(espaco)
  const teste = useQuery({
    queryKey: ['teste-papeis', espaco.id], enabled: pode('dono'), retry: false,
    queryFn: async ({ signal }) => {
      const resposta = await fetch('/api/teste/papeis', { credentials: 'same-origin', signal })
      if (resposta.status === 404) return false
      if (!resposta.ok) throw new Error('Não foi possível verificar a disponibilidade do teste.')
      return (await resposta.json() as { disponivel?: boolean }).disponivel === true
    },
  })
  const rotas = ROTAS_BLOCOS.filter((rota) => pode(rota.papelMinimo)
    && (!rota.demo || demoBlocos === true)
    && (rota.bloco === 'nucleo' || ligado(rota.bloco))
    && (!rota.disponibilidade || teste.data === true))
  return <nav aria-label="Funções do espaço" className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-sm">
    {rotas.map((rota) => {
      const base = resolverNomeRotaBloco(rota, t)
      const texto = rota.sufixoDemo ? `${base} (demonstração)` : base
      return <Link key={rota.caminho} to={rota.caminho} className="inline-flex min-h-11 min-w-0 max-w-full items-center wrap-anywhere text-primary underline underline-offset-4">{texto}</Link>
    })}
  </nav>
}

export function GuardaBloco({ espaco, bloco, demoBlocos, demo = false, children }: {
  espaco: EspacoUsuario
  bloco: BlocoId
  demoBlocos?: boolean
  demo?: boolean
  children: ReactNode
}) {
  const { ligado } = useBloco(espaco)
  if ((demo && demoBlocos !== true) || !ligado(bloco)) {
    return <h1 className="text-2xl font-semibold">Página não encontrada</h1>
  }
  return <>{children}</>
}
