import { grupos, locais } from '../../src/blocos/agenda/index.ts'
import {
  lerConfiguracaoNiveisPacote,
  montarNiveisDoPacote,
  niveis,
  progressoes,
} from '../../src/blocos/niveis/index.ts'
import { authUsers, espacos, membros } from '../../src/blocos/nucleo/index.ts'
import { organizacoes, pessoas, relacoes, vinculos } from '../../src/blocos/pessoas/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { conferirAmbienteSeed } from './index.ts'
import type { DbInsercao, OpcoesSeedDemo } from './tipos.ts'

export const TOTAL_PESSOAS_VOLUME = 500

// IDs determinísticos exclusivos para o espaço de volume (fora de SEEDS_BLOCOS e fora da prévia).
export const DEMO_VOLUME_IDS = {
  espaco: '019b0000-0000-7000-8000-000000000001',
  dono: '019b0000-0000-7000-8000-000000000011',
  equipe: '019b0000-0000-7000-8000-000000000012',
  organizacaoColegio: '019b0000-0000-7000-8000-000000000101',
  localSede: '019b0000-0000-7000-8000-000000000201',
  localColegio: '019b0000-0000-7000-8000-000000000202',
  grupoInfantil6a9: '019b0000-0000-7000-8000-000000000301',
  grupoInfantil4a5: '019b0000-0000-7000-8000-000000000302',
  grupoJuvenil: '019b0000-0000-7000-8000-000000000303',
  grupoAdulto: '019b0000-0000-7000-8000-000000000304',
  pessoaJoaoPedro: '019b0000-0000-7000-8000-000000100001',
  pessoaJoaoCarlos: '019b0000-0000-7000-8000-000000100002',
  pessoaHelenaCosta: '019b0000-0000-7000-8000-000000100003',
  pessoaMariaSouza: '019b0000-0000-7000-8000-000000100004',
  relacaoHelenaJoaoCarlos: '019b0000-0000-7000-8000-000000200001',
} as const

export const DEMO_VOLUME_EMAILS = {
  dono: 'dono-volume@demo.example',
  equipe: 'equipe-volume@demo.example',
} as const

// Contagens determinísticas do espaço de volume para validação em testes de integração e E2E.
export const CONTAGENS_VOLUME = {
  total: TOTAL_PESSOAS_VOLUME,
  ativos: 375,
  inativos: 125,
  ativosInfantil6a9: 95,
  buscaJoao: 3,
  buscaSouza: 1,
} as const

const NOMES_GENERICOS = [
  'Ágata',
  'Álvaro',
  'Bárbara',
  'Caio',
  'Débora',
  'Érico',
  'Fábio',
  'Gisele',
  'Hélio',
  'Inês',
  'Júlia',
  'Lívia',
  'Márcio',
  'Natália',
  'Otávio',
  'Patrícia',
  'Rafael',
  'Sérgio',
  'Tânia',
  'Vinícius',
] as const

const SOBRENOMES_GENERICOS = [
  'Almeida',
  'Araújo',
  'Barbosa',
  'Cardoso',
  'Carvalho',
  'Correia',
  'Dias',
  'Duarte',
  'Ferreira',
  'Freitas',
  'Gomes',
  'Lima',
  'Martins',
  'Mendes',
  'Monteiro',
  'Moreira',
  'Nogueira',
  'Oliveira',
  'Pereira',
  'Ribeiro',
  'Rocha',
  'Santos',
  'Silva',
  'Teixeira',
  'Vieira',
] as const

export function idNivelVolume(indice: number): string {
  return `019b0000-0000-7000-8000-00000001${String(indice + 1).padStart(4, '0')}`
}

function idPessoaVolume(sequencia: number): string {
  return `019b0000-0000-7000-8000-0000001${String(sequencia).padStart(5, '0')}`
}

function idVinculoVolume(sequencia: number): string {
  return `019b0000-0000-7000-8000-0000003${String(sequencia).padStart(5, '0')}`
}

function idProgressaoVolume(sequencia: number): string {
  return `019b0000-0000-7000-8000-0000004${String(sequencia).padStart(5, '0')}`
}

function dividirEmLotes<T>(itens: readonly T[], tamanho: number): T[][] {
  const lotes: T[][] = []
  for (let i = 0; i < itens.length; i += tamanho) {
    lotes.push(itens.slice(i, i + tamanho))
  }
  return lotes
}

