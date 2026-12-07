import { TIPOS_ORGANIZACAO, type TipoOrganizacao } from '../pacotes/tipos.ts'

export { TIPOS_ORGANIZACAO, type TipoOrganizacao }

export const ROTULOS_TIPO_ORGANIZACAO: Readonly<Record<TipoOrganizacao, string>> = {
  parceira: 'Parceira',
  cliente: 'Cliente',
  outra: 'Outra',
}

export interface OrganizacaoResumoDto {
  id: string
  espacoId: string
  nome: string
  tipo: TipoOrganizacao
  observacao: string | null
  totalContatos: number
  criadoEm: string
  atualizadoEm: string
}

export interface ContatoOrganizacaoDto {
  id: string
  nome: string
  telefone: string | null
  email: string | null
  origem: string | null
  dataNascimento: string | null
  veioDe: string | null
}

export interface OrganizacaoDetalheDto {
  id: string
  espacoId: string
  nome: string
  tipo: TipoOrganizacao
  observacao: string | null
  criadoEm: string
  atualizadoEm: string
  contatos: ContatoOrganizacaoDto[]
}

export function gerarLinkWhatsApp(telefone?: string | null, mensagem?: string | null): string | null {
  if (!telefone) return null
  const digitos = telefone.replace(/\D/g, '')
  if (!digitos) return null
  const base = `https://wa.me/${digitos}`
  if (!mensagem) return base
  return `${base}?text=${encodeURIComponent(mensagem)}`
}
