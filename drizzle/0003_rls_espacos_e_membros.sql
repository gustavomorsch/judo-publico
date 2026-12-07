-- Papel do app: sem BYPASSRLS, sem ser dono das tabelas, sem acesso direto a privado.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_usuario') THEN
    CREATE ROLE app_usuario NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE pg_catalog.format('GRANT app_usuario TO %I', current_user);
END
$$;
--> statement-breakpoint
-- Confere se o usuário atual da sessão (app.usuario_id) é membro do espaço informado.
CREATE OR REPLACE FUNCTION privado.e_membro(p_espaco_id uuid)
RETURNS boolean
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
    RETURN false;
  END IF;
  BEGIN
    v_usuario_id := v_usuario_texto::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  RETURN EXISTS (
    SELECT 1
    FROM public.membros m
    WHERE m.espaco_id = p_espaco_id
      AND m.usuario_id = v_usuario_id
  );
END;
$$;
--> statement-breakpoint
-- Gatilho reutilizável: espaco_id nunca muda depois de gravado.
CREATE OR REPLACE FUNCTION privado.impedir_troca_de_espaco()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.espaco_id IS DISTINCT FROM OLD.espaco_id THEN
    RAISE EXCEPTION 'Não é permitido alterar espaco_id após a gravação.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER membros_espaco_fixo
  BEFORE UPDATE ON public.membros
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Permissões mínimas: em privado, app_usuario só pode executar privado.e_membro(uuid).
REVOKE ALL ON SCHEMA privado FROM PUBLIC, app_usuario;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA privado FROM PUBLIC, app_usuario;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA privado FROM PUBLIC, app_usuario;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON TABLES FROM PUBLIC, app_usuario;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON FUNCTIONS FROM PUBLIC, app_usuario;
--> statement-breakpoint
GRANT USAGE ON SCHEMA privado TO app_usuario;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_membro(uuid) TO app_usuario;
--> statement-breakpoint
-- Em public, app_usuario só lê espacos e membros; escrita, exclusão e truncate dão 42501.
GRANT USAGE ON SCHEMA public TO app_usuario;
--> statement-breakpoint
REVOKE ALL ON TABLE public.espacos FROM PUBLIC, app_usuario;
--> statement-breakpoint
REVOKE ALL ON TABLE public.membros FROM PUBLIC, app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.espacos TO app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.membros TO app_usuario;
--> statement-breakpoint
-- RLS habilitada (sem FORCE: dono/migrações operam normalmente e o app roda sempre como app_usuario).
ALTER TABLE public.espacos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.membros ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY espacos_leitura_ativo ON public.espacos
  FOR SELECT TO app_usuario
  USING (
    id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(id)
  );
--> statement-breakpoint
CREATE POLICY membros_leitura_ativo ON public.membros
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
