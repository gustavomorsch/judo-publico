-- COM.10: leitura e alteração estreitas. Nenhum grant novo em tabelas.
CREATE OR REPLACE FUNCTION privado.resolver_link(p_token_hash text)
RETURNS TABLE (espaco_id uuid, pessoa_id uuid, finalidade text, alvo_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN; END IF;
  RETURN QUERY UPDATE public.links_acesso l
    SET ultimo_uso_em = pg_catalog.clock_timestamp()
    WHERE l.token_hash = p_token_hash AND l.revogado_em IS NULL
      AND ((l.finalidade = 'pagina_responsavel' AND l.expira_em IS NULL)
        OR (l.finalidade <> 'pagina_responsavel' AND l.expira_em > pg_catalog.clock_timestamp()))
    RETURNING l.espaco_id, l.pessoa_id, l.finalidade, l.alvo_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION privado.pagina_responsavel(p_agora timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH contexto AS MATERIALIZED (
  SELECT e.id, e.nome, e.pacote_id, e.dicionario, e.marca, e.blocos_ligados,
    (p_agora AT TIME ZONE e.fuso)::date AS hoje
  FROM public.espacos e
  WHERE e.id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND pg_catalog.current_setting('app.link_finalidade', true) = 'pagina_responsavel'
    AND EXISTS (SELECT 1 FROM public.pessoas p WHERE p.espaco_id = e.id
      AND p.id = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid)
), dependentes AS MATERIALIZED (
  -- Normaliza espaços Unicode e controles antes do recorte, sem deixar sobrenome escapar por uma tabulação.
  SELECT p.id, pg_catalog.split_part(pg_catalog.btrim(pg_catalog.regexp_replace(p.nome, U&'[\0001-\0020\007F-\00A0\1680\180E\2000-\200F\2028-\202F\205F\2060\3000\FEFF]+', ' ', 'g')), ' ', 1) AS primeiro_nome
  FROM contexto e JOIN public.relacoes r ON r.espaco_id = e.id
    AND r.relacionada_id = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid
  JOIN public.pessoas p ON p.espaco_id = r.espaco_id AND p.id = r.pessoa_id
  WHERE EXISTS (SELECT 1 FROM public.vinculos v WHERE v.espaco_id = e.id AND v.pessoa_id = p.id
    AND v.inicio_em <= e.hoje AND (v.fim_em IS NULL OR v.fim_em > e.hoje))
), realizados AS MATERIALIZED (
  SELECT c.id, c.espaco_id, c.grupo_id, c.dia FROM contexto e JOIN public.compromissos c ON c.espaco_id = e.id
  WHERE 'presenca' = ANY(e.blocos_ligados) AND c.situacao = 'realizada'
    AND c.dia >= pg_catalog.date_trunc('month', e.hoje)::date
    AND c.dia < (pg_catalog.date_trunc('month', e.hoje) + interval '1 month')::date
), marcacoes AS MATERIALIZED (
  SELECT pa.compromisso_id, pa.pessoa_id, pa.situacao FROM public.presenca_atual pa
  JOIN realizados c ON c.espaco_id = pa.espaco_id AND c.id = pa.compromisso_id
  UNION ALL
  SELECT p.compromisso_id, pl.pessoa_id, 'experimental' FROM public.presencas p
  JOIN realizados c ON c.espaco_id = p.espaco_id AND c.id = p.compromisso_id
  LEFT JOIN public.presencas_ligacoes pl ON pl.espaco_id = p.espaco_id AND pl.presenca_id = p.id
  WHERE p.oportunidade_id IS NOT NULL AND p.situacao = 'falta'
), elegiveis AS (
  SELECT d.id, c.id AS compromisso_id, m.situacao
  FROM contexto e CROSS JOIN dependentes d CROSS JOIN realizados c
  LEFT JOIN LATERAL (SELECT ma.situacao FROM marcacoes ma
    WHERE ma.compromisso_id = c.id AND ma.pessoa_id = d.id
    ORDER BY (ma.situacao = 'experimental') ASC LIMIT 1) m ON true
  WHERE (m.situacao IS NULL OR m.situacao NOT IN ('experimental', 'visitante'))
    AND (c.grupo_id IS NOT NULL OR m.situacao IN ('presente', 'falta', 'falta_justificada'))
    AND EXISTS (SELECT 1 FROM public.vinculos v WHERE v.espaco_id = e.id AND v.pessoa_id = d.id
      AND (c.grupo_id IS NULL OR v.grupo_id = c.grupo_id)
      AND v.inicio_em <= c.dia AND (v.fim_em IS NULL OR v.fim_em > c.dia))
    AND (NOT EXISTS (SELECT 1 FROM marcacoes ma WHERE ma.compromisso_id = c.id)
      OR EXISTS (SELECT 1 FROM marcacoes ma WHERE ma.compromisso_id = c.id
        AND ma.situacao IN ('presente', 'falta', 'falta_justificada')))
), frequencias AS (
  SELECT id, pg_catalog.count(*)::int AS realizadas,
    (pg_catalog.count(*) FILTER (WHERE situacao = 'presente'))::int AS presencas
  FROM elegiveis GROUP BY id
)
SELECT pg_catalog.jsonb_build_object(
  'escola', e.nome, 'pacoteId', e.pacote_id, 'dicionario', e.dicionario,
  'marca', pg_catalog.jsonb_build_object('logo', e.marca->>'logo', 'corPrincipal', e.marca->>'corPrincipal'),
  'whatsapp', CASE WHEN e.marca->>'telefone' ~ '^\+[0-9]{8,15}$'
    THEN 'https://wa.me/' || pg_catalog.substr(e.marca->>'telefone', 2) ELSE NULL END,
  'hoje', e.hoje::text,
  'semanaInicio', pg_catalog.date_trunc('week', e.hoje)::date::text,
  'semanaFim', (pg_catalog.date_trunc('week', e.hoje)::date + 6)::text,
  'proximosFim', (e.hoje + 6)::text,
  'criancas', COALESCE((SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('id', d.id, 'primeiroNome', d.primeiro_nome)
    || CASE WHEN 'agenda' = ANY(e.blocos_ligados) THEN pg_catalog.jsonb_build_object(
      'grupos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', g.id, 'nome', g.nome, 'local', l.nome,
        'horarios', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'dia', ds::date::text, 'horaInicio', g.hora_inicio::text, 'duracaoMin', g.duracao_min) ORDER BY ds)
          FROM pg_catalog.generate_series(pg_catalog.date_trunc('week', e.hoje),
            pg_catalog.date_trunc('week', e.hoje) + interval '6 days', interval '1 day') ds
          WHERE extract(isodow FROM ds)::int = ANY(g.dias_semana)
            AND ds::date >= g.inicio_em AND (g.fim_em IS NULL OR ds::date < g.fim_em)
            AND EXISTS (SELECT 1 FROM public.vinculos v WHERE v.espaco_id = e.id AND v.pessoa_id = d.id
              AND v.grupo_id = g.id AND v.inicio_em <= ds::date AND (v.fim_em IS NULL OR v.fim_em > ds::date))
        ), '[]'::jsonb)) ORDER BY g.nome, g.id)
        FROM public.grupos g JOIN public.locais l ON l.espaco_id = g.espaco_id AND l.id = g.local_id
        WHERE g.espaco_id = e.id AND g.inicio_em <= e.hoje AND (g.fim_em IS NULL OR g.fim_em > e.hoje)
          AND EXISTS (SELECT 1 FROM public.vinculos v WHERE v.espaco_id = e.id AND v.pessoa_id = d.id
            AND v.grupo_id = g.id AND v.inicio_em <= e.hoje AND (v.fim_em IS NULL OR v.fim_em > e.hoje))
      ), '[]'::jsonb),
      'compromissos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', c.id, 'dia', c.dia::text, 'grupo', g.nome, 'local', l.nome,
        'horaInicio', CASE WHEN c.situacao <> 'cancelada' THEN c.hora_inicio::text ELSE NULL END,
        'motivoCancelamento', c.motivo_cancelamento) ORDER BY c.dia, c.hora_inicio, c.id)
        FROM public.compromissos c
        JOIN public.grupos g ON g.espaco_id = c.espaco_id AND g.id = c.grupo_id
        JOIN public.locais l ON l.espaco_id = c.espaco_id AND l.id = c.local_id
        WHERE c.espaco_id = e.id AND c.dia BETWEEN e.hoje AND e.hoje + 6
          AND EXISTS (SELECT 1 FROM public.vinculos v WHERE v.espaco_id = e.id AND v.pessoa_id = d.id
            AND v.grupo_id = c.grupo_id AND v.inicio_em <= c.dia AND (v.fim_em IS NULL OR v.fim_em > c.dia))
      ), '[]'::jsonb)) ELSE '{}'::jsonb END
    || CASE WHEN 'niveis' = ANY(e.blocos_ligados) THEN pg_catalog.jsonb_build_object('nivel', (
      SELECT pg_catalog.jsonb_build_object('nome', n.nome, 'concedidaEm', pr.concedida_em::text,
        'meses', greatest(0, (extract(year FROM pg_catalog.age(e.hoje, pr.concedida_em)) * 12
          + extract(month FROM pg_catalog.age(e.hoje, pr.concedida_em)))::int))
      FROM public.progressoes pr JOIN public.niveis n ON n.espaco_id = pr.espaco_id AND n.id = pr.nivel_id
      WHERE pr.espaco_id = e.id AND pr.pessoa_id = d.id AND pr.origem <> 'correcao'
        AND NOT EXISTS (SELECT 1 FROM public.progressoes correcao WHERE correcao.espaco_id = pr.espaco_id
          AND correcao.pessoa_id = pr.pessoa_id AND correcao.corrige_id = pr.id AND correcao.origem = 'correcao')
      ORDER BY pr.concedida_em DESC, pr.criado_em DESC, pr.id DESC LIMIT 1
    )) ELSE '{}'::jsonb END
    || CASE WHEN 'presenca' = ANY(e.blocos_ligados) THEN pg_catalog.jsonb_build_object('frequencia',
      pg_catalog.jsonb_build_object('realizadas', COALESCE(f.realizadas, 0), 'presencas', COALESCE(f.presencas, 0),
        'percentual', CASE WHEN f.realizadas > 0 THEN pg_catalog.round(f.presencas * 100.0 / f.realizadas)::int ELSE NULL END))
      ELSE '{}'::jsonb END
    ORDER BY d.primeiro_nome, d.id) FROM dependentes d LEFT JOIN frequencias f ON f.id = d.id), '[]'::jsonb)
) || CASE WHEN 'nucleo' = ANY(e.blocos_ligados) THEN pg_catalog.jsonb_build_object('preferencias', (
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', t.tipo, 'recebe', COALESCE(p.recebe, true),
    'alteradoEm', p.alterado_em, 'canal', p.canal) ORDER BY t.ordem)
  FROM (VALUES ('avisos', 1), ('lembretes_pagamento', 2), ('cuidado', 3), ('aniversario', 4), ('avaliacao', 5)) t(tipo, ordem)
  LEFT JOIN public.preferencias_envio p ON p.espaco_id = e.id
    AND p.pessoa_id = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid AND p.tipo = t.tipo
)) ELSE '{}'::jsonb END FROM contexto e;
$$;
--> statement-breakpoint
CREATE FUNCTION privado.preferencia_pagina_responsavel(p_tipo text, p_recebe boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  p uuid := NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid;
  atual public.preferencias_envio%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('app.link_finalidade', true) IS DISTINCT FROM 'pagina_responsavel'
    OR p IS NULL OR e IS NULL OR p_recebe IS NULL OR p_tipo IS NULL
    OR p_tipo NOT IN ('avisos', 'lembretes_pagamento', 'cuidado', 'aniversario', 'avaliacao')
    OR NOT EXISTS (SELECT 1 FROM public.espacos WHERE id = e AND 'nucleo' = ANY(blocos_ligados))
    OR NOT EXISTS (SELECT 1 FROM public.pessoas WHERE espaco_id = e AND id = p) THEN RETURN NULL; END IF;
  -- Mesma trava usada por atualizarPreferenciaEnvioNoBanco e pelo envio COM.6.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mensagens:' || e::text || ':' || p::text, 0));
  SELECT * INTO atual FROM public.preferencias_envio WHERE espaco_id = e AND pessoa_id = p AND tipo = p_tipo;
  IF COALESCE(atual.recebe, true) IS DISTINCT FROM p_recebe THEN
    INSERT INTO public.preferencias_envio (id, espaco_id, pessoa_id, tipo, recebe, alterado_em, canal)
      VALUES (pg_catalog.gen_random_uuid(), e, p, p_tipo, p_recebe, pg_catalog.clock_timestamp(), 'link')
      ON CONFLICT (espaco_id, pessoa_id, tipo) DO UPDATE SET recebe = excluded.recebe,
        alterado_em = excluded.alterado_em, canal = 'link' RETURNING * INTO atual;
    INSERT INTO public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, dados)
      VALUES (pg_catalog.gen_random_uuid(), e, 'comunicacao.preferencia_envio_alterada', p, 'preferencia_envio', atual.id,
        pg_catalog.jsonb_build_object('tipo', p_tipo, 'recebe', p_recebe, 'canal', 'link'));
  END IF;
  RETURN pg_catalog.jsonb_build_object('tipo', p_tipo, 'recebe', COALESCE(atual.recebe, true),
    'alteradoEm', atual.alterado_em, 'canal', atual.canal);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pagina_responsavel(timestamptz), privado.preferencia_pagina_responsavel(text, boolean)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pagina_responsavel(timestamptz), privado.preferencia_pagina_responsavel(text, boolean) TO app_publico;
