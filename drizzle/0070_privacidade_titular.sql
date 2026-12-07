-- fabrica: sem-atualizado pedidos_titular é auditoria de acréscimo, feito_em é o carimbo de criação.
ALTER TABLE public.pedidos_titular ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.pedidos_titular FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.pedidos_titular TO app_usuario;
--> statement-breakpoint
CREATE POLICY pedidos_titular_leitura ON public.pedidos_titular FOR SELECT TO app_usuario USING (
  espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id) AND privado.papel_atual() = 'dono'
);
--> statement-breakpoint
CREATE POLICY pedidos_titular_insercao ON public.pedidos_titular FOR INSERT TO app_usuario WITH CHECK (
  espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id) AND privado.papel_atual() = 'dono'
);
--> statement-breakpoint
CREATE FUNCTION privado.fixar_pedido_titular() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'app_usuario' THEN
    NEW.feito_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  END IF;
  NEW.feito_em := pg_catalog.now();
  NEW.criado_em := NEW.feito_em;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(NEW.resumo) r
    WHERE r.key NOT IN ('cadastro', 'relacoes', 'vinculos', 'observacoes', 'leituras_saude', 'presencas', 'progressoes', 'aceites', 'contratos_equipe', 'eventos', 'links', 'linhas_importacao')
    OR pg_catalog.jsonb_typeof(r.value) <> 'number' OR r.value::text !~ '^[0-9]+$') THEN
    RAISE EXCEPTION 'Resumo de pedido inválido' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.fixar_pedido_titular() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER pedidos_titular_autoria BEFORE INSERT ON public.pedidos_titular FOR EACH ROW EXECUTE FUNCTION privado.fixar_pedido_titular();
--> statement-breakpoint
CREATE TRIGGER pedidos_titular_espaco_fixo BEFORE UPDATE ON public.pedidos_titular FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Só o dono real do espaço ativo pode usar a exceção de privacidade. Sem acesso global ao banco.
CREATE FUNCTION privado.espaco_titular() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
BEGIN
  IF e IS NULL OR NOT privado.e_membro(e) OR privado.papel_atual() IS DISTINCT FROM 'dono' THEN
    RAISE EXCEPTION 'Ação restrita ao dono' USING ERRCODE = '42501';
  END IF;
  RETURN e;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.espaco_titular() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.espaco_titular() TO app_usuario;
