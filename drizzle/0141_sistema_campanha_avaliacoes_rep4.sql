-- REP.4: função estreita para a rotina semanal (app_sistema) listar destinatários elegíveis da campanha de avaliações.
-- app_sistema continua sem acesso direto a pessoas, relacoes e vinculos.
CREATE FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(
  p_data_referencia date,
  p_limite integer DEFAULT 60
)
RETURNS TABLE (
  destinatario_id uuid,
  destinatario_nome text,
  destinatario_telefone text,
  ultima_saida date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_limite integer;
BEGIN
  IF p_data_referencia IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  v_limite := LEAST(GREATEST(COALESCE(p_limite, 60), 1), 200);

  RETURN QUERY
  WITH pessoas_ativas AS (
    SELECT DISTINCT v.pessoa_id
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
      AND (v.fim_em IS NULL OR v.fim_em > p_data_referencia)
  ),
  ex_clientes AS (
    SELECT
      v.pessoa_id,
      MAX(v.fim_em) AS ultima_saida
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
      AND v.fim_em IS NOT NULL
      AND v.fim_em <= p_data_referencia
      AND NOT EXISTS (
        SELECT 1
        FROM pessoas_ativas pa
        WHERE pa.pessoa_id = v.pessoa_id
      )
    GROUP BY v.pessoa_id
  ),
  destinatarios_por_ex AS (
    SELECT
      ex.ultima_saida,
      CASE
        WHEN COALESCE(resp.tem_responsavel, false) THEN resp.id
        ELSE p.id
      END AS destinatario_id,
      CASE
        WHEN COALESCE(resp.tem_responsavel, false) THEN resp.nome
        ELSE p.nome
      END AS destinatario_nome,
      CASE
        WHEN COALESCE(resp.tem_responsavel, false) THEN resp.telefone
        ELSE p.telefone
      END AS destinatario_telefone
    FROM ex_clientes ex
    INNER JOIN public.pessoas p
      ON p.espaco_id = v_espaco
     AND p.id = ex.pessoa_id
    LEFT JOIN LATERAL (
      SELECT
        true AS tem_responsavel,
        rp.id,
        rp.nome,
        rp.telefone
      FROM public.relacoes r
      INNER JOIN public.pessoas rp
        ON rp.espaco_id = r.espaco_id
       AND rp.id = r.relacionada_id
      WHERE r.espaco_id = v_espaco
        AND r.pessoa_id = ex.pessoa_id
      ORDER BY r.contato_principal DESC, r.criado_em ASC, r.id ASC
      LIMIT 1
    ) resp ON true
  ),
  destinatarios_unicos AS (
    SELECT
      d.destinatario_id,
      d.destinatario_nome,
      d.destinatario_telefone,
      MAX(d.ultima_saida) AS ultima_saida
    FROM destinatarios_por_ex d
    WHERE d.destinatario_id IS NOT NULL
      AND d.destinatario_telefone IS NOT NULL
      AND pg_catalog.length(pg_catalog.regexp_replace(d.destinatario_telefone, '[^0-9]', '', 'g')) >= 8
    GROUP BY d.destinatario_id, d.destinatario_nome, d.destinatario_telefone
  )
  SELECT
    u.destinatario_id,
    u.destinatario_nome,
    u.destinatario_telefone,
    u.ultima_saida
  FROM destinatarios_unicos u
  WHERE NOT EXISTS (
    SELECT 1
    FROM pessoas_ativas pa
    WHERE pa.pessoa_id = u.destinatario_id
  )
    AND NOT EXISTS (
      SELECT 1
      FROM public.relacoes r
      INNER JOIN pessoas_ativas pa
        ON pa.pessoa_id = r.pessoa_id
      WHERE r.espaco_id = v_espaco
        AND r.relacionada_id = u.destinatario_id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.mensagens m
      WHERE m.espaco_id = v_espaco
        AND m.chave_idempotencia = 'reputacao.campanha_avaliacao:' || u.destinatario_id::text
    )
  ORDER BY u.ultima_saida DESC, u.destinatario_id ASC
  LIMIT v_limite;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(date, integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(date, integer) TO app_sistema;
