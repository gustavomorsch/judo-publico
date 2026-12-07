-- DOC.2: o responsável aceita os termos pelo link pessoal (papel app_publico), sem conta nem senha.
-- O contexto vem de privado.resolver_link: app.espaco_id e app.link_pessoa_id (o responsável do link).
-- app_publico lê termos e versões do espaço do link, vê só o primeiro nome das crianças de quem o responsável cuida
-- (por função, sem acesso à tabela pessoas) e insere aceites só em nome delas, com aceito_por = o responsável do link.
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
    WHERE r.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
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
  WHERE r.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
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
  WHERE e.id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '') IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.e_dependente_do_link(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.criancas_do_link() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.espaco_do_link() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_dependente_do_link(uuid) TO app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.criancas_do_link() TO app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.espaco_do_link() TO app_publico;
--> statement-breakpoint
CREATE POLICY termos_select_publico ON public.termos
  FOR SELECT TO app_publico
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '') IS NOT NULL
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.termos TO app_publico;
--> statement-breakpoint
CREATE POLICY termo_versoes_select_publico ON public.termo_versoes
  FOR SELECT TO app_publico
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '') IS NOT NULL
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.termo_versoes TO app_publico;
--> statement-breakpoint
-- Lê os aceites das crianças do responsável (inclusive os do outro responsável), para saber o que já está aceito.
CREATE POLICY aceites_select_publico ON public.aceites
  FOR SELECT TO app_publico
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_dependente_do_link(em_nome_de)
  );
--> statement-breakpoint
CREATE POLICY aceites_insert_publico ON public.aceites
  FOR INSERT TO app_publico
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND aceito_por = NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid
    AND privado.e_dependente_do_link(em_nome_de)
    AND canal = 'link'
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.aceites TO app_publico;
