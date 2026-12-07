import { expect, test } from '@playwright/test'
import { utils, write } from 'xlsx'
import { REFERENCIAS_IMPORTACAO } from '../tests/fixtures/importacao'

// A fronteira HTTP é simulada aqui; autorização e isolamento usam PGlite em rotas.test.ts e importacoes.test.ts.
for (const largura of [320, 375, 768, 1280]) {
  test(`importa modelo com 50 linhas, decisões explícitas e pior caso em ${largura}px`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: 812 })
    let consultas = 0
    await page.route('**/api/**', async (rota) => {
      const caminho = new URL(rota.request().url()).pathname
      if (caminho === '/api/auth/sessao') return rota.fulfill({ json: { usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Operador Demo' } } })
      if (caminho === '/api/espacos/ativo') return rota.fulfill({ json: { espaco: { id: '019a0000-0000-7000-8000-000000000001', nome: 'Escola Demo', papel: 'dono' }, membros: [] } })
      if (caminho === '/api/importacoes/referencias') return rota.fulfill({ json: REFERENCIAS_IMPORTACAO })
      if (caminho === '/api/importacoes/previa') {
        expect(rota.request().postDataJSON().linhas.length).toBeLessThanOrEqual(10)
        consultas++
        return rota.fulfill({ json: { existentes: REFERENCIAS_IMPORTACAO.existentes } })
      }
      return rota.fulfill({ json: {} })
    })
    await page.goto('/importar')
    const modelo = await page.request.get('/modelos/importacao.xlsx')
    expect(modelo.ok()).toBe(true)
    const livro = utils.book_new()
    const cabecalhos = ['nome do aluno', 'data de nascimento', 'turma', 'faixa', 'nome do responsável', 'relação', 'telefone', 'e-mail', 'veio de']
    const linhas = Array.from({ length: 50 }, (_, i) => [i === 0 ? 'Maria Aparecida dos Santos Albuquerque de Oliveira' : `Pessoa ${i + 1}`, '15/03/2018', i === 1 ? 'Infantil 3' : 'Infantil 1', '', 'Carla Souza', 'mae', i === 0 ? '' : '(21) 99876-5432', i === 0 ? 'maria.aparecida.albuquerque@distribuidora-irmaos-albuquerque.example' : '', ''])
    utils.book_append_sheet(livro, utils.aoa_to_sheet([cabecalhos, ...linhas]), 'Importação')
    await page.getByLabel('Arquivo CSV, XLSX ou vCard').setInputFiles({ name: 'importacao.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: write(livro, { type: 'buffer', bookType: 'xlsx' }) as Buffer })
    await page.getByRole('button', { name: 'Conferir prévia' }).click()
    await expect(page.getByRole('article')).toHaveCount(50)
    expect(consultas).toBe(5)
    const primeira = page.getByRole('article').nth(0)
    await expect(primeira.getByText('Sem telefone do responsável')).toBeVisible()
    await expect(primeira.getByText('Bloqueada', { exact: true })).toBeVisible()
    const segunda = page.getByRole('article').nth(1)
    await expect(segunda.getByText('Mesmo responsável?', { exact: true })).toBeVisible()
    await expect(segunda.getByText('Já cadastrado: Carla Souza')).toBeVisible()
    await segunda.getByRole('button', { name: 'Ligar a este cadastro' }).click()
    await expect(segunda.getByText('Já cadastrado: Carla Souza')).toHaveCount(0)
    await segunda.getByLabel('Escolher turma').selectOption('g1')
    await expect(segunda.getByText('Turma não encontrada: Infantil 3')).toHaveCount(0)
    await primeira.getByRole('button', { name: 'Descartar linha' }).click()
    await expect(primeira.getByText('Descartada', { exact: true })).toBeVisible()
    await primeira.getByRole('button', { name: 'Restaurar linha' }).click()
    await expect(primeira.getByText('Sem telefone do responsável')).toBeVisible()
    for (const fonte of ['100%', '200%']) {
      await page.evaluate((tamanho) => { document.documentElement.style.fontSize = tamanho }, fonte)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
      expect(await page.evaluate(() => document.documentElement.clientWidth)).toBeLessThanOrEqual(largura)
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: `test-results/pior-caso/importacao-${largura}-${fonte}.png` })
    }
  })
}

