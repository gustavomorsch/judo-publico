-- fabrica: sem-atualizado public.links_acesso grava criado_em, revogado_em e ultimo_uso_em explicitamente.
-- Papel público de links sem senha: sem BYPASSRLS, sem login, sem herança e sem posse de tabelas.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_publico') THEN
    CREATE ROLE app_publico NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE pg_catalog.format('GRANT app_publico TO %I', current_user);
END
$$;
--> statement-breakpoint
-- Revoga todo acesso padrão em auth, privado e public para app_publico.
REVOKE ALL ON SCHEMA auth FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth FROM app_publico;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON TABLES FROM app_publico;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON FUNCTIONS FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON SCHEMA privado FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA privado FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA privado FROM app_publico;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON TABLES FROM app_publico;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON FUNCTIONS FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_publico;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM app_publico;
--> statement-breakpoint
GRANT USAGE ON SCHEMA privado TO app_publico;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app_publico;
--> statement-breakpoint
-- Função estreita para resolver link pelo SHA-256 antes de conhecer o espaço e atualizar ultimo_uso_em atomicamente.
CREATE OR REPLACE FUNCTION privado.resolver_link(p_token_hash text)
RETURNS TABLE (
  espaco_id uuid,
  pessoa_id uuid,
  finalidade text,
  alvo_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.links_acesso l
  SET ultimo_uso_em = pg_catalog.clock_timestamp()
  WHERE l.token_hash = p_token_hash
    AND l.revogado_em IS NULL
    AND l.expira_em > pg_catalog.clock_timestamp()
  RETURNING l.espaco_id, l.pessoa_id, l.finalidade, l.alvo_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.resolver_link(text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.resolver_link(text) TO app_publico;
--> statement-breakpoint
-- Gatilho de autoria e relógio do banco: impede forjar criado_por ou esticar o limite de 90 dias com criado_em futuro.
CREATE OR REPLACE FUNCTION privado.fixar_autoria_link_acesso()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.criado_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  NEW.criado_em := pg_catalog.clock_timestamp();
  NEW.revogado_em := NULL;
  NEW.ultimo_uso_em := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.fixar_autoria_link_acesso() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Gatilho de integridade em UPDATE: só permite gravar revogado_em uma vez (por app_usuario) ou ultimo_uso_em (por resolver_link).
CREATE OR REPLACE FUNCTION privado.proteger_campos_link_acesso()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id
    OR NEW.finalidade IS DISTINCT FROM OLD.finalidade
    OR NEW.alvo_id IS DISTINCT FROM OLD.alvo_id
    OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
    OR NEW.expira_em IS DISTINCT FROM OLD.expira_em
    OR NEW.criado_por IS DISTINCT FROM OLD.criado_por
    OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
    RAISE EXCEPTION 'Não é permitido alterar campos imutáveis de links_acesso.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.revogado_em IS NOT NULL AND NEW.revogado_em IS DISTINCT FROM OLD.revogado_em THEN
    RAISE EXCEPTION 'Não é permitido reverter a revogação de um link.'
      USING ERRCODE = '42501';
  END IF;

  IF current_user = 'app_usuario' AND NEW.ultimo_uso_em IS DISTINCT FROM OLD.ultimo_uso_em THEN
    RAISE EXCEPTION 'Não é permitido alterar ultimo_uso_em diretamente.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.proteger_campos_link_acesso() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER links_acesso_autoria_confiavel
  BEFORE INSERT ON public.links_acesso
  FOR EACH ROW
  EXECUTE FUNCTION privado.fixar_autoria_link_acesso();
--> statement-breakpoint
CREATE TRIGGER links_acesso_espaco_fixo
  BEFORE UPDATE ON public.links_acesso
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER links_acesso_proteger_campos
  BEFORE UPDATE ON public.links_acesso
  FOR EACH ROW
  EXECUTE FUNCTION privado.proteger_campos_link_acesso();
--> statement-breakpoint
-- RLS habilitada em links_acesso: leitura para membros do espaço; emissão e revogação só para dono e rahz.
ALTER TABLE public.links_acesso ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY links_acesso_select ON public.links_acesso
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY links_acesso_insert ON public.links_acesso
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY links_acesso_update ON public.links_acesso
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
-- Permissões mínimas: app_usuario lê, gera e revoga; app_auth, app_sistema e app_publico sem nenhum acesso direto à tabela.
REVOKE ALL ON TABLE public.links_acesso FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.links_acesso TO app_usuario;
