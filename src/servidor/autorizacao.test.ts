import { describe, expect, it } from 'vitest'
import { criarApp } from './app.ts'
import { CLASSIFICACAO_ROTAS, conferirCoberturaAutorizacao } from './autorizacao.ts'
import { obterAutorizacaoTipoFila } from './fila.ts'

describe('cobertura de autorização das rotas montadas', () => {
  it('DIN.13 exige dono e restringe rotas demo a desenvolvimento e teste', () => {
    for (const [rota, regra] of Object.entries(CLASSIFICACAO_ROTAS).filter(([r]) => r.includes('/contas-pagar'))) {
      expect(regra).toMatchObject({ bloco: 'dinheiro', papelMinimo: 'dono' })
      if (rota.includes('/demo/')) expect(regra).toHaveProperty('ambientes', ['desenvolvimento', 'teste'])
    }
    expect(Object.keys(CLASSIFICACAO_ROTAS).filter((r) => r.includes('/contas-pagar'))).toHaveLength(9)
  })
  it('DIN.12 exige dono e bloco dinheiro para categorias e lançamentos', () => {
    for (const rota of ['GET /api/categorias', 'POST /api/categorias', 'PATCH /api/categorias/:id', 'DELETE /api/categorias/:id', 'GET /api/lancamentos', 'POST /api/lancamentos']) {
      expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'dinheiro', papelMinimo: 'dono' })
    }
  })

  it('GES.2 exige dono e bloco dinheiro para o painel financeiro', () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/painel/financeiro']).toEqual({
      bloco: 'dinheiro',
      papelMinimo: 'dono',
    })
  })

  it('GES.3 exige dono e bloco pessoas para o painel de clientes', () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/painel/clientes']).toEqual({ bloco: 'pessoas', papelMinimo: 'dono' })
  })

  it('GES.6 exige dono para o resumo da semana', () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/resumo/semana/:semana']).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
  })

  it('GES.4 exige dono e bloco nucleo para todas as rotas de metas', () => {
    for (const rota of ['GET /api/metas', 'POST /api/metas', 'PATCH /api/metas/:id']) {
      expect(CLASSIFICACAO_ROTAS[rota]).toEqual({
        bloco: 'nucleo',
        papelMinimo: 'dono',
      })
    }
  })

  it('GES.5 exige dono e bloco nucleo para cartões explicados, toques e demo restrita', () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/painel/cartoes']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
    })
    expect(CLASSIFICACAO_ROTAS['POST /api/painel/cartoes/toques']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
    })
    expect(CLASSIFICACAO_ROTAS['GET /api/demo/painel/toques']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
      ambientes: ['desenvolvimento', 'teste'],
    })
  })

  it('ATD.4 exige dono e bloco nucleo para pendentes e resolução', () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/pendentes']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
    })
    expect(CLASSIFICACAO_ROTAS['POST /api/pendentes/:fonte/:id/resolver']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
    })
  })

  it('INT.3 exige dono e bloco dinheiro para conferir pendência do provedor', () => {
    expect(CLASSIFICACAO_ROTAS['POST /api/cobrancas/:id/conferir-pendencia']).toEqual({
      bloco: 'dinheiro',
      papelMinimo: 'dono',
    })
  })

  it('COM.1 exige dono em todas as rotas de modelos de mensagem', () => {
    for (const rota of [
      'GET /api/comunicacao/modelos',
      'PUT /api/comunicacao/modelos/:chave',
      'DELETE /api/comunicacao/modelos/:chave',
    ]) {
      expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
    }
  })

  it('COM.2 exige dono nas rotas de envio assistido e restringe a rota demo a desenvolvimento e teste', () => {
    for (const rota of [
      'GET /api/comunicacao/mensagens',
      'PATCH /api/comunicacao/mensagens/:id',
      'POST /api/comunicacao/mensagens/:id/enviar',
      'POST /api/comunicacao/mensagens/:id/desfazer',
    ]) {
      expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
    }
    expect(CLASSIFICACAO_ROTAS['POST /api/demo/mensagens/preparar']).toEqual({
      bloco: 'nucleo',
      papelMinimo: 'dono',
      ambientes: ['desenvolvimento', 'teste'],
    })
  })

  it('detecta papel ou bloco ausente e bloco desconhecido no registro', () => {
    const rota = [{ method: 'GET', path: '/nova' }]
    for (const registro of [
      { 'GET /nova': { papelMinimo: 'equipe' } },
      { 'GET /nova': { bloco: 'presenca' } },
      { 'GET /nova': { bloco: 'inexistente', papelMinimo: 'equipe' } },
    ]) expect(conferirCoberturaAutorizacao(rota, registro)).toEqual(['GET /nova'])
    expect(conferirCoberturaAutorizacao(rota, { 'GET /nova': { bloco: 'presenca', papelMinimo: 'equipe' } })).toEqual([])
  })

  it('classifica todos os métodos e caminhos reais, incluindo subrotas', () => {
    expect(conferirCoberturaAutorizacao(criarApp().routes)).toEqual([])
  })

  it('PES.7 exige equipe em cada método de observações, inclusive nas recusas de alteração', () => {
    for (const rota of ['GET /api/pessoas/:id/observacoes', 'POST /api/pessoas/:id/observacoes', 'PATCH /api/pessoas/:id/observacoes/:observacaoId', 'PUT /api/pessoas/:id/observacoes/:observacaoId', 'DELETE /api/pessoas/:id/observacoes/:observacaoId']) {
      expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'pessoas', papelMinimo: 'equipe' })
    }
  })

  it('detecta rota nova não classificada e nega sua execução por padrão', async () => {
    const app = criarApp()
    app.get('/nova-sem-papel', (c) => c.json({ protegido: true }))
    expect(conferirCoberturaAutorizacao(app.routes)).toContain('GET /nova-sem-papel')
    const resposta = await app.request('/nova-sem-papel')
    expect(resposta.status).toBe(403)
    expect(await resposta.text()).not.toContain('protegido')
  })

  it('não confunde uma rota all curinga adicionada com middleware conhecido', async () => {
    const app = criarApp()
    app.all('*', (c) => c.json({ protegido: true }))
    expect(conferirCoberturaAutorizacao(app.routes)).toContain('ALL /*')
    const resposta = await app.request('/recurso-curinga')
    expect(resposta.status).toBe(403)
    expect(await resposta.text()).not.toContain('protegido')
  })

  it('mantém a lista exata de exceções públicas e autenticadas com motivo', () => {
    const publicas = Object.entries(CLASSIFICACAO_ROTAS).filter(([, r]) => 'publica' in r)
    expect(publicas.map(([chave]) => chave).sort()).toEqual([
      'GET /api/saude', 'GET /api/saude/banco', 'POST /api/auth/pedir-codigo',
      'POST /api/auth/segundo-fator/verificar',
      'POST /api/auth/verificar-codigo', 'POST /api/publico/aceite',
      'POST /api/publico/avaliacao', 'POST /api/publico/avaliacao/clique-google',
      'POST /api/publico/avaliacao/contexto', 'POST /api/publico/avaliacao/geral',
      'POST /api/publico/link',
      'POST /api/publico/responsavel/preferencias', 'POST /api/publico/pesquisa-saida', 'GET /webhooks/:origem', 'POST /webhooks/:origem',
    ].sort())
    const semEspaco = Object.entries(CLASSIFICACAO_ROTAS).filter(([, r]) => 'autenticadaSemEspaco' in r)
    expect(semEspaco.map(([chave]) => chave).sort()).toEqual([
      'GET /api/auth/segundo-fator/estado',
      'GET /api/auth/sessao',
      'GET /api/espacos',
      'POST /api/auth/sair',
      'POST /api/auth/segundo-fator/codigos-recuperacao',
      'POST /api/auth/segundo-fator/confirmar',
      'POST /api/auth/segundo-fator/desativar',
      'POST /api/auth/segundo-fator/iniciar',
      'POST /api/espacos/ativo',
    ].sort())
    const operador = Object.entries(CLASSIFICACAO_ROTAS).filter(([, r]) => 'operadorRahz' in r)
    expect(operador.map(([chave]) => chave).sort()).toEqual([
      'GET /api/rahz/acesso',
      'GET /api/rahz/espacos',
      'GET /api/rahz/espacos/:id/conexoes',
      'GET /api/rahz/rotinas',
      'POST /api/rahz/espacos',
      'POST /api/rahz/espacos/:id/conexoes/whatsapp/mensagem-teste',
      'POST /api/rahz/espacos/:id/suporte',
      'POST /api/rahz/rotinas/resumo-diario',
      'POST /api/rahz/rotinas/tarefas/:id/tentar-novamente',
      'POST /api/rahz/teste/cobrancas',
      'POST /api/rahz/teste/pagar/:id',
      'PUT /api/rahz/espacos/:id/conexoes/whatsapp',
    ].sort())
    for (const [, rota] of [...publicas, ...semEspaco, ...operador]) expect('motivo' in rota && rota.motivo).toBeTruthy()
  })
})

