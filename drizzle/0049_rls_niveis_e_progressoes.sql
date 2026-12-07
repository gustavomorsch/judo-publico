-- RLS de niveis: leitura para membros do espaço ativo; criação e edição só para dono e rahz; sem DELETE.
ALTER TABLE public.niveis ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY niveis_select ON public.niveis
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY niveis_insert ON public.niveis
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY niveis_update ON public.niveis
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
REVOKE ALL ON TABLE public.niveis FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.niveis TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER niveis_atualizado_em
  BEFORE UPDATE ON public.niveis
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER niveis_espaco_fixo
  BEFORE UPDATE ON public.niveis
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- fabrica: sem-atualizado public.progressoes é um histórico somente de acréscimo; criado_em é o carimbo de gravação.
-- RLS de progressoes: leitura para membros do espaço ativo; gravação só para dono e rahz; sem UPDATE e sem DELETE.
ALTER TABLE public.progressoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY progressoes_select ON public.progressoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY progressoes_insert ON public.progressoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.progressoes FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.progressoes TO app_usuario;
--> statement-breakpoint
-- Defesa extra caso um UPDATE seja concedido no futuro: espaco_id continua imutável.
CREATE TRIGGER progressoes_espaco_fixo
  BEFORE UPDATE ON public.progressoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
