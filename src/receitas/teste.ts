import { TIPO_EVENTO_TESTE_AUTOMACOES, type DefinicaoReceita } from '../blocos/automacoes/index.ts'
import { prepararMensagemNoBanco } from '../blocos/comunicacao/index.ts'
import { ErroTarefaCodigo } from '../blocos/nucleo/index.ts'

// "Evento X prepara mensagem": prova do motor em desenvolvimento e teste, nunca em produção.
export const receitaTeste: DefinicaoReceita = {
  chave: 'teste.evento_prepara_mensagem',
  gatilho: { tipo: 'evento', eventos: [TIPO_EVENTO_TESTE_AUTOMACOES] },
  condicao: ({ evento }) => (evento?.dados.elegivel === false ? 'NAO_ELEGIVEL' : null),
  acao: async ({ tx, espacoId, agora, execucaoId, evento }) => {
    const resultado = await prepararMensagemNoBanco(tx, { espacoId }, {
      pessoaId: evento!.alvoId,
      modelo: 'boas_vindas',
      variaveis: {},
      origem: { bloco: 'automacoes', id: execucaoId },
      chave: `automacoes:${execucaoId}`,
    }, { agora: () => agora, modo: 'sistema' })
    if (!resultado.ok) throw new ErroTarefaCodigo(resultado.code)
    return { mensagemId: resultado.dados.mensagem.id }
  },
}
