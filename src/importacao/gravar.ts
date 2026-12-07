import { and, eq, sql } from 'drizzle-orm'
import { gruposParaGravacaoImportacao } from '../blocos/agenda/index.ts'
import { gravarNiveisImportacao, listarNiveisImportacao } from '../blocos/niveis/index.ts'
import { espacos, gerarId, importacoes } from '../blocos/nucleo/index.ts'
import { consultarContatosImportacao, gravarPessoasImportacao } from '../blocos/pessoas/index.ts'
import { analisarImportacao, obterConflitosCadastroImportacao, type EntradaGravarImportacao, type ResultadoGravarImportacao } from '../lib/importacao.ts'
import { normalizarTelefoneE164 } from '../lib/telefone.ts'
import { TIPOS_RELACAO, type TipoRelacao } from '../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'

type Gravada = EntradaGravarImportacao['linhas'][number] & { responsavelId: string }
export class ErroGravacaoImportacao extends Error {
  constructor(public status: 400 | 404 | 409, message: string) { super(message) }
}
function recusar(): never { throw new ErroGravacaoImportacao(409, 'Confira as decisões e referências da importação antes de continuar.') }

export async function gravarImportacao(tx: TransacaoNodePg, contexto: ContextoSessao, entrada: EntradaGravarImportacao): Promise<ResultadoGravarImportacao> {
  const filtro = and(eq(importacoes.espacoId, contexto.espacoId), eq(importacoes.id, entrada.id))
  // A chave global também impede reutilizar, por engano, a importação de outro espaço.
  await tx.insert(importacoes).values({ id: entrada.id, espacoId: contexto.espacoId, criadoPor: contexto.usuarioId, arquivo: entrada.arquivo,
    resumo: { total: entrada.total, processadas: 0, clientes: 0, responsaveis: 0, matriculas: 0 } }).onConflictDoNothing()
  const [registro] = await tx.select().from(importacoes).where(filtro).for('update')
  if (!registro) throw new ErroGravacaoImportacao(404, 'Importação não encontrada neste espaço.')
  const resumo = { total: registro.resumo.total ?? 0, processadas: registro.resumo.processadas ?? 0, clientes: registro.resumo.clientes ?? 0, responsaveis: registro.resumo.responsaveis ?? 0, matriculas: registro.resumo.matriculas ?? 0 }
  if (resumo.total !== entrada.total || registro.arquivo !== entrada.arquivo) recusar()
  if (entrada.inicio < resumo.processadas || registro.situacao === 'concluida') return { id: entrada.id, concluida: registro.situacao === 'concluida', resumo }
  if (entrada.inicio !== resumo.processadas || entrada.linhas.length !== Math.min(50, resumo.total - resumo.processadas)) recusar()
  const anteriores = registro.linhas as Gravada[]
  const ids = new Set(anteriores.map((r) => r.linha.id))
  for (const item of entrada.linhas) { if (ids.has(item.linha.id)) recusar(); ids.add(item.linha.id) }
  const grupos = await gruposParaGravacaoImportacao(tx, contexto.espacoId)
  const niveis = await listarNiveisImportacao(tx, contexto.espacoId)
  const telefones = [...new Set(entrada.linhas.map((r) => normalizarTelefoneE164(r.linha.telefone) ?? ''))]
  const existentes = await consultarContatosImportacao(tx, contexto.espacoId, telefones)
  const decisoes = Object.fromEntries([...anteriores, ...entrada.linhas].map((r) => [r.linha.id, r.decisao]))
  if (obterConflitosCadastroImportacao([...anteriores, ...entrada.linhas].map((r) => r.linha), decisoes).size) throw new ErroGravacaoImportacao(409, 'Escolhas de cadastro conflitantes para o mesmo responsável. Confira as decisões da prévia.')
  const analise = analisarImportacao(entrada.linhas.map((r) => r.linha), { grupos, niveis, existentes }, Object.fromEntries(entrada.linhas.map((r) => [r.linha.id, { ...r.decisao, mesmoResponsavel: 'separado' }])))
  if (analise.some((r) => r.bloqueada && !(r.problemas.every((p) => p === 'ja_cadastrado') && decisoes[r.linha.id]?.mesmoResponsavel && decisoes[r.linha.id]?.mesmoResponsavel !== 'separado'))) recusar()
  const [espaco] = await tx.select({ hoje: sql<string>`(${registro.criadoEm.toISOString()}::timestamptz at time zone ${espacos.fuso})::date::text` }).from(espacos).where(eq(espacos.id, contexto.espacoId))
  if (!espaco) recusar()
  const inicioEm = entrada.inicioEm ?? espaco.hoje
  const cadastros: Parameters<typeof gravarPessoasImportacao>[2]['cadastros'] = []
  const relacoes: Parameters<typeof gravarPessoasImportacao>[2]['relacoes'] = []
  const vinculos: Parameters<typeof gravarPessoasImportacao>[2]['vinculos'] = []
  const progressoes: Parameters<typeof gravarNiveisImportacao>[2] = []
  const gravadas = [...anteriores]
  const porId = new Map([...anteriores, ...entrada.linhas].map((r) => [r.linha.id, r]))
  const resolvidos = new Map(anteriores.map((r) => [r.linha.id, r.responsavelId]))
  const visitando = new Set<string>()
  function resolver(id: string): string {
    const pronto = resolvidos.get(id)
    if (pronto) return pronto
    const item = porId.get(id)
    if (!item || visitando.has(id)) recusar()
    visitando.add(id)
    const { linha, decisao } = item
    const alvo = decisao.mesmoResponsavel
    let responsavelId: string
    if (alvo && alvo !== 'separado') {
      const outro = porId.get(alvo)
      if (!outro || normalizarTelefoneE164(outro.linha.telefone) !== normalizarTelefoneE164(linha.telefone)) recusar()
      responsavelId = resolver(alvo)
      if (decisao.cadastro && decisao.cadastro !== 'novo' && decisao.cadastro !== responsavelId) recusar()
    } else if (decisao.cadastro && decisao.cadastro !== 'novo') {
      if (!existentes.some((p) => p.id === decisao.cadastro && p.telefone === normalizarTelefoneE164(linha.telefone))) recusar()
      responsavelId = decisao.cadastro
    } else {
      if (existentes.some((p) => p.telefone === normalizarTelefoneE164(linha.telefone)) && decisao.cadastro !== 'novo') recusar()
      responsavelId = gerarId()
      cadastros.push({ id: responsavelId, espacoId: contexto.espacoId, nome: linha.responsavel.trim(), telefone: normalizarTelefoneE164(linha.telefone), email: linha.email.trim().toLowerCase() || null, origem: 'importacao' })
      resumo.responsaveis++
    }
    resolvidos.set(id, responsavelId); visitando.delete(id)
    return responsavelId
  }
  for (const item of entrada.linhas) {
    const { linha } = item
    const decisao = decisoes[linha.id]!
    const responsavelId = resolver(linha.id)
    const grupo = grupos.find((g) => decisao.grupoId ? g.id === decisao.grupoId : g.nome.trim().toLowerCase() === linha.grupo.trim().toLowerCase())
    if (!grupo) recusar()
    if (inicioEm < grupo.inicioEm) throw new ErroGravacaoImportacao(400, 'O início da matrícula não pode ser anterior ao início do grupo.')
    const nivel = niveis.find((n) => decisao.nivelId ? n.id === decisao.nivelId : n.nome.trim().toLowerCase() === linha.nivel.trim().toLowerCase())
    const tipo = linha.relacao.trim() || 'responsavel_legal'
    if (!(TIPOS_RELACAO as readonly string[]).includes(tipo)) throw new ErroGravacaoImportacao(400, 'Informe uma relação válida: mae, pai, responsavel_legal, avo_f, avo_m ou outro.')
    const pessoaId = gerarId()
    cadastros.push({ id: pessoaId, espacoId: contexto.espacoId, nome: linha.nome.trim(), dataNascimento: linha.dataNascimento.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1') || null, veioDe: linha.veioDe.trim() || null, origem: 'importacao' })
    relacoes.push({ id: gerarId(), espacoId: contexto.espacoId, pessoaId, relacionadaId: responsavelId, tipo: tipo as TipoRelacao, contatoPrincipal: true })
    vinculos.push({ id: gerarId(), espacoId: contexto.espacoId, pessoaId, grupoId: grupo.id, localId: grupo.localId, inicioEm })
    if (nivel) progressoes.push({ id: gerarId(), espacoId: contexto.espacoId, pessoaId, nivelId: nivel.id, concedidaEm: espaco.hoje, concedidaPor: contexto.usuarioId, origem: 'importacao' })
    gravadas.push({ ...item, responsavelId })
  }
  await gravarPessoasImportacao(tx, contexto, { cadastros, relacoes, vinculos })
  await gravarNiveisImportacao(tx, contexto, progressoes)
  resumo.processadas += entrada.linhas.length; resumo.clientes += entrada.linhas.length; resumo.matriculas += entrada.linhas.length
  const concluida = resumo.processadas === resumo.total
  await tx.update(importacoes).set({ resumo, situacao: concluida ? 'concluida' : 'gravando', linhas: concluida ? [] : gravadas }).where(filtro)
  return { id: entrada.id, concluida, resumo }
}
