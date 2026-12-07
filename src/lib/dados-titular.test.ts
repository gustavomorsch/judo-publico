import { expect, it } from 'vitest'
import { gerarCsvTitular } from './dados-titular'
it('CSV preserva acentos, aspas, quebras e valores ausentes, neutralizando fórmulas inclusive com espaço inicial', () => {
  const csv = gerarCsvTitular({ pedidoId: 'pedido', exportadoEm: '2026-11-30', blocos: { pessoas: { cadastro: [{ nome: 'José "Neto"\nAlbuquerque', email: null, origem: ' =HYPERLINK("https://example.test")', telefone: '+5521999990000', veioDe: '@SUM(A1)', numero: -10 }] } } })
  expect(csv.startsWith('\ufeff')).toBe(true)
  expect(csv).toContain('"José ""Neto""\nAlbuquerque"')
  expect(csv).toContain('"email";""')
  expect(csv).toContain('"\' =HYPERLINK(')
  expect(csv).toContain('"\'+5521999990000"')
  expect(csv).toContain('"\'@SUM(A1)"')
  expect(csv).toContain('"\'-10"')
})
