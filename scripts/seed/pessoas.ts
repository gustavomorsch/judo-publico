import { leiturasSaude, observacoes, organizacoes, pessoas, relacoes, segmentos, vinculos } from '../../src/blocos/pessoas/index.ts'
import { idNivelDemo } from './niveis.ts'
import { DEMO_EMAILS, DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedPessoas: SeedBloco = {
  nome: 'pessoas',

  async semear(db) {
    await db
      .insert(organizacoes)
      .values([
        {
          id: DEMO_IDS.organizacaoA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Colégio Exemplo A',
          tipo: 'parceira',
          observacao: null,
        },
        {
          id: DEMO_IDS.organizacaoColegioX,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Colégio X',
          tipo: 'parceira',
          observacao: 'Aulas no contraturno escolar.',
        },
        {
          id: DEMO_IDS.organizacaoFederacaoA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Federação de Judô do RJ',
          tipo: 'outra',
          observacao: 'Entidade estadual de filiação e eventos.',
        },
        {
          id: DEMO_IDS.organizacaoB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Colégio Filial B',
          tipo: 'parceira',
          observacao: null,
        },
        {
          id: DEMO_IDS.organizacaoFederacaoB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Federação de Judô do RJ',
          tipo: 'outra',
          observacao: 'Entidade estadual de filiação e eventos.',
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(pessoas)
      .values([
        {
          id: DEMO_IDS.pessoaA1,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: DEMO_IDS.organizacaoA,
          nome: 'Lucas Exemplo',
          email: DEMO_EMAILS.pessoaA1,
          telefone: '+5521999990001',
          origem: 'indicacao',
          camposExtras: { registro_federacao: 'RJ-10001' },
        },
        {
          id: DEMO_IDS.pessoaA2,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: DEMO_IDS.organizacaoA,
          nome: 'Marina Exemplo',
          email: null,
          telefone: '+5521999990001',
          origem: 'colegio',
          dataNascimento: '2018-11-20',
          veioDe: 'Academia Bairro Vizinho',
          camposExtras: {},
        },
        {
          id: DEMO_IDS.pessoaB1,
          espacoId: DEMO_IDS.espacoB,
          organizacaoId: DEMO_IDS.organizacaoB,
          nome: 'Pedro Filial',
          email: DEMO_EMAILS.pessoaB1,
          telefone: '+5511999990002',
          origem: 'site',
          camposExtras: { registro_federacao: 'SP-20001' },
        },
        {
          id: DEMO_IDS.maeA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Clara Exemplo',
          email: null,
          telefone: '+5521999990010',
          origem: 'indicacao',
        },
        {
          id: DEMO_IDS.filhoA1,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Gabriel Exemplo',
          email: null,
          telefone: null,
          origem: 'indicacao',
          dataNascimento: '2018-04-12',
          camposExtras: { registro_federacao: 'RJ-10002' },
        },
        {
          id: DEMO_IDS.filhoA2,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Davi Exemplo',
          email: null,
          telefone: null,
          origem: 'indicacao',
          dataNascimento: '2020-05-14',
          camposExtras: {},
        },
        {
          id: DEMO_IDS.filhoB1,
          espacoId: DEMO_IDS.espacoB,
          organizacaoId: null,
          nome: 'Sofia Filial',
          email: null,
          telefone: null,
          origem: 'site',
          dataNascimento: '2019-08-10',
          camposExtras: {},
        },
        {
          id: DEMO_IDS.carlaA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Carla Souza',
          email: null,
          telefone: '+5521999990020',
          origem: 'indicacao',
        },
        {
          id: DEMO_IDS.anaA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Ana Souza',
          email: null,
          telefone: null,
          origem: 'indicacao',
          dataNascimento: '2018-06-15',
          camposExtras: {},
        },
        {
          id: DEMO_IDS.bentoA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Bento Souza',
          email: null,
          telefone: null,
          origem: 'indicacao',
          dataNascimento: '2020-03-22',
          camposExtras: {},
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(relacoes)
      .values([
        {
          id: DEMO_IDS.relacaoA1,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          relacionadaId: DEMO_IDS.maeA,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        },
        {
          id: DEMO_IDS.relacaoA2,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA2,
          relacionadaId: DEMO_IDS.maeA,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        },
        {
          id: DEMO_IDS.relacaoB1,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.filhoB1,
          relacionadaId: DEMO_IDS.pessoaB1,
          tipo: 'pai',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        },
        {
          id: DEMO_IDS.relacaoA3,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.anaA,
          relacionadaId: DEMO_IDS.carlaA,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        },
        {
          id: DEMO_IDS.relacaoA4,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.bentoA,
          relacionadaId: DEMO_IDS.carlaA,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        },
      ])
      .onConflictDoNothing()
  },

  async semearDepois(db, ctx) {
    for (const [espacoId, pessoaId, autorId, comumId, saudeId, leituraId] of [
      [DEMO_IDS.espacoA, DEMO_IDS.pessoaA1, DEMO_IDS.donoA, DEMO_IDS.observacaoA, DEMO_IDS.observacaoSaudeA, DEMO_IDS.leituraSaudeA],
      [DEMO_IDS.espacoB, DEMO_IDS.pessoaB1, DEMO_IDS.donoB, DEMO_IDS.observacaoB, DEMO_IDS.observacaoSaudeB, DEMO_IDS.leituraSaudeB],
    ]) {
      await db.insert(observacoes).values([
        { id: comumId, espacoId: espacoId!, pessoaId: pessoaId!, autorId: autorId!, texto: 'Participou com atenção nas atividades de demonstração.', saude: false, criadoEm: ctx.momentoSeed },
        { id: saudeId, espacoId: espacoId!, pessoaId: pessoaId!, autorId: autorId!, texto: 'Registro de saúde fictício: pediu uma pausa durante a atividade.', saude: true, criadoEm: ctx.momentoSeed },
      ]).onConflictDoNothing()
      await db.insert(leiturasSaude).values({ id: leituraId, espacoId: espacoId!, observacaoId: saudeId!, leitorId: autorId!, lidoEm: ctx.momentoSeed }).onConflictDoNothing()
    }
    await db
      .insert(vinculos)
      .values([
        {
          id: DEMO_IDS.vinculoA1,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        },
        {
          id: DEMO_IDS.vinculoA2,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA2,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        },
        {
          id: DEMO_IDS.vinculoB1,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.filhoB1,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localB,
          inicioEm: '2026-02-01',
          fimEm: null,
          motivoSaida: null,
          observacaoSaida: null,
        },
      ])
      .onConflictDoNothing()

    // Listas salvas (PES.10): guardam só filtros; o nível 6 é a faixa amarela na escala do pacote.
    await db
      .insert(segmentos)
      .values([
        {
          id: DEMO_IDS.segmentoFaixasAmarelasA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Todos com faixa amarela',
          filtros: { nivel: idNivelDemo(1, 6) },
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: DEMO_IDS.segmentoAtivosB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Ativos',
          filtros: { situacao: 'ativos' },
          criadoPor: DEMO_IDS.donoB,
        },
      ])
      .onConflictDoNothing()
  },
}
