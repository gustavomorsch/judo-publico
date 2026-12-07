-- Deriva o papel só do vínculo no contexto transacional; nunca de app.papel.
CREATE FUNCTION privado.papel_atual()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
  END;
  IF v_usuario IS NULL OR v_espaco IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT m.papel
    FROM public.membros m
    WHERE m.espaco_id = v_espaco AND m.usuario_id = v_usuario
      AND m.papel IN ('equipe', 'dono', 'rahz')
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.papel_atual() FROM PUBLIC, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.papel_atual() TO app_usuario;
