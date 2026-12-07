import { utils, write } from 'xlsx'
import { mkdirSync, writeFileSync } from 'node:fs'
const livro = utils.book_new()
const colunas = ['nome do aluno', 'data de nascimento', 'turma', 'faixa', 'nome do responsável', 'relação', 'telefone', 'e-mail', 'veio de']
const folha = utils.aoa_to_sheet([colunas])
folha['!cols'] = colunas.map(() => ({ wch: 25 }))
utils.book_append_sheet(livro, folha, 'Importação')
mkdirSync('public/modelos', { recursive: true })
writeFileSync('public/modelos/importacao.xlsx', new Uint8Array(write(livro, { bookType: 'xlsx', type: 'array' })))
