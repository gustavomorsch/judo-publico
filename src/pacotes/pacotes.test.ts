import { expect, it } from 'vitest'
import {
  obterCamposExtrasPessoaPacote,
  obterModelosMensagemPacote,
  obterMotivosDescontoPacote,
  obterMotivosSaidaPacote,
  obterPacote,
  obterRegraContatoPacote,
  obterTiposOrganizacaoPacote,
  obterTiposRelacaoPacote,
  PACOTE_ARTES_MARCIAIS,
} from './index.ts'
import {
  BLOCOS,
  MOTIVOS_DESCONTO,
  MOTIVOS_SAIDA_VINCULO,
  REGRAS_CONTATO_PESSOA,
  TERMOS_CHAVE,
  TIPOS_CAMPO_EXTRA,
  TIPOS_ORGANIZACAO,
  TIPOS_RELACAO,
  type BlocoId,
  type CampoExtraDefinicao,
  type ConfiguracaoDinheiroPacote,
  type ConfiguracaoPessoasPacote,
  type DicionarioPacote,
  type Pacote,
} from './tipos.ts'

it('define o pacote artes-marciais com os oito blocos, dicionário completo e regra de contato do pacote', () => {
  expect(BLOCOS).toEqual(['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro'])
  expect(REGRAS_CONTATO_PESSOA).toEqual(['proprio', 'proprio_ou_responsavel'])
  expect(Object.keys(PACOTE_ARTES_MARCIAIS.dicionario).sort()).toEqual([...TERMOS_CHAVE].sort())
  expect(PACOTE_ARTES_MARCIAIS).toMatchObject({
    id: 'artes-marciais', versao: '1.0.0', nome: 'Artes marciais',
    blocos: BLOCOS,
    dicionario: {
      cliente: { singular: 'aluno', plural: 'alunos', genero: 'm' },
      grupo: { singular: 'turma', plural: 'turmas', genero: 'f' },
      nivel: { singular: 'faixa', plural: 'faixas', genero: 'f' },
      presenca: { singular: 'chamada', plural: 'chamadas', genero: 'f' },
      pessoa_equipe: { singular: 'professor', plural: 'professores', genero: 'm' },
      vinculo: { singular: 'matrícula', plural: 'matrículas', genero: 'f' },
      cobranca: { singular: 'mensalidade', plural: 'mensalidades', genero: 'f' },
    },
    configuracao: {
      pessoas: {
        contato: 'proprio_ou_responsavel',
        tiposOrganizacao: TIPOS_ORGANIZACAO,
        tiposRelacao: TIPOS_RELACAO,
        motivosSaida: MOTIVOS_SAIDA_VINCULO,
      },
      dinheiro: {
        motivosDesconto: MOTIVOS_DESCONTO,
      },
    },
  })
  expect(obterPacote('artes-marciais')).toBe(PACOTE_ARTES_MARCIAIS)
  expect(obterPacote('inexistente')).toBeUndefined()
  expect(obterRegraContatoPacote(PACOTE_ARTES_MARCIAIS)).toBe('proprio_ou_responsavel')
  expect(obterRegraContatoPacote(undefined)).toBe('proprio')
  expect(obterRegraContatoPacote({ configuracao: {} })).toBe('proprio')
  expect(obterTiposOrganizacaoPacote(PACOTE_ARTES_MARCIAIS)).toEqual(['parceira', 'cliente', 'outra'])
  expect(obterTiposOrganizacaoPacote(undefined)).toEqual(['parceira', 'cliente', 'outra'])
  expect(obterTiposRelacaoPacote(PACOTE_ARTES_MARCIAIS)).toEqual([
    'mae',
    'pai',
    'responsavel_legal',
    'avo_f',
    'avo_m',
    'outro',
  ])
  expect(obterTiposRelacaoPacote(undefined)).toEqual(TIPOS_RELACAO)
  expect(obterMotivosSaidaPacote(PACOTE_ARTES_MARCIAIS)).toEqual([
    'mudou_de_cidade',
    'horario',
    'financeiro',
    'perdeu_interesse',
    'outra_academia',
    'troca_de_grupo',
    'outro',
  ])
  expect(obterMotivosSaidaPacote(undefined)).toEqual(MOTIVOS_SAIDA_VINCULO)
  expect(obterMotivosDescontoPacote(PACOTE_ARTES_MARCIAIS)).toEqual([
    'irmao',
    'bolsa',
    'pagamento_antecipado',
    'combinado',
  ])
  expect(obterMotivosDescontoPacote(undefined)).toEqual(MOTIVOS_DESCONTO)
  expect(TIPOS_CAMPO_EXTRA).toEqual(['texto', 'numero', 'data', 'lista'])
  expect(obterCamposExtrasPessoaPacote(PACOTE_ARTES_MARCIAIS)).toEqual([
    {
      chave: 'registro_federacao',
      rotulo: 'Registro na federação',
      tipo: 'texto',
      maximo: 30,
    },
  ])
  expect(obterCamposExtrasPessoaPacote(undefined)).toEqual([])
  expect(obterCamposExtrasPessoaPacote({ camposExtras: {} })).toEqual([])
  expect(obterModelosMensagemPacote(PACOTE_ARTES_MARCIAIS).map((m) => m.chave)).toEqual([
    'lembrete_antes',
    'lembrete_depois',
    'consentimento',
    'boas_vindas',
    'reativacao',
    'cuidado',
    'pesquisa_saida',
    'campanha_avaliacao',
  ])
  expect(obterModelosMensagemPacote(undefined)).toEqual([])
})

