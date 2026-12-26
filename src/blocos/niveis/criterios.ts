import { and, eq } from 'drizzle-orm'
import type { CriterioDoNivelDto, CriterioNivelDto } from '../../lib/elegibilidade.ts'
import type { NivelDto } from '../../lib/niveis.ts'
import { obterPacote, type Pacote } from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, listarMeusEspacosComContextoNoBanco, papelAtendeMinimo } from '../nucleo/index.ts'
import { lerConfiguracaoNiveisPacote } from './config.ts'
import { criteriosNivel, niveis } from './esquema.ts'
import { erroValidacao, listarNiveis, type ExecutorTransacaoNiveis, type ResultadoServicoNiveis } from './servico.ts'
import { esquemaCriterioNivel, esquemaParametroIdNivel } from './validacao.ts'

const proibido = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Somente o dono pode mudar os critérios.' } as const

// Sem linha no banco vale o valor inicial do pacote, casado pela escala e pelo nome do nível. A leitura nunca grava:
// assim os espaços que já existiam passam a ter critério, e a tela mostra que ele ainda não foi conferido.
export async function carregarCriteriosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  catalogo: readonly NivelDto[],
  resolverPacote: (id: string) => Pacote | undefined = obterPacote,
): Promise<Map<string, CriterioDoNivelDto>> {
  const espaco = (await listarMeusEspacosComContextoNoBanco(tx)).find((item) => item.id === espacoId)
  const pacote = resolverPacote(espaco?.pacoteId ?? '')
  const configuracao = pacote ? lerConfiguracaoNiveisPacote(pacote) : null
  const gravados = await tx
    .select({
      nivelId: criteriosNivel.nivelId,
      mesesMinimos: criteriosNivel.mesesMinimos,
      frequenciaMinima: criteriosNivel.frequenciaMinima,
      periodoFrequenciaMeses: criteriosNivel.periodoFrequenciaMeses,
      idadeMinima: criteriosNivel.idadeMinima,
    })
    .from(criteriosNivel)
    .where(eq(criteriosNivel.espacoId, espacoId))
  const porNivel = new Map(gravados.map(({ nivelId, ...criterio }) => [nivelId, criterio]))
  return new Map(
    catalogo.map((nivel): [string, CriterioDoNivelDto] => {
      const gravado = porNivel.get(nivel.id)
      if (gravado) return [nivel.id, { nivelId: nivel.id, criterio: gravado, inicial: false }]
      const doPacote =
        configuracao?.escala === nivel.escala
          ? configuracao.niveis.find((item) => item.nome === nivel.nome)?.criterio
          : undefined
      return [nivel.id, { nivelId: nivel.id, criterio: doPacote ?? null, inicial: doPacote !== undefined }]
    }),
  )
}

export async function listarCriterios(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
): Promise<ResultadoServicoNiveis<CriterioDoNivelDto[]>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  return executar(contexto, async (tx) => {
    const catalogo = await listarNiveis((_ctx, fn) => fn(tx), contexto, { incluirInativos: true })
    return { ok: true, dados: [...(await carregarCriteriosNoBanco(tx, contexto.espacoId, catalogo)).values()] }
  })
}

// Grava ou confere o critério de um nível. Salvar sem mudar nada também vale: registra que o valor inicial foi conferido.
export async function salvarCriterio(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: CriterioNivelDto,
): Promise<ResultadoServicoNiveis<CriterioDoNivelDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  const param = esquemaParametroIdNivel.safeParse({ id: idBruto })
  if (!param.success) return erroValidacao(param.error.issues)
  const validado = esquemaCriterioNivel.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const nivelId = param.data.id.toLowerCase()

  return executar(contexto, async (tx): Promise<ResultadoServicoNiveis<CriterioDoNivelDto>> => {
    const [nivel] = await tx
      .select({ id: niveis.id })
      .from(niveis)
      .where(and(eq(niveis.espacoId, contexto.espacoId), eq(niveis.id, nivelId)))
      .limit(1)
    if (!nivel) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Nível não encontrado neste espaço.' }
    await tx
      .insert(criteriosNivel)
      .values({ id: gerarId(), espacoId: contexto.espacoId, nivelId, ...validado.data })
      .onConflictDoUpdate({ target: [criteriosNivel.espacoId, criteriosNivel.nivelId], set: validado.data })
    return { ok: true, dados: { nivelId, criterio: validado.data, inicial: false } }
  })
}
