import { expect, it } from 'vitest'
import { explicarFalhaMensagem } from './whatsapp.ts'

it.each([
  ['LIMITE_SEMANAL', 'A mensagem não foi enviada porque o limite semanal da pessoa foi atingido.'],
  ['PESSOA_SAIU', 'A mensagem não foi enviada porque a pessoa pediu para não receber mensagens automáticas.'],
  ['ORIGEM_RESOLVIDA', 'A mensagem foi cancelada porque a situação que motivou o envio já foi resolvida.'],
])('explica a falha interna %s sem atribuí-la à Meta', (falhaCodigo, frase) => {
  const explicacao = explicarFalhaMensagem({ situacao: 'falhou', falhaCodigo })
  expect(explicacao).toBe(`${frase} Código ${falhaCodigo}.`)
  expect(explicacao).not.toContain('Meta')
})