export async function semearVolumePessoas(
  db: DbInsercao,
  opcoes: Pick<OpcoesSeedDemo, 'ambiente'> = {},
): Promise<void> {
  conferirAmbienteSeed(opcoes)

  const configuracaoNiveis = lerConfiguracaoNiveisPacote(PACOTE_ARTES_MARCIAIS)

  await db.transaction(async (tx) => {
    const txDb = tx as unknown as DbInsercao

    await txDb
      .insert(authUsers)
      .values([
        {
          id: DEMO_VOLUME_IDS.dono,
          name: 'Mestre Volume',
          email: DEMO_VOLUME_EMAILS.dono,
          emailVerified: true,
        },
        {
          id: DEMO_VOLUME_IDS.equipe,
          name: 'Professor Volume',
          email: DEMO_VOLUME_EMAILS.equipe,
          emailVerified: true,
        },
      ])
      .onConflictDoNothing()

    await txDb
      .insert(espacos)
      .values({
        id: DEMO_VOLUME_IDS.espaco,
        nome: 'Judô Volume 500',
        fuso: 'America/Sao_Paulo',
        pacoteId: PACOTE_ARTES_MARCIAIS.id,
        pacoteVersao: PACOTE_ARTES_MARCIAIS.versao,
        blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos],
        marca: {},
      })
      .onConflictDoNothing()

    await txDb
      .insert(membros)
      .values([
        {
          espacoId: DEMO_VOLUME_IDS.espaco,
          usuarioId: DEMO_VOLUME_IDS.dono,
          nome: 'Mestre Volume',
          papel: 'dono',
        },
        {
          espacoId: DEMO_VOLUME_IDS.espaco,
          usuarioId: DEMO_VOLUME_IDS.equipe,
          nome: 'Professor Volume',
          papel: 'equipe',
        },
      ])
      .onConflictDoNothing()

    await txDb
      .insert(organizacoes)
      .values({
        id: DEMO_VOLUME_IDS.organizacaoColegio,
        espacoId: DEMO_VOLUME_IDS.espaco,
        nome: 'Colégio Parceiro Volume',
        tipo: 'parceira',
        observacao: 'Unidade parceira para o conjunto de volume.',
      })
      .onConflictDoNothing()

    await txDb
      .insert(locais)
      .values([
        {
          id: DEMO_VOLUME_IDS.localSede,
          espacoId: DEMO_VOLUME_IDS.espaco,
          nome: 'Sede Volume',
          tipo: 'sede',
          endereco: 'Rua Principal, 500',
          organizacaoId: null,
          ativo: true,
        },
        {
          id: DEMO_VOLUME_IDS.localColegio,
          espacoId: DEMO_VOLUME_IDS.espaco,
          nome: 'Colégio Parceiro Volume',
          tipo: 'colegio_parceiro',
          endereco: 'Av. Escolar, 250',
          organizacaoId: DEMO_VOLUME_IDS.organizacaoColegio,
          ativo: true,
        },
      ])
      .onConflictDoNothing()

    const listaGrupos = [
      {
        id: DEMO_VOLUME_IDS.grupoInfantil6a9,
        localId: DEMO_VOLUME_IDS.localSede,
        nome: 'Infantil 6 a 9',
        diasSemana: [2, 4],
        horaInicio: '17:00',
        duracaoMin: 60,
        idadeMin: 6,
        idadeMax: 9,
      },
      {
        id: DEMO_VOLUME_IDS.grupoInfantil4a5,
        localId: DEMO_VOLUME_IDS.localSede,
        nome: 'Infantil 4 a 5',
        diasSemana: [1, 3],
        horaInicio: '16:00',
        duracaoMin: 50,
        idadeMin: 4,
        idadeMax: 5,
      },
      {
        id: DEMO_VOLUME_IDS.grupoJuvenil,
        localId: DEMO_VOLUME_IDS.localColegio,
        nome: 'Juvenil 10 a 13',
        diasSemana: [2, 4],
        horaInicio: '18:00',
        duracaoMin: 60,
        idadeMin: 10,
        idadeMax: 13,
      },
      {
        id: DEMO_VOLUME_IDS.grupoAdulto,
        localId: DEMO_VOLUME_IDS.localSede,
        nome: 'Adulto',
        diasSemana: [1, 3, 5],
        horaInicio: '19:30',
        duracaoMin: 75,
        idadeMin: 14,
        idadeMax: null,
      },
    ] as const

    await txDb
      .insert(grupos)
      .values(
        listaGrupos.map((g) => ({
          id: g.id,
          espacoId: DEMO_VOLUME_IDS.espaco,
          localId: g.localId,
          nome: g.nome,
          diasSemana: [...g.diasSemana],
          horaInicio: g.horaInicio,
          duracaoMin: g.duracaoMin,
          idadeMin: g.idadeMin,
          idadeMax: g.idadeMax,
          capacidade: 150,
          inicioEm: '2025-01-01',
          fimEm: null,
        })),
      )
      .onConflictDoNothing()

    if (configuracaoNiveis) {
      await txDb
        .insert(niveis)
        .values(
          montarNiveisDoPacote(DEMO_VOLUME_IDS.espaco, configuracaoNiveis, (indice) =>
            idNivelVolume(indice),
          ),
        )
        .onConflictDoNothing()
    }

    const linhasPessoas: Array<typeof pessoas.$inferInsert> = [
      {
        id: DEMO_VOLUME_IDS.pessoaJoaoPedro,
        espacoId: DEMO_VOLUME_IDS.espaco,
        organizacaoId: null,
        nome: 'João Pedro',
        telefone: '+5521998000001',
        email: null,
        origem: 'indicacao',
        dataNascimento: '2018-05-10',
      },
      {
        id: DEMO_VOLUME_IDS.pessoaJoaoCarlos,
        espacoId: DEMO_VOLUME_IDS.espaco,
        organizacaoId: null,
        nome: 'João Carlos',
        telefone: '+5521998000002',
        email: null,
        origem: 'indicacao',
        dataNascimento: '1984-07-12',
      },
      {
        id: DEMO_VOLUME_IDS.pessoaHelenaCosta,
        espacoId: DEMO_VOLUME_IDS.espaco,
        organizacaoId: null,
        nome: 'Helena Costa',
        telefone: null,
        email: null,
        origem: 'indicacao',
        dataNascimento: '2019-03-15',
      },
      {
        id: DEMO_VOLUME_IDS.pessoaMariaSouza,
        espacoId: DEMO_VOLUME_IDS.espaco,
        organizacaoId: null,
        nome: 'Maria Souza',
        telefone: '+5521998000004',
        email: null,
        origem: 'site',
        dataNascimento: '2015-08-22',
      },
    ]

    const linhasVinculos: Array<typeof vinculos.$inferInsert> = [
      {
        id: idVinculoVolume(1),
        espacoId: DEMO_VOLUME_IDS.espaco,
        pessoaId: DEMO_VOLUME_IDS.pessoaJoaoPedro,
        grupoId: DEMO_VOLUME_IDS.grupoInfantil6a9,
        localId: DEMO_VOLUME_IDS.localSede,
        inicioEm: '2026-02-01',
        fimEm: null,
        motivoSaida: null,
        observacaoSaida: null,
      },
      {
        id: idVinculoVolume(2),
        espacoId: DEMO_VOLUME_IDS.espaco,
        pessoaId: DEMO_VOLUME_IDS.pessoaHelenaCosta,
        grupoId: DEMO_VOLUME_IDS.grupoInfantil6a9,
        localId: DEMO_VOLUME_IDS.localSede,
        inicioEm: '2026-02-01',
        fimEm: null,
        motivoSaida: null,
        observacaoSaida: null,
      },
      {
        id: idVinculoVolume(3),
        espacoId: DEMO_VOLUME_IDS.espaco,
        pessoaId: DEMO_VOLUME_IDS.pessoaMariaSouza,
        grupoId: DEMO_VOLUME_IDS.grupoJuvenil,
        localId: DEMO_VOLUME_IDS.localColegio,
        inicioEm: '2026-02-01',
        fimEm: null,
        motivoSaida: null,
        observacaoSaida: null,
      },
    ]

    const linhasProgressoes: Array<typeof progressoes.$inferInsert> = []
    if (configuracaoNiveis) {
      linhasProgressoes.push(
        {
          id: idProgressaoVolume(1),
          espacoId: DEMO_VOLUME_IDS.espaco,
          pessoaId: DEMO_VOLUME_IDS.pessoaJoaoPedro,
          nivelId: idNivelVolume(6),
          concedidaEm: '2026-06-15',
          concedidaPor: DEMO_VOLUME_IDS.dono,
          origem: 'exame',
          observacao: null,
        },
        {
          id: idProgressaoVolume(2),
          espacoId: DEMO_VOLUME_IDS.espaco,
          pessoaId: DEMO_VOLUME_IDS.pessoaHelenaCosta,
          nivelId: idNivelVolume(0),
          concedidaEm: '2026-03-01',
          concedidaPor: DEMO_VOLUME_IDS.dono,
          origem: 'manual',
          observacao: null,
        },
        {
          id: idProgressaoVolume(3),
          espacoId: DEMO_VOLUME_IDS.espaco,
          pessoaId: DEMO_VOLUME_IDS.pessoaMariaSouza,
          nivelId: idNivelVolume(2),
          concedidaEm: '2026-05-10',
          concedidaPor: DEMO_VOLUME_IDS.dono,
          origem: 'exame',
          observacao: null,
        },
      )
    }

    const anosPorGrupo = [2018, 2021, 2014, 1998] as const
    const niveisDisponiveis = configuracaoNiveis?.niveis.length ?? 0
    let sequenciaVinculo = 4
    let sequenciaProgressao = 4
    let contadorAtivosExtras = 0
    let contadorEncerrados = 0

    for (let indice = 4; indice < TOTAL_PESSOAS_VOLUME; indice++) {
      const sequencia = indice + 1
      const pessoaId = idPessoaVolume(sequencia)
      const primeiroNome = NOMES_GENERICOS[(indice - 4) % NOMES_GENERICOS.length]!
      const sobrenome =
        SOBRENOMES_GENERICOS[Math.floor((indice - 4) / NOMES_GENERICOS.length) % SOBRENOMES_GENERICOS.length]!
      const mes = String(((indice % 12) + 1)).padStart(2, '0')
      const dia = String(((indice % 27) + 1)).padStart(2, '0')

      const ehAtivo = indice % 4 !== 0
      const grupoIndice = ehAtivo
        ? contadorAtivosExtras % listaGrupos.length
        : contadorEncerrados % listaGrupos.length
      const grupoAlvo = listaGrupos[grupoIndice]!
      const anoNascimento = anosPorGrupo[grupoIndice]!

      linhasPessoas.push({
        id: pessoaId,
        espacoId: DEMO_VOLUME_IDS.espaco,
        organizacaoId: null,
        nome: `${primeiroNome} ${sobrenome}`,
        telefone: `+5521998${String(sequencia).padStart(6, '0')}`,
        email: null,
        origem: indice % 2 === 0 ? 'indicacao' : 'site',
        dataNascimento: `${anoNascimento}-${mes}-${dia}`,
      })

      if (ehAtivo) {
        contadorAtivosExtras += 1
        linhasVinculos.push({
          id: idVinculoVolume(sequenciaVinculo++),
          espacoId: DEMO_VOLUME_IDS.espaco,
          pessoaId,
          grupoId: grupoAlvo.id,
          localId: grupoAlvo.localId,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        })
        if (niveisDisponiveis > 0) {
          linhasProgressoes.push({
            id: idProgressaoVolume(sequenciaProgressao++),
            espacoId: DEMO_VOLUME_IDS.espaco,
            pessoaId,
            nivelId: idNivelVolume(indice % Math.min(niveisDisponiveis, 8)),
            concedidaEm: '2026-04-01',
            concedidaPor: DEMO_VOLUME_IDS.dono,
            origem: 'exame',
            observacao: null,
          })
        }
      } else if (indice % 8 === 0) {
        contadorEncerrados += 1
        linhasVinculos.push({
          id: idVinculoVolume(sequenciaVinculo++),
          espacoId: DEMO_VOLUME_IDS.espaco,
          pessoaId,
          grupoId: grupoAlvo.id,
          localId: grupoAlvo.localId,
          inicioEm: '2025-02-01',
          fimEm: '2026-01-15',
          motivoSaida: 'mudou_de_cidade',
          observacaoSaida: null,
        })
      }
    }

    for (const lote of dividirEmLotes(linhasPessoas, 100)) {
      await txDb.insert(pessoas).values(lote).onConflictDoNothing()
    }

    await txDb
      .insert(relacoes)
      .values({
        id: DEMO_VOLUME_IDS.relacaoHelenaJoaoCarlos,
        espacoId: DEMO_VOLUME_IDS.espaco,
        pessoaId: DEMO_VOLUME_IDS.pessoaHelenaCosta,
        relacionadaId: DEMO_VOLUME_IDS.pessoaJoaoCarlos,
        tipo: 'pai',
        financeiro: true,
        contatoPrincipal: true,
        podeBuscar: true,
      })
      .onConflictDoNothing()

    for (const lote of dividirEmLotes(linhasVinculos, 100)) {
      await txDb.insert(vinculos).values(lote).onConflictDoNothing()
    }

    for (const lote of dividirEmLotes(linhasProgressoes, 100)) {
      await txDb.insert(progressoes).values(lote).onConflictDoNothing()
    }
  })
}
