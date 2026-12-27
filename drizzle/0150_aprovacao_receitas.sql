ALTER TABLE "execucoes" ADD COLUMN "aguardando_desde" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "execucoes" ADD COLUMN "aprovacao_id" uuid;--> statement-breakpoint
ALTER TABLE "execucoes" ADD COLUMN "previa_aprovada" text;--> statement-breakpoint
CREATE INDEX "execucoes_aprovacao_idx" ON "execucoes" USING btree ("espaco_id","aguardando_desde","id") WHERE "execucoes"."situacao" = 'aguardando_aprovacao';--> statement-breakpoint
ALTER TABLE "execucoes" ADD CONSTRAINT "execucoes_previa_aprovada_valida" CHECK ("execucoes"."previa_aprovada" is null or "execucoes"."previa_aprovada" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
-- Compatibilidade com o motor anterior e com execuções já pendentes. A espera começa ao pedir aprovação.
UPDATE public.execucoes SET aguardando_desde = atualizado_em WHERE situacao = 'aguardando_aprovacao';
--> statement-breakpoint
CREATE FUNCTION privado.marcar_espera_aprovacao() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.situacao = 'aguardando_aprovacao' AND NEW.aguardando_desde IS NULL THEN
    NEW.aguardando_desde := pg_catalog.clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcar_espera_aprovacao() FROM PUBLIC, app_usuario, app_auth, app_publico, app_sistema;
--> statement-breakpoint
CREATE TRIGGER execucoes_marcar_espera BEFORE INSERT OR UPDATE ON public.execucoes
FOR EACH ROW EXECUTE FUNCTION privado.marcar_espera_aprovacao();
--> statement-breakpoint
GRANT UPDATE (aguardando_desde, aprovacao_id, previa_aprovada) ON public.execucoes TO app_sistema;
--> statement-breakpoint
-- Sem UPDATE para app_usuario. A função decide uma única pendente, com contexto e autoria conferidos.
CREATE FUNCTION privado.decidir_execucao_receita(p_id uuid, p_decisao text, p_revisao text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_espaco uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  v_receita public.receitas%ROWTYPE;
  v_execucao public.execucoes%ROWTYPE;
  v_agora timestamptz;
  v_aprovacao uuid;
BEGIN
  IF v_espaco IS NULL OR NOT privado.e_membro(v_espaco)
    OR COALESCE(privado.papel_atual(), '') NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_decisao IS NULL OR p_decisao NOT IN ('aprovar', 'descartar')
    OR (p_decisao = 'aprovar' AND (p_revisao IS NULL OR p_revisao !~ '^[0-9a-f]{64}$')) THEN
    RAISE EXCEPTION 'DECISAO_INVALIDA' USING ERRCODE = '22023';
  END IF;
  -- Ordem compartilhada pelo motor e pelo desligamento: receita, depois execução.
  SELECT r.* INTO v_receita FROM public.receitas r
  JOIN public.execucoes e ON e.espaco_id = r.espaco_id AND e.receita_id = r.id
  WHERE e.espaco_id = v_espaco AND e.id = p_id FOR UPDATE OF r;
  IF NOT FOUND THEN RETURN 'NAO_ENCONTRADA'; END IF;
  SELECT * INTO v_execucao FROM public.execucoes WHERE espaco_id = v_espaco AND id = p_id FOR UPDATE;
  IF NOT FOUND OR v_execucao.situacao <> 'aguardando_aprovacao' THEN RETURN 'JA_DECIDIDA'; END IF;
  -- clock_timestamp depois das travas: esperar uma transação nunca prolonga o prazo.
  v_agora := pg_catalog.clock_timestamp();
  IF v_execucao.aguardando_desde <= v_agora - interval '48 hours' THEN
    UPDATE public.execucoes SET situacao = 'cancelada', resultado = '{"motivo":"SEM_APROVACAO"}', concluida_em = aguardando_desde + interval '48 hours'
    WHERE espaco_id = v_espaco AND id = p_id;
    RETURN 'SEM_APROVACAO';
  END IF;
  IF NOT v_receita.ligada OR v_execucao.criado_em < v_receita.ligada_em THEN
    UPDATE public.execucoes SET situacao = 'cancelada', resultado = '{"motivo":"RECEITA_DESLIGADA"}', concluida_em = v_agora
    WHERE espaco_id = v_espaco AND id = p_id;
    RETURN 'RECEITA_DESLIGADA';
  END IF;
  IF p_decisao = 'descartar' THEN
    UPDATE public.execucoes SET situacao = 'cancelada', resultado = '{"motivo":"DESCARTADA"}', concluida_em = v_agora
    WHERE espaco_id = v_espaco AND id = p_id;
  ELSE
    v_aprovacao := pg_catalog.gen_random_uuid();
    UPDATE public.execucoes SET situacao = 'agendada', resultado = '{"motivo":"APROVADA"}',
      aprovacao_id = v_aprovacao, previa_aprovada = p_revisao
    WHERE espaco_id = v_espaco AND id = p_id;
    INSERT INTO public.tarefas (id, espaco_id, tipo, chave_idempotencia, dados, proxima_tentativa_em)
    VALUES (pg_catalog.gen_random_uuid(), v_espaco, 'automacoes.executar_receita',
      'automacoes.aprovacao:' || v_aprovacao::text, pg_catalog.jsonb_build_object('execucaoId', p_id), v_agora);
  END IF;
  INSERT INTO public.eventos (id, espaco_id, tipo, alvo_tipo, alvo_id, dados)
  VALUES (pg_catalog.gen_random_uuid(), v_espaco,
    CASE WHEN p_decisao = 'aprovar' THEN 'automacoes.execucao_aprovada' ELSE 'automacoes.execucao_descartada' END,
    'execucao', p_id, pg_catalog.jsonb_build_object('execucaoId', p_id, 'receitaId', v_receita.id));
  RETURN CASE WHEN p_decisao = 'aprovar' THEN 'APROVADA' ELSE 'DESCARTADA' END;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.decidir_execucao_receita(uuid, text, text) FROM PUBLIC, app_usuario, app_auth, app_publico, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.decidir_execucao_receita(uuid, text, text) TO app_usuario;
--> statement-breakpoint
-- Desligar cancela inclusive o que já foi aprovado mas ainda não foi preparado.
CREATE FUNCTION privado.cancelar_pendencias_receita() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.execucoes SET situacao = 'cancelada', resultado = '{"motivo":"RECEITA_DESLIGADA"}', concluida_em = pg_catalog.clock_timestamp()
  WHERE espaco_id = NEW.espaco_id AND receita_id = NEW.id AND situacao IN ('aguardando_aprovacao', 'agendada');
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.cancelar_pendencias_receita() FROM PUBLIC, app_usuario, app_auth, app_publico, app_sistema;
--> statement-breakpoint
CREATE TRIGGER receitas_cancelar_pendencias AFTER UPDATE OF ligada ON public.receitas
FOR EACH ROW WHEN (OLD.ligada AND NOT NEW.ligada) EXECUTE FUNCTION privado.cancelar_pendencias_receita();
--> statement-breakpoint
-- Pendências anteriores à AUT.4 também ganham vencimento na fila, sem executar ação.
INSERT INTO public.tarefas (id, espaco_id, tipo, chave_idempotencia, dados, proxima_tentativa_em)
SELECT pg_catalog.gen_random_uuid(), espaco_id, 'automacoes.expirar_aprovacao',
  'automacoes.expirar_aprovacao:' || id::text, pg_catalog.jsonb_build_object('execucaoId', id), aguardando_desde + interval '48 hours'
FROM public.execucoes WHERE situacao = 'aguardando_aprovacao'
ON CONFLICT (espaco_id, chave_idempotencia) DO NOTHING;
--> statement-breakpoint
-- Decisões de automação ficam restritas ao dono e à rahz, como o registro de execuções.
CREATE POLICY eventos_aut4_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('automacoes.execucao_aprovada', 'automacoes.execucao_descartada')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
