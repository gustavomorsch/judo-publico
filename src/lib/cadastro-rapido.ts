// Tipos compartilhados do cadastro rápido (PES.4), usados pelo servidor e pela tela.
import type { TipoRelacao } from '../pacotes/tipos.ts'
import type { AvisoCapacidadeVinculo, VinculoComContextoDto } from './vinculos.ts'

export interface DependenteResponsavelDto {
  id: string
  nome: string
  tipo: TipoRelacao
}

export interface ResponsavelPorTelefoneDto {
  id: string
  nome: string
  dependentes: DependenteResponsavelDto[]
}

export interface CadastroRapidoDto {
  pessoa: { id: string; nome: string }
  responsavel: { id: string; nome: string; criado: boolean }
  vinculo: VinculoComContextoDto
  avisoCapacidade: AvisoCapacidadeVinculo
  presencaLigadaId?: string
  oportunidadeId?: string
}

// Idade em anos completos numa data local (AAAA-MM-DD), para ordenar os grupos compatíveis primeiro.
export function calcularIdadeEmAnos(dataNascimento: string, hoje: string): number | null {
  const nascimento = dataNascimento.split('-').map(Number)
  const referencia = hoje.split('-').map(Number)
  if (nascimento.length !== 3 || referencia.length !== 3 || nascimento.some(Number.isNaN) || referencia.some(Number.isNaN)) {
    return null
  }
  const [anoN, mesN, diaN] = nascimento as [number, number, number]
  const [anoH, mesH, diaH] = referencia as [number, number, number]
  let idade = anoH - anoN
  if (mesH < mesN || (mesH === mesN && diaH < diaN)) idade -= 1
  return idade < 0 ? null : idade
}

// Grupo é compatível quando a idade cabe na faixa (limites ausentes não restringem).
export function grupoCompativelComIdade(
  grupo: { idadeMin: number | null; idadeMax: number | null },
  idade: number | null,
): boolean {
  if (idade === null) return false
  if (grupo.idadeMin !== null && idade < grupo.idadeMin) return false
  if (grupo.idadeMax !== null && idade > grupo.idadeMax) return false
  return true
}

// Compatíveis com a idade primeiro (critério 4); dentro de cada parte, a ordem recebida é mantida.
export function ordenarGruposPorIdade<T extends { idadeMin: number | null; idadeMax: number | null }>(
  grupos: readonly T[],
  idade: number | null,
): Array<T & { compativel: boolean }> {
  const marcados = grupos.map((grupo) => ({ ...grupo, compativel: grupoCompativelComIdade(grupo, idade) }))
  return [...marcados.filter((g) => g.compativel), ...marcados.filter((g) => !g.compativel)]
}
