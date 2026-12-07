-- PRE.4: acrescenta a chave 'visitante' às funções de validação e alteração de espacos.dicionario.
CREATE OR REPLACE FUNCTION privado.dicionario_espaco_valido(p_dicionario jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_chave text;
  v_valor jsonb;
  v_singular text;
  v_plural text;
  v_genero text;
  v_qtd_chaves integer;
BEGIN
  IF pg_catalog.jsonb_typeof(p_dicionario) <> 'object' THEN
    RETURN false;
  END IF;

  FOR v_chave, v_valor IN SELECT * FROM pg_catalog.jsonb_each(p_dicionario) LOOP
    IF v_chave NOT IN (
      'espaco', 'cliente', 'contato_relacionado', 'organizacao', 'vinculo', 'grupo',
      'compromisso', 'local', 'presenca', 'nivel', 'avaliacao_progressao', 'evento',
      'documento', 'oferta', 'oportunidade', 'experiencia', 'visitante', 'pessoa_equipe', 'renovacao'
    ) THEN
      RETURN false;
    END IF;

    IF pg_catalog.jsonb_typeof(v_valor) <> 'object' THEN
      RETURN false;
    END IF;

    SELECT pg_catalog.count(*) INTO v_qtd_chaves FROM pg_catalog.jsonb_object_keys(v_valor);
    IF v_qtd_chaves <> 3
      OR NOT (v_valor ? 'singular' AND v_valor ? 'plural' AND v_valor ? 'genero')
      OR pg_catalog.jsonb_typeof(v_valor -> 'singular') <> 'string'
      OR pg_catalog.jsonb_typeof(v_valor -> 'plural') <> 'string'
      OR pg_catalog.jsonb_typeof(v_valor -> 'genero') <> 'string' THEN
      RETURN false;
    END IF;

    v_singular := v_valor ->> 'singular';
    v_plural := v_valor ->> 'plural';
    v_genero := v_valor ->> 'genero';

    IF pg_catalog.char_length(v_singular) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(v_singular) <> v_singular
      OR pg_catalog.char_length(v_plural) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(v_plural) <> v_plural
      OR v_genero NOT IN ('m', 'f') THEN
      RETURN false;
    END IF;
  END LOOP;

  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.dicionario_espaco_valido(jsonb) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.alterar_dicionario(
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
  v_papel text;
  v_dicionario jsonb;
  v_restaurar boolean;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;

  v_papel := privado.papel_atual();
  IF v_usuario IS NULL OR v_espaco IS NULL OR v_papel IS NULL OR v_papel NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_chave IS NULL OR p_chave NOT IN (
    'espaco', 'cliente', 'contato_relacionado', 'organizacao', 'vinculo', 'grupo',
    'compromisso', 'local', 'presenca', 'nivel', 'avaliacao_progressao', 'evento',
    'documento', 'oferta', 'oportunidade', 'experiencia', 'visitante', 'pessoa_equipe', 'renovacao'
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
