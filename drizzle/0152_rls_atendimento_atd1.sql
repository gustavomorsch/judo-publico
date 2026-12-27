-- ATD.1: RLS e permissões de public.contatos_recebidos, função estreita de reconhecimento por telefone
-- para app_sistema, restrição de eventos de atendimento para equipe e inclusão no fluxo LGPD (sobre a 0149).

ALTER TABLE public.contatos_recebidos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.contatos_recebidos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Só dono e rahz leem os contatos recebidos; equipe recebe zero linhas. Nenhuma escrita por app_usuario.
CREATE POLICY contatos_recebidos_select ON public.contatos_recebidos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
-- Só o servidor (app_sistema) grava e atualiza no espaço ativo do aviso recebido.
CREATE POLICY contatos_recebidos_sistema ON public.contatos_recebidos
  FOR ALL TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.contatos_recebidos TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.contatos_recebidos TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER contatos_recebidos_espaco_fixo
  BEFORE UPDATE ON public.contatos_recebidos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER contatos_recebidos_atualizado_em
  BEFORE UPDATE ON public.contatos_recebidos
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Eventos do atendimento ficam restritos a dono e rahz, assim como a tabela contatos_recebidos.
CREATE POLICY eventos_atd1_leitura_restrita ON public.eventos AS RESTRICTIVE
  FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('atendimento.contato_recebido', 'atendimento.contato_respondido')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
