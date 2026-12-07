-- DOC.2, achado da revisão do Codex (29/11): entre conferir que a versão é a vigente e gravar o aceite, a escola podia
-- publicar a versão seguinte, e o aceite da versão antiga entrava como sucesso. Agora o banco garante, para qualquer papel:
-- publicar uma versão e gravar um aceite pegam a mesma trava do termo (advisory lock da transação), e o aceite só entra
-- se a versão dele for a de número mais alto naquele momento. Em READ COMMITTED, a consulta depois da trava enxerga a
-- versão que a outra transação acabou de confirmar.
CREATE OR REPLACE FUNCTION privado.travar_termo_ao_publicar_versao()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(4201, pg_catalog.hashtext(NEW.termo_id::text));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.conferir_aceite_versao_vigente()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_termo_id uuid;
  v_versao integer;
  v_vigente integer;
BEGIN
  SELECT v.termo_id, v.versao
    INTO v_termo_id, v_versao
  FROM public.termo_versoes v
  WHERE v.espaco_id = NEW.espaco_id
    AND v.id = NEW.termo_versao_id;

  -- Versão inexistente ou de outro espaço: a FK composta recusa logo depois.
  IF v_termo_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(4201, pg_catalog.hashtext(v_termo_id::text));

  SELECT max(v.versao)
    INTO v_vigente
  FROM public.termo_versoes v
  WHERE v.espaco_id = NEW.espaco_id
    AND v.termo_id = v_termo_id;

  IF v_versao IS DISTINCT FROM v_vigente THEN
    RAISE EXCEPTION 'Só a versão vigente do termo pode ser aceita.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.travar_termo_ao_publicar_versao() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_aceite_versao_vigente() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER termo_versoes_trava_termo
  BEFORE INSERT ON public.termo_versoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.travar_termo_ao_publicar_versao();
--> statement-breakpoint
CREATE TRIGGER aceites_versao_vigente
  BEFORE INSERT ON public.aceites
  FOR EACH ROW
  EXECUTE FUNCTION privado.conferir_aceite_versao_vigente();
