-- RLS habilitada em locais: leitura para membros do espaço ativo; escrita só para dono e rahz.
ALTER TABLE public.locais ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY locais_select ON public.locais
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY locais_insert ON public.locais
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY locais_update ON public.locais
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
-- Permissões mínimas: app_usuario lê, cria e atualiza; DELETE e TRUNCATE dão 42501; app_auth e app_sistema sem acesso.
REVOKE ALL ON TABLE public.locais FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.locais TO app_usuario;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id.
CREATE TRIGGER locais_atualizado_em
  BEFORE UPDATE ON public.locais
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER locais_espaco_fixo
  BEFORE UPDATE ON public.locais
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
