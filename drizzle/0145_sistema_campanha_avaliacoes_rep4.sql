-- REP.4: função estreita para a rotina semanal (app_sistema) listar destinatários elegíveis da campanha de avaliações.
-- app_sistema continua sem acesso direto a pessoas, relacoes, vinculos, contratos_equipe e avaliacoes.
-- Regras aplicadas dentro da função:
-- 1. Trava transacional por espaço (pg_advisory_xact_lock) e teto rígido de até 15 envios na mesma data local.
-- 2. Exclui quem tem matrícula ativa ou futura, responsável de filho ativo/futuro, contrato de equipe aberto e quem já avaliou pelo link pessoal (inclusive quando a avaliação está ligada à criança, com qualquer nota).
-- 3. Descarta telefones inválidos antes do limite de vagas, com a mesma regra de validade do serviço (normalizarTelefoneE164).
-- 4. Deduplica irmãos pelo contato principal (nunca envia para criança com responsável) e deduplica por dígitos de telefone entre cadastros e semanas diferentes.
CREATE FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(
  p_data_referencia date,
  p_limite integer DEFAULT 15
)
RETURNS TABLE (
  destinatario_id uuid,
  destinatario_nome text,
  destinatario_telefone text,
  ultima_saida date
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_fuso text;
  v_ja_preparadas integer;
  v_teto integer;
  v_vagas integer;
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

  -- Serializa execuções simultâneas da campanha no mesmo espaço até o fim da transação.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_espaco::text, 4404));

  SELECT e.fuso
    INTO v_fuso
  FROM public.espacos e
  WHERE e.id = v_espaco;

  IF v_fuso IS NULL THEN
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_ja_preparadas
  FROM public.mensagens m
  WHERE m.espaco_id = v_espaco
    AND m.chave_idempotencia LIKE 'reputacao.campanha_avaliacao:%'
    AND (m.preparada_em AT TIME ZONE v_fuso)::date = p_data_referencia;

  v_teto := LEAST(GREATEST(COALESCE(p_limite, 15), 1), 15);
  v_vagas := GREATEST(0, v_teto - COALESCE(v_ja_preparadas, 0));
  IF v_vagas <= 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH pessoas_ativas AS (
    -- Inclui vínculos abertos hoje e matrículas futuras já agendadas (fim_em IS NULL ou posterior à data).
    SELECT DISTINCT v.pessoa_id
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
      AND (v.fim_em IS NULL OR v.fim_em > p_data_referencia)
  ),
  responsaveis_ativos AS (
    SELECT DISTINCT r.relacionada_id AS pessoa_id
    FROM public.relacoes r
    INNER JOIN pessoas_ativas pa
      ON pa.pessoa_id = r.pessoa_id
    WHERE r.espaco_id = v_espaco
  ),
  equipe_aberta AS (
    SELECT DISTINCT ce.pessoa_id
    FROM public.contratos_equipe ce
    WHERE ce.espaco_id = v_espaco
      AND (ce.fim_em IS NULL OR ce.fim_em > p_data_referencia)
  ),
  ja_avaliaram_pessoal AS (
    -- Qualquer avaliação ligada a pedido pessoal exclui a pessoa da campanha, sem olhar a nota.
    SELECT DISTINCT a.pessoa_id
    FROM public.avaliacoes a
    WHERE a.espaco_id = v_espaco
      AND a.pedido_id IS NOT NULL
      AND a.pessoa_id IS NOT NULL
  ),
  responsaveis_ja_avaliaram AS (
    -- Quando a avaliação pessoal fica registrada na criança, o responsável que receberia o convite por ela também fica fora.
    SELECT DISTINCT r.relacionada_id AS pessoa_id
    FROM public.relacoes r
    INNER JOIN ja_avaliaram_pessoal jap
      ON jap.pessoa_id = r.pessoa_id
    WHERE r.espaco_id = v_espaco
  ),
  pessoas_bloqueadas AS (
    SELECT pessoa_id FROM pessoas_ativas
    UNION
    SELECT pessoa_id FROM responsaveis_ativos
    UNION
    SELECT pessoa_id FROM equipe_aberta
    UNION
    SELECT pessoa_id FROM ja_avaliaram_pessoal
    UNION
    SELECT pessoa_id FROM responsaveis_ja_avaliaram
  ),
  telefones_bloqueados AS (
    SELECT
      CASE
        WHEN pg_catalog.length(pg_catalog.regexp_replace(p.telefone, '[^0-9]', '', 'g')) IN (10, 11)
          AND pg_catalog.left(pg_catalog.btrim(p.telefone), 1) <> '+'
        THEN '55' || pg_catalog.regexp_replace(p.telefone, '[^0-9]', '', 'g')
        ELSE pg_catalog.regexp_replace(p.telefone, '[^0-9]', '', 'g')
      END AS telefone_digitos
    FROM public.pessoas p
    INNER JOIN pessoas_bloqueadas pb
      ON pb.pessoa_id = p.id
    WHERE p.espaco_id = v_espaco
      AND p.telefone IS NOT NULL
      AND pg_catalog.length(pg_catalog.regexp_replace(p.telefone, '[^0-9]', '', 'g')) >= 8
    UNION
    SELECT
      CASE
        WHEN pg_catalog.length(pg_catalog.regexp_replace(m.telefone, '[^0-9]', '', 'g')) IN (10, 11)
          AND pg_catalog.left(pg_catalog.btrim(m.telefone), 1) <> '+'
        THEN '55' || pg_catalog.regexp_replace(m.telefone, '[^0-9]', '', 'g')
        ELSE pg_catalog.regexp_replace(m.telefone, '[^0-9]', '', 'g')
      END AS telefone_digitos
    FROM public.mensagens m
    WHERE m.espaco_id = v_espaco
      AND m.chave_idempotencia LIKE 'reputacao.campanha_avaliacao:%'
      AND m.telefone IS NOT NULL
      AND pg_catalog.length(pg_catalog.regexp_replace(m.telefone, '[^0-9]', '', 'g')) >= 8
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
  destinatarios_normalizados AS (
    SELECT
      d.destinatario_id,
      d.destinatario_nome,
      d.destinatario_telefone,
      pg_catalog.btrim(d.destinatario_telefone) AS tel_limpo,
      pg_catalog.regexp_replace(d.destinatario_telefone, '[^0-9]', '', 'g') AS digitos_brutos,
      d.ultima_saida
    FROM destinatarios_por_ex d
    WHERE d.destinatario_id IS NOT NULL
      AND d.destinatario_telefone IS NOT NULL
  ),
  destinatarios_unicos AS (
    SELECT
      dn.destinatario_id,
      dn.destinatario_nome,
      dn.destinatario_telefone,
      CASE
        WHEN pg_catalog.length(dn.digitos_brutos) IN (10, 11)
          AND pg_catalog.left(dn.tel_limpo, 1) <> '+'
        THEN '55' || dn.digitos_brutos
        ELSE dn.digitos_brutos
      END AS telefone_digitos,
      MAX(dn.ultima_saida) AS ultima_saida
    FROM destinatarios_normalizados dn
    WHERE
      -- Mesma regra de validade do serviço (normalizarTelefoneE164 / libphonenumber-js/min para BR e E.164):
      -- descarta números inválidos antes do LIMIT v_vagas para nunca ocuparem vaga da semana.
      (
        pg_catalog.left(dn.tel_limpo, 1) = '+'
        AND pg_catalog.left(dn.digitos_brutos, 2) = '55'
        AND pg_catalog.substr(dn.digitos_brutos, 3) ~ '^([1-467][0-9]{9,10}|55[0-46-9][0-9]{8}|[34][0-9]{7}|55[0-9]{7,8}|(5[0-46-9]|[89][0-9])[0-9]{7,9})$'
      )
      OR (
        pg_catalog.left(dn.tel_limpo, 1) <> '+'
        AND pg_catalog.left(dn.digitos_brutos, 2) = '55'
        AND pg_catalog.length(dn.digitos_brutos) IN (12, 13)
        AND pg_catalog.substr(dn.digitos_brutos, 3) ~ '^([1-467][0-9]{9,10}|55[0-46-9][0-9]{8}|55[0-9]{7,8}|(5[0-46-9]|[89][0-9])[0-9]{7,9})$'
      )
      OR (
        pg_catalog.left(dn.tel_limpo, 1) <> '+'
        AND pg_catalog.length(dn.digitos_brutos) IN (10, 11)
        AND dn.digitos_brutos ~ '^([1-467][0-9]{9,10}|55[0-46-9][0-9]{8}|55[0-9]{7,8}|(5[0-46-9]|[89][0-9])[0-9]{7,9})$'
      )
      OR (
        pg_catalog.left(dn.tel_limpo, 1) = '+'
        AND pg_catalog.left(dn.digitos_brutos, 2) <> '55'
        AND dn.digitos_brutos ~ '^(1[2-9][0-9]{9}|[2-9][0-9]{6,14})$'
        AND pg_catalog.left(dn.digitos_brutos, 3) NOT IN ('888', '999')
      )
    GROUP BY dn.destinatario_id, dn.destinatario_nome, dn.destinatario_telefone, dn.digitos_brutos, dn.tel_limpo
  ),
  elegiveis_filtrados AS (
    SELECT
      u.destinatario_id,
      u.destinatario_nome,
      u.destinatario_telefone,
      u.telefone_digitos,
      u.ultima_saida
    FROM destinatarios_unicos u
    WHERE NOT EXISTS (
      SELECT 1
      FROM pessoas_bloqueadas pb
      WHERE pb.pessoa_id = u.destinatario_id
    )
      AND NOT EXISTS (
        SELECT 1
        FROM public.mensagens m
        WHERE m.espaco_id = v_espaco
          AND m.chave_idempotencia = 'reputacao.campanha_avaliacao:' || u.destinatario_id::text
      )
      AND NOT EXISTS (
        SELECT 1
        FROM telefones_bloqueados tb
        WHERE tb.telefone_digitos = u.telefone_digitos
      )
  ),
  por_telefone_unico AS (
    SELECT DISTINCT ON (e.telefone_digitos)
      e.destinatario_id,
      e.destinatario_nome,
      e.destinatario_telefone,
      e.ultima_saida
    FROM elegiveis_filtrados e
    ORDER BY e.telefone_digitos, e.ultima_saida DESC, e.destinatario_id ASC
  )
  SELECT
    t.destinatario_id,
    t.destinatario_nome,
    t.destinatario_telefone,
    t.ultima_saida
  FROM por_telefone_unico t
  ORDER BY t.ultima_saida DESC, t.destinatario_id ASC
  LIMIT v_vagas;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(date, integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.ex_clientes_campanha_avaliacao_sistema(date, integer) TO app_sistema;
