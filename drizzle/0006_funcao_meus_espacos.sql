-- Lista só id, nome e papel dos espaços de que o usuário atual da sessão (app.usuario_id) é membro.
-- Mantém intactas as policies restritivas de public.espacos e public.membros (somente espaço ativo).
CREATE OR REPLACE FUNCTION privado.meus_espacos()
RETURNS TABLE (id uuid, nome text, papel text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario_texto text;
  v_usuario_id uuid;
BEGIN
  v_usuario_texto := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '');
  IF v_usuario_texto IS NULL THEN
    RETURN;
  END IF;
  BEGIN
    v_usuario_id := v_usuario_texto::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  RETURN QUERY
    SELECT e.id, e.nome, m.papel
    FROM public.membros m
    JOIN public.espacos e ON e.id = m.espaco_id
    WHERE m.usuario_id = v_usuario_id
    ORDER BY e.nome ASC, e.id ASC;
END;
$$;
--> statement-breakpoint
-- Permissões estritas: apenas app_usuario pode executar privado.meus_espacos().
REVOKE ALL ON FUNCTION privado.meus_espacos() FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos() TO app_usuario;
