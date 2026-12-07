import { z } from 'zod'
import { TIPOS_RELACAO } from '../pacotes/tipos.ts'
import { normalizarTelefoneE164 } from './telefone.ts'

export const LIMITE_ARQUIVO_IMPORTACAO = 5 * 1024 * 1024
export const LIMITE_LINHAS_IMPORTACAO = 1000
export const LIMITE_CONSULTA_IMPORTACAO = 10
export const CAMPOS_IMPORTACAO = ['nome', 'dataNascimento', 'grupo', 'nivel', 'responsavel', 'relacao', 'telefone', 'email', 'veioDe'] as const
export type CampoImportacao = typeof CAMPOS_IMPORTACAO[number]
const texto = z.string().max(1000)
export const esquemaLinhaImportacao = z.object({
  id: z.string().regex(/^\d{1,4}$/), nome: texto, dataNascimento: texto, grupo: texto, nivel: texto,
  responsavel: texto, relacao: texto, telefone: texto, email: texto, veioDe: texto,
}).strict()
export const esquemaLoteImportacao = z.object({ linhas: z.array(esquemaLinhaImportacao).min(1).max(LIMITE_CONSULTA_IMPORTACAO) }).strict()
export type LinhaImportacao = z.infer<typeof esquemaLinhaImportacao>
export interface OpcaoImportacao { id: string; nome: string }
export interface ExistenteImportacao extends OpcaoImportacao { telefone: string }
export interface ReferenciasImportacao { grupos: OpcaoImportacao[]; niveis: OpcaoImportacao[]; existentes: ExistenteImportacao[] }
export interface DecisaoImportacao {
  descartada?: boolean
  cadastro?: string
  mesmoResponsavel?: string
  grupoId?: string
  nivelId?: string
}
export function dataImportacaoValida(entrada: string): boolean {
  const iso = entrada.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < '1900-01-01' || iso > new Date().toISOString().slice(0, 10)) return false
  const data = new Date(`${iso}T00:00:00Z`)
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === iso
}

export function analisarImportacao(linhas: LinhaImportacao[], referencias: ReferenciasImportacao, decisoes: Record<string, DecisaoImportacao> = {}) {
  const indexar = (opcoes: OpcaoImportacao[]) => {
    const ids = new Set(opcoes.map((p) => p.id))
    const nomes = new Map<string, number>()
    for (const p of opcoes) {
      const nome = p.nome.trim().toLowerCase()
      nomes.set(nome, (nomes.get(nome) ?? 0) + 1)
    }
    return (nome: string, id?: string) => id ? ids.has(id) : nomes.get(nome.trim().toLowerCase()) === 1
  }
  const conflitosCadastro = obterConflitosCadastroImportacao(linhas, decisoes)
  const grupoExiste = indexar(referencias.grupos)
  const nivelExiste = indexar(referencias.niveis)
  const telefones = new Map(linhas.map((linha) => [linha.id, normalizarTelefoneE164(linha.telefone)]))
  const nomesPorTelefone = new Map<string, Set<string>>()
  for (const linha of linhas) {
    const telefone = telefones.get(linha.id)
    if (!telefone || decisoes[linha.id]?.descartada) continue
    const nomes = nomesPorTelefone.get(telefone) ?? new Set<string>()
    nomes.add(linha.nome.trim().toLowerCase())
    nomesPorTelefone.set(telefone, nomes)
  }
  return linhas.map((linha) => {
    const decisao = decisoes[linha.id] ?? {}
    const telefone = telefones.get(linha.id)
    const problemas: string[] = linha.telefone.trim() ? [] : ['sem_telefone']
    if (conflitosCadastro.has(linha.id)) problemas.push('cadastro_conflitante')
    if (telefone && (nomesPorTelefone.get(telefone)?.size ?? 0) > 1) {
      const alvo = linhas.find((outra) => outra.id === decisao.mesmoResponsavel && !decisoes[outra.id]?.descartada && telefones.get(outra.id) === telefone && outra.id !== linha.id)
      if (decisao.mesmoResponsavel !== 'separado' && !alvo) problemas.push('mesmo_responsavel')
    }
    const existentes = referencias.existentes.filter((p) => p.telefone === telefone)
    if (existentes.length && decisao.cadastro !== 'novo' && !existentes.some((p) => p.id === decisao.cadastro)) problemas.push('ja_cadastrado')
    if (linha.telefone.trim() && !telefone) problemas.push('telefone_invalido')
    if (!linha.nome.trim() || linha.nome.length > 200) problemas.push('nome_invalido')
    if (!linha.responsavel.trim() || linha.responsavel.length > 200) problemas.push('responsavel_invalido')
    if (linha.email && !z.email().max(254).safeParse(linha.email.trim()).success) problemas.push('email_invalido')
    if (linha.relacao.trim() && !(TIPOS_RELACAO as readonly string[]).includes(linha.relacao.trim())) problemas.push('relacao_invalida')
    if (linha.veioDe.length > 80) problemas.push('origem_invalida')
    if (linha.dataNascimento && !dataImportacaoValida(linha.dataNascimento)) problemas.push('data_invalida')
    if (!grupoExiste(linha.grupo, decisao.grupoId)) problemas.push('grupo_nao_encontrado')
    if ((linha.nivel || decisao.nivelId) && !nivelExiste(linha.nivel, decisao.nivelId)) problemas.push('nivel_nao_encontrado')
    return { linha, decisao, problemas, bloqueada: !decisao.descartada && problemas.length > 0, existentes }
  })
}


