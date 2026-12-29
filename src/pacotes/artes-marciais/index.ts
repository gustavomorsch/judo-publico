import { CARTOES_INDICADOR_ARTES_MARCIAIS } from './cartoes-indicador.ts'
import { RECEITAS_ARTES_MARCIAIS } from './receitas.ts'
import { DEMAIS_TERMOS_ARTES_MARCIAIS } from './termos.ts'
import { ROTULOS_TIPO_LOCAL } from '../../lib/locais.ts'
import {
  BLOCOS,
  MOTIVOS_DESCONTO,
  MOTIVOS_SAIDA_VINCULO,
  TIPOS_ORGANIZACAO,
  TIPOS_RELACAO,
  type Pacote,
} from '../tipos.ts'
import { MODELOS_MENSAGEM_ARTES_MARCIAIS } from './mensagens.ts'
import {
  MENSAGEM_ENVIO_LINK_ACEITE_ARTES_MARCIAIS,
  TEXTO_CONSENTIMENTO_DADOS_CRIANCA,
} from './termos.ts'

// A CONFERIR COM O PROFESSOR NA IMPLANTAÇÃO (NIV.3): são estimativas para a lista já nascer utilizável,
// não regra de federação nem norma oficial. A tela mostra "valor inicial" até o dono conferir cada nível.
// O critério é de quem está no nível e quer prestar a avaliação para o seguinte; o último nível não tem.
function criterioAConferir(mesesMinimos: number, idadeMinima: number) {
  return { mesesMinimos, frequenciaMinima: 70, periodoFrequenciaMeses: 3, idadeMinima }
}

