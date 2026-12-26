-- fabrica: sem-atualizado excecoes_local e feriados_ignorados só são criados e apagados, nunca editados (AGD.8).
-- feriados é global e só leitura: sem espaco_id e sem RLS, declarada em scripts/tabelas-globais.ts.
REVOKE ALL ON TABLE public.feriados FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT ON TABLE public.feriados TO app_usuario;
--> statement-breakpoint
-- excecoes_local: leitura para membros do espaço ativo; criar e apagar só para dono e rahz.
ALTER TABLE public.excecoes_local ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY excecoes_local_select ON public.excecoes_local
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY excecoes_local_insert ON public.excecoes_local
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY excecoes_local_delete ON public.excecoes_local
  FOR DELETE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.excecoes_local FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE public.excecoes_local TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER excecoes_local_espaco_fixo
  BEFORE UPDATE ON public.excecoes_local
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- feriados_ignorados: leitura para membros do espaço ativo; criar e apagar só para dono e rahz.
ALTER TABLE public.feriados_ignorados ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY feriados_ignorados_select ON public.feriados_ignorados
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY feriados_ignorados_insert ON public.feriados_ignorados
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY feriados_ignorados_delete ON public.feriados_ignorados
  FOR DELETE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.feriados_ignorados FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE public.feriados_ignorados TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER feriados_ignorados_espaco_fixo
  BEFORE UPDATE ON public.feriados_ignorados
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Localização do espaço ativo, só dono e rahz. espacos continua sem UPDATE para app_usuario
-- (mesmo desenho de privado.alterar_dicionario): a função grava apenas uf e municipio_ibge.
CREATE FUNCTION privado.definir_localizacao_espaco(p_uf text, p_municipio_ibge text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_papel text;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;

  v_papel := privado.papel_atual();
  IF v_usuario IS NULL OR v_espaco IS NULL OR v_papel IS NULL OR v_papel NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.espacos AS e
  SET uf = p_uf, municipio_ibge = p_municipio_ibge
  WHERE e.id = v_espaco;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.definir_localizacao_espaco(text, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.definir_localizacao_espaco(text, text) TO app_usuario;
