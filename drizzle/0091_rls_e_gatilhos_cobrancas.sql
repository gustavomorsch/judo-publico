-- RLS, permissões mínimas e gatilhos de public.cobrancas, public.cobranca_itens e public.recebimentos (DIN.6).
-- PR-11 ajustada (05/12): app_usuario usa exclusivamente privado.pode_ver_dinheiro() (0082),
-- junto de espaco_id = app.espaco_id e privado.e_membro(espaco_id).
-- app_sistema, app_auth e app_publico não recebem nenhum privilégio nestas tabelas neste card.
ALTER TABLE public.cobrancas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.cobranca_itens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.recebimentos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cobrancas_select ON public.cobrancas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY cobrancas_insert ON public.cobrancas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY cobrancas_update ON public.cobrancas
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
CREATE POLICY cobranca_itens_select ON public.cobranca_itens
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY cobranca_itens_insert ON public.cobranca_itens
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY recebimentos_select ON public.recebimentos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY recebimentos_insert ON public.recebimentos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.cobrancas, public.cobranca_itens, public.recebimentos
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.cobrancas TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.cobranca_itens TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.recebimentos TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER cobrancas_espaco_fixo
  BEFORE UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER cobrancas_atualizado_em
  BEFORE UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER cobranca_itens_espaco_fixo
  BEFORE UPDATE ON public.cobranca_itens
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER cobranca_itens_atualizado_em
  BEFORE UPDATE ON public.cobranca_itens
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER recebimentos_espaco_fixo
  BEFORE UPDATE ON public.recebimentos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER recebimentos_atualizado_em
  BEFORE UPDATE ON public.recebimentos
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.impedir_troca_vinculo_item_cobranca()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.cobranca_id IS DISTINCT FROM OLD.cobranca_id THEN
    RAISE EXCEPTION 'Não é permitido alterar cobranca_id de um item de cobrança'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.assinatura_id IS NOT NULL
     AND NEW.assinatura_id IS NOT NULL
     AND NEW.assinatura_id IS DISTINCT FROM OLD.assinatura_id THEN
    RAISE EXCEPTION 'Não é permitido alterar assinatura_id de um item de cobrança'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.impedir_troca_vinculo_item_cobranca()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER cobranca_itens_vinculo_fixo
  BEFORE UPDATE ON public.cobranca_itens
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_vinculo_item_cobranca();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.conferir_total_cobranca()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco_id uuid;
  v_cobranca_id uuid;
  v_total_cobranca integer;
  v_qtd_itens bigint;
  v_soma_itens bigint;
BEGIN
  IF TG_TABLE_NAME = 'cobrancas' THEN
    v_espaco_id := NEW.espaco_id;
    v_cobranca_id := NEW.id;
  ELSE
    v_espaco_id := COALESCE(NEW.espaco_id, OLD.espaco_id);
    v_cobranca_id := COALESCE(NEW.cobranca_id, OLD.cobranca_id);
  END IF;

  SELECT c.valor_total_centavos
    INTO v_total_cobranca
  FROM public.cobrancas c
  WHERE c.espaco_id = v_espaco_id
    AND c.id = v_cobranca_id;

  IF v_total_cobranca IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*), COALESCE(sum(i.valor_centavos), 0)
    INTO v_qtd_itens, v_soma_itens
  FROM public.cobranca_itens i
  WHERE i.espaco_id = v_espaco_id
    AND i.cobranca_id = v_cobranca_id;

  IF v_qtd_itens < 1 THEN
    RAISE EXCEPTION 'Cobrança deve possuir ao menos um item'
      USING ERRCODE = '23514';
  END IF;

  IF v_soma_itens <> v_total_cobranca THEN
    RAISE EXCEPTION 'Total da cobrança diverge da soma dos itens'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_total_cobranca()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER cobrancas_total_soma_itens
  AFTER INSERT OR UPDATE OF valor_total_centavos ON public.cobrancas
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_total_cobranca();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER cobranca_itens_total_soma_itens
  AFTER INSERT OR UPDATE OF cobranca_id, valor_centavos OR DELETE ON public.cobranca_itens
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_total_cobranca();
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
    AND r.cobranca_id = v_cobranca_id;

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
CREATE CONSTRAINT TRIGGER recebimentos_conferir_cobranca
  AFTER INSERT OR UPDATE OF cobranca_id, valor_centavos OR DELETE ON public.recebimentos
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_recebimentos_cobranca();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER cobrancas_conferir_recebimentos
  AFTER UPDATE OF situacao, valor_total_centavos ON public.cobrancas
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_recebimentos_cobranca();
