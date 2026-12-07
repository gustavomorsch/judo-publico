-- Normalização e gatilho de nome_busca em public.pessoas (PES.5).
-- Mantém nome_busca sincronizado em INSERT/UPDATE sem depender de extensões do Postgres (funciona em PGlite e Postgres).
CREATE FUNCTION privado.normalizar_nome_busca(entrada text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.translate(
        pg_catalog.lower(entrada),
        'áàâãäåāăąéèêëēĕėęěíìîïĩīĭįıóòôõöøōŏőúùûüũūŭůűųçćĉċčñńņňýÿŷ',
        'aaaaaaaaaeeeeeeeeeiiiiiiiiiooooooooouuuuuuuuuucccccnnnnyyy'
      ),
      '\s+',
      ' ',
      'g'
    )
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.normalizar_nome_busca(text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.normalizar_nome_busca(text) TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.preencher_nome_busca_pessoa()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.nome_busca := privado.normalizar_nome_busca(COALESCE(NEW.nome, ''));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.preencher_nome_busca_pessoa() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.preencher_nome_busca_pessoa() TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER pessoas_preencher_nome_busca
  BEFORE INSERT OR UPDATE OF nome ON public.pessoas
  FOR EACH ROW
  EXECUTE FUNCTION privado.preencher_nome_busca_pessoa();
--> statement-breakpoint
UPDATE public.pessoas
  SET nome_busca = privado.normalizar_nome_busca(nome);
