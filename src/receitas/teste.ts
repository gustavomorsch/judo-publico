import { TIPO_EVENTO_TESTE_AUTOMACOES, type DefinicaoReceita } from '../blocos/automacoes/index.ts'
import { lerConfiguracaoMensagensNoBanco, obterTextoModeloNoBanco, prepararMensagemNoBanco } from '../blocos/comunicacao/index.ts'
import { obterContatoPessoaNoBanco, obterContatoPessoaSistemaNoBanco } from '../blocos/pessoas/index.ts'
import { renderizarTextoModelo, montarVariaveisModelo } from '../lib/comunicacao.ts'
import { extrairPrimeiroNome } from '../lib/documentos.ts'
import { ErroTarefaCodigo } from '../blocos/nucleo/index.ts'

// "Evento X prepara mensagem": prova do motor em desenvolvimento e teste, nunca em produção.
export const receitaTeste: DefinicaoReceita = {
  chave: 'teste.evento_prepara_mensagem',
  gatilho: { tipo: 'evento', eventos: [TIPO_EVENTO_TESTE_AUTOMACOES] },
  condicao: ({ evento }) => (evento?.dados.elegivel === false ? 'NAO_ELEGIVEL' : null),
  previa: async ({ tx, espacoId, evento, sistema }) => {
    const pessoaId = evento!.alvoId
    const pessoa = sistema ? await obterContatoPessoaSistemaNoBanco(tx, pessoaId) : await obterContatoPessoaNoBanco(tx, espacoId, pessoaId)
    const nome = pessoa?.nome
    const config = await lerConfiguracaoMensagensNoBanco(tx, espacoId)
    const modelo = await obterTextoModeloNoBanco(tx, espacoId, 'boas_vindas', config?.pacoteId)
    if (!nome || !config || !modelo) throw new ErroTarefaCodigo('DADOS_REMOVIDOS')
    return { destinatarioId: pessoaId, destino: pessoa?.telefone ?? '', destinatario: nome, texto: renderizarTextoModelo(modelo,
      montarVariaveisModelo({ contatoRelacionado: extrairPrimeiroNome(nome), espaco: config.nome })).trim() }
  },
  acao: async ({ tx, espacoId, agora, execucaoId, evento, previaAprovada }) => {
    const resultado = await prepararMensagemNoBanco(tx, { espacoId }, {
      pessoaId: evento!.alvoId,
      modelo: 'boas_vindas',
      variaveis: {},
      origem: { bloco: 'automacoes', id: execucaoId },
      chave: `automacoes:${execucaoId}`,
    }, { agora: () => agora, modo: 'sistema', ...(previaAprovada ? { previaEsperada: {
      pessoaId: previaAprovada.destinatarioId, telefone: previaAprovada.destino, textoFinal: previaAprovada.texto,
    } } : {}) })
    if (!resultado.ok) throw new ErroTarefaCodigo(resultado.code)
    return { mensagemId: resultado.dados.mensagem.id }
  },
}