--> statement-breakpoint
-- O link COM.10 não lê os dados nem grava aceites do DOC.2, mesmo chamando SQL diretamente.
CREATE POLICY termos_finalidade_publico ON public.termos AS RESTRICTIVE FOR SELECT TO app_publico
  USING (pg_catalog.current_setting('app.link_finalidade', true) = 'aceite');
--> statement-breakpoint
CREATE POLICY termo_versoes_finalidade_publico ON public.termo_versoes AS RESTRICTIVE FOR SELECT TO app_publico
  USING (pg_catalog.current_setting('app.link_finalidade', true) = 'aceite');
--> statement-breakpoint
CREATE POLICY aceites_finalidade_publico ON public.aceites AS RESTRICTIVE FOR ALL TO app_publico
  USING (pg_catalog.current_setting('app.link_finalidade', true) = 'aceite')
  WITH CHECK (pg_catalog.current_setting('app.link_finalidade', true) = 'aceite');

--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.e_dependente_do_link(p_pessoa_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.relacoes r
    WHERE pg_catalog.current_setting('app.link_finalidade', true) = 'aceite' AND r.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND r.relacionada_id = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid
      AND r.pessoa_id = p_pessoa_id
  );
$$;
--> statement-breakpoint
-- Crianças do responsável do link, com o primeiro nome apenas.
CREATE OR REPLACE FUNCTION privado.criancas_do_link()
RETURNS TABLE (id uuid, primeiro_nome text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id, pg_catalog.split_part(pg_catalog.btrim(p.nome), ' ', 1) AS primeiro_nome
  FROM public.relacoes r
  INNER JOIN public.pessoas p
    ON p.espaco_id = r.espaco_id
   AND p.id = r.pessoa_id
  WHERE pg_catalog.current_setting('app.link_finalidade', true) = 'aceite' AND r.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND r.relacionada_id = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid
  ORDER BY primeiro_nome, p.id;
$$;
--> statement-breakpoint
-- Nome da escola (marca) e se o bloco documentos está ligado no espaço do link.
CREATE OR REPLACE FUNCTION privado.espaco_do_link()
RETURNS TABLE (nome text, documentos_ligado boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.nome, 'documentos' = ANY (e.blocos_ligados)
  FROM public.espacos e
  WHERE pg_catalog.current_setting('app.link_finalidade', true) = 'aceite' AND e.id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '') IS NOT NULL;
$$;
