-- RLS habilitada em public.demo_marcacoes (sem alterar políticas de outras tabelas).
ALTER TABLE public.demo_marcacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY demo_marcacoes_do_espaco_ativo ON public.demo_marcacoes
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
-- Permissões mínimas: app_usuario lê, cria e atualiza; DELETE e TRUNCATE dão 42501; app_sistema e app_auth sem acesso.
REVOKE ALL ON TABLE public.demo_marcacoes FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.demo_marcacoes TO app_usuario;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id.
CREATE TRIGGER demo_marcacoes_atualizado_em
  BEFORE UPDATE ON public.demo_marcacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER demo_marcacoes_espaco_fixo
  BEFORE UPDATE ON public.demo_marcacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
