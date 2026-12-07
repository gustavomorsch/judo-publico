-- RLS e permissões mínimas em public.relacoes no padrão de public.pessoas (PES.2).
ALTER TABLE public.relacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY relacoes_do_espaco_ativo ON public.relacoes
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
-- Permissões mínimas: app_usuario lê, cria e atualiza; DELETE e TRUNCATE dão 42501; app_auth, app_sistema e app_publico sem acesso.
REVOKE ALL ON TABLE public.relacoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.relacoes TO app_usuario;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id.
CREATE TRIGGER relacoes_atualizado_em
  BEFORE UPDATE ON public.relacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER relacoes_espaco_fixo
  BEFORE UPDATE ON public.relacoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