it('EQP.2: leitura de escala exige equipe, edição exige dono e ações de aulas validam titular no serviço', () => {
 expect(CLASSIFICACAO_ROTAS['GET /api/equipe/alocacoes']).toEqual({bloco:'equipe',papelMinimo:'equipe'})
 for(const rota of ['POST /api/equipe/alocacoes','PATCH /api/equipe/alocacoes/:id']) expect(CLASSIFICACAO_ROTAS[rota]).toEqual({bloco:'equipe',papelMinimo:'dono'})
 for(const rota of ['POST /api/agenda/compromissos','POST /api/agenda/compromissos/:id/cancelar','POST /api/agenda/compromissos/:id/remarcar']) expect(CLASSIFICACAO_ROTAS[rota]).toEqual({bloco:'agenda',papelMinimo:'equipe'})
})

it('PRE.7: rotas de frequência exigem bloco presenca e papel mínimo equipe', () => {
  for (const rota of [
    'GET /api/presencas/pessoas/:id/frequencia',
    'GET /api/presencas/grupos/frequencia',
    'GET /api/presencas/grupos/:id/frequencia',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'presenca', papelMinimo: 'equipe' })
  }
})

it('DOC.3: pendências e geração de link de aceite exigem bloco documentos e papel mínimo dono', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/documentos/pendentes']).toEqual({
    bloco: 'documentos',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['GET /api/presencas/sem-registro']).toEqual({
    bloco: 'presenca',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['POST /api/documentos/links-aceite']).toEqual({
    bloco: 'documentos',
    papelMinimo: 'dono',
  })
})

