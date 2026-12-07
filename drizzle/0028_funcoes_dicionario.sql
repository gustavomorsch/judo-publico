-- Troca atômica de um termo do dicionário do espaço ativo.
-- O espaço vem exclusivamente da transação; papel conferido por privado.papel_atual() IN ('dono', 'rahz').
-- Quando p_singular, p_plural e p_genero são todos NULL, remove a troca para voltar ao termo do pacote.
CREATE FUNCTION privado.alterar_dicionario(
  p_chave text,
  p_singular text DEFAULT NULL,
  p_plural text DEFAULT NULL,
  p_genero text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_dicionario jsonb;
  v_restaurar boolean;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;

  IF v_usuario IS NULL OR v_espaco IS NULL OR privado.papel_atual() NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_chave IS NULL OR p_chave NOT IN (
    'espaco', 'cliente', 'contato_relacionado', 'organizacao', 'vinculo', 'grupo',
    'compromisso', 'local', 'presenca', 'nivel', 'avaliacao_progressao', 'evento',
    'documento', 'oferta', 'oportunidade', 'experiencia', 'pessoa_equipe', 'renovacao'
  ) THEN
    RAISE EXCEPTION 'Termo de dicionário inválido.' USING ERRCODE = '22023';
  END IF;

  v_restaurar := (p_singular IS NULL AND p_plural IS NULL AND p_genero IS NULL);
  IF NOT v_restaurar THEN
    IF p_singular IS NULL OR p_plural IS NULL OR p_genero IS NULL
      OR pg_catalog.char_length(p_singular) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(p_singular) <> p_singular
      OR pg_catalog.char_length(p_plural) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(p_plural) <> p_plural
      OR p_genero NOT IN ('m', 'f') THEN
      RAISE EXCEPTION 'Definição de termo inválida.' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.espacos AS e
  SET dicionario = CASE
    WHEN v_restaurar THEN e.dicionario - p_chave
    ELSE pg_catalog.jsonb_set(
      e.dicionario,
      ARRAY[p_chave],
      pg_catalog.jsonb_build_object('singular', p_singular, 'plural', p_plural, 'genero', p_genero),
      true
    )
  END
  WHERE e.id = v_espaco
    AND EXISTS (
      SELECT 1 FROM public.membros AS m
      WHERE m.espaco_id = e.id
        AND m.usuario_id = v_usuario
        AND m.papel IN ('dono', 'rahz')
    )
  RETURNING e.dicionario INTO v_dicionario;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  RETURN v_dicionario;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.alterar_dicionario(text, text, text, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.alterar_dicionario(text, text, text, text) TO app_usuario;
--> statement-breakpoint
-- Nova função de leitura de contexto incluindo dicionario na mesma consulta.
-- privado.meus_espacos_com_pacote() permanece intacta.
CREATE FUNCTION privado.meus_espacos_com_contexto()
RETURNS TABLE (
  id uuid,
  nome text,
  papel text,
  pacote_id text,
  pacote_versao text,
  blocos_ligados text[],
  dicionario jsonb
)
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
    SELECT e.id, e.nome, m.papel, e.pacote_id, e.pacote_versao, e.blocos_ligados, e.dicionario
    FROM public.membros AS m
    JOIN public.espacos AS e ON e.id = m.espaco_id
    WHERE m.usuario_id = v_usuario
    ORDER BY e.nome ASC, e.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.meus_espacos_com_contexto() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos_com_contexto() TO app_usuario;
