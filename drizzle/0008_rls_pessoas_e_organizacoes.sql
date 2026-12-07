-- Gatilho reutilizável: atualiza atualizado_em em UTC a cada UPDATE.
CREATE OR REPLACE FUNCTION privado.definir_atualizado_em()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.atualizado_em := pg_catalog.now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.definir_atualizado_em() FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
-- RLS habilitada em organizacoes e pessoas (sem alterar espacos nem membros).
ALTER TABLE public.organizacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.pessoas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organizacoes_do_espaco_ativo ON public.organizacoes
  FOR ALL TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY pessoas_do_espaco_ativo ON public.pessoas
  FOR ALL TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
-- Permissões mínimas: app_usuario lê, cria e atualiza; DELETE e TRUNCATE dão 42501.
REVOKE ALL ON TABLE public.organizacoes FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
REVOKE ALL ON TABLE public.pessoas FROM PUBLIC, app_usuario, app_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.organizacoes TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.pessoas TO app_usuario;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id nas duas tabelas.
CREATE TRIGGER organizacoes_atualizado_em
  BEFORE UPDATE ON public.organizacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER organizacoes_espaco_fixo
  BEFORE UPDATE ON public.organizacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER pessoas_atualizado_em
  BEFORE UPDATE ON public.pessoas
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER pessoas_espaco_fixo
  BEFORE UPDATE ON public.pessoas
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
