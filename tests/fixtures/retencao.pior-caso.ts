import type { BancoTeste } from '../banco/preparar.ts'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'

// Limites reais do cadastro: nome de 200 caracteres e primeiro nome do contato sem nenhum espaço para quebrar.
export const NOME_ALERTA_LIMITE = 'Maria Aparecida dos Santos Albuquerque de Oliveira '.repeat(4).slice(0, 199) + 'x'
export const CONTATO_ALERTA_LIMITE = 'Maximiliana'.repeat(18) + 'xy'
export const TOTAL_ALERTAS_LIMITE = 1234

// Um espaço com muito mais alertas do que o cartão mostra, todos com os três sinais de frequência.
export async function criarPiorCasoAlertas(banco: BancoTeste, total = TOTAL_ALERTAS_LIMITE) {
  await banco.pglite.query('update public.pessoas set nome = $2 where id = $1', [DEMO_IDS.anaA, NOME_ALERTA_LIMITE])
  await banco.pglite.query('update public.pessoas set nome = $2 where id = $1', [DEMO_IDS.carlaA, CONTATO_ALERTA_LIMITE])
  await banco.pglite.query('update public.riscos set pontos = 0, sinais = \'[]\' where espaco_id = $1', [DEMO_IDS.espacoA])
  await banco.pglite.query('update public.riscos_financeiros set pontos = 0, sinais = \'[]\' where espaco_id = $1', [DEMO_IDS.espacoA])
  const sinais = JSON.stringify([
    { tipo: 'queda_frequencia', pontos: 3, mediaPercentual: 100, mesPercentual: 0 },
    { tipo: 'faltas_seguidas', pontos: 2, quantidade: 120 },
    { tipo: 'sem_presenca', pontos: 3, dias: 14 },
  ])
  // Ana fica com um ponto a mais para ser sempre a primeira.
  await banco.pglite.query('update public.riscos set pontos = 9, sinais = $2 where pessoa_id = $1', [DEMO_IDS.anaA, sinais])
  await banco.pglite.query(
    `with novas as (
       insert into public.pessoas (id, espaco_id, nome)
       select gen_random_uuid(), $1::uuid, 'Pessoa de volume ' || n from generate_series(2, $2::int) n
       returning id, espaco_id
     )
     insert into public.riscos (id, espaco_id, pessoa_id, calculado_em, pontos, sinais)
     select gen_random_uuid(), espaco_id, id, now(), 8, $3::jsonb from novas`,
    [DEMO_IDS.espacoA, total, sinais],
  )
}
