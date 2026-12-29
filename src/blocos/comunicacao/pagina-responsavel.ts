import { sql } from 'drizzle-orm'
import { sanitizarTrocasDicionario } from '../../lib/dicionario.ts'
import type { ConteudoPaginaResponsavelDto } from '../../lib/pagina-responsavel.ts'
import type { PreferenciaEnvioDto, TipoPreferenciaEnvio } from '../../lib/preferencias-envio.ts'
import { sanitizarCorMarcaPublica, sanitizarLogoMarcaPublica } from '../../lib/reputacao.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

// Uma leitura em lote, sem consultar por criança. A função só aceita o contexto resolvido do link.
export async function consultarPaginaResponsavelDoLink(
  tx: TransacaoNodePg,
  agora: Date,
): Promise<ConteudoPaginaResponsavelDto | null> {
  const res = await tx.execute<{ conteudo: ConteudoPaginaResponsavelDto | null }>(
    sql`select privado.pagina_responsavel(${agora.toISOString()}::timestamptz) as conteudo`,
  )
  const conteudo = res.rows[0]?.conteudo
  if (!conteudo) return null
  return {
    ...conteudo,
    marca: {
      corPrincipal: sanitizarCorMarcaPublica(conteudo.marca.corPrincipal),
      logo: sanitizarLogoMarcaPublica(conteudo.marca.logo),
    },
    dicionario: sanitizarTrocasDicionario(conteudo.dicionario),
  }
}

export async function atualizarPreferenciaDoLink(
  tx: TransacaoNodePg,
  tipo: TipoPreferenciaEnvio,
  recebe: boolean,
): Promise<PreferenciaEnvioDto | null> {
  const res = await tx.execute<{ preferencia: PreferenciaEnvioDto | null }>(
    sql`select privado.preferencia_pagina_responsavel(${tipo}, ${recebe}) as preferencia`,
  )
  return res.rows[0]?.preferencia ?? null
}
