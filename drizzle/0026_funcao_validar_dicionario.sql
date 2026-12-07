-- Validação pura (IMMUTABLE, sem consulta a tabelas nem catálogo) para o CHECK de espacos.dicionario.
CREATE FUNCTION privado.dicionario_espaco_valido(p_dicionario jsonb)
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
      'documento', 'oferta', 'oportunidade', 'experiencia', 'pessoa_equipe', 'renovacao'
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
