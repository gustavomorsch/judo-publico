import { read, utils } from 'xlsx'
import { CAMPOS_IMPORTACAO, LIMITE_ARQUIVO_IMPORTACAO, LIMITE_LINHAS_IMPORTACAO, esquemaLinhaImportacao, type CampoImportacao, type LinhaImportacao } from '@/lib/importacao'

export interface PlanilhaLida { cabecalhos: string[]; linhas: string[][] }
export type MapeamentoImportacao = Partial<Record<CampoImportacao, number>>
const falha = () => new Error('Arquivo inválido. Use CSV, XLSX ou vCard, até 5 MiB, 1.000 linhas e 1.000 caracteres por célula.')
function validarMatriz(matriz: string[][]): PlanilhaLida {
  if (matriz.length < 2 || matriz.length > LIMITE_LINHAS_IMPORTACAO + 1 || matriz.some((r) => r.length > 50 || r.some((c) => c.length > 1000))) throw falha()
  const cabecalhos = matriz[0]!
  if (!cabecalhos.some(Boolean)) throw falha()
  return { cabecalhos, linhas: matriz.slice(1) }
}

export async function lerArquivoImportacao(arquivo: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<PlanilhaLida> {
  if (!arquivo.size || arquivo.size > LIMITE_ARQUIVO_IMPORTACAO) throw falha()
  const extensao = arquivo.name.split('.').at(-1)?.toLowerCase()
  if (!['csv', 'xlsx', 'vcf', 'vcard'].includes(extensao ?? '')) throw falha()
  try {
    const bytes = new Uint8Array(await arquivo.arrayBuffer())
    if (bytes.length > LIMITE_ARQUIVO_IMPORTACAO) throw falha()
    if (extensao === 'vcf' || extensao === 'vcard') {
      const texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n[ \t]/g, '')
      const cards = texto.match(/BEGIN:VCARD\r?\n[\s\S]*?END:VCARD/g) ?? []
      if (!cards.length || texto.replace(/BEGIN:VCARD\r?\n[\s\S]*?END:VCARD/g, '').trim()) throw falha()
      const linhas = cards.map((card) => {
        const campos = new Map<string, string>()
        for (const linha of card.split(/\r?\n/)) {
          const separador = linha.indexOf(':')
          if (separador < 0) continue
          const chave = linha.slice(0, separador).split(';')[0]!.replace(/^[a-z0-9-]+\./i, '').toUpperCase()
          const valor = linha.slice(separador + 1).replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1')
          if (!campos.has(chave)) campos.set(chave, valor)
        }
        if (!['3.0', '4.0'].includes(campos.get('VERSION') ?? '') || !campos.get('FN')) throw falha()
        return [campos.get('FN')!, campos.get('TEL') ?? '', campos.get('EMAIL') ?? '']
      })
      return validarMatriz([['nome', 'telefone', 'email'], ...linhas])
    }
    if (extensao === 'xlsx' && (bytes[0] !== 0x50 || bytes[1] !== 0x4b)) throw falha()
    // Limita a leitura antes de materializar células; nunca avalia fórmulas ou HTML.
    const entrada = extensao === 'csv' ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes
    const livro = read(entrada, { type: extensao === 'csv' ? 'string' : 'array', sheetRows: LIMITE_LINHAS_IMPORTACAO + 2, cellFormula: true, cellHTML: false, cellDates: false, dateNF: 'dd/mm/yyyy', raw: true })
    if (livro.SheetNames.length !== 1) throw new Error('Use um arquivo com uma única planilha.')
    const folha = livro.Sheets[livro.SheetNames[0]!]!
    const intervalo = utils.decode_range(folha['!fullref'] ?? folha['!ref'] ?? 'A1')
    if (intervalo.e.r > LIMITE_LINHAS_IMPORTACAO || intervalo.e.c >= 50) throw falha()
    for (const [endereco, celula] of Object.entries(folha)) {
      if (!endereco.startsWith('!') && celula && typeof celula === 'object' && 'f' in celula) throw new Error('Substitua as fórmulas por valores antes de importar.')
    }
    return validarMatriz(utils.sheet_to_json<string[]>(folha, { header: 1, raw: false, defval: '', blankrows: false }).map((r) => r.map((c) => String(c).trim())))
  } catch {
    throw falha()
  }
}

export function mapearLinhas(planilha: PlanilhaLida, mapa: MapeamentoImportacao): LinhaImportacao[] {
  return planilha.linhas.map((valores, i) => esquemaLinhaImportacao.parse({
    id: String(i + 1), ...Object.fromEntries(CAMPOS_IMPORTACAO.map((campo) => [campo, mapa[campo] === undefined ? '' : valores[mapa[campo]!] ?? ''])),
  }))
}

export function sugerirMapeamento(cabecalhos: string[]): MapeamentoImportacao {
  const nomes: Record<CampoImportacao, string[]> = {
    nome: ['nome do aluno', 'nome', 'aluno'], dataNascimento: ['data de nascimento', 'nascimento'], grupo: ['turma', 'grupo'], nivel: ['faixa', 'nivel'],
    responsavel: ['nome do responsavel', 'responsavel'], relacao: ['relacao'], telefone: ['telefone', 'celular'], email: ['e-mail', 'email'], veioDe: ['veio de'],
  }
  const limpar = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
  return Object.fromEntries(CAMPOS_IMPORTACAO.flatMap((campo) => {
    const indice = cabecalhos.findIndex((c) => nomes[campo].includes(limpar(c)))
    return indice < 0 ? [] : [[campo, indice]]
  }))
}
