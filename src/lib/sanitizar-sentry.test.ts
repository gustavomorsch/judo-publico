import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CODIGO_ERRO_SANITIZADO,
  normalizarCaminhoRota,
  sanitizarEventoSentry,
  sanitizarTipoExcecao,
  sanitizarValorExcecao,
  type EventoSentryGenerico,
} from './sanitizar-sentry.ts'

describe('sanitizarEventoSentry (FUN.11)', () => {
  it('DIN.13 preserva segmentos técnicos e remove identificador e texto livre', () => {
    expect(normalizarCaminhoRota('/api/contas-pagar/019a0000-0000-7000-8000-000000000001/pagamentos?descricao=privada')).toBe('/api/contas-pagar/:param/pagamentos')
    expect(normalizarCaminhoRota('/api/demo/contas-pagar/gerar')).toBe('/api/demo/contas-pagar/gerar')
  })
  it('DIN.12 preserva categorias e lançamentos e remove identificadores e filtros financeiros', () => {
    expect(normalizarCaminhoRota('/api/categorias/019a0000-0000-7000-8000-000000000201')).toBe('/api/categorias/:param')
    expect(normalizarCaminhoRota('/api/lancamentos?mes=2026-06&descricao=texto-livre')).toBe('/api/lancamentos')
  })

  it('PES.7 preserva o segmento técnico observacoes e remove IDs, texto e marcação de saúde', () => {
    const texto = 'Registro de saúde sintético para prova de sanitização.'
    expect(normalizarCaminhoRota('/api/pessoas/019a0000-0000-7000-8000-000000000201/observacoes?pagina=1')).toBe('/api/pessoas/:param/observacoes')
    const evento = sanitizarEventoSentry({
      request: { method: 'POST', url: '/api/pessoas/019a0000-0000-7000-8000-000000000201/observacoes', data: { texto, saude: true } },
      exception: { values: [{ type: 'Error', value: texto }] },
    })
    expect(evento?.request).toEqual({ method: 'POST', url: '/api/pessoas/:param/observacoes' })
    expect(JSON.stringify(evento)).not.toContain(texto)
    expect(JSON.stringify(evento)).not.toContain('saude')
  })

  it('remove dados pessoais, mensagens livres, breadcrumbs, cookies, headers, body, query string e segmentos dinâmicos na URL', () => {
    const eventoSujo: EventoSentryGenerico = {
      event_id: '019a0000111122223333444455556666',
      timestamp: 1763820000,
      platform: 'javascript',
      level: 'error',
      release: '4981575',
      environment: 'teste',
      message: 'Falha ao cadastrar Maria Fernanda Oliveira (maria@escola.example)',
      user: {
        id: '019a0000-0000-7000-8000-000000000031',
        email: 'maria@escola.example',
        username: 'Maria Fernanda Oliveira',
        ip_address: '198.51.100.42',
      },
      tags: {
        rota: 'https://pr-17.workers.dev/api/pessoas/Maria-Fernanda-Oliveira?email=maria@escola.example&tel=%2B5521999990000',
        origem: 'http',
        espaco_id: '019a0000-0000-7000-8000-000000000001',
        usuario_id: '019a0000-0000-7000-8000-000000000031',
        conta_id: 'c87967d89c5f5435b38cc6f540c04850',
        dia_utc: '2026-11-22',
        nome_aluno: 'Pedro Henrique Souza',
        telefone: '+5521999990000',
      },
      request: {
        method: 'POST',
        url: 'https://rahz-escola.workers.dev/api/pessoas/019a0000-0000-7000-8000-000000000201/Joao-Silva?email=joao@exemplo.com&cpf=12345678900',
        query_string: 'email=joao@exemplo.com&cpf=12345678900',
        cookies: { 'better-auth.session_token': 'sessao-secreta-123' },
        headers: {
          Authorization: 'Bearer segredo-bearer-xyz',
          Cookie: 'better-auth.session_token=sessao-secreta-123',
        },
        data: {
          nome: 'João da Silva',
          email: 'joao@exemplo.com',
          telefone: '+5521999990000',
          observacao: 'Alergia a amendoim',
        },
      },
      breadcrumbs: [
        {
          category: 'ui.click',
          message: 'Botão salvar aluno Lucas Oliveira',
          data: { email: 'lucas@exemplo.com', url: '/api/pessoas/lucas?tel=21999990000' },
        },
      ],
      extra: {
        corpoBruto: '{"nome":"Ana Clara"}',
        segredo: 'nao-pode-sair',
      },
      contexts: {
        dadosCliente: { nome: 'Ana Clara', telefone: '21988887777' },
      },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Erro ao atualizar cadastro de João da Silva (+55 21 99999-0000)',
            mechanism: { type: 'generic', handled: true },
            stacktrace: {
              frames: [
                {
                  filename: '/Users/pessoa-real/Projects/judo/src/servidor/app.ts?token=abc',
                  function: 'salvarPessoa',
                  lineno: 42,
                  colno: 10,
                  in_app: true,
                  vars: { nome: 'João da Silva', email: 'joao@exemplo.com' },
                  context_line: 'const segredo = "nao-enviar"',
                },
              ],
            },
          },
        ],
      },
    }

    const limpo = sanitizarEventoSentry(eventoSujo)
    expect(limpo).not.toBeNull()

    const serializado = JSON.stringify(limpo)
    for (const proibido of [
      'Maria',
      'Fernanda',
      'Oliveira',
      'Pedro',
      'Henrique',
      'Souza',
      'Joao',
      'João',
      'Silva',
      'Lucas',
      'Ana Clara',
      'maria@escola.example',
      'joao@exemplo.com',
      'lucas@exemplo.com',
      '999990000',
      '99999-0000',
      '988887777',
      '12345678900',
      'Alergia',
      'sessao-secreta-123',
      'segredo-bearer-xyz',
      'pessoa-real',
      'nao-pode-sair',
      'nao-enviar',
      '198.51.100.42',
      'salvarPessoa',
    ]) {
      expect(serializado).not.toContain(proibido)
    }

    expect(limpo).toEqual({
      event_id: '019a0000111122223333444455556666',
      timestamp: 1763820000,
      platform: 'javascript',
      level: 'error',
      release: '4981575',
      environment: 'teste',
      message: CODIGO_ERRO_SANITIZADO,
      user: { id: '019a0000-0000-7000-8000-000000000031' },
      tags: {
        rota: '/api/pessoas/:param',
        origem: 'http',
        espaco_id: '019a0000-0000-7000-8000-000000000001',
        usuario_id: '019a0000-0000-7000-8000-000000000031',
        conta_id: 'c87967d89c5f5435b38cc6f540c04850',
        dia_utc: '2026-11-22',
      },
      request: {
        method: 'POST',
        url: '/api/pessoas/:param/:param',
      },
      exception: {
        values: [
          {
            type: 'Error',
            value: CODIGO_ERRO_SANITIZADO,
            mechanism: { type: 'generic', handled: true },
            stacktrace: {
              frames: [
                {
                  filename: 'src/servidor/app.ts',
                  lineno: 42,
                  colno: 10,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    })
  })

  it('contraprova: bloqueia MARIA-SILVA, 11999999999 e valores pessoais mesmo com formato técnico em todos os campos preservados', () => {
    expect(sanitizarValorExcecao('MARIA-SILVA')).toBe(CODIGO_ERRO_SANITIZADO)
    expect(sanitizarValorExcecao('11999999999')).toBe(CODIGO_ERRO_SANITIZADO)
    expect(sanitizarValorExcecao('JOAO_SOUZA')).toBe(CODIGO_ERRO_SANITIZADO)
    expect(sanitizarTipoExcecao('MARIA_SILVA')).toBe('Error')
    expect(sanitizarTipoExcecao('Tel11999999999')).toBe('Error')
    expect(sanitizarTipoExcecao('TypeError')).toBe('TypeError')

    const eventoAdversarial: EventoSentryGenerico = {
      event_id: 'MARIA-SILVA-11999999999',
      platform: 'MARIA-SILVA',
      release: 'MARIA-SILVA',
      environment: '11999999999',
      message: 'MARIA-SILVA',
      sdk: {
        name: 'MARIA-SILVA',
        version: '11999999999',
      },
      user: {
        id: '11999999999',
      },
      request: {
        method: 'GET',
        url: 'https://rahz-escola.workers.dev/api/pessoas/MARIA-SILVA/11999999999',
      },
      tags: {
        codigo: 'MARIA-SILVA',
        origem: '11999999999',
        ambiente: 'MARIA-SILVA',
        gatilho: '11999999999',
        tipo_tarefa: 'MARIA-SILVA',
        medida: '11999999999',
        conta_id: '11999999999',
        dia_utc: '11999999999',
        espaco_id: 'MARIA-SILVA',
        usuario_id: '11999999999',
        tarefa_id: 'MARIA-SILVA',
        rota: '/api/pessoas/MARIA-SILVA/11999999999',
      },
      exception: {
        values: [
          {
            type: 'MariaSilvaError',
            value: '11999999999',
            mechanism: { type: 'MARIA-SILVA', handled: true },
            stacktrace: {
              frames: [
                {
                  filename: '/Users/MARIA-SILVA/11999999999.ts',
                  function: 'MARIA_SILVA_11999999999',
                  lineno: 10,
                  colno: 2,
                  in_app: true,
                },
                {
                  filename: 'MARIA-SILVA.js',
                  function: 'tel11999999999',
                  lineno: 11,
                  colno: 3,
                  in_app: true,
                },
              ],
            },
          },
          {
            type: 'ErroTarefaCodigo',
            value: 'MARIA-SILVA',
          },
        ],
      },
    }

    const limpo = sanitizarEventoSentry(eventoAdversarial)
    expect(limpo).not.toBeNull()

    const serializado = JSON.stringify(limpo)
    expect(serializado).not.toContain('MARIA')
    expect(serializado).not.toContain('Maria')
    expect(serializado).not.toContain('SILVA')
    expect(serializado).not.toContain('Silva')
    expect(serializado).not.toContain('11999999999')

    expect(limpo).toEqual({
      message: CODIGO_ERRO_SANITIZADO,
      tags: {
        rota: '/api/pessoas/:param/:param',
      },
      request: {
        method: 'GET',
        url: '/api/pessoas/:param/:param',
      },
      exception: {
        values: [
          {
            type: 'Error',
            value: CODIGO_ERRO_SANITIZADO,
            mechanism: { type: 'generic', handled: true },
            stacktrace: {
              frames: [
                { filename: 'arquivo-app', lineno: 10, colno: 2, in_app: true },
                { filename: 'arquivo-app', lineno: 11, colno: 3, in_app: true },
              ],
            },
          },
          {
            type: 'ErroTarefaCodigo',
            value: CODIGO_ERRO_SANITIZADO,
          },
        ],
      },
    })
  })

  it('preserva apenas códigos técnicos da lista explícita, SQLSTATEs, HTTP Cloudflare, mensagens fixas e descarta 4xx', () => {
    expect(sanitizarValorExcecao('ERRO_PROVA_HTTP')).toBe('ERRO_PROVA_HTTP')
    expect(sanitizarValorExcecao('CLOUDFLARE_API_HTTP_502')).toBe('CLOUDFLARE_API_HTTP_502')
    expect(sanitizarValorExcecao('42501')).toBe('42501')
    expect(sanitizarValorExcecao('23505')).toBe('23505')
    expect(sanitizarValorExcecao('Erro controlado de prova nas telas.')).toBe(
      'Erro controlado de prova nas telas.',
    )
    expect(sanitizarValorExcecao('CLOUDFLARE_API_HTTP_999')).toBe(CODIGO_ERRO_SANITIZADO)
    expect(sanitizarValorExcecao('Mensagem livre com nome Carlos')).toBe(CODIGO_ERRO_SANITIZADO)

    expect(normalizarCaminhoRota('/api/pessoas/maria@escola.com')).toBe('/api/pessoas/:param')
    expect(normalizarCaminhoRota('/api/pessoas/+5521999990000')).toBe('/api/pessoas/:param')
    expect(normalizarCaminhoRota('/api/admin/operacao/erro-teste?x=1')).toBe(
      '/api/admin/operacao/erro-teste',
    )

    expect(
      sanitizarEventoSentry({
        tags: { http_status: '404' },
        exception: { values: [{ type: 'Error', value: 'INTERNAL' }] },
      }),
    ).toBeNull()
    expect(
      sanitizarEventoSentry({
        contexts: { response: { status_code: 422 } },
        exception: { values: [{ type: 'Error', value: 'INTERNAL' }] },
      }),
    ).toBeNull()
  })

  it('COM.10: mantém só o caminho da preferência e remove token e dados pessoais do erro', () => {
    const token = crypto.randomUUID()
    const caminho = '/api/publico/responsavel/preferencias'
    expect(normalizarCaminhoRota(caminho)).toBe(caminho)
    const evento = sanitizarEventoSentry({ request: { method: 'POST', url: `https://escola.example${caminho}`, data: { token, tipo: 'aniversario', recebe: false } }, extra: { token } })
    expect(evento?.request).toEqual({ method: 'POST', url: caminho })
    expect(JSON.stringify(evento)).not.toContain(token)
    expect(JSON.stringify(evento)).not.toContain('aniversario')
  })

  it('NUC.10: nunca envia token de /l/:token, hash nem corpo de POST /api/publico/link', () => {
    const tokenSecreto = 'tk' + 'x'.repeat(41)
    const hashSecreto = createHash('sha256').update(tokenSecreto).digest('hex')

    expect(normalizarCaminhoRota(`/l/${tokenSecreto}`)).toBe('/l/:param')
    expect(normalizarCaminhoRota('/api/publico/link')).toBe('/api/publico/link')

    const evento = sanitizarEventoSentry({
      event_id: '019a0000111122223333444455557777',
      platform: 'javascript',
      level: 'error',
      tags: {
        rota: `https://rahz-escola.workers.dev/l/${tokenSecreto}?origem=whatsapp`,
        origem: 'http',
      },
      request: {
        method: 'POST',
        url: 'https://rahz-escola.workers.dev/api/publico/link',
        data: { token: tokenSecreto, tokenHash: hashSecreto },
        headers: { Referer: `https://rahz-escola.workers.dev/l/${tokenSecreto}` },
      },
      breadcrumbs: [
        {
          category: 'navigation',
          data: { from: `/l/${tokenSecreto}`, to: '/l' },
        },
      ],
      extra: { token: tokenSecreto, hash: hashSecreto },
      exception: {
        values: [{ type: 'Error', value: `Falha ao abrir /l/${tokenSecreto} (${hashSecreto})` }],
      },
    })

    expect(evento).not.toBeNull()
    expect(evento?.tags?.rota).toBe('/l/:param')
    expect(evento?.request).toEqual({ method: 'POST', url: '/api/publico/link' })
    const serializado = JSON.stringify(evento)
    expect(serializado).not.toContain(tokenSecreto)
    expect(serializado).not.toContain(hashSecreto)
  })

  it('NUC.4: normaliza rotas de dicionário e demonstração de presença mantendo parâmetros mascarados', () => {
    expect(normalizarCaminhoRota('/configuracoes/nomes')).toBe('/configuracoes/nomes')
    expect(normalizarCaminhoRota('/api/nucleo/dicionario/cliente')).toBe('/api/nucleo/dicionario/:param')
    expect(normalizarCaminhoRota('/api/nucleo/blocos/presenca')).toBe('/api/nucleo/blocos/presenca')
    expect(normalizarCaminhoRota('/demo/presenca')).toBe('/demo/presenca')
    expect(normalizarCaminhoRota('/configuracoes/nomes/MARIA-SILVA')).toBe('/configuracoes/nomes/:param')
  })

  it('AGD.2: normaliza rotas de grupos mantendo identificadores e nomes mascarados', () => {
    expect(normalizarCaminhoRota('/api/grupos')).toBe('/api/grupos')
    expect(normalizarCaminhoRota('/api/grupos/019a0000-0000-7000-8000-000000000901')).toBe('/api/grupos/:param')
    expect(normalizarCaminhoRota('/demo/grupos')).toBe('/demo/grupos')
    expect(normalizarCaminhoRota('/api/grupos/MARIA-SILVA')).toBe('/api/grupos/:param')
  })

  it('NUC.6: normaliza rotas de Hoje, demonstração do Hoje e Membros mantendo parâmetros mascarados', () => {
    expect(normalizarCaminhoRota('/api/hoje')).toBe('/api/hoje')
    expect(normalizarCaminhoRota('/api/demo/hoje?cenario=horarios')).toBe('/api/demo/hoje')
    expect(normalizarCaminhoRota('/demo/hoje')).toBe('/demo/hoje')
    expect(normalizarCaminhoRota('/membros')).toBe('/membros')
    expect(normalizarCaminhoRota('/membros/MARIA-SILVA')).toBe('/membros/:param')
  })

  it('PES.9: normaliza rotas de organizações e contatos mantendo IDs e nomes mascarados', () => {
    expect(normalizarCaminhoRota('/organizacoes')).toBe('/organizacoes')
    expect(normalizarCaminhoRota('/organizacoes/019a0000-0000-7000-8000-000000000103')).toBe('/organizacoes/:param')
    expect(normalizarCaminhoRota('/organizacoes/COLEGIO-X')).toBe('/organizacoes/:param')
    expect(normalizarCaminhoRota('/api/organizacoes')).toBe('/api/organizacoes')
    expect(normalizarCaminhoRota('/api/organizacoes/019a0000-0000-7000-8000-000000000103')).toBe('/api/organizacoes/:param')
    expect(normalizarCaminhoRota('/api/organizacoes/019a0000-0000-7000-8000-000000000103/contatos')).toBe('/api/organizacoes/:param/contatos')
  })

  it('PES.5: descarta query string e breadcrumbs de /clientes?busca=joao sem vazar o termo de busca', () => {
    expect(normalizarCaminhoRota('/clientes?busca=joao')).toBe('/clientes')
    expect(normalizarCaminhoRota('/api/pessoas/lista?busca=joao&situacao=ativos')).toBe('/api/pessoas/lista')

    const evento = sanitizarEventoSentry({
      event_id: '019a0000111122223333444455558888',
      platform: 'javascript',
      level: 'error',
      tags: {
        rota: 'https://rahz-escola.workers.dev/clientes?busca=joao',
        origem: 'web',
      },
      request: {
        method: 'GET',
        url: 'https://rahz-escola.workers.dev/clientes?busca=joao',
        query_string: 'busca=joao',
      },
      breadcrumbs: [
        {
          category: 'navigation',
          data: { from: '/hoje', to: '/clientes?busca=joao' },
        },
        {
          category: 'fetch',
          data: { url: '/api/pessoas/lista?busca=joao' },
        },
      ],
      exception: {
        values: [{ type: 'Error', value: 'Falha ao buscar joao em /clientes?busca=joao' }],
      },
    })

    expect(evento).not.toBeNull()
    expect(evento?.tags?.rota).toBe('/clientes')
    expect(evento?.request).toEqual({ method: 'GET', url: '/clientes' })
    expect(evento?.breadcrumbs).toBeUndefined()
    const serializado = JSON.stringify(evento)
    expect(serializado.toLowerCase()).not.toContain('joao')
    expect(serializado).not.toContain('busca=')
  })

  it('PRE.2: normaliza rotas de chamada e leitura de presença mantendo IDs mascarados', () => {
    expect(
      normalizarCaminhoRota('/compromissos/019a0000-0000-7000-8000-000000009001/chamada'),
    ).toBe('/compromissos/:param/chamada')
    expect(
      normalizarCaminhoRota('/api/presencas/compromissos/019a0000-0000-7000-8000-000000009001'),
    ).toBe('/api/presencas/compromissos/:param')
    expect(normalizarCaminhoRota('/compromissos/MARIA-SILVA/chamada')).toBe(
      '/compromissos/:param/chamada',
    )
  })

  it('EQP.1: normaliza rotas de equipe e encerramento de contrato mascarando IDs', () => {
    expect(normalizarCaminhoRota('/equipe')).toBe('/equipe')
    expect(normalizarCaminhoRota('/api/equipe')).toBe('/api/equipe')
    expect(
      normalizarCaminhoRota('/api/equipe/019a0000-0000-7000-8000-000000001511/encerrar'),
    ).toBe('/api/equipe/:param/encerrar')
  })
})

it('PRE.3 preserva preparo-dia e elimina query e identificadores do diagnóstico', () => {
  expect(normalizarCaminhoRota('/api/presencas/preparo-dia?nome=NomePrivado')).toBe('/api/presencas/preparo-dia')
  expect(normalizarCaminhoRota('/api/presencas/preparo-dia/019a0000-0000-7000-8000-000000000201')).toBe('/api/presencas/preparo-dia/:param')
})

it('DOC.3 preserva segmentos /termos/pendentes e /api/documentos/links-aceite sem vazar token ou dados pessoais', () => {
  const tokenSecreto = 'tk' + 'z'.repeat(41)
  expect(normalizarCaminhoRota('/termos/pendentes')).toBe('/termos/pendentes')
  expect(normalizarCaminhoRota('/api/documentos/pendentes')).toBe('/api/documentos/pendentes')
  expect(normalizarCaminhoRota('/api/documentos/links-aceite')).toBe('/api/documentos/links-aceite')
  expect(normalizarCaminhoRota(`/l/${tokenSecreto}`)).toBe('/l/:param')
  const evento = sanitizarEventoSentry({
    request: {
      method: 'POST',
      url: '/api/documentos/links-aceite',
      data: { criancaId: '019a0000-0000-7000-8000-000000000209', token: tokenSecreto, nome: 'Carla Souza' },
    },
    exception: { values: [{ type: 'Error', value: `Falha ao gerar /l/${tokenSecreto} para Carla Souza` }] },
  })
  expect(evento?.request).toEqual({ method: 'POST', url: '/api/documentos/links-aceite' })
  const texto = JSON.stringify(evento)
  expect(texto).not.toContain(tokenSecreto)
  expect(texto).not.toContain('Carla')
})

it('PRE.4 normaliza /api/presencas/visitantes/:id sem vazar UUID nem query string', () => {
  expect(
    normalizarCaminhoRota('/api/presencas/visitantes/019a0000-0000-7000-8000-000000001319?nome=Lucas'),
  ).toBe('/api/presencas/visitantes/:param')
})

it('PRE.5 preserva /api/fila/observacao sem vazar texto ou dados pessoais no evento do Sentry', () => {
  expect(normalizarCaminhoRota('/api/fila/observacao?texto=sigiloso')).toBe('/api/fila/observacao')
  const evento = sanitizarEventoSentry({
    request: {
      method: 'POST',
      url: '/api/fila/observacao',
      data: { texto: 'Relato de saúde confidencial', saude: true },
    },
    exception: { values: [{ type: 'Error', value: 'Erro ao gravar Relato de saúde confidencial' }] },
  })
  expect(evento?.request).toEqual({ method: 'POST', url: '/api/fila/observacao' })
  expect(JSON.stringify(evento)).not.toContain('confidencial')
})

it('DIN.1 normaliza rotas de ofertas, preços e bloco dinheiro mascarando UUIDs e textos livres', () => {
  expect(normalizarCaminhoRota('/api/ofertas')).toBe('/api/ofertas')
  expect(normalizarCaminhoRota('/api/ofertas/019a0000-0000-7000-8000-000000001801?data=2026-12-31')).toBe('/api/ofertas/:param')
  expect(normalizarCaminhoRota('/api/ofertas/019a0000-0000-7000-8000-000000001801/precos')).toBe('/api/ofertas/:param/precos')
  expect(normalizarCaminhoRota('/api/nucleo/blocos/dinheiro')).toBe('/api/nucleo/blocos/dinheiro')
  expect(normalizarCaminhoRota('/api/ofertas/Plano-Privado')).toBe('/api/ofertas/:param')
})

it('DIN.2 normaliza rotas de descontos e tela Configurações > Descontos mascarando UUIDs e textos livres', () => {
  expect(normalizarCaminhoRota('/api/descontos')).toBe('/api/descontos')
  expect(normalizarCaminhoRota('/api/descontos/019a0000-0000-7000-8000-000000001821')).toBe('/api/descontos/:param')
  expect(normalizarCaminhoRota('/configuracoes/descontos')).toBe('/configuracoes/descontos')
  expect(normalizarCaminhoRota('/configuracoes/ferias-e-pausas')).toBe('/configuracoes/ferias-e-pausas')
  expect(normalizarCaminhoRota('/api/regras-periodo/019a0000-0000-7000-8000-000000001881')).toBe('/api/regras-periodo/:param')
  expect(normalizarCaminhoRota('/api/assinaturas/019a0000-0000-7000-8000-000000001831/pausas')).toBe('/api/assinaturas/:param/pausas')
  expect(normalizarCaminhoRota('/api/pausas/019a0000-0000-7000-8000-000000001891')).toBe('/api/pausas/:param')
  expect(normalizarCaminhoRota('/api/descontos/Bolsa-Privada')).toBe('/api/descontos/:param')
})

it('AUT.3 preserva receitas e remove chave, parâmetros e texto livre dos diagnósticos', () => {
  expect(normalizarCaminhoRota('/api/automacoes/receitas')).toBe('/api/automacoes/receitas')
  expect(normalizarCaminhoRota('/api/automacoes/receitas/retencao.cuidado?faltasSeguidas=3')).toBe('/api/automacoes/receitas/:param')
  expect(sanitizarValorExcecao('PARAMETROS_RECEITA_INVALIDOS')).toBe('PARAMETROS_RECEITA_INVALIDOS')
  const evento = sanitizarEventoSentry({ request: {
    method: 'PATCH', url: '/api/automacoes/receitas/retencao.cuidado',
    data: { parametros: { faltasSeguidas: 3 }, texto: 'conteudo_privado_aut3' },
  } })
  expect(evento?.request).toEqual({ method: 'PATCH', url: '/api/automacoes/receitas/:param' })
  expect(JSON.stringify(evento)).not.toContain('conteudo_privado_aut3')
  expect(JSON.stringify(evento)).not.toContain('faltasSeguidas')
})

it('AGD.8 normaliza rotas do calendário mascarando UUIDs e datas', () => {
  expect(normalizarCaminhoRota('/configuracoes/calendario')).toBe('/configuracoes/calendario')
  expect(normalizarCaminhoRota('/api/calendario?ano=2026')).toBe('/api/calendario')
  expect(normalizarCaminhoRota('/api/calendario/localizacao')).toBe('/api/calendario/localizacao')
  expect(normalizarCaminhoRota('/api/calendario/excecoes/019a0000-0000-7000-8000-000000001801')).toBe('/api/calendario/excecoes/:param')
  expect(normalizarCaminhoRota('/api/calendario/feriados-ignorados/2026-11-20')).toBe('/api/calendario/feriados-ignorados/:param')
})

it('GES.5 normaliza rotas de cartões explicados e toques sem vazar query nem texto livre', () => {
  expect(normalizarCaminhoRota('/api/painel/cartoes?painel=financeiro')).toBe('/api/painel/cartoes')
  expect(normalizarCaminhoRota('/api/painel/cartoes/toques')).toBe('/api/painel/cartoes/toques')
  expect(normalizarCaminhoRota('/api/demo/painel/toques?limite=10')).toBe('/api/demo/painel/toques')
  expect(normalizarCaminhoRota('/api/painel/cartoes/Indicador-Privado')).toBe('/api/painel/cartoes/:param')
})

it('GES.6 preserva o caminho do resumo da semana e remove a semana, o espaço e o que vier no lugar deles', () => {
  expect(normalizarCaminhoRota('/resumo/semana/2026-S46?espaco=019a0000-0000-7000-8000-000000000001')).toBe('/resumo/semana/:param')
  expect(normalizarCaminhoRota('/api/resumo/semana/Maria-Silva')).toBe('/api/resumo/semana/:param')
  expect(normalizarCaminhoRota('/api/resumo/semana/ultima')).toBe('/api/resumo/semana/ultima')
})
