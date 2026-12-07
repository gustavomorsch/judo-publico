import { sql } from 'drizzle-orm'
import type { Encaixe } from './tipos.ts'

// Encaixes usados exclusivamente em GET /api/demo/hoje (desenvolvimento e teste).
// Nunca são importados por ENCAIXES_PRODUCAO nem pelo código do navegador.
export const ENCAIXES_TESTE_HORARIOS: readonly Encaixe[] = [
  {
    id: 'teste.horario-tarde',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 20,
    papelMinimo: 'equipe',
    async carregar(contexto) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return [
        {
          id: 'teste.horario-tarde:1',
          encaixeId: 'teste.horario-tarde',
          bloco: 'nucleo',
          horario: '17:00',
          prioridade: 20,
          titulo: `${contexto.t('compromisso', { maiuscula: true })} da tarde`,
          subtitulo: '17:00',
          conteudo: {
            tipo: 'texto',
            mensagem: `Cartão de prova das 17:00 para ${contexto.t('grupo', { artigo: true })}.`,
          },
        },
      ]
    },
  },
  {
    id: 'teste.horario-manha',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 30,
    papelMinimo: 'equipe',
    async carregar(contexto) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return [
        {
          id: 'teste.horario-manha:1',
          encaixeId: 'teste.horario-manha',
          bloco: 'nucleo',
          horario: '09:00',
          prioridade: 30,
          titulo: `${contexto.t('compromisso', { maiuscula: true })} da manhã`,
          subtitulo: '09:00',
          conteudo: {
            tipo: 'texto',
            mensagem: `Cartão de prova das 09:00 para ${contexto.t('grupo', { artigo: true })}.`,
          },
        },
      ]
    },
  },
]

export const ENCAIXES_TESTE_COMPLETOS: readonly Encaixe[] = [
  ...ENCAIXES_TESTE_HORARIOS,
  {
    id: 'teste.erro-sql',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 40,
    papelMinimo: 'equipe',
    async carregar(contexto) {
      // Erro real de SQL no Postgres (42P01) dentro do savepoint para provar isolamento de falha.
      await contexto.tx.execute(sql`select 1 from public.tabela_inexistente_prova_hoje`)
      return []
    },
  },
  {
    id: 'teste.erro-js',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 50,
    papelMinimo: 'equipe',
    async carregar() {
      throw new Error('Falha controlada de prova em JavaScript.')
    },
  },
  {
    id: 'teste.bloco-presenca',
    tela: 'hoje',
    bloco: 'presenca',
    prioridade: 60,
    papelMinimo: 'equipe',
    async carregar(contexto) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return [
        {
          id: 'teste.bloco-presenca:1',
          encaixeId: 'teste.bloco-presenca',
          bloco: 'presenca',
          horario: '14:00',
          prioridade: 60,
          titulo: `${contexto.t('presenca', { maiuscula: true })} do dia`,
          subtitulo: '14:00',
          conteudo: {
            tipo: 'texto',
            mensagem: 'Cartão exibido somente com o bloco de presença ligado.',
          },
        },
      ]
    },
  },
  {
    id: 'teste.so-dono',
    tela: 'hoje',
    bloco: 'nucleo',
    prioridade: 70,
    papelMinimo: 'dono',
    async carregar(contexto) {
      await contexto.tx.execute(sql`select 1 as ok`)
      return [
        {
          id: 'teste.so-dono:1',
          encaixeId: 'teste.so-dono',
          bloco: 'nucleo',
          prioridade: 70,
          titulo: 'Resumo de gestão',
          conteudo: {
            tipo: 'texto',
            mensagem: 'Cartão de prova restrito a dono e rahz.',
          },
        },
      ]
    },
  },
]

export function obterEncaixesTeste(cenario?: string): readonly Encaixe[] {
  if (cenario === 'horarios') return ENCAIXES_TESTE_HORARIOS
  return ENCAIXES_TESTE_COMPLETOS
}
