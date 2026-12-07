-- O espaço alvo vem exclusivamente da transação. app.papel nunca autoriza a operação.
CREATE FUNCTION privado.alterar_bloco(p_bloco text, p_ligado boolean)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_blocos text[];
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;
  IF v_usuario IS NULL OR v_espaco IS NULL OR privado.papel_atual() IS DISTINCT FROM 'rahz' THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
  IF p_bloco IS NULL OR p_ligado IS NULL
    OR p_bloco NOT IN ('nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe')
    OR (p_bloco = 'nucleo' AND NOT p_ligado) THEN
    RAISE EXCEPTION 'Configuração de bloco inválida.' USING ERRCODE = '22023';
  END IF;

  -- Um único UPDATE transforma a coluna atual, sem sobrescrever alterações concorrentes.
  UPDATE public.espacos AS e
  SET blocos_ligados = CASE
    WHEN NOT p_ligado THEN pg_catalog.array_remove(e.blocos_ligados, p_bloco)
    WHEN p_bloco = ANY(e.blocos_ligados) THEN e.blocos_ligados
    ELSE pg_catalog.array_append(e.blocos_ligados, p_bloco)
  END
  WHERE e.id = v_espaco
    AND EXISTS (
      SELECT 1 FROM public.membros AS m
      WHERE m.espaco_id = e.id AND m.usuario_id = v_usuario AND m.papel = 'rahz'
    )
  RETURNING e.blocos_ligados INTO v_blocos;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
  RETURN v_blocos;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.alterar_bloco(text, boolean) FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.alterar_bloco(text, boolean) TO app_usuario;
--> statement-breakpoint
-- A versão anterior permanece intacta para as rotas de lista já publicadas.
CREATE FUNCTION privado.meus_espacos_com_pacote()
RETURNS TABLE (id uuid, nome text, papel text, pacote_id text, pacote_versao text, blocos_ligados text[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  IF v_usuario IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT e.id, e.nome, m.papel, e.pacote_id, e.pacote_versao, e.blocos_ligados
    FROM public.membros AS m
    JOIN public.espacos AS e ON e.id = m.espaco_id
    WHERE m.usuario_id = v_usuario
    ORDER BY e.nome ASC, e.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.meus_espacos_com_pacote() FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos_com_pacote() TO app_usuario;