it('EVT.4: lista e marcação do dia do evento exigem papel mínimo dono', () => {
  const esperado = { bloco: 'nucleo', papelMinimo: 'dono' }
  expect(CLASSIFICACAO_ROTAS['GET /api/eventos/:id/presenca']).toEqual(esperado)
  expect(obterAutorizacaoTipoFila('evento-resultado')).toEqual(esperado)
})

it('PRE.5: tipo de fila observacao exige bloco pessoas e papel mínimo equipe', () => {
  expect(obterAutorizacaoTipoFila('observacao')).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'equipe',
  })
})

it('DIN.1: todas as rotas de ofertas exigem bloco dinheiro e papel mínimo dono', () => {
  for (const rota of [
    'GET /api/ofertas',
    'GET /api/ofertas/:id',
    'POST /api/ofertas',
    'PATCH /api/ofertas/:id',
    'POST /api/ofertas/:id/precos',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'dinheiro', papelMinimo: 'dono' })
  }
})

it('DIN.2: todas as rotas de descontos exigem bloco dinheiro e papel mínimo dono', () => {
  for (const rota of [
    'GET /api/descontos',
    'POST /api/descontos',
    'PATCH /api/descontos/:id',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'dinheiro', papelMinimo: 'dono' })
  }
})

it('DIN.4: todas as rotas demo de assinaturas exigem bloco dinheiro, papel mínimo dono e ambientes desenvolvimento/teste', () => {
  for (const rota of [
    'POST /api/demo/assinaturas',
    'POST /api/demo/assinaturas/trocar',
    'POST /api/demo/assinaturas/sincronizar',
    'GET /api/demo/assinaturas/a-cobrar',
    'GET /api/demo/assinaturas/vinculo/:vinculoId',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({
      bloco: 'dinheiro',
      papelMinimo: 'dono',
      ambientes: ['desenvolvimento', 'teste'],
    })
  }
})

it('DIN.6: todas as rotas demo de cobranças exigem bloco dinheiro, papel mínimo dono e ambientes desenvolvimento/teste', () => {
  for (const rota of [
    'GET /api/demo/cobrancas',
    'GET /api/demo/cobrancas/em-aberto',
    'GET /api/demo/cobrancas/:id',
    'POST /api/demo/cobrancas',
    'POST /api/demo/cobrancas/:id/recebimentos',
    'POST /api/demo/cobrancas/:id/cancelar',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({
      bloco: 'dinheiro',
      papelMinimo: 'dono',
      ambientes: ['desenvolvimento', 'teste'],
    })
  }
})

it('DIN.8: todas as rotas reais de cobranças exigem bloco dinheiro e papel mínimo dono', () => {
  for (const rota of [
    'GET /api/cobrancas',
    'POST /api/cobrancas/:id/recebimentos',
    'POST /api/cobrancas/:id/recebimentos/:recebimentoId/desfazer',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'dinheiro', papelMinimo: 'dono' })
  }
})

it('DIN.5: todas as rotas reais de assinaturas exigem bloco dinheiro e papel mínimo dono', () => {
  for (const rota of [
    'GET /api/assinaturas',
    'POST /api/assinaturas',
    'POST /api/assinaturas/:id/trocar',
  ]) {
    expect(CLASSIFICACAO_ROTAS[rota]).toEqual({ bloco: 'dinheiro', papelMinimo: 'dono' })
  }
})

it('GES.1: rota de indicadores exige bloco nucleo e papel mínimo equipe (com filtro por indicador no serviço)', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/indicadores']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'equipe',
  })
})

