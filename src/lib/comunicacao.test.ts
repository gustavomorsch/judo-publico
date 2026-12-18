import { describe, expect, it } from 'vitest'
import {
  descreverVariavelModelo,
  gerarPreviaModeloMensagem,
  montarVariaveisModelo,
  obterValoresExemploModelo,
  renderizarTextoModelo,
  renderizarTextoModeloComLinkOpcional,
  validarTextoModelo,
} from './comunicacao.ts'
import { criarTradutorDoEspaco } from './dicionario.ts'

describe('motor de modelos de mensagem (COM.1)', () => {
  const tPadrao = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })

  it('CA2: preenche a prévia com dados de exemplo fixos e fictícios (Carla, Ana, 10/12, R$ 150,00)', () => {
    expect(
      gerarPreviaModeloMensagem(
        'Oi, {{responsavel}}! A mensalidade de {{aluno}} vence dia {{vencimento}}.',
        tPadrao,
      ),
    ).toBe('Oi, Carla! A mensalidade de Ana vence dia 10/12.')

    expect(
      gerarPreviaModeloMensagem(
        'Valor: {{valor}} na {{escola}}. Link: {{link}}',
        tPadrao,
      ),
    ).toBe('Valor: R$ 150,00 na Escola Exemplo. Link: https://app.example/l/exemplo')
  })

  it('usa o dicionário do espaço por t() para termos do nicho na prévia e rótulos das variáveis', () => {
    const tCustom = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: {
        cliente: { singular: 'atleta', plural: 'atletas', genero: 'm' },
        espaco: { singular: 'academia', plural: 'academias', genero: 'f' },
        contato_relacionado: { singular: 'guardião', plural: 'guardiões', genero: 'm' },
      },
    })

    expect(obterValoresExemploModelo(tCustom).escola).toBe('Academia Exemplo')
    expect(descreverVariavelModelo('aluno', tCustom)).toBe('Atleta')
    expect(descreverVariavelModelo('escola', tCustom)).toBe('Academia')
    expect(descreverVariavelModelo('responsavel', tCustom)).toBe('Guardião')
    expect(descreverVariavelModelo('valor', tCustom)).toBe('Valor')
    expect(descreverVariavelModelo('vencimento', tCustom)).toBe('Vencimento')
    expect(descreverVariavelModelo('link', tCustom)).toBe('Link')
  })

  it('CA3: recusa variável desconhecida {{cpf}} com "Variável desconhecida: cpf"', () => {
    const resultado = validarTextoModelo('Oi {{responsavel}}, informe seu {{cpf}}.', [
      'responsavel',
      'aluno',
    ])
    expect(resultado).toEqual({
      ok: false,
      mensagem: 'Variável desconhecida: cpf',
    })
  })

  it('respeita a lista de variáveis permitidas por modelo (não global)', () => {
    const recusado = validarTextoModelo('Oi {{responsavel}}, valor {{valor}}.', [
      'responsavel',
      'aluno',
      'link',
      'escola',
    ])
    expect(recusado).toEqual({
      ok: false,
      mensagem: 'Variável não permitida neste modelo: valor',
    })

    const aceito = validarTextoModelo('Oi {{responsavel}}, aceite de {{aluno}}: {{link}}', [
      'responsavel',
      'aluno',
      'link',
      'escola',
    ])
    expect(aceito).toEqual({
      ok: true,
      variaveisEncontradas: ['responsavel', 'aluno', 'link'],
    })
  })

  it('recusa texto sem variável obrigatória do modelo e aceita quando ela está presente', () => {
    expect(
      validarTextoModelo(
        'Olá, {{responsavel}}! Precisamos do seu aceite.',
        ['responsavel', 'aluno', 'link', 'escola'],
        ['link'],
      ),
    ).toEqual({
      ok: false,
      mensagem: 'Este modelo precisa da variável {{link}}.',
    })

    expect(
      validarTextoModelo(
        'Olá, {{responsavel}}! Acesse: {{link}}',
        ['responsavel', 'aluno', 'link', 'escola'],
        ['link'],
      ),
    ).toEqual({
      ok: true,
      variaveisEncontradas: ['responsavel', 'link'],
    })
  })

  it.each([
    ['espaços internos', 'Oi, {{ aluno }}!', 'Variável malformada: use o formato {{variavel}} sem espaços.'],
    ['chaves vazias', 'Oi, {{}}!', 'Variável malformada: use o formato {{variavel}} sem espaços.'],
    ['chave não fechada', 'Oi, {{responsavel', 'Variável malformada: feche as chaves com }}.'],
    ['dupla abertura solta', 'Oi, {{', 'Variável malformada: feche as chaves com }}.'],
    ['fechamento sem abertura', 'Oi, responsavel}}', 'Variável malformada: abra as chaves com {{.'],
    ['chaves extras na abertura', 'Oi, {{{aluno}}}', 'Variável malformada: use o formato {{variavel}}.'],
    ['chaves extras no fechamento', 'Oi, {{aluno}}}', 'Variável malformada: use o formato {{variavel}}.'],
    ['maiúsculas na variável', 'Oi, {{Aluno}}', 'Variável malformada: use o formato {{variavel}} sem espaços.'],
  ])('recusa chaves malformadas: %s', (_caso, texto, mensagemEsperada) => {
    expect(validarTextoModelo(texto, ['responsavel', 'aluno'])).toEqual({
      ok: false,
      mensagem: mensagemEsperada,
    })
  })

  it('renderiza em passagem única sem reinterpretar valores nem acessar protótipo', () => {
    const texto = renderizarTextoModelo(
      'Olá, {{responsavel}}! {{aluno}} na {{escola}}.',
      montarVariaveisModelo({
        contatoRelacionado: '{{aluno}}',
        cliente: '<script>alert(1)</script>',
        espaco: 'Dojo Centro',
      }),
    )
    expect(texto).toBe('Olá, {{aluno}}! <script>alert(1)</script> na Dojo Centro.')
    expect(renderizarTextoModelo('Teste {{constructor}} {{__proto__}}', {})).toBe('Teste  {{__proto__}}')
    expect(renderizarTextoModelo('Teste {{toString}}', {})).toBe('Teste {{toString}}')
  })

  it('renderizarTextoModeloComLinkOpcional preserva texto do dono quando não há link e insere o link quando existe (O2)', () => {
    const base = montarVariaveisModelo({
      contatoRelacionado: 'Carla',
      cliente: 'Ana',
      valor: 'R$ 180,00',
      vencimento: '20/12/2026',
    })

    // O2: linha curta com outra variável antes de ":" nunca some inteira.
    expect(
      renderizarTextoModeloComLinkOpcional('Oi, {{responsavel}}, pague aqui: {{link}}', base),
    ).toBe('Oi, Carla, pague aqui')
    expect(renderizarTextoModeloComLinkOpcional('Valor {{valor}}: {{link}}', base)).toBe(
      'Valor R$ 180,00',
    )

    // Cláusula de link após pontuação sai limpa, sem dois-pontos soltos.
    expect(renderizarTextoModeloComLinkOpcional('Olá! Segue o link: {{link}}', base)).toBe('Olá!')
    expect(
      renderizarTextoModeloComLinkOpcional(
        'Oi, {{responsavel}}! Link para pagamento: {{link}}. Qualquer dúvida, me chame.',
        base,
      ),
    ).toBe('Oi, Carla! Qualquer dúvida, me chame.')

    // Linha exclusiva de link some inteira quando há outra linha; se for o único texto, faz fallback sem ficar vazio.
    expect(
      renderizarTextoModeloComLinkOpcional(
        'Oi, {{responsavel}}!\nLink para pagamento: {{link}}\nAté logo.',
        base,
      ),
    ).toBe('Oi, Carla!\nAté logo.')
    expect(renderizarTextoModeloComLinkOpcional('Link: {{link}}', base)).toBe('Link')

    // Parênteses com link somem sem espaço sobrando antes da vírgula.
    expect(
      renderizarTextoModeloComLinkOpcional(
        'Oi, {{responsavel}} ({{link}}), vence dia {{vencimento}}.',
        base,
      ),
    ).toBe('Oi, Carla, vence dia 20/12/2026.')

    // Com link preenchido: substitui no lugar ou anexa ao final quando modelo não menciona {{link}}.
    const comLink = { ...base, link: 'https://pag.example/c1' }
    expect(
      renderizarTextoModeloComLinkOpcional('Oi, {{responsavel}}, pague aqui: {{link}}', comLink),
    ).toBe('Oi, Carla, pague aqui: https://pag.example/c1')
    expect(
      renderizarTextoModeloComLinkOpcional('Oi, {{responsavel}}! Vence dia {{vencimento}}.', comLink),
    ).toBe('Oi, Carla! Vence dia 20/12/2026.\nLink para pagamento: https://pag.example/c1')
  })
})
