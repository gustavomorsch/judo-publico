-- RET.1: funções estreitas SECURITY DEFINER para a receita retencao.cuidado (app_sistema).
-- Consultam apenas uma pessoa do espaço ativo (app.espaco_id), sem conceder SELECT direto a app_sistema
-- em public.vinculos, public.presencas, public.pessoas ou public.relacoes.

-- 1) Vínculos da pessoa no espaço ativo com suas pausas ativas (só IDs e datas, sem motivo nem valor).
CREATE FUNCTION privado.vinculos_e_pausas_pessoa_sistema(p_pessoa_id uuid)
RETURNS TABLE (
  vinculo_id uuid,
  grupo_id uuid,
  inicio_em date,
  fim_em date,
  pausas jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL THEN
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

  RETURN QUERY
  SELECT
    v.id AS vinculo_id,
    v.grupo_id,
    v.inicio_em,
    v.fim_em,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'inicio', pg_catalog.to_char(pa.inicio, 'YYYY-MM-DD'),
            'fim', pg_catalog.to_char(pa.fim, 'YYYY-MM-DD')
          )
          ORDER BY pa.inicio, pa.fim
        )
        FROM public.assinaturas a
        INNER JOIN public.pausas pa
          ON pa.espaco_id = a.espaco_id
         AND pa.assinatura_id = a.id
        WHERE a.espaco_id = v.espaco_id
          AND a.vinculo_id = v.id
          AND pa.ativa
      ),
      '[]'::jsonb
    ) AS pausas
  FROM public.vinculos v
  WHERE v.espaco_id = v_espaco
    AND v.pessoa_id = p_pessoa_id
  ORDER BY v.inicio_em, v.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.vinculos_e_pausas_pessoa_sistema(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.vinculos_e_pausas_pessoa_sistema(uuid) TO app_sistema;
--> statement-breakpoint
-- 2) Marcações da pessoa nos compromissos informados (mesma regra da PRE.7, incluindo experimentais/visitantes).
-- Nunca devolve nome de visitante, observação ou dados de outras pessoas.
CREATE FUNCTION privado.marcacoes_pessoa_sistema(
  p_pessoa_id uuid,
  p_compromissos_ids uuid[]
)
RETURNS TABLE (
  compromisso_id uuid,
  situacao text,
  so_nao_regulares boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL OR p_compromissos_ids IS NULL OR pg_catalog.cardinality(p_compromissos_ids) = 0 THEN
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

  RETURN QUERY
  WITH marcacoes AS (
    SELECT pa.compromisso_id, pa.pessoa_id, pa.situacao::text AS situacao
    FROM public.presenca_atual pa
    WHERE pa.espaco_id = v_espaco
      AND pa.compromisso_id = ANY(p_compromissos_ids)
    UNION ALL
    SELECT p.compromisso_id, pl.pessoa_id, 'experimental'::text AS situacao
    FROM public.presencas p
    LEFT JOIN public.presencas_ligacoes pl
      ON pl.espaco_id = p.espaco_id
     AND pl.presenca_id = p.id
    WHERE p.espaco_id = v_espaco
      AND p.compromisso_id = ANY(p_compromissos_ids)
      AND p.oportunidade_id IS NOT NULL
      AND p.situacao = 'falta'
  ),
  da_pessoa AS (
    SELECT DISTINCT ON (m.compromisso_id)
      m.compromisso_id,
      m.situacao
    FROM marcacoes m
    WHERE m.pessoa_id = p_pessoa_id
    -- Marcação regular vence sobre experimental, como no PRE.7.
    ORDER BY m.compromisso_id, (m.situacao = 'experimental') ASC
  ),
  resumo_compromisso AS (
    SELECT
      m.compromisso_id,
      (
        pg_catalog.count(*) > 0
        AND pg_catalog.count(*) FILTER (WHERE m.situacao IN ('presente', 'falta', 'falta_justificada')) = 0
      ) AS so_nao_regulares
    FROM marcacoes m
    GROUP BY m.compromisso_id
  )
  SELECT
    c.id AS compromisso_id,
    dp.situacao,
    COALESCE(rc.so_nao_regulares, false) AS so_nao_regulares
  FROM pg_catalog.unnest(p_compromissos_ids) AS c(id)
  LEFT JOIN da_pessoa dp ON dp.compromisso_id = c.id
  LEFT JOIN resumo_compromisso rc ON rc.compromisso_id = c.id
  WHERE dp.situacao IS NOT NULL OR COALESCE(rc.so_nao_regulares, false);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcacoes_pessoa_sistema(uuid, uuid[])
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.marcacoes_pessoa_sistema(uuid, uuid[]) TO app_sistema;
--> statement-breakpoint
-- 3) Contato principal da pessoa no espaço ativo (só IDs, nomes e telefones necessários para prévia e preparo).
CREATE FUNCTION privado.contato_principal_pessoa_sistema(p_pessoa_id uuid)
RETURNS TABLE (
  pessoa_id uuid,
  pessoa_nome text,
  pessoa_telefone text,
  tem_responsaveis boolean,
  contato_id uuid,
  contato_nome text,
  contato_telefone text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL THEN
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

  RETURN QUERY
  SELECT
    p.id AS pessoa_id,
    p.nome AS pessoa_nome,
    p.telefone AS pessoa_telefone,
    EXISTS (
      SELECT 1
      FROM public.relacoes r_any
      WHERE r_any.espaco_id = v_espaco
        AND r_any.pessoa_id = p.id
    ) AS tem_responsaveis,
    resp.id AS contato_id,
    resp.nome AS contato_nome,
    resp.telefone AS contato_telefone
  FROM public.pessoas p
  LEFT JOIN LATERAL (
    SELECT rp.id, rp.nome, rp.telefone
    FROM public.relacoes r
    INNER JOIN public.pessoas rp
      ON rp.espaco_id = r.espaco_id
     AND rp.id = r.relacionada_id
    WHERE r.espaco_id = v_espaco
      AND r.pessoa_id = p.id
      AND r.contato_principal
    ORDER BY r.criado_em ASC, r.id ASC
    LIMIT 1
  ) resp ON true
  WHERE p.espaco_id = v_espaco
    AND p.id = p_pessoa_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contato_principal_pessoa_sistema(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contato_principal_pessoa_sistema(uuid) TO app_sistema;