it('AUT.1: rota de automações do espaço exige bloco nucleo e papel mínimo dono', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/automacoes/rotinas']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
})

it('INT.1: rotas de teste do provedor falso exigem operadorRahz e ambientes desenvolvimento/teste', () => {
  for (const rota of ['POST /api/rahz/teste/cobrancas', 'POST /api/rahz/teste/pagar/:id']) {
    expect(CLASSIFICACAO_ROTAS[rota]).toMatchObject({
      operadorRahz: true,
      ambientes: ['desenvolvimento', 'teste'],
    })
  }
})

it('RET.3: respostas de saída na ficha exigem dono e preparo demo fica restrito a desenvolvimento e teste', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/retencao/pessoas/:pessoaId/respostas-saida']).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['POST /api/demo/retencao/pesquisas-saida']).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'dono',
    ambientes: ['desenvolvimento', 'teste'],
  })
})

it('REP.1: rotas de reputação ficam no bloco nucleo, leitura/pedidos exigem dono e configuração exige rahz', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/reputacao/avaliacoes']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['GET /api/reputacao/campanha']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['POST /api/reputacao/pedidos']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['GET /api/reputacao/configuracao']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['PATCH /api/reputacao/configuracao']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'rahz',
  })
})

it('EVT.1 e DIN.18: criar, inscrever, confirmar e cancelar exigem dono; a equipe só consulta; a demonstração não vai a produção', () => {
  expect(CLASSIFICACAO_ROTAS['POST /api/eventos']).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
  expect(CLASSIFICACAO_ROTAS['GET /api/eventos/:id']).toEqual({ bloco: 'nucleo', papelMinimo: 'equipe' })
  expect(CLASSIFICACAO_ROTAS['POST /api/eventos/:id/inscricoes']).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
  expect(CLASSIFICACAO_ROTAS['POST /api/eventos/inscricoes/:id/confirmar']).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
  expect(CLASSIFICACAO_ROTAS['POST /api/eventos/inscricoes/:id/cancelar']).toEqual({ bloco: 'nucleo', papelMinimo: 'dono' })
  expect(CLASSIFICACAO_ROTAS['POST /api/demo/eventos']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
    ambientes: ['desenvolvimento', 'teste'],
  })
})

it('ATD.1: consulta de contatos recebidos exige bloco nucleo e papel mínimo dono', () => {
  expect(CLASSIFICACAO_ROTAS['GET /api/atendimento/contatos']).toEqual({
    bloco: 'nucleo',
    papelMinimo: 'dono',
  })
})

it('VND.1, ATD.2 e ATD.8: todas as rotas de interessados exigem dono e acompanham o bloco pessoas', () => {
  const rotas = Object.entries(CLASSIFICACAO_ROTAS).filter(([rota]) => rota.includes('/api/interessados'))
  expect(rotas).toHaveLength(13)
  expect(CLASSIFICACAO_ROTAS['POST /api/interessados/:id/respondido']).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['POST /api/interessados/:id/nao-interessado']).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'dono',
  })
  expect(CLASSIFICACAO_ROTAS['POST /api/interessados/:id/voltar']).toEqual({
    bloco: 'pessoas',
    papelMinimo: 'dono',
  })
  for (const [, regra] of rotas) expect(regra).toEqual({ bloco: 'pessoas', papelMinimo: 'dono' })
})