it('permite configuração tipada por bloco sem abrir o catálogo de blocos e exige os 20 termos no dicionário', () => {
  const pacote: Pacote<{ niveis: { intervaloMinimoDias: number } }> = {
    ...PACOTE_ARTES_MARCIAIS,
    configuracao: { niveis: { intervaloMinimoDias: 90 } },
  }
  const dias: number = pacote.configuracao.niveis.intervaloMinimoDias
  expect(dias).toBe(90)

  // @ts-expect-error Um bloco inexistente não pertence ao catálogo.
  const inexistente: BlocoId = 'financeiro'
  expect(BLOCOS).not.toContain(inexistente)

  const pacoteInvalido: Pacote = {
    ...PACOTE_ARTES_MARCIAIS,
    // @ts-expect-error O pacote também rejeita blocos fora do catálogo.
    blocos: ['financeiro'],
  }
  expect(pacoteInvalido.blocos).not.toEqual(PACOTE_ARTES_MARCIAIS.blocos)

  // @ts-expect-error A configuração estendida preserva o tipo do campo do bloco.
  const intervaloInvalido: typeof pacote.configuracao.niveis = { intervaloMinimoDias: '90' }
  expect(intervaloInvalido.intervaloMinimoDias).toBe('90')

  // @ts-expect-error Dicionário sem todos os termos genéricos falha na compilação.
  const dicionarioIncompleto: DicionarioPacote = {
    cliente: { singular: 'aluno', plural: 'alunos', genero: 'm' },
  }
  expect(dicionarioIncompleto.cliente.singular).toBe('aluno')

  const dicionarioGeneroInvalido: DicionarioPacote = {
    ...PACOTE_ARTES_MARCIAIS.dicionario,
    // @ts-expect-error Gênero precisa ser 'm' ou 'f'.
    cliente: { singular: 'aluno', plural: 'alunos', genero: 'x' },
  }
  expect(dicionarioGeneroInvalido.cliente.singular).toBe('aluno')

  const regraContatoInvalida: ConfiguracaoPessoasPacote = {
    // @ts-expect-error Regra de contato aceita somente 'proprio' ou 'proprio_ou_responsavel'.
    contato: 'qualquer',
  }
  expect(regraContatoInvalida.contato).toBe('qualquer')

  const pacoteContatoInvalido: Pacote = {
    ...PACOTE_ARTES_MARCIAIS,
    configuracao: {
      // @ts-expect-error Pacote também rejeita regra de contato desconhecida em configuracao.pessoas.
      pessoas: { contato: 'desconhecido' },
    },
  }
  expect(pacoteContatoInvalido.configuracao.pessoas?.contato).toBe('desconhecido')

  const tipoOrganizacaoInvalido: ConfiguracaoPessoasPacote = {
    contato: 'proprio_ou_responsavel',
    // @ts-expect-error Tipo de organização aceita somente 'parceira', 'cliente' ou 'outra'.
    tiposOrganizacao: ['colegio'],
  }
  expect(tipoOrganizacaoInvalido.tiposOrganizacao).toEqual(['colegio'])

  const tipoRelacaoInvalido: ConfiguracaoPessoasPacote = {
    contato: 'proprio_ou_responsavel',
    // @ts-expect-error Tipo de relação fora do domínio fechado não compila.
    tiposRelacao: ['tio'],
  }
  expect(tipoRelacaoInvalido.tiposRelacao).toEqual(['tio'])

  const motivoSaidaInvalido: ConfiguracaoPessoasPacote = {
    contato: 'proprio_ou_responsavel',
    // @ts-expect-error Motivo de saída fora do domínio fechado não compila.
    motivosSaida: ['ferias'],
  }
  expect(motivoSaidaInvalido.motivosSaida).toEqual(['ferias'])

  const motivoDescontoInvalido: ConfiguracaoDinheiroPacote = {
    // @ts-expect-error Motivo de desconto fora do domínio fechado não compila.
    motivosDesconto: ['indicacao'],
  }
  expect(motivoDescontoInvalido.motivosDesconto).toEqual(['indicacao'])

  const campoExtraInvalido: CampoExtraDefinicao = {
    chave: 'x',
    rotulo: 'X',
    // @ts-expect-error Tipo de campo extra fora de texto/numero/data/lista não compila.
    tipo: 'booleano',
  }
  expect(campoExtraInvalido.chave).toBe('x')
})