--> statement-breakpoint
-- Apenas as linhas que contêm um identificador ou dado do titular, nunca o lote inteiro na exportação.
CREATE FUNCTION privado.linhas_importacao_titular(p uuid) RETURNS TABLE(importacao_id uuid, linha jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id, l.linha FROM public.importacoes i
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(i.linhas) l(linha)
  JOIN public.pessoas pessoa ON pessoa.espaco_id = i.espaco_id AND pessoa.id = p
  WHERE i.espaco_id = privado.espaco_titular()
    AND (pg_catalog.strpos(pg_catalog.lower(l.linha::text), pg_catalog.lower(p::text)) > 0
      OR pg_catalog.strpos(pg_catalog.lower(l.linha::text), pg_catalog.lower(pg_catalog.to_jsonb(pessoa.nome)::text)) > 0
      OR (pessoa.email IS NOT NULL AND pg_catalog.strpos(pg_catalog.lower(l.linha::text), pg_catalog.lower(pg_catalog.to_jsonb(pessoa.email)::text)) > 0)
      OR (pessoa.telefone IS NOT NULL AND pg_catalog.strpos(l.linha::text, pg_catalog.to_jsonb(pessoa.telefone)::text) > 0))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.linhas_importacao_titular(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.linhas_importacao_titular(uuid) TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.previa_titular(p uuid, nome_confirmado text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := privado.espaco_titular(); n text; dia date; impedimento text; contagens jsonb;
BEGIN
  -- A trava impede exclusão/alteração simultânea e novas referências FK durante a operação.
  IF nome_confirmado IS NOT NULL THEN
    SELECT nome INTO n FROM public.pessoas WHERE espaco_id = e AND id = p FOR UPDATE;
  ELSE
    SELECT nome INTO n FROM public.pessoas WHERE espaco_id = e AND id = p;
  END IF;
  IF n IS NULL THEN RETURN NULL; END IF;
  IF nome_confirmado IS NOT NULL AND nome_confirmado IS DISTINCT FROM n THEN
    RETURN pg_catalog.jsonb_build_object('erro', 'NOME_DIVERGENTE');
  END IF;
  IF nome_confirmado IS NOT NULL THEN
    PERFORM 1 FROM public.pessoas filho WHERE filho.espaco_id = e AND filho.id IN (
      SELECT r.pessoa_id FROM public.relacoes r WHERE r.espaco_id = e AND r.relacionada_id = p
    ) ORDER BY filho.id FOR UPDATE;
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE fuso)::date INTO dia FROM public.espacos WHERE id = e;
  IF EXISTS (SELECT 1 FROM public.relacoes r JOIN public.vinculos v ON v.espaco_id = r.espaco_id AND v.pessoa_id = r.pessoa_id
    WHERE r.espaco_id = e AND r.relacionada_id = p AND v.inicio_em <= dia AND (v.fim_em IS NULL OR v.fim_em > dia)) THEN
    impedimento := 'Primeiro troque o responsável dos filhos ou apague os filhos';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
    'cadastro', 1,
    'relacoes', (SELECT count(*) FROM public.relacoes WHERE espaco_id = e AND (pessoa_id = p OR relacionada_id = p)),
    'vinculos', (SELECT count(*) FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p),
    'observacoes', (SELECT count(*) FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p),
    'leituras_saude', (SELECT count(*) FROM public.leituras_saude l JOIN public.observacoes o ON o.espaco_id = l.espaco_id AND o.id = l.observacao_id WHERE o.espaco_id = e AND o.pessoa_id = p),
    'presencas', (SELECT count(*) FROM public.presencas WHERE espaco_id = e AND pessoa_id = p),
    'progressoes', (SELECT count(*) FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p),
    'aceites', (SELECT count(*) FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p)),
    'contratos_equipe', (SELECT count(*) FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p),
    'eventos', (SELECT count(*) FROM public.eventos WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)))),
    'links', (SELECT count(*) FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p),
    'linhas_importacao', (SELECT count(*) FROM privado.linhas_importacao_titular(p))
  ) INTO contagens;
  IF nome_confirmado IS NOT NULL AND impedimento IS NULL THEN
    PERFORM pg_catalog.set_config('app.titular_confirmado', p::text, true);
  END IF;
  RETURN pg_catalog.jsonb_build_object('nome', n, 'contagens', contagens, 'impedimento', impedimento);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.previa_titular(uuid, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.previa_titular(uuid, text) TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.apagar_dados_titular_bloco(p uuid, bloco text, pedido uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := privado.espaco_titular();
BEGIN
  IF NULLIF(pg_catalog.current_setting('app.titular_confirmado', true), '')::uuid IS DISTINCT FROM p
    OR NOT EXISTS (SELECT 1 FROM public.pedidos_titular WHERE espaco_id = e AND id = pedido AND tipo = 'exclusao'
      AND feito_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid AND feito_em = pg_catalog.now()) THEN
    RAISE EXCEPTION 'Confirmação necessária' USING ERRCODE = '42501';
  END IF;
  CASE bloco
  WHEN 'nucleo' THEN
    UPDATE public.eventos SET pessoa_id = NULL, dados = '{}'::jsonb, alvo_id = pedido, alvo_tipo = 'pedido_titular'
      WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)));
    DELETE FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p;
    -- Prévias afetadas perdem o conteúdo inteiro para não deixarem referências ou permitirem reimportação.
    UPDATE public.importacoes SET linhas = '[]'::jsonb, arquivo = 'Dados removidos a pedido do titular', situacao = 'concluida', resumo = '{}'::jsonb
      WHERE espaco_id = e AND id IN (SELECT importacao_id FROM privado.linhas_importacao_titular(p));
  WHEN 'documentos' THEN
    DELETE FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p);
  WHEN 'presenca' THEN
    DELETE FROM public.presencas WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'niveis' THEN
    DELETE FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'equipe' THEN
    DELETE FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'pessoas' THEN
    DELETE FROM public.leituras_saude WHERE espaco_id = e AND observacao_id IN (SELECT id FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.relacoes WHERE espaco_id = e AND (pessoa_id = p OR relacionada_id = p);
    DELETE FROM public.pessoas WHERE espaco_id = e AND id = p;
    PERFORM pg_catalog.set_config('app.titular_confirmado', '', true);
  ELSE RAISE EXCEPTION 'Bloco inválido' USING ERRCODE = '22023';
  END CASE;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.apagar_dados_titular_bloco(uuid, text, uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.apagar_dados_titular_bloco(uuid, text, uuid) TO app_usuario;
