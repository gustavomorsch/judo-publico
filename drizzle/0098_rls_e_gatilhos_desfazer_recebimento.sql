-- RLS, permissão mínima por coluna e gatilhos para desfazer recebimento manual (DIN.8).
-- app_usuario recebe UPDATE apenas nas colunas desfeito_em, desfeito_por e atualizado_em (nunca DELETE).
-- app_sistema, app_auth e app_publico continuam sem privilégios em public.recebimentos.
CREATE POLICY recebimentos_update ON public.recebimentos
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
GRANT UPDATE (desfeito_em, desfeito_por, atualizado_em) ON TABLE public.recebimentos TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.validar_desfazer_recebimento()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_usuario_sessao uuid;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.espaco_id IS DISTINCT FROM OLD.espaco_id
     OR NEW.cobranca_id IS DISTINCT FROM OLD.cobranca_id
     OR NEW.recebido_em IS DISTINCT FROM OLD.recebido_em
     OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
     OR NEW.taxa_centavos IS DISTINCT FROM OLD.taxa_centavos
     OR NEW.forma IS DISTINCT FROM OLD.forma
     OR NEW.origem IS DISTINCT FROM OLD.origem
     OR NEW.registrado_por IS DISTINCT FROM OLD.registrado_por
     OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
    RAISE EXCEPTION 'Somente desfeito_em e desfeito_por podem ser atualizados em recebimentos'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.desfeito_em IS NOT NULL THEN
    RAISE EXCEPTION 'Recebimento já desfeito não pode ser alterado'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.origem IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'Somente recebimentos manuais podem ser desfeitos'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.desfeito_em IS NULL OR NEW.desfeito_por IS NULL THEN
    RAISE EXCEPTION 'Informe desfeito_em e desfeito_por ao desfazer recebimento'
      USING ERRCODE = '23514';
  END IF;

  IF current_user = 'app_usuario' THEN
    v_usuario_sessao := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    IF NEW.desfeito_por IS DISTINCT FROM v_usuario_sessao THEN
      RAISE EXCEPTION 'desfeito_por deve corresponder ao usuário autenticado'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_desfazer_recebimento()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER recebimentos_validar_desfazer
  BEFORE UPDATE ON public.recebimentos
  FOR EACH ROW EXECUTE FUNCTION privado.validar_desfazer_recebimento();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.conferir_recebimentos_cobranca()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco_id uuid;
  v_cobranca_id uuid;
  v_total_cobranca integer;
  v_situacao text;
  v_qtd_recebimentos bigint;
  v_soma_recebimentos bigint;
BEGIN
  IF TG_TABLE_NAME = 'cobrancas' THEN
    v_espaco_id := NEW.espaco_id;
    v_cobranca_id := NEW.id;
  ELSE
    v_espaco_id := COALESCE(NEW.espaco_id, OLD.espaco_id);
    v_cobranca_id := COALESCE(NEW.cobranca_id, OLD.cobranca_id);
  END IF;

  SELECT c.valor_total_centavos, c.situacao
    INTO v_total_cobranca, v_situacao
  FROM public.cobrancas c
  WHERE c.espaco_id = v_espaco_id
    AND c.id = v_cobranca_id;

  IF v_total_cobranca IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*), COALESCE(sum(r.valor_centavos), 0)
    INTO v_qtd_recebimentos, v_soma_recebimentos
  FROM public.recebimentos r
  WHERE r.espaco_id = v_espaco_id
    AND r.cobranca_id = v_cobranca_id
    AND r.desfeito_em IS NULL;

  IF v_situacao = 'cancelada' AND v_qtd_recebimentos > 0 THEN
    RAISE EXCEPTION 'Cobrança cancelada não pode possuir recebimentos'
      USING ERRCODE = '23514';
  END IF;

  IF v_soma_recebimentos > v_total_cobranca THEN
    RAISE EXCEPTION 'Soma dos recebimentos ultrapassa o total da cobrança'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_recebimentos_cobranca()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
DROP TRIGGER IF EXISTS recebimentos_conferir_cobranca ON public.recebimentos;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER recebimentos_conferir_cobranca
  AFTER INSERT OR UPDATE OF cobranca_id, valor_centavos, desfeito_em OR DELETE ON public.recebimentos
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_recebimentos_cobranca();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.cobranca_tem_recebimento(p_cobranca_id uuid)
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
    FROM public.recebimentos r
    WHERE r.espaco_id = v_espaco
      AND r.cobranca_id = p_cobranca_id
      AND r.desfeito_em IS NULL
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.cobranca_tem_recebimento(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.cobranca_tem_recebimento(uuid) TO app_sistema;
