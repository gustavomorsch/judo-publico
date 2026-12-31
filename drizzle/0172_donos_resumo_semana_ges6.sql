-- GES.6: duas funções estreitas para a rotina que avisa o dono sobre o resumo da semana (app_sistema).
-- Só leem o espaço ativo (app.espaco_id). app_sistema continua sem acesso a public.membros e ao schema auth.

-- 1) Quem são os donos em atividade no espaço ativo. Só IDs.
CREATE FUNCTION privado.donos_resumo_semana_sistema()
RETURNS TABLE (usuario_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  RETURN QUERY
  SELECT m.usuario_id
  FROM public.membros m
  WHERE m.espaco_id = v_espaco
    AND m.papel = 'dono'
    AND m.encerrado_em IS NULL
  ORDER BY m.criado_em, m.usuario_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.donos_resumo_semana_sistema()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.donos_resumo_semana_sistema() TO app_sistema;
--> statement-breakpoint
-- 2) E-mail de um dono em atividade no espaço ativo, lido só na hora do envio. NULL para qualquer outra pessoa.
CREATE FUNCTION privado.email_dono_resumo_semana_sistema(p_usuario_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_email text;
BEGIN
  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
  END;

  SELECT u.email INTO v_email
  FROM public.membros m
  INNER JOIN auth."user" u ON u.id = m.usuario_id
  WHERE m.espaco_id = v_espaco
    AND m.usuario_id = p_usuario_id
    AND m.papel = 'dono'
    AND m.encerrado_em IS NULL;

  RETURN v_email;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.email_dono_resumo_semana_sistema(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.email_dono_resumo_semana_sistema(uuid) TO app_sistema;
