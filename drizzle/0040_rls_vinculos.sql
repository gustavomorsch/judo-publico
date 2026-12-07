-- RLS habilitada em public.vinculos: leitura para membros do espaço ativo; escrita só para dono e rahz (PES.3).
-- vinculos.fim_em é exclusivo (primeiro dia sem o vínculo, no fuso espacos.fuso).
ALTER TABLE public.vinculos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY vinculos_select ON public.vinculos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY vinculos_insert ON public.vinculos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY vinculos_update ON public.vinculos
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
-- Permissões mínimas: app_usuario lê, cria e atualiza; DELETE e TRUNCATE dão 42501; app_auth, app_sistema e app_publico sem acesso.
REVOKE ALL ON TABLE public.vinculos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.vinculos TO app_usuario;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id.
CREATE TRIGGER vinculos_atualizado_em
  BEFORE UPDATE ON public.vinculos
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER vinculos_espaco_fixo
  BEFORE UPDATE ON public.vinculos
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
