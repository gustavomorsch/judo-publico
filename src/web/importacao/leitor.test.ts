import { readFileSync } from 'node:fs'
import { utils, write } from 'xlsx'
import { describe, expect, it } from 'vitest'
import { lerArquivoImportacao, mapearLinhas, sugerirMapeamento } from './leitor'
const arquivo = (nome: string, conteudo: string | Uint8Array, tamanho?: number) => ({ name: nome, size: tamanho ?? conteudo.length, arrayBuffer: async () => typeof conteudo === 'string' ? new TextEncoder().encode(conteudo).buffer : new Uint8Array(conteudo).buffer })

describe('leitura local e mapeamento', () => {
  it('lê o modelo XLSX com 50 linhas e preserva a ordem e datas', async () => {
    const modelo = readFileSync('public/modelos/importacao.xlsx')
    expect(modelo.byteLength).toBeGreaterThan(0)
    const livro = utils.book_new()
    utils.book_append_sheet(livro, utils.aoa_to_sheet([['nome do aluno', 'telefone'], ...Array.from({ length: 50 }, (_, i) => [`Pessoa ${i + 1}`, ''])]), 'Importação')
    const bytes = write(livro, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
    const lido = await lerArquivoImportacao(arquivo('lista.xlsx', new Uint8Array(bytes)))
    expect(mapearLinhas(lido, { nome: 0, telefone: 1 })).toHaveLength(50)
    expect(mapearLinhas(lido, { nome: 0 })[49]?.nome).toBe('Pessoa 50')
  })
  it('preserva datas de células Excel e recusa fórmulas em vez de usar o resultado em cache', async () => {
    const livro = utils.book_new()
    const folha = utils.aoa_to_sheet([['nome', 'data de nascimento'], ['Ana', new Date(2018, 2, 15)]])
    utils.book_append_sheet(livro, folha, 'Importação')
    const ler = () => lerArquivoImportacao(arquivo('lista.xlsx', new Uint8Array(write(livro, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer)))
    expect(mapearLinhas(await ler(), { nome: 0, dataNascimento: 1 })[0]?.dataNascimento).toBe('15/03/2018')
    folha.A2 = { t: 's', v: 'Ana', f: 'HYPERLINK("https://example.test", "Ana")' }
    await expect(ler()).rejects.toThrow()
  })
  it('aceita CSV com cabeçalhos diferentes e mapeamento explícito', async () => {
    const lido = await lerArquivoImportacao(arquivo('lista.csv', 'Criança;Contato\nAna;21998765432\nBruno;21998765432'))
    expect(lido.cabecalhos).toEqual(['Criança', 'Contato'])
    expect(mapearLinhas(lido, { nome: 0, telefone: 1 }).map((l) => l.nome)).toEqual(['Ana', 'Bruno'])
  })
  it('lê vCard sem executar links e aceita linhas dobradas', async () => {
    const lido = await lerArquivoImportacao(arquivo('contatos.vcf', 'BEGIN:VCARD\nVERSION:3.0\nFN:Maria Aparecida\n dos Santos\nTEL;TYPE=CELL:+5521998765432\nEMAIL:mae@example.test\nEND:VCARD'))
    expect(mapearLinhas(lido, { nome: 0, responsavel: 0, telefone: 1, email: 2 })[0]).toMatchObject({ nome: 'Maria Aparecidados Santos', telefone: '+5521998765432', email: 'mae@example.test' })
  })
  it.each(['', 'item1.', 'familia-2.'])('preserva telefone e email no mapeamento vCard com prefixo "%s"', async (prefixo) => {
    const conteudo = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Contato de demonstração', `${prefixo}TEL;TYPE=CELL:+5521998765432`, `${prefixo}EMAIL;TYPE=HOME:contato@example.test`, 'END:VCARD'].join('\r\n')
    const lido = await lerArquivoImportacao(arquivo('contatos.vcf', conteudo))
    expect(mapearLinhas(lido, sugerirMapeamento(lido.cabecalhos))[0]).toMatchObject({ nome: 'Contato de demonstração', telefone: '+5521998765432', email: 'contato@example.test' })
  })
  it('reconhece nome vCard agrupado sem confundir grupo e parâmetros', async () => {
    const lido = await lerArquivoImportacao(arquivo('contatos.vcard', 'BEGIN:VCARD\nVERSION:4.0\nitem1.FN:Contato de demonstração\nitem2.tel;TYPE=cell:21998765432\nitem3.email;TYPE=home:contato@example.test\nEND:VCARD'))
    expect(mapearLinhas(lido, sugerirMapeamento(lido.cabecalhos))[0]).toMatchObject({ nome: 'Contato de demonstração', telefone: '21998765432', email: 'contato@example.test' })
  })
  it('recusa excesso de contatos e células vCard mesmo com propriedades agrupadas', async () => {
    const contato = (nome: string) => `BEGIN:VCARD\nVERSION:3.0\nitem1.FN:${nome}\nitem1.TEL:21998765432\nEND:VCARD`
    await expect(lerArquivoImportacao(arquivo('contatos.vcf', Array.from({ length: 1001 }, () => contato('Contato de demonstração')).join('\n')))).rejects.toThrow('Arquivo inválido')
    await expect(lerArquivoImportacao(arquivo('contatos.vcf', contato('x'.repeat(1001))))).rejects.toThrow('Arquivo inválido')
  })
  it('recusa formatos falsos, arquivo vazio, excesso de bytes, linhas e células gigantes', async () => {
    await expect(lerArquivoImportacao(arquivo('foto.jpg', 'dados'))).rejects.toThrow()
    await expect(lerArquivoImportacao(arquivo('lista.xlsx', 'isto não é xlsx'))).rejects.toThrow()
    await expect(lerArquivoImportacao(arquivo('lista.csv', ''))).rejects.toThrow()
    await expect(lerArquivoImportacao(arquivo('lista.csv', 'a', 5 * 1024 * 1024 + 1))).rejects.toThrow()
    await expect(lerArquivoImportacao(arquivo('lista.csv', 'nome\n' + Array.from({ length: 1001 }, () => 'Ana').join('\n')))).rejects.toThrow()
    await expect(lerArquivoImportacao(arquivo('lista.csv', 'nome\n' + 'x'.repeat(1001)))).rejects.toThrow()
  })
})
