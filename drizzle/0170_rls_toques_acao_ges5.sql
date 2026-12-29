-- RLS, privilégios mínimos e gatilhos de public.toques_acao (GES.5).
-- Dono e rahz leem os toques do espaço; só o dono insere, e apenas em nome próprio.
-- Tabela append-only: sem UPDATE, sem DELETE e sem TRUNCATE para app_usuario.
-- Nenhum acesso para app_publico, app_auth ou app_sistema.
ALTER TABLE public.toques_acao ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY toques_acao_select ON public.toques_acao
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY toques_acao_insert ON public.toques_acao
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() = 'dono'
    AND membro_id = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.toques_acao FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.toques_acao TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.validar_toque_acao_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_usuario_sessao uuid;
BEGIN
  IF current_user = 'app_usuario' THEN
    BEGIN
      v_usuario_sessao := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_usuario_sessao := NULL;
    END;

    IF v_usuario_sessao IS NULL THEN
      RAISE EXCEPTION 'Sessão de usuário obrigatória para registrar toque'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.membro_id IS NOT NULL AND NEW.membro_id IS DISTINCT FROM v_usuario_sessao THEN
      RAISE EXCEPTION 'membro_id deve corresponder ao usuário autenticado'
        USING ERRCODE = '42501';
    END IF;

    NEW.membro_id := v_usuario_sessao;
    NEW.tocado_em := pg_catalog.now();
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_toque_acao_insert()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER toques_acao_validar_insert
  BEFORE INSERT ON public.toques_acao
  FOR EACH ROW EXECUTE FUNCTION privado.validar_toque_acao_insert();
--> statement-breakpoint
CREATE TRIGGER toques_acao_espaco_fixo
  BEFORE UPDATE ON public.toques_acao
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
