import { sql } from 'drizzle-orm'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { compromissos } from '../../src/blocos/agenda/index.ts'
import { alocacoes } from '../../src/blocos/equipe/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { presencas } from '../../src/blocos/presenca/index.ts'
import { calcularRiscosDoEspacoNoBanco } from '../../src/blocos/retencao/index.ts'
import { executarEncaixesHoje, ENCAIXES_PRODUCAO } from '../../src/encaixes/index.ts'
import type { SituacaoPresenca } from '../../src/lib/presencas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { comTransacaoLeituraNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import type { BancoTeste } from '../banco/preparar.ts'

// O seed roda "em maio" e o cálculo em 28/11/2026: as aulas do seed ficam fora do período lido, e as cobranças
// de Ana (vinculoA3) já venceram há mais de 15 dias. Cada teste monta a presença que precisa.
export const AGORA_SEED_RET = new Date('2026-05-04T15:00:00.000Z')
export const AGORA_RET = new Date('2026-11-28T15:00:00.000Z')

export async function semearRetencao(banco: BancoTeste) {
  await semearEspacosDemo(banco.db, { agora: AGORA_SEED_RET })
  // Este cenário próprio lança as duas crianças no mesmo grupo e aloca o titular nele.
  // A demonstração COM.10 usa grupos distintos; a prova do RET.2 mantém sua configuração explícita.
  await banco.db.execute(sql`update public.vinculos set grupo_id = ${DEMO_IDS.grupoHojeSemEquipe}::uuid, local_id = ${DEMO_IDS.localA}::uuid
    where espaco_id = ${DEMO_IDS.espacoA}::uuid and id in (${DEMO_IDS.vinculoA3}::uuid, ${DEMO_IDS.vinculoA4}::uuid)`)
}

export async function lancarAulas(
  banco: BancoTeste,
  marcas: Array<{ dia: string } & Partial<Record<'ana' | 'bento', SituacaoPresenca>>>,
) {
  for (const marca of marcas) {
    const compromissoId = gerarId()
    await banco.db.insert(compromissos).values({
      id: compromissoId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoHojeSemEquipe,
      localId: DEMO_IDS.localA,
      dia: marca.dia,
      horaInicio: '10:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    const linhas = [
      { pessoaId: DEMO_IDS.anaA, situacao: marca.ana },
      { pessoaId: DEMO_IDS.bentoA, situacao: marca.bento },
    ].flatMap(({ pessoaId, situacao }) =>
      situacao
        ? [{ id: gerarId(), espacoId: DEMO_IDS.espacoA, compromissoId, pessoaId, situacao, marcadoEm: new Date(`${marca.dia}T14:00:00.000Z`) }]
        : [],
    )
    if (linhas.length > 0) await banco.db.insert(presencas).values(linhas)
  }
}

// Ana: 27 de 30 (90%) de agosto a outubro e 4 de 10 (40%) em novembro, sem faltas seguidas nem dia da semana repetido: a queda é o único sinal.
// Bento: presente em todas.
export async function lancarQuedaDaAna(banco: BancoTeste) {
  const marcas = ['2026-08', '2026-09', '2026-10'].flatMap((mes) =>
    Array.from({ length: 10 }, (_, i) => ({
      dia: `${mes}-${String(i * 2 + 1).padStart(2, '0')}`,
      ana: (i === 4 ? 'falta' : 'presente') as SituacaoPresenca,
      bento: 'presente' as const,
    })),
  )
  const novembro = ['falta', 'falta', 'presente', 'falta', 'presente', 'falta', 'presente', 'falta', 'presente', 'falta'] as const
  await lancarAulas(banco, [
    ...marcas,
    ...novembro.map((ana, i) => ({ dia: `2026-11-${String(i * 2 + 7).padStart(2, '0')}`, ana, bento: 'presente' as const })),
  ])
}

export const adiarCobrancas = (banco: BancoTeste) =>
  banco.db.execute(sql`update public.cobrancas set vencimento = '2027-06-30' where situacao in ('aberta', 'parcial')`)

export async function tornarTitular(banco: BancoTeste, grupoId?: string, papel: 'titular' | 'auxiliar' = 'titular') {
  const destino = grupoId ?? (await banco.db.execute<{ grupo_id: string }>(sql`
    select grupo_id from public.vinculos where espaco_id = ${DEMO_IDS.espacoA}::uuid and id = ${DEMO_IDS.vinculoA3}::uuid
  `)).rows[0]!.grupo_id
  return banco.db.insert(alocacoes).values({
    id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.pessoaEquipeA,
    grupoId: destino, papel, inicioEm: '2026-01-11',
  })
}

export const calcularRiscos = (banco: BancoTeste, agora = AGORA_RET, espacoId: string = DEMO_IDS.espacoA) =>
  comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) =>
    calcularRiscosDoEspacoNoBanco(tx as unknown as TransacaoNodePg, espacoId, { agora }),
  )

export async function lerAlerta(banco: BancoTeste, contexto: ContextoSessao, agora = AGORA_RET) {
  const erros: unknown[] = []
  const hoje = await comTransacaoLeituraNoBanco(banco.db, contexto, (tx) =>
    executarEncaixesHoje({
      tx: tx as unknown as TransacaoNodePg,
      contexto,
      espaco: {
        id: contexto.espacoId,
        nome: 'Judô Exemplo',
        pacoteId: PACOTE_ARTES_MARCIAIS.id,
        blocosLigados: PACOTE_ARTES_MARCIAIS.blocos,
        dicionario: {},
      } as Parameters<typeof executarEncaixesHoje>[0]['espaco'],
      agora,
      encaixes: ENCAIXES_PRODUCAO.filter((e) => e.id === 'retencao.risco_afastamento'),
      aoFalharEncaixe: (_encaixe, erro) => erros.push(erro),
    }),
  )
  if (erros.length > 0) throw erros[0]
  const cartao = hoje.cartoes[0]
  return cartao ? { titulo: cartao.titulo, ...(cartao.subtitulo ? { subtitulo: cartao.subtitulo } : {}), itens: cartao.conteudo.tipo === 'lista' ? cartao.conteudo.itens : [] } : null
}
