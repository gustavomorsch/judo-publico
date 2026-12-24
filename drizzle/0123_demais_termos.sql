ALTER TABLE "termos" ADD COLUMN "exige_confirmacao" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- DOC.4: até COM.12 oferecer confirmação verificada, nenhum aceite satisfaz essa marca.
CREATE FUNCTION privado.conferir_confirmacao_aceite()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.termo_versoes v
    JOIN public.termos t ON t.espaco_id = v.espaco_id AND t.id = v.termo_id
    WHERE v.espaco_id = NEW.espaco_id AND v.id = NEW.termo_versao_id AND t.exige_confirmacao
  ) THEN
    RAISE EXCEPTION 'Este termo exige confirmação adicional.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_confirmacao_aceite() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER aceites_confirmacao BEFORE INSERT ON public.aceites
FOR EACH ROW EXECUTE FUNCTION privado.conferir_confirmacao_aceite();
--> statement-breakpoint
-- O sistema só pode acrescentar os três modelos opcionais que faltam no espaço ativo.
-- Não ganha acesso direto às tabelas nem pode editar termos/versões ajustados pelo dono.
CREATE FUNCTION privado.acrescentar_termo_pacote(
  p_id uuid, p_versao_id uuid, p_tipo text, p_titulo text, p_texto text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_espaco uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  v_id uuid;
BEGIN
  IF v_espaco IS NULL OR p_tipo IS NULL OR p_tipo NOT IN ('mensagens', 'uso_imagem', 'viagem') THEN
    RAISE EXCEPTION 'Operação indisponível.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.termos (id, espaco_id, tipo, titulo, obrigatorio, exige_confirmacao)
  VALUES (p_id, v_espaco, p_tipo, p_titulo, false, p_tipo = 'viagem')
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    INSERT INTO public.termo_versoes (id, espaco_id, termo_id, versao, texto)
    VALUES (p_versao_id, v_espaco, v_id, 1, p_texto);
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.acrescentar_termo_pacote(uuid, uuid, text, text, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.acrescentar_termo_pacote(uuid, uuid, text, text, text) TO app_sistema;