for (const largura of [320, 375, 768, 1280]) {
  test(`grava lotes de 50 e continua após erro sem perder progresso em ${largura}px`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: 812 })
    const pedidos: { inicio: number; id: string; linhas: unknown[] }[] = []
    let falhou = false
    await page.route('**/api/**', async (rota) => {
      const caminho = new URL(rota.request().url()).pathname
      if (caminho === '/api/auth/sessao') return rota.fulfill({ json: { usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Operador Demo' } } })
      if (caminho === '/api/espacos/ativo') return rota.fulfill({ json: { espaco: { id: '019a0000-0000-7000-8000-000000000001', nome: 'Escola Demo', papel: 'dono' }, membros: [] } })
      if (caminho === '/api/importacoes/referencias') return rota.fulfill({ json: { ...REFERENCIAS_IMPORTACAO, existentes: [] } })
      if (caminho === '/api/importacoes/previa') return rota.fulfill({ json: { existentes: [] } })
      if (caminho === '/api/importacoes/gravar') {
        const corpo = rota.request().postDataJSON()
        pedidos.push(corpo)
        expect(corpo.linhas.length).toBeLessThanOrEqual(50)
        if (corpo.inicio === 50 && !falhou) { falhou = true; return rota.fulfill({ status: 500, json: { error: { message: 'Falha sintética' } } }) }
        const processadas = corpo.inicio + corpo.linhas.length
        return rota.fulfill({ json: { id: corpo.id, concluida: processadas === corpo.total, resumo: { total: corpo.total, processadas, clientes: processadas, responsaveis: processadas, matriculas: processadas } } })
      }
      return rota.fulfill({ json: {} })
    })
    await page.goto('/importar')
    const cabecalho = 'nome do aluno;data de nascimento;turma;faixa;nome do responsável;relação;telefone;e-mail;veio de'
    const linhas = Array.from({ length: 51 }, (_, i) => `${i === 0 ? 'Maria Aparecida dos Santos Albuquerque de Oliveira' : `Pessoa ${i + 1}`};15/03/2018;Infantil 1;;Carla Souza;mae;+55219988${String(10000 + i).slice(-5)};;Escola de origem`)
    await page.getByLabel('Arquivo CSV, XLSX ou vCard').setInputFiles({ name: 'pior-caso.csv', mimeType: 'text/csv', buffer: Buffer.from([cabecalho, ...linhas].join('\n')) })
    await page.getByRole('button', { name: 'Conferir prévia' }).click()
    await expect(page.getByRole('button', { name: 'Gravar', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Gravar', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Continuar')
    await expect(page.getByRole('progressbar')).toHaveAttribute('value', '50')
    await expect(page.getByLabel('Arquivo CSV, XLSX ou vCard')).toBeDisabled()
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()
    await expect(page.getByText('Importação concluída', { exact: true })).toBeVisible()
    await expect(page.getByText('51 alunos, 51 responsáveis, 51 matrículas')).toBeVisible()
    expect(pedidos.map((p) => p.inicio)).toEqual([0, 50, 50])
    expect(new Set(pedidos.map((p) => p.id)).size).toBe(1)
    for (const fonte of ['100%', '200%']) {
      await page.evaluate((valor) => { document.documentElement.style.fontSize = valor }, fonte)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
      await page.screenshot({ path: `test-results/pior-caso/gravacao-${largura}-${fonte}.png` })
    }
  })
}

test('bloqueia decisões conflitantes entre páginas e só envia após correção explícita', async ({ page }) => {
  const cadastro = '019a0000-0000-7000-8000-000000000204'
  const telefone = '+5521998810000'
  const pedidos: { inicio: number; linhas: { decisao: { cadastro?: string } }[] }[] = []
  await page.route('**/api/**', async (rota) => {
    const caminho = new URL(rota.request().url()).pathname
    if (caminho === '/api/auth/sessao') return rota.fulfill({ json: { usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Operador Demo' } } })
    if (caminho === '/api/espacos/ativo') return rota.fulfill({ json: { espaco: { id: '019a0000-0000-7000-8000-000000000001', nome: 'Escola Demo', papel: 'dono' }, membros: [] } })
    if (caminho === '/api/importacoes/referencias') return rota.fulfill({ json: REFERENCIAS_IMPORTACAO })
    if (caminho === '/api/importacoes/previa') return rota.fulfill({ json: { existentes: [{ id: cadastro, nome: 'Carla Souza', telefone }] } })
    if (caminho === '/api/importacoes/gravar') {
      const corpo = rota.request().postDataJSON()
      pedidos.push(corpo)
      const processadas = corpo.inicio + corpo.linhas.length
      return rota.fulfill({ json: { id: corpo.id, concluida: processadas === corpo.total, resumo: { total: corpo.total, processadas, clientes: processadas, responsaveis: processadas - (processadas === 51 ? 1 : 0), matriculas: processadas } } })
    }
    return rota.fulfill({ json: {} })
  })
  await page.goto('/importar')
  const cabecalho = 'nome do aluno;data de nascimento;turma;faixa;nome do responsável;relação;telefone;e-mail;veio de'
  const linhas = Array.from({ length: 51 }, (_, i) => `Pessoa ${i + 1};15/03/2018;Infantil 1;;Carla Souza;mae;${i === 50 ? telefone : `+55219988${String(10000 + i).slice(-5)}` };;`)
  await page.getByLabel('Arquivo CSV, XLSX ou vCard').setInputFiles({ name: 'decisoes.csv', mimeType: 'text/csv', buffer: Buffer.from([cabecalho, ...linhas].join('\n')) })
  await page.getByRole('button', { name: 'Conferir prévia' }).click()
  const primeira = page.getByRole('article', { name: 'Linha 1', exact: true })
  await primeira.getByLabel('Decidir responsável').selectOption('separado')
  await primeira.getByRole('button', { name: 'Criar novo', exact: true }).click()
  await page.getByRole('button', { name: 'Próximas linhas' }).click()
  const ultima = page.getByRole('article', { name: 'Linha 51', exact: true })
  await ultima.getByLabel('Decidir responsável').selectOption('1')
  await ultima.getByRole('button', { name: 'Ligar a este cadastro' }).click()
  await expect(ultima.getByText(/Escolhas conflitantes/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Gravar', exact: true })).toBeDisabled()
  expect(pedidos).toHaveLength(0)
  await page.setViewportSize({ width: 320, height: 812 })
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await ultima.getByRole('button', { name: 'Criar novo', exact: true }).click()
  await expect(ultima.getByText(/Escolhas conflitantes/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Gravar', exact: true }).click()
  await expect(page.getByText('Importação concluída', { exact: true })).toBeVisible()
  expect(pedidos.map((p) => p.inicio)).toEqual([0, 50])
  expect(pedidos[0]!.linhas[0]!.decisao.cadastro).toBe('novo')
  expect(pedidos[1]!.linhas[0]!.decisao.cadastro).toBe('novo')
})
