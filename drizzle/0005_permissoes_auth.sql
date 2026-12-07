-- Papel dedicado ao login: sem BYPASSRLS, sem ser dono das tabelas, sem acesso ao schema public.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_auth') THEN
    CREATE ROLE app_auth NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE pg_catalog.format('GRANT app_auth TO %I', current_user);
END
$$;
--> statement-breakpoint
-- Confere apenas se um usuario_id possui vínculo ativo em algum espaço, sem expor dados de espaço.
CREATE OR REPLACE FUNCTION privado.usuario_e_membro(p_usuario_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_usuario_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.membros m
    WHERE m.usuario_id = p_usuario_id
  );
END;
$$;
--> statement-breakpoint
-- Schema auth: nenhum acesso para PUBLIC nem para app_usuario.
REVOKE ALL ON SCHEMA auth FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON TABLES FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
GRANT USAGE ON SCHEMA auth TO app_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  auth."user",
  auth.session,
  auth.account,
  auth.verification,
  auth.limites_login
TO app_auth;
--> statement-breakpoint
-- Schema public: nenhuma permissão para app_auth.
REVOKE ALL ON SCHEMA public FROM app_auth;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_auth;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM app_auth;
--> statement-breakpoint
-- Schema privado: app_auth só pode executar privado.usuario_e_membro(uuid); app_usuario não pode executá-la.
REVOKE ALL ON SCHEMA privado FROM app_auth;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA privado FROM app_auth;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA privado FROM app_auth;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.usuario_e_membro(uuid) FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON TABLES FROM app_auth;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON FUNCTIONS FROM app_auth;
--> statement-breakpoint
GRANT USAGE ON SCHEMA privado TO app_auth;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.usuario_e_membro(uuid) TO app_auth;
