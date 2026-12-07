import { sql } from 'drizzle-orm'
import {
  acessosSuporte,
  authUsers,
  avisosRecebidos,
  espacos,
  eventos,
  linksAcesso,
  membros,
  importacoes,
  operadoresRahz,
  pedidosTitular,
  tarefas,
  TIPO_TAREFA_BATIMENTO,
} from '../../src/blocos/nucleo/index.ts'
import { TIPOS_EVENTO_PESSOA } from '../../src/blocos/pessoas/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/artes-marciais/index.ts'
import { DEMO_EMAILS, DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedNucleo: SeedBloco = {
  nome: 'nucleo',

  async semear(db, { emailOperador, momentoSeed }) {
    await db
      .insert(authUsers)
      .values([
        { id: DEMO_IDS.donoA, name: 'Mestre Exemplo', email: DEMO_EMAILS.donoA, emailVerified: true },
        { id: DEMO_IDS.equipeA, name: 'Rodolfo', email: DEMO_EMAILS.equipeA, emailVerified: true },
        { id: DEMO_IDS.donoB, name: 'Mestre Filial', email: DEMO_EMAILS.donoB, emailVerified: true },
        { id: DEMO_IDS.membroAmbos, name: 'Operador Rahz', email: emailOperador, emailVerified: true },
        { id: DEMO_IDS.operadorSuporte, name: 'Suporte Rahz', email: DEMO_EMAILS.operadorSuporte, emailVerified: true },
      ])
      .onConflictDoNothing()

    await db
      .insert(operadoresRahz)
      .values([
        { usuarioId: DEMO_IDS.membroAmbos },
        { usuarioId: DEMO_IDS.operadorSuporte },
      ])
      .onConflictDoNothing()

    const pacoteDemo = {
      pacoteId: PACOTE_ARTES_MARCIAIS.id,
      pacoteVersao: PACOTE_ARTES_MARCIAIS.versao,
      blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos],
      marca: {},
    }
    await db
      .insert(espacos)
      .values([
        { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', fuso: 'America/Sao_Paulo', ...pacoteDemo },
        { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', fuso: 'America/Sao_Paulo', ...pacoteDemo },
      ])
      .onConflictDoNothing()

    await db
      .insert(membros)
      .values([
        { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.donoA, nome: 'Mestre Exemplo', papel: 'dono' },
        { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.equipeA, nome: 'Rodolfo', papel: 'equipe' },
        { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.donoB, nome: 'Mestre Filial', papel: 'dono' },
        { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.membroAmbos, nome: 'Operador Rahz', papel: 'rahz' },
        { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.membroAmbos, nome: 'Operador Rahz', papel: 'rahz' },
        {
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.operadorSuporte,
          nome: 'Suporte Rahz',
          papel: 'rahz',
          somenteSuporte: true,
        },
        {
          espacoId: DEMO_IDS.espacoB,
          usuarioId: DEMO_IDS.operadorSuporte,
          nome: 'Suporte Rahz',
          papel: 'rahz',
          somenteSuporte: true,
        },
      ])
      .onConflictDoNothing()

    await db.insert(importacoes).values([
      { id: DEMO_IDS.importacaoA, espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA, arquivo: 'modelo-demo.xlsx', linhas: [], situacao: 'concluida', resumo: { linhas: 0 } },
      { id: DEMO_IDS.importacaoB, espacoId: DEMO_IDS.espacoB, criadoPor: DEMO_IDS.donoB, arquivo: 'modelo-demo.xlsx', linhas: [], situacao: 'concluida', resumo: { linhas: 0 } },
    ]).onConflictDoNothing()

    // Acessos históricos já encerrados para amostra de isolamento e histórico do dono (sem ativar modo suporte).
    await db
      .insert(acessosSuporte)
      .values([
        {
          id: DEMO_IDS.acessoSuporteA,
          espacoId: DEMO_IDS.espacoA,
          operadorId: DEMO_IDS.operadorSuporte,
          motivo: 'Conferência inicial de configuração do espaço.',
          inicioEm: '2026-11-10T10:00:00.000Z',
          fimEm: '2026-11-10T12:00:00.000Z',
        },
        {
          id: DEMO_IDS.acessoSuporteB,
          espacoId: DEMO_IDS.espacoB,
          operadorId: DEMO_IDS.operadorSuporte,
          motivo: 'Conferência inicial da filial.',
          inicioEm: '2026-11-10T10:00:00.000Z',
          fimEm: '2026-11-10T12:00:00.000Z',
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(tarefas)
      .values([
        {
          id: DEMO_IDS.tarefaA,
          espacoId: DEMO_IDS.espacoA,
          tipo: TIPO_TAREFA_BATIMENTO,
          chaveIdempotencia: `${TIPO_TAREFA_BATIMENTO}:seed-demo`,
          dados: { origem: 'seed' },
          situacao: 'feita',
          tentativas: 0,
          proximaTentativaEm: momentoSeed,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
          concluidaEm: momentoSeed,
        },
        {
          id: DEMO_IDS.tarefaB,
          espacoId: DEMO_IDS.espacoB,
          tipo: TIPO_TAREFA_BATIMENTO,
          chaveIdempotencia: `${TIPO_TAREFA_BATIMENTO}:seed-demo`,
          dados: { origem: 'seed' },
          situacao: 'feita',
          tentativas: 0,
          proximaTentativaEm: momentoSeed,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
          concluidaEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(avisosRecebidos)
      .values([
        {
          id: DEMO_IDS.avisoA,
          espacoId: DEMO_IDS.espacoA,
          origem: 'teste',
          idExterno: 'demo-aviso-a',
          corpo: { tipo: 'demo', origem: 'seed' },
          recebidoEm: momentoSeed,
          processadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.avisoB,
          espacoId: DEMO_IDS.espacoB,
          origem: 'teste',
          idExterno: 'demo-aviso-b',
          corpo: { tipo: 'demo', origem: 'seed' },
          recebidoEm: momentoSeed,
          processadoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()
  },

  async semearDepois(db) {
    await db
      .insert(eventos)
      .values([
        {
          id: DEMO_IDS.eventoA,
          espacoId: DEMO_IDS.espacoA,
          tipo: TIPOS_EVENTO_PESSOA.criada,
          pessoaId: DEMO_IDS.pessoaA1,
          alvoTipo: 'pessoa',
          alvoId: DEMO_IDS.pessoaA1,
          dados: { camposAlterados: ['nome', 'organizacaoId', 'email', 'telefone', 'origem'] },
        },
        {
          id: DEMO_IDS.eventoB,
          espacoId: DEMO_IDS.espacoB,
          tipo: TIPOS_EVENTO_PESSOA.criada,
          pessoaId: DEMO_IDS.pessoaB1,
          alvoTipo: 'pessoa',
          alvoId: DEMO_IDS.pessoaB1,
          dados: { camposAlterados: ['nome', 'organizacaoId', 'email', 'telefone', 'origem'] },
        },
      ])
      .onConflictDoNothing()

    // Hashes sintéticos apenas para amostras do motor de isolamento (sem token utilizável no código).
    // Usa o mesmo relógio do banco preenchido pelo gatilho privado.fixar_autoria_link_acesso em criado_em.
    const expiraLinkSeed = sql`pg_catalog.clock_timestamp() + interval '30 days'`
    await db
      .insert(linksAcesso)
      .values([
        {
          id: DEMO_IDS.linkA,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA1,
          finalidade: 'teste',
          alvoId: null,
          tokenHash: 'a'.repeat(64),
          expiraEm: expiraLinkSeed,
        },
        {
          id: DEMO_IDS.linkB,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaB1,
          finalidade: 'teste',
          alvoId: null,
          tokenHash: 'b'.repeat(64),
          expiraEm: expiraLinkSeed,
        },
      ])
      .onConflictDoNothing()
    await db.insert(pedidosTitular).values([
      { id: '00000000-0000-7000-8000-00000000d014', espacoId: DEMO_IDS.espacoA, tipo: 'exportacao', feitoPor: DEMO_IDS.donoA, resumo: { cadastro: 1 } },
      { id: '00000000-0000-7000-8000-00000000d015', espacoId: DEMO_IDS.espacoB, tipo: 'exportacao', feitoPor: DEMO_IDS.donoB, resumo: { cadastro: 1 } },
    ]).onConflictDoNothing()

  },
}