export const esquemaDecisaoImportacao = z.object({
  cadastro: z.union([z.literal('novo'), z.uuid()]).optional(),
  mesmoResponsavel: z.string().regex(/^(separado|\d{1,4})$/).optional(),
  grupoId: z.uuid().optional(), nivelId: z.uuid().optional(),
}).strict()
export const esquemaGravarImportacao = z.object({
  id: z.uuid(), espacoId: z.uuid(), arquivo: z.string().trim().min(1).max(255),
  total: z.number().int().min(1).max(1000), inicio: z.number().int().min(0).max(999),
  inicioEm: z.iso.date().optional(),
  linhas: z.array(z.object({ linha: esquemaLinhaImportacao, decisao: esquemaDecisaoImportacao }).strict()).min(1).max(50),
}).strict()
export type EntradaGravarImportacao = z.infer<typeof esquemaGravarImportacao>
export interface ResumoImportacao { total: number; processadas: number; clientes: number; responsaveis: number; matriculas: number }
export interface ResultadoGravarImportacao { id: string; concluida: boolean; resumo: ResumoImportacao }

// As escolhas de compartilhar responsável formam grupos explícitos, inclusive entre lotes.
function agruparResponsaveisImportacao(linhas: LinhaImportacao[], decisoes: Record<string, DecisaoImportacao>) {
  const aprovadas = linhas.filter((l) => !decisoes[l.id]?.descartada)
  const pais = new Map(aprovadas.map((l) => [l.id, l.id]))
  const telefones = new Map(aprovadas.map((l) => [l.id, normalizarTelefoneE164(l.telefone)]))
  const raiz = (id: string): string => { let atual = id; while (pais.get(atual) && pais.get(atual) !== atual) atual = pais.get(atual)!; return atual }
  for (const l of aprovadas) {
    const alvo = decisoes[l.id]?.mesmoResponsavel
    if (alvo && pais.has(alvo) && telefones.get(l.id) && telefones.get(l.id) === telefones.get(alvo)) {
      const a = raiz(l.id), b = raiz(alvo)
      pais.set(Number(a) < Number(b) ? b : a, Number(a) < Number(b) ? a : b)
    }
  }
  const cadastros = new Map<string, Set<string>>()
  for (const l of aprovadas) {
    const escolha = decisoes[l.id]?.cadastro
    const grupo = raiz(l.id)
    const escolhas = cadastros.get(grupo) ?? new Set<string>()
    if (escolha) escolhas.add(escolha)
    cadastros.set(grupo, escolhas)
  }
  return { aprovadas, raiz, cadastros }
}

export function obterConflitosCadastroImportacao(linhas: LinhaImportacao[], decisoes: Record<string, DecisaoImportacao>) {
  const { aprovadas, raiz, cadastros } = agruparResponsaveisImportacao(linhas, decisoes)
  return new Set(aprovadas.filter((l) => cadastros.get(raiz(l.id))!.size > 1).map((l) => l.id))
}

// A menor linha vai primeiro. Só uma escolha ausente pode herdar a decisão do grupo.
export function prepararGravacaoImportacao(linhas: LinhaImportacao[], decisoes: Record<string, DecisaoImportacao>) {
  const { aprovadas, raiz, cadastros } = agruparResponsaveisImportacao(linhas, decisoes)
  if ([...cadastros.values()].some((escolhas) => escolhas.size > 1)) throw new Error('Escolhas de cadastro conflitantes. Confira as linhas do mesmo responsável.')
  return aprovadas.sort((a, b) => Number(a.id) - Number(b.id)).map((linha) => {
    const { descartada: _descartada, ...decisao } = decisoes[linha.id] ?? {}
    void _descartada
    const alvo = raiz(linha.id)
    const cadastro = decisao.cadastro ?? [...cadastros.get(alvo)!][0]
    return { linha, decisao: { ...decisao, cadastro, mesmoResponsavel: alvo === linha.id ? 'separado' : alvo } }
  })
}
