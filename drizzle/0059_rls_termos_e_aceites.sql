-- fabrica: sem-atualizado public.termos, public.termo_versoes e public.aceites são somente de acréscimo; o texto muda publicando uma versão nova.
-- DOC.1: leitura para membros do espaço ativo. Termos e versões são gravados só por dono e rahz.
-- Aceites: app_usuario só lê. Decisão do Gustavo em 28/11: o aceite vem só do próprio responsável pelo link (DOC.2, papel app_publico).
-- Nenhuma tabela recebe UPDATE nem DELETE do app.
CREATE OR REPLACE FUNCTION privado.carimbar_publicada_em()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.publicada_em := pg_catalog.now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A hora do aceite é sempre a do banco, mesmo que o app envie outra.
CREATE OR REPLACE FUNCTION privado.carimbar_aceito_em()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.aceito_em := pg_catalog.now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.carimbar_publicada_em() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.carimbar_aceito_em() FROM PUBLIC;
--> statement-breakpoint
ALTER TABLE public.termos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY termos_select ON public.termos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY termos_insert ON public.termos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.termos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.termos TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER termos_espaco_fixo
  BEFORE UPDATE ON public.termos
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
ALTER TABLE public.termo_versoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY termo_versoes_select ON public.termo_versoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY termo_versoes_insert ON public.termo_versoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.termo_versoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.termo_versoes TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER termo_versoes_publicada_em
  BEFORE INSERT ON public.termo_versoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.carimbar_publicada_em();
--> statement-breakpoint
CREATE TRIGGER termo_versoes_espaco_fixo
  BEFORE UPDATE ON public.termo_versoes
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
ALTER TABLE public.aceites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY aceites_select ON public.aceites
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.aceites FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT ON TABLE public.aceites TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER aceites_aceito_em
  BEFORE INSERT ON public.aceites
  FOR EACH ROW
  EXECUTE FUNCTION privado.carimbar_aceito_em();
--> statement-breakpoint
CREATE TRIGGER aceites_espaco_fixo
  BEFORE UPDATE ON public.aceites
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
