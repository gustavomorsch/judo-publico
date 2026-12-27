-- ATD.2: funções estreitas em privado para app_sistema criar interessado a partir do WhatsApp
-- e tirar a próxima ação "responder" no eco da resposta humana, sem dar acesso direto à tabela
-- public.oportunidades, além de restringir a leitura de eventos de vendas pela equipe.

CREATE OR REPLACE FUNCTION privado.garantir_interessado_whatsapp_sistema(
  p_id uuid,
  p_telefone text,
  p_nome_perfil text DEFAULT NULL,
  p_momento timestamptz DEFAULT pg_catalog.now()
)
RETURNS TABLE (oportunidade_id uuid, criou boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_fuso text;
  v_bloco_ativo boolean;
  v_hoje date;
  v_tel_canonico text;
  v_tel_sem_nove text;
  v_nome text;
  v_existente_id uuid;
  v_nome_atual text;
BEGIN
  IF p_id IS NULL OR p_telefone IS NULL OR p_momento IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  v_tel_canonico := privado.telefone_whatsapp(p_telefone);
  IF v_tel_canonico IS NULL OR v_tel_canonico !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN;
  END IF;
  v_tel_sem_nove := pg_catalog.regexp_replace(
    v_tel_canonico,
    '^\+55([0-9]{2})9([6-9][0-9]{7})$',
    '+55\1\2'
  );

  SELECT e.fuso, ('pessoas' = ANY(e.blocos_ligados))
    INTO v_fuso, v_bloco_ativo
  FROM public.espacos e
  WHERE e.id = v_espaco;

  -- Se o espaço não existe ou o bloco do funil (pessoas) não está ligado, não cria interessado.
  IF v_fuso IS NULL OR NOT COALESCE(v_bloco_ativo, false) THEN
    RETURN;
  END IF;

  v_hoje := (p_momento AT TIME ZONE v_fuso)::date;

  -- Defesa em profundidade: remove caracteres de controle e de formatação bidi, colapsa espaços e limita a 120 caracteres.
  v_nome := NULLIF(
    pg_catalog.btrim(
      pg_catalog.left(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(
              COALESCE(p_nome_perfil, ''),
              E'[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]',
              '',
              'g'
            ),
            '[[:cntrl:]]',
            ' ',
            'g'
          ),
          '[[:space:]]+',
          ' ',
          'g'
        ),
        120
      )
    ),
    ''
  );

  -- Mesma trava por espaço e telefone canônico usada no ATD.1 e no cadastro manual de interessado.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_espaco::text || ':' || v_tel_canonico, 4101)
  );

  -- Só contato desconhecido vira interessado: pessoa cadastrada (cliente, responsável, ex-cliente ou cadastro) não entra.
  IF EXISTS (
    SELECT 1
    FROM public.pessoas p
    WHERE p.espaco_id = v_espaco
      AND p.telefone IS NOT NULL
      AND privado.telefone_whatsapp(p.telefone) = v_tel_canonico
  ) THEN
    RETURN;
  END IF;

  -- Qualquer interessado aberto do mesmo telefone canônico (com ou sem nome da criança, com ou sem nono dígito) impede duplicação.
  -- Como public.oportunidades.telefone é sempre E.164 pelo CHECK, o filtro IN aproveita oportunidades_aberta_unica_uidx.
  SELECT o.id, o.responsavel_nome
    INTO v_existente_id, v_nome_atual
  FROM public.oportunidades o
  WHERE o.espaco_id = v_espaco
    AND o.etapa NOT IN ('matriculado', 'perdido')
    AND o.telefone IN (v_tel_canonico, v_tel_sem_nove)
    AND privado.telefone_whatsapp(o.telefone) = v_tel_canonico
  ORDER BY (o.crianca_nome IS NULL) DESC, o.criado_em ASC, o.id ASC
  LIMIT 1
  FOR NO KEY UPDATE;

  IF v_existente_id IS NOT NULL THEN
    -- Nunca sobrescreve um nome já existente; preenche apenas se estava vazio.
    IF v_nome_atual IS NULL AND v_nome IS NOT NULL THEN
      UPDATE public.oportunidades
      SET responsavel_nome = v_nome,
          responsavel_nome_a_confirmar = true
      WHERE espaco_id = v_espaco
        AND id = v_existente_id
        AND responsavel_nome IS NULL;
    END IF;
    RETURN QUERY SELECT v_existente_id, false;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.oportunidades (
      id,
      espaco_id,
      etapa,
      responsavel_nome,
      responsavel_nome_a_confirmar,
      telefone,
      origem,
      proxima_acao,
      proxima_acao_em,
      criado_em,
      atualizado_em
    ) VALUES (
      p_id,
      v_espaco,
      'novo',
      v_nome,
      v_nome IS NOT NULL,
      v_tel_canonico,
      'WhatsApp',
      'responder',
      v_hoje,
      p_momento,
      p_momento
    );
    RETURN QUERY SELECT p_id, true;
    RETURN;
  EXCEPTION WHEN unique_violation THEN
    SELECT o.id
      INTO v_existente_id
    FROM public.oportunidades o
    WHERE o.espaco_id = v_espaco
      AND o.etapa NOT IN ('matriculado', 'perdido')
      AND o.telefone IN (v_tel_canonico, v_tel_sem_nove)
      AND privado.telefone_whatsapp(o.telefone) = v_tel_canonico
    ORDER BY (o.crianca_nome IS NULL) DESC, o.criado_em ASC, o.id ASC
    LIMIT 1;

    IF v_existente_id IS NOT NULL THEN
      RETURN QUERY SELECT v_existente_id, false;
    END IF;
    RETURN;
  END;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.garantir_interessado_whatsapp_sistema(uuid, text, text, timestamptz)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.garantir_interessado_whatsapp_sistema(uuid, text, text, timestamptz)
  TO app_sistema;
