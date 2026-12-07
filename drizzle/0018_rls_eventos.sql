-- fabrica: sem-atualizado public.eventos é um histórico somente de acréscimo; ocorrido_em é o carimbo de criação.
-- Autor e momento não vêm da aplicação, nem mesmo quando fornecidos no INSERT.
CREATE FUNCTION privado.fixar_autoria_evento()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.ator_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  NEW.ocorrido_em := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.fixar_autoria_evento() FROM PUBLIC, app_usuario, app_sistema, app_auth;
--> statement-breakpoint
CREATE TRIGGER eventos_autoria_confiavel
  BEFORE INSERT ON public.eventos
  FOR EACH ROW EXECUTE FUNCTION privado.fixar_autoria_evento();
--> statement-breakpoint
CREATE TRIGGER eventos_espaco_fixo
  BEFORE UPDATE ON public.eventos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
REVOKE ALL ON TABLE public.eventos FROM PUBLIC, app_usuario, app_sistema, app_auth;
--> statement-breakpoint
-- INSERT é exclusivo da camada de serviço, sem rota pública de registro.
GRANT SELECT, INSERT ON TABLE public.eventos TO app_usuario, app_sistema;
--> statement-breakpoint
ALTER TABLE public.eventos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY eventos_leitura_usuario ON public.eventos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY eventos_insercao_usuario ON public.eventos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
-- Tarefas internas não têm usuário e continuam restritas ao espaço ativo.
CREATE POLICY eventos_leitura_sistema ON public.eventos
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY eventos_insercao_sistema ON public.eventos
  FOR INSERT TO app_sistema
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
