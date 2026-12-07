-- RLS, permissões mínimas, gatilhos de public.acordos e função estreita para a geração diária (DIN.9).
-- PR-11 ajustada: app_usuario usa exclusivamente privado.pode_ver_dinheiro() junto de
-- espaco_id = app.espaco_id e privado.e_membro(espaco_id).
-- app_usuario recebe apenas SELECT e INSERT (histórico imutável, sem UPDATE, DELETE nem TRUNCATE).
-- app_sistema, app_auth e app_publico recebem zero privilégios em public.acordos.
ALTER TABLE public.acordos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY acordos_select ON public.acordos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY acordos_insert ON public.acordos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.acordos
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.acordos TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER acordos_espaco_fixo
  BEFORE UPDATE ON public.acordos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER acordos_atualizado_em
  BEFORE UPDATE ON public.acordos
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Função estreita para a rotina dinheiro.gerar_cobrancas (app_sistema) não agrupar novos itens
-- em cobrança que já teve acordo, sem conceder acesso à tabela public.acordos para app_sistema.
CREATE OR REPLACE FUNCTION privado.cobranca_tem_acordo(p_cobranca_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_cobranca_id IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  IF v_espaco IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.acordos a
    WHERE a.espaco_id = v_espaco
      AND a.cobranca_id = p_cobranca_id
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.cobranca_tem_acordo(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.cobranca_tem_acordo(uuid) TO app_sistema;