export const PACOTE_ARTES_MARCIAIS = {
  receitas: RECEITAS_ARTES_MARCIAIS,
  cartoesIndicador: CARTOES_INDICADOR_ARTES_MARCIAIS,
  id: 'artes-marciais',
  versao: '1.0.0',
  nome: 'Artes marciais',
  blocos: BLOCOS,
  dicionario: {
    espaco: { singular: 'escola', plural: 'escolas', genero: 'f' },
    cliente: { singular: 'aluno', plural: 'alunos', genero: 'm' },
    contato_relacionado: { singular: 'responsável', plural: 'responsáveis', genero: 'm' },
    organizacao: { singular: 'colégio parceiro', plural: 'colégios parceiros', genero: 'm' },
    vinculo: { singular: 'matrícula', plural: 'matrículas', genero: 'f' },
    grupo: { singular: 'turma', plural: 'turmas', genero: 'f' },
    compromisso: { singular: 'aula', plural: 'aulas', genero: 'f' },
    local: { singular: 'local de aula', plural: 'locais de aula', genero: 'm' },
    presenca: { singular: 'chamada', plural: 'chamadas', genero: 'f' },
    nivel: { singular: 'faixa', plural: 'faixas', genero: 'f' },
    avaliacao_progressao: { singular: 'exame de faixa', plural: 'exames de faixa', genero: 'm' },
    evento: { singular: 'evento', plural: 'eventos', genero: 'm' },
    documento: { singular: 'documento', plural: 'documentos', genero: 'm' },
    oferta: { singular: 'plano', plural: 'planos', genero: 'm' },
    cobranca: { singular: 'mensalidade', plural: 'mensalidades', genero: 'f' },
    oportunidade: { singular: 'interessado', plural: 'interessados', genero: 'm' },
    experiencia: { singular: 'aula experimental', plural: 'aulas experimentais', genero: 'f' },
    visitante: { singular: 'visitante', plural: 'visitantes', genero: 'm' },
    pessoa_equipe: { singular: 'professor', plural: 'professores', genero: 'm' },
    renovacao: { singular: 'rematrícula', plural: 'rematrículas', genero: 'f' },
  },
  configuracao: {
    pessoas: {
      contato: 'proprio_ou_responsavel',
      tiposOrganizacao: TIPOS_ORGANIZACAO,
      tiposRelacao: TIPOS_RELACAO,
      motivosSaida: MOTIVOS_SAIDA_VINCULO,
    },
    agenda: {
      tiposLocal: ROTULOS_TIPO_LOCAL,
      motivosCancelamento: ['chuva', 'feriado', 'equipe_ausente', 'evento_parceiro', 'outro'],
    },
    presenca: {
      padrao: 'presente',
    },
    equipe: {
      funcoes: ['principal', 'instrutor', 'auxiliar'],
      formas: ['clt', 'mei', 'autonomo', 'voluntario'],
    },
    documentos: {
      termos: [
        {
          tipo: 'consentimento_dados',
          titulo: 'Consentimento para os dados da criança',
          obrigatorio: true,
          texto: TEXTO_CONSENTIMENTO_DADOS_CRIANCA,
        },
        ...DEMAIS_TERMOS_ARTES_MARCIAIS,
      ],
      mensagemEnvioLink: MENSAGEM_ENVIO_LINK_ACEITE_ARTES_MARCIAIS,
    },
    // Escala provisória do judô infantil (varia por federação): conferir com o professor na implantação.
    // Os critérios também são provisórios: ver criterioAConferir.
    niveis: {
      escala: 'judo_infantil',
      niveis: [
        { nome: 'Branca', cor: '#f5f5f5', criterio: criterioAConferir(3, 4) },
        { nome: 'Branca ponta cinza', cor: '#f5f5f5', criterio: criterioAConferir(3, 5) },
        { nome: 'Cinza', cor: '#9e9e9e', criterio: criterioAConferir(4, 6) },
        { nome: 'Cinza ponta azul', cor: '#9e9e9e', criterio: criterioAConferir(4, 7) },
        { nome: 'Azul', cor: '#1e40af', criterio: criterioAConferir(4, 8) },
        { nome: 'Azul ponta amarela', cor: '#1e40af', criterio: criterioAConferir(4, 9) },
        { nome: 'Amarela', cor: '#facc15', criterio: criterioAConferir(6, 10) },
        { nome: 'Amarela ponta laranja', cor: '#facc15', criterio: criterioAConferir(6, 11) },
        { nome: 'Laranja', cor: '#f97316', criterio: criterioAConferir(6, 12) },
        { nome: 'Laranja ponta verde', cor: '#f97316', criterio: criterioAConferir(6, 13) },
        { nome: 'Verde', cor: '#16a34a', criterio: criterioAConferir(12, 14) },
        { nome: 'Roxa', cor: '#7e22ce', criterio: criterioAConferir(12, 15) },
        { nome: 'Marrom', cor: '#78350f', criterio: criterioAConferir(12, 16) },
        { nome: 'Preta', cor: '#111111' },
      ],
    },
    dinheiro: {
      motivosDesconto: MOTIVOS_DESCONTO,
      categorias: [
        { chave: 'mensalidades', nome: 'Mensalidades', tipo: 'receita' },
        { chave: 'taxas_exame', nome: 'Taxas de exame', tipo: 'receita' },
        { chave: 'produto', nome: 'Judogi', tipo: 'receita' },
        { chave: 'aluguel', nome: 'Aluguel', tipo: 'despesa' },
        { chave: 'federacao', nome: 'Federação', tipo: 'despesa' },
        { chave: 'equipe', nome: 'Professores', tipo: 'despesa' },
        { chave: 'material', nome: 'Material', tipo: 'despesa' },
        { chave: 'impostos', nome: 'Impostos', tipo: 'despesa' },
        { chave: 'outros', nome: 'Outros', tipo: 'despesa' },
      ],
    },
    comunicacao: {
      modelos: MODELOS_MENSAGEM_ARTES_MARCIAIS,
    },
    retencao: {
      pesos: { quedaFrequencia: 4, faltasSeguidas: 4, faltasMesmoDia: 4, semPresenca: 3, atrasoPagamento: 2 },
      limites: {
        quedaPontosPercentuais: 20,
        quedaAusenciasMinimas: 2,
        faltasSeguidas: 3,
        faltasMesmoDia: 3,
        diasSemPresenca: 14,
        diasAtrasoPagamento: 15,
      },
      pontosRiscoAlto: 4,
    },
    eventos: {
      tipos: [
        { chave: 'exame_faixa', rotulo: 'Exame de faixa', comResultado: true },
        { chave: 'festa', rotulo: 'Festa' },
        { chave: 'aula_aberta', rotulo: 'Aula aberta' },
        { chave: 'campeonato', rotulo: 'Campeonato' },
      ],
    },
  },
  camposExtras: {
    pessoa: [
      {
        chave: 'registro_federacao',
        rotulo: 'Registro na federação',
        tipo: 'texto',
        maximo: 30,
      },
    ],
    inscricao: [
      {
        chave: 'peso',
        rotulo: 'Peso (kg)',
        tipo: 'numero',
        minimo: 5,
        maximo: 250,
      },
    ],
  },
} as const satisfies Pacote
