import { idsDosDados, nomesPorId } from '../../encaixes/nomes.ts'
import type { DescritorEventos, EventoParaDescrever } from '../../encaixes/tipos.ts'
import { ROTULOS_TIPO_RELACAO } from '../../lib/relacoes.ts'
import { ROTULOS_MOTIVO_SAIDA } from '../../lib/vinculos.ts'
import type { MotivoSaidaVinculo, TipoRelacao } from '../../pacotes/tipos.ts'
import { TIPOS_EVENTO_PESSOA, TIPOS_EVENTO_RELACAO, TIPOS_EVENTO_VINCULO } from './eventos.ts'

function juntar(nomes: string[]): string {
  if (nomes.length <= 1) return nomes.join('')
  return `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`
}

// Frases da linha do tempo para os eventos do bloco pessoas (PES.6). Nomes de grupo, local e responsável são lidos
// agora, pelos ids gravados no evento (o evento nunca guarda nome).
export const DESCRITOR_EVENTOS_PESSOAS: DescritorEventos = {
  bloco: 'pessoas',
  tipos: [
    TIPOS_EVENTO_PESSOA.criada,
    TIPOS_EVENTO_PESSOA.atualizada,
    TIPOS_EVENTO_RELACAO.criada,
    TIPOS_EVENTO_RELACAO.alterada,
    TIPOS_EVENTO_VINCULO.aberto,
    TIPOS_EVENTO_VINCULO.encerrado,
    TIPOS_EVENTO_VINCULO.grupoTrocado,
  ],
  async descrever({ tx, espacoId, t }, eventos) {
    const grupos = await nomesPorId(tx, 'grupos', espacoId, idsDosDados(eventos, ['grupoId', 'grupoAnteriorId', 'grupoNovoId']))
    const locais = await nomesPorId(tx, 'locais', espacoId, idsDosDados(eventos, ['localId', 'localAnteriorId', 'localNovoId']))
    const pessoas = await nomesPorId(tx, 'pessoas', espacoId, idsDosDados(eventos, ['relacionadaId']))
    const grupo = t('grupo')
    const responsavel = t('contato_relacionado', { maiuscula: true })
    const camposPessoa: Record<string, string> = {
      nome: 'nome',
      organizacaoId: t('organizacao'),
      email: 'e-mail',
      telefone: 'telefone',
      origem: 'origem',
      dataNascimento: 'data de nascimento',
      veioDe: 'de onde veio',
      camposExtras: 'informações adicionais',
    }

    const rotuloGrupo = (grupoId: unknown, localId: unknown): string => {
      const nomeGrupo = grupos.get(String(grupoId)) ?? `${grupo} removido`
      const nomeLocal = locais.get(String(localId))
      return nomeLocal ? `${nomeGrupo} (${nomeLocal})` : nomeGrupo
    }

    const frase = (evento: EventoParaDescrever): string | null => {
      const d = evento.dados
      switch (evento.tipo) {
        case TIPOS_EVENTO_PESSOA.criada:
          return 'Cadastro feito'
        case TIPOS_EVENTO_PESSOA.atualizada: {
          const campos = Array.isArray(d.camposAlterados)
            ? d.camposAlterados.map((c) => camposPessoa[String(c)]).filter((c): c is string => Boolean(c))
            : []
          return campos.length > 0 ? `Cadastro atualizado: ${juntar(campos)}` : 'Cadastro atualizado'
        }
        case TIPOS_EVENTO_RELACAO.criada: {
          const nome = pessoas.get(String(d.relacionadaId)) ?? 'pessoa removida'
          const tipo = ROTULOS_TIPO_RELACAO[d.tipo as TipoRelacao]
          return `${responsavel} ligado: ${nome}${tipo ? ` (${tipo})` : ''}`
        }
        case TIPOS_EVENTO_RELACAO.alterada:
          return `${responsavel}: dados da ligação alterados (${pessoas.get(String(d.relacionadaId)) ?? 'pessoa removida'})`
        case TIPOS_EVENTO_VINCULO.aberto:
          // A troca de grupo grava também a abertura do vínculo novo; a frase da troca já conta as duas.
          if (d.trocaDeVinculoId) return null
          return d.reabertura ? `Voltou para ${rotuloGrupo(d.grupoId, d.localId)}` : `Entrou em ${rotuloGrupo(d.grupoId, d.localId)}`
        case TIPOS_EVENTO_VINCULO.encerrado: {
          const motivo = ROTULOS_MOTIVO_SAIDA[d.motivoSaida as MotivoSaidaVinculo]
          return `Saiu de ${rotuloGrupo(d.grupoId, d.localId)}${motivo ? `: ${motivo}` : ''}`
        }
        case TIPOS_EVENTO_VINCULO.grupoTrocado:
          return `Mudou de ${grupo}: ${rotuloGrupo(d.grupoAnteriorId, d.localAnteriorId)} para ${rotuloGrupo(d.grupoNovoId, d.localNovoId)}`
        default:
          return 'Registro no histórico'
      }
    }

    return new Map(eventos.map((evento) => [evento.id, frase(evento)]))
  },
}