-- Função estreita SECURITY DEFINER para o webhook (app_sistema) reconhecer quem escreveu sem conceder
-- SELECT direto em public.pessoas, public.relacoes ou public.vinculos. Devolve só IDs e sinais booleanos.
CREATE OR REPLACE FUNCTION privado.reconhecer_pessoas_por_telefone_sistema(
  p_telefone_canonico text,
  p_momento timestamptz
)
RETURNS TABLE (
  pessoa_id uuid,
  tem_vinculo_ativo boolean,
  tem_vinculo_encerrado boolean,
  tem_dependente_ativo boolean,
  tem_dependente_encerrado boolean,
  tem_dependente_qualquer boolean,
  criado_em timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_dia date;
BEGIN
  IF p_telefone_canonico IS NULL OR p_telefone_canonico !~ '^\+[0-9]{8,20}$' OR p_momento IS NULL THEN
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

  SELECT (p_momento AT TIME ZONE e.fuso)::date
    INTO v_dia
  FROM public.espacos e
  WHERE e.id = v_espaco;

  IF v_dia IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id AS pessoa_id,
    EXISTS (
      SELECT 1
      FROM public.vinculos v
      WHERE v.espaco_id = v_espaco
        AND v.pessoa_id = p.id
        AND v.inicio_em <= v_dia
        AND (v.fim_em IS NULL OR v.fim_em > v_dia)
    ) AS tem_vinculo_ativo,
    EXISTS (
      SELECT 1
      FROM public.vinculos v
      WHERE v.espaco_id = v_espaco
        AND v.pessoa_id = p.id
        AND v.fim_em IS NOT NULL
        AND v.fim_em <= v_dia
    ) AS tem_vinculo_encerrado,
    EXISTS (
      SELECT 1
      FROM public.relacoes r
      INNER JOIN public.vinculos v
        ON v.espaco_id = r.espaco_id
       AND v.pessoa_id = r.pessoa_id
      WHERE r.espaco_id = v_espaco
        AND r.relacionada_id = p.id
        AND v.inicio_em <= v_dia
        AND (v.fim_em IS NULL OR v.fim_em > v_dia)
    ) AS tem_dependente_ativo,
    EXISTS (
      SELECT 1
      FROM public.relacoes r
      INNER JOIN public.vinculos v
        ON v.espaco_id = r.espaco_id
       AND v.pessoa_id = r.pessoa_id
      WHERE r.espaco_id = v_espaco
        AND r.relacionada_id = p.id
        AND v.fim_em IS NOT NULL
        AND v.fim_em <= v_dia
    ) AS tem_dependente_encerrado,
    EXISTS (
      SELECT 1
      FROM public.relacoes r
      WHERE r.espaco_id = v_espaco
        AND r.relacionada_id = p.id
    ) AS tem_dependente_qualquer,
    p.criado_em
  FROM public.pessoas p
  WHERE p.espaco_id = v_espaco
    AND p.telefone IS NOT NULL
    AND privado.telefone_whatsapp(p.telefone) = p_telefone_canonico
  ORDER BY p.criado_em ASC, p.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reconhecer_pessoas_por_telefone_sistema(text, timestamptz)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reconhecer_pessoas_por_telefone_sistema(text, timestamptz) TO app_sistema;
--> statement-breakpoint
-- ATD.1 sobre COM.4 (0149): preserva integralmente o conteúdo da 0149 e inclui contatos_recebidos
-- (tanto ligados por pessoa_id quanto registrados como desconhecidos com o telefone do titular).
CREATE OR REPLACE FUNCTION privado.fixar_pedido_titular() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'app_usuario' THEN
    NEW.feito_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  END IF;
  NEW.feito_em := pg_catalog.now();
  NEW.criado_em := NEW.feito_em;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(NEW.resumo) r
    WHERE r.key NOT IN (
      'cadastro', 'relacoes', 'vinculos', 'observacoes', 'leituras_saude', 'presencas',
      'progressoes', 'aceites', 'contratos_equipe', 'alocacoes', 'assinaturas', 'pausas',
      'cobrancas', 'cobranca_itens', 'recebimentos', 'acordos', 'contas_pagar', 'pagamentos',
      'mensagens', 'janelas_whatsapp', 'contatos_recebidos', 'riscos', 'riscos_financeiros',
      'respostas_saida', 'itens_elegibilidade', 'pedidos_avaliacao', 'avaliacoes', 'inscricoes',
      'eventos', 'links', 'linhas_importacao'
    )
    OR pg_catalog.jsonb_typeof(r.value) <> 'number' OR r.value::text !~ '^[0-9]+$') THEN
    RAISE EXCEPTION 'Resumo de pedido inválido' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.previa_titular(p uuid, nome_confirmado text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := privado.espaco_titular(); n text; dia date; impedimento text; contagens jsonb;
BEGIN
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
    PERFORM 1 FROM public.assinaturas a WHERE a.espaco_id = e AND a.pagador_id = p ORDER BY a.id FOR UPDATE;
    PERFORM 1
    FROM public.cobrancas c
    WHERE c.espaco_id = e
      AND (
        c.pagador_id = p
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE ci.espaco_id = e
            AND ci.cobranca_id = c.id
            AND v.pessoa_id = p
        )
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
          WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
        )
      )
    ORDER BY c.id
    FOR UPDATE;
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE fuso)::date INTO dia FROM public.espacos WHERE id = e;
  IF EXISTS (SELECT 1 FROM public.relacoes r JOIN public.vinculos v ON v.espaco_id = r.espaco_id AND v.pessoa_id = r.pessoa_id
    WHERE r.espaco_id = e AND r.relacionada_id = p AND v.inicio_em <= dia AND (v.fim_em IS NULL OR v.fim_em > dia)) THEN
    impedimento := 'Primeiro troque o responsável dos filhos ou apague os filhos';
  ELSIF EXISTS (
    SELECT 1
    FROM public.assinaturas a
    JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
    WHERE a.espaco_id = e
      AND a.pagador_id = p
      AND v.pessoa_id <> p
      AND (a.fim_em IS NULL OR a.fim_em > dia)
  ) THEN
    impedimento := 'Primeiro troque o pagador das assinaturas';
  ELSIF EXISTS (
    SELECT 1
    FROM public.cobrancas c
    WHERE c.espaco_id = e
      AND c.situacao IN ('aberta', 'parcial')
      AND (
        c.pagador_id = p
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE ci.espaco_id = e
            AND ci.cobranca_id = c.id
            AND v.pessoa_id = p
        )
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
          WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
        )
      )
  ) THEN
    impedimento := 'Primeiro resolva as cobranças em aberto';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
    'cadastro', 1,
    'relacoes', (SELECT count(*) FROM public.relacoes WHERE espaco_id = e AND (pessoa_id = p OR relacionada_id = p)),
    'vinculos', (SELECT count(*) FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p),
    'observacoes', (SELECT count(*) FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p),
    'leituras_saude', (SELECT count(*) FROM public.leituras_saude l JOIN public.observacoes o ON o.espaco_id = l.espaco_id AND o.id = l.observacao_id WHERE o.espaco_id = e AND o.pessoa_id = p),
    'presencas', (
      SELECT count(*) FROM public.presencas pr
      WHERE pr.espaco_id = e
        AND (
          pr.pessoa_id = p
          OR EXISTS (
            SELECT 1 FROM public.presencas_ligacoes pl
            WHERE pl.espaco_id = e AND pl.presenca_id = pr.id AND pl.pessoa_id = p
          )
        )
    ),
    'progressoes', (SELECT count(*) FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p),
    'itens_elegibilidade', (SELECT count(*) FROM public.listas_elegibilidade_itens WHERE espaco_id = e AND pessoa_id = p),
    'aceites', (SELECT count(*) FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p)),
    'contratos_equipe', (SELECT count(*) FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p),
    'alocacoes', (SELECT count(*) FROM public.alocacoes WHERE espaco_id = e AND pessoa_id = p),
    'assinaturas', (SELECT count(*) FROM public.assinaturas a WHERE a.espaco_id = e AND (a.pagador_id = p OR a.vinculo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p))),
    'pausas', (
      SELECT count(*)
      FROM public.pausas pa
      JOIN public.assinaturas a ON a.espaco_id = pa.espaco_id AND a.id = pa.assinatura_id
      WHERE pa.espaco_id = e
        AND (
          a.pagador_id = p
          OR a.vinculo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
        )
    ),
    'cobrancas', (
      SELECT count(*)
      FROM public.cobrancas c
      WHERE c.espaco_id = e
        AND (
          c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'cobranca_itens', (
      SELECT count(*)
      FROM public.cobranca_itens ci
      JOIN public.cobrancas c ON c.espaco_id = ci.espaco_id AND c.id = ci.cobranca_id
      WHERE ci.espaco_id = e
        AND (
          c.pagador_id = p
          OR ci.assinatura_id IN (
            SELECT a.id
            FROM public.assinaturas a
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE a.espaco_id = e AND v.pessoa_id = p
          )
          OR (
            ci.referencia_tipo = 'inscricao_evento'
            AND ci.referencia_id IN (SELECT i.id FROM public.inscricoes i WHERE i.espaco_id = e AND i.pessoa_id = p)
          )
        )
    ),
    'recebimentos', (
      SELECT count(*)
      FROM public.recebimentos r
      JOIN public.cobrancas c ON c.espaco_id = r.espaco_id AND c.id = r.cobranca_id
      WHERE r.espaco_id = e
        AND (
          c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'acordos', (
      SELECT count(*)
      FROM public.acordos ac
      JOIN public.cobrancas c ON c.espaco_id = ac.espaco_id AND c.id = ac.cobranca_id
      WHERE ac.espaco_id = e
        AND (
          ac.pagador_id = p
          OR c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'contas_pagar', (SELECT count(*) FROM public.contas_pagar WHERE espaco_id = e AND favorecido_pessoa_id = p),
    'pagamentos', (SELECT count(*) FROM public.pagamentos pg JOIN public.contas_pagar cp ON cp.espaco_id = pg.espaco_id AND cp.id = pg.conta_id WHERE cp.espaco_id = e AND cp.favorecido_pessoa_id = p),
    'mensagens', (
      SELECT count(*)
      FROM public.mensagens m
      WHERE m.espaco_id = e
        AND (
          m.pessoa_id = p
          OR (
            m.origem_bloco = 'retencao'
            AND m.origem_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
          )
        )
    ),
    'janelas_whatsapp', (
      SELECT count(*)
      FROM public.janelas_whatsapp j
      JOIN public.pessoas ps ON ps.espaco_id = j.espaco_id AND privado.telefone_whatsapp(ps.telefone) = j.telefone
      WHERE j.espaco_id = e AND ps.id = p
    ),
    'contatos_recebidos', (
      SELECT count(*)
      FROM public.contatos_recebidos cr
      WHERE cr.espaco_id = e
        AND (
          cr.pessoa_id = p
          OR (
            cr.pessoa_id IS NULL
            AND cr.telefone = (
              SELECT privado.telefone_whatsapp(ps.telefone)
              FROM public.pessoas ps
              WHERE ps.espaco_id = e AND ps.id = p
            )
          )
        )
    ),
    'riscos', (SELECT count(*) FROM public.riscos WHERE espaco_id = e AND pessoa_id = p),
    'riscos_financeiros', (SELECT count(*) FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p),
    'inscricoes', (SELECT count(*) FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p),
    'respostas_saida', (SELECT count(*) FROM public.respostas_saida WHERE espaco_id = e AND pessoa_id = p),
    'pedidos_avaliacao', (SELECT count(*) FROM public.pedidos_avaliacao WHERE espaco_id = e AND pessoa_id = p),
    'avaliacoes', (
      SELECT count(*)
      FROM public.avaliacoes a
      WHERE a.espaco_id = e
        AND (
          a.pessoa_id = p
          OR a.pedido_id IN (
            SELECT pa.id FROM public.pedidos_avaliacao pa WHERE pa.espaco_id = e AND pa.pessoa_id = p
          )
        )
    ),
    'eventos', (SELECT count(*) FROM public.eventos WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)))),
    'links', (
      SELECT count(*)
      FROM public.links_acesso l
      WHERE l.espaco_id = e
        AND (
          l.pessoa_id = p
          OR (
            l.finalidade = 'pesquisa_saida'
            AND l.alvo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
          )
          OR (
            l.finalidade = 'avaliacao'
            AND l.alvo_id IN (SELECT pa.id FROM public.pedidos_avaliacao pa WHERE pa.espaco_id = e AND pa.pessoa_id = p)
          )
        )
    ),
    'linhas_importacao', (SELECT count(*) FROM privado.linhas_importacao_titular(p))
  ) INTO contagens;
  IF nome_confirmado IS NOT NULL AND impedimento IS NULL THEN
    PERFORM pg_catalog.set_config('app.titular_confirmado', p::text, true);
  END IF;
  RETURN pg_catalog.jsonb_build_object('nome', n, 'contagens', contagens, 'impedimento', impedimento);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.apagar_dados_titular_bloco(p uuid, bloco text, pedido uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e uuid := privado.espaco_titular();
  dia date;
  v_presencas_ligadas uuid[];
  v_pedidos_avaliacao uuid[];
BEGIN
  IF NULLIF(pg_catalog.current_setting('app.titular_confirmado', true), '')::uuid IS DISTINCT FROM p
    OR NOT EXISTS (SELECT 1 FROM public.pedidos_titular WHERE espaco_id = e AND id = pedido AND tipo = 'exclusao'
      AND feito_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid AND feito_em = pg_catalog.now()) THEN
    RAISE EXCEPTION 'Confirmação necessária' USING ERRCODE = '42501';
  END IF;
  CASE bloco
  WHEN 'reputacao' THEN
    SELECT COALESCE(array_agg(id), ARRAY[]::uuid[])
      INTO v_pedidos_avaliacao
    FROM public.pedidos_avaliacao
    WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.avaliacoes
      WHERE espaco_id = e
        AND (
          pessoa_id = p
          OR pedido_id = ANY(v_pedidos_avaliacao)
        );
    DELETE FROM public.pedidos_avaliacao
      WHERE espaco_id = e
        AND (
          pessoa_id = p
          OR id = ANY(v_pedidos_avaliacao)
        );
    DELETE FROM public.links_acesso
      WHERE espaco_id = e
        AND finalidade = 'avaliacao'
        AND (
          pessoa_id = p
          OR alvo_id = ANY(v_pedidos_avaliacao)
        );
  WHEN 'nucleo' THEN
    UPDATE public.eventos SET pessoa_id = NULL, dados = '{}'::jsonb, alvo_id = pedido, alvo_tipo = 'pedido_titular'
      WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)));
    DELETE FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p;
    UPDATE public.importacoes SET linhas = '[]'::jsonb, arquivo = 'Dados removidos a pedido do titular', situacao = 'concluida', resumo = '{}'::jsonb
      WHERE espaco_id = e AND id IN (SELECT importacao_id FROM privado.linhas_importacao_titular(p));
  WHEN 'comunicacao' THEN
    DELETE FROM public.mensagens WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.janelas_whatsapp WHERE espaco_id = e
      AND telefone = (SELECT privado.telefone_whatsapp(ps.telefone) FROM public.pessoas ps WHERE ps.espaco_id = e AND ps.id = p);
  WHEN 'retencao' THEN
    DELETE FROM public.respostas_saida
      WHERE espaco_id = e
        AND (pessoa_id = p OR vinculo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p));
    DELETE FROM public.links_acesso
      WHERE espaco_id = e
        AND finalidade = 'pesquisa_saida'
        AND alvo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.mensagens
      WHERE espaco_id = e
        AND origem_bloco = 'retencao'
        AND origem_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.riscos WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'documentos' THEN
    DELETE FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p);
  WHEN 'presenca' THEN
    SELECT COALESCE(array_agg(presenca_id), ARRAY[]::uuid[])
      INTO v_presencas_ligadas
    FROM public.presencas_ligacoes
    WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.presencas_ligacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.presencas
    WHERE espaco_id = e
      AND (pessoa_id = p OR id = ANY(v_presencas_ligadas));
  WHEN 'niveis' THEN
    DELETE FROM public.listas_elegibilidade_itens WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'equipe' THEN
    DELETE FROM public.alocacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'dinheiro' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(e::text, 1313));
    UPDATE public.contas_pagar SET favorecido_pessoa_id = NULL,
      favorecido_texto = 'Dados removidos a pedido do titular', descricao = NULL, recorrente = false
      WHERE espaco_id = e AND favorecido_pessoa_id = p;
    SELECT (pg_catalog.now() AT TIME ZONE fuso)::date INTO dia FROM public.espacos WHERE id = e;
    UPDATE public.acordos
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p;
    UPDATE public.cobrancas
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p
        AND situacao IN ('paga', 'cancelada');
    UPDATE public.cobranca_itens
      SET assinatura_id = NULL
      WHERE espaco_id = e
        AND assinatura_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    UPDATE public.pausas
      SET motivo = NULL,
          ativa = false,
          assinatura_id = NULL
      WHERE espaco_id = e
        AND assinatura_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    UPDATE public.assinaturas
      SET assinatura_anterior_id = NULL
      WHERE espaco_id = e
        AND assinatura_anterior_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    DELETE FROM public.assinaturas
      WHERE espaco_id = e
        AND vinculo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    UPDATE public.assinaturas
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p
        AND fim_em IS NOT NULL
        AND fim_em <= dia;
  WHEN 'eventos' THEN
    -- A cobrança fica (é registro financeiro), sem apontar para a inscrição apagada e sem o nome na descrição.
    UPDATE public.cobranca_itens
      SET descricao = 'Dados removidos a pedido do titular', referencia_tipo = NULL, referencia_id = NULL
      WHERE espaco_id = e
        AND referencia_tipo = 'inscricao_evento'
        AND referencia_id IN (SELECT id FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'atendimento' THEN
    DELETE FROM public.contatos_recebidos cr
    WHERE cr.espaco_id = e
      AND (
        cr.pessoa_id = p
        OR (
          cr.pessoa_id IS NULL
          AND cr.telefone = (
            SELECT privado.telefone_whatsapp(ps.telefone)
            FROM public.pessoas ps
            WHERE ps.espaco_id = e AND ps.id = p
          )
        )
      );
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
