import { describe, expect, it } from 'vitest'
import {
  gerarLinkSuporteRahz,
  gerarMensagemSuporteRahz,
  NUMERO_WHATSAPP_RAHZ,
  ROTULO_TELA_GENERICO,
} from './contato-rahz.ts'

describe('contato com a Rahz (NUC.8)', () => {
  it('monta a mensagem com gênero feminino (da), masculino (do) e sem espaço ativo', () => {
    expect(
      gerarMensagemSuporteRahz({
        nomeTela: 'Chamada',
        nomeEspaco: 'Judô Exemplo',
        generoEspaco: 'f',
      }),
    ).toBe('Olá, estou na tela Chamada da Judô Exemplo.')

    expect(
      gerarMensagemSuporteRahz({
        nomeTela: 'Chamada',
        nomeEspaco: 'Clube Exemplo',
        generoEspaco: 'm',
      }),
    ).toBe('Olá, estou na tela Chamada do Clube Exemplo.')

    expect(
      gerarMensagemSuporteRahz({
        nomeTela: 'Espaços',
        nomeEspaco: null,
        generoEspaco: 'f',
      }),
    ).toBe('Olá, estou na tela Espaços.')
  })

  it('usa o rótulo genérico quando o nome da tela vier vazio e codifica caracteres especiais na URL', () => {
    const mensagem = gerarMensagemSuporteRahz({
      nomeTela: '   ',
      nomeEspaco: 'Judô & Defesa + Ação #1? 100%',
      generoEspaco: 'f',
    })
    expect(mensagem).toBe(`Olá, estou na tela ${ROTULO_TELA_GENERICO} da Judô & Defesa + Ação #1? 100%.`)

    const linkSemNumero = gerarLinkSuporteRahz(
      {
        nomeTela: 'Chamada',
        nomeEspaco: 'Judô & Defesa + Ação #1? 100%',
        generoEspaco: 'f',
      },
      null,
    )
    const url = new URL(linkSemNumero)
    expect(url.origin).toBe('https://wa.me')
    expect(url.pathname).toBe('/')
    expect(url.searchParams.get('text')).toBe(
      'Olá, estou na tela Chamada da Judô & Defesa + Ação #1? 100%.',
    )
  })

  it('gera URL com NUMERO_WHATSAPP_RAHZ (atualmente null) e também com número informado', () => {
    const dados = {
      nomeTela: 'Chamada',
      nomeEspaco: 'Judô Exemplo',
      generoEspaco: 'f' as const,
    }
    const textoEsperado = encodeURIComponent('Olá, estou na tela Chamada da Judô Exemplo.')

    expect(NUMERO_WHATSAPP_RAHZ).toBeNull()
    expect(gerarLinkSuporteRahz(dados)).toBe(`https://wa.me/?text=${textoEsperado}`)

    const numeroSintetico = ['55', '11', '90000', '0000'].join('')
    expect(gerarLinkSuporteRahz(dados, numeroSintetico)).toBe(
      `https://wa.me/${numeroSintetico}?text=${textoEsperado}`,
    )
    expect(gerarLinkSuporteRahz(dados, `+${numeroSintetico}`)).toBe(
      `https://wa.me/${numeroSintetico}?text=${textoEsperado}`,
    )
  })
})