--> statement-breakpoint
-- Eco da resposta humana enviada pelo app do celular: tira a próxima ação "responder" de interessados
-- novos daquele telefone criados até a hora da resposta, passando para "marcar_experimental" hoje.
CREATE OR REPLACE FUNCTION privado.marcar_interessado_respondido_whatsapp_sistema(
  p_telefone text,
  p_momento timestamptz DEFAULT pg_catalog.now()
)
RETURNS TABLE (oportunidade_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_fuso text;
  v_hoje date;
  v_tel_canonico text;
  v_tel_sem_nove text;
BEGIN
  IF p_telefone IS NULL OR p_momento IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  v_tel_canonico := privado.telefone_whatsapp(p_telefone);
  IF v_tel_canonico IS NULL OR v_tel_canonico !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN;
  END IF;
  v_tel_sem_nove := pg_catalog.regexp_replace(
    v_tel_canonico,
    '^\+55([0-9]{2})9([6-9][0-9]{7})$',
    '+55\1\2'
  );

  SELECT e.fuso
    INTO v_fuso
  FROM public.espacos e
  WHERE e.id = v_espaco;

  IF v_fuso IS NULL THEN
    RETURN;
  END IF;

  v_hoje := (p_momento AT TIME ZONE v_fuso)::date;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_espaco::text || ':' || v_tel_canonico, 4101)
  );

  RETURN QUERY
  UPDATE public.oportunidades o
  SET proxima_acao = 'marcar_experimental',
      proxima_acao_em = v_hoje
  WHERE o.espaco_id = v_espaco
    AND o.etapa = 'novo'
    AND o.proxima_acao = 'responder'
    AND o.criado_em <= p_momento
    AND o.telefone IN (v_tel_canonico, v_tel_sem_nove)
    AND privado.telefone_whatsapp(o.telefone) = v_tel_canonico
  RETURNING o.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcar_interessado_respondido_whatsapp_sistema(text, timestamptz)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.marcar_interessado_respondido_whatsapp_sistema(text, timestamptz)
  TO app_sistema;
--> statement-breakpoint
-- Equipe nunca vê interessados nem os eventos do funil de vendas.
CREATE POLICY eventos_vendas_leitura_restrita ON public.eventos AS RESTRICTIVE
  FOR SELECT TO app_usuario
  USING (
    tipo NOT LIKE 'vendas.%'
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
