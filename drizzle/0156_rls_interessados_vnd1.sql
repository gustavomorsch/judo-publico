-- VND.1: RLS e permissões dos interessados, a experimental marcada na lista de presença e a inclusão na LGPD do titular.
-- Interessado traz nome e telefone de quem ainda não é cadastro: só dono e rahz leem e gravam. A equipe recebe apenas o
-- nome da criança, e só nas aulas dos grupos dela, por privado.experimentais_dos_compromissos.
ALTER TABLE public.oportunidades ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY oportunidades_select ON public.oportunidades
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY oportunidades_insert ON public.oportunidades
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY oportunidades_update ON public.oportunidades
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.oportunidades FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.oportunidades TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER oportunidades_espaco_fixo
  BEFORE UPDATE ON public.oportunidades
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER oportunidades_atualizado_em
  BEFORE UPDATE ON public.oportunidades
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- A grade apaga aulas previstas (grupo encerrado, horário mudado). O interessado fica, só sem a aula. O Drizzle não expressa
-- a coluna do SET NULL e anularia também espaco_id.
ALTER TABLE public.oportunidades DROP CONSTRAINT oportunidades_espaco_compromisso_fk;
--> statement-breakpoint
ALTER TABLE public.oportunidades ADD CONSTRAINT oportunidades_espaco_compromisso_fk
  FOREIGN KEY (espaco_id, compromisso_id) REFERENCES public.compromissos (espaco_id, id)
  ON DELETE SET NULL (compromisso_id);
--> statement-breakpoint
-- Acrescenta oportunidade_id à visão. Todas as marcações de um interessado na mesma aula contam como uma pessoa só, e a
-- "não veio" (falta com nome, sem cadastro) sai depois da escolha da mais recente: nenhum leitor a confunde com visita.
CREATE OR REPLACE VIEW public.presenca_atual WITH (security_invoker = true) AS
SELECT a.id, a.espaco_id, a.compromisso_id, a.pessoa_id, a.nome_visitante, a.situacao, a.marcado_em, a.marcado_por,
  a.recebido_em, a.oportunidade_id
FROM (
  SELECT DISTINCT ON (p.espaco_id, p.compromisso_id, COALESCE(p.pessoa_id, pl.pessoa_id, p.oportunidade_id, p.id))
    p.id,
    p.espaco_id,
    p.compromisso_id,
    COALESCE(p.pessoa_id, pl.pessoa_id) AS pessoa_id,
    p.nome_visitante,
    p.situacao,
    p.marcado_em,
    p.marcado_por,
    p.recebido_em,
    p.oportunidade_id
  FROM public.presencas p
  LEFT JOIN public.presencas_ligacoes pl
    ON pl.espaco_id = p.espaco_id
   AND pl.presenca_id = p.id
  ORDER BY
    p.espaco_id,
    p.compromisso_id,
    COALESCE(p.pessoa_id, pl.pessoa_id, p.oportunidade_id, p.id),
    p.marcado_em DESC,
    p.recebido_em DESC,
    p.id DESC
) a
WHERE NOT (a.situacao = 'falta' AND a.nome_visitante IS NOT NULL);
--> statement-breakpoint
-- Igual à 0122, mais a "não veio" dos interessados, que a visão esconde: entra como experimental. Sem isso, a aula só com
-- interessados contaria como falta de todos. A mesma regra está em src/blocos/presenca/frequencia.ts.
CREATE OR REPLACE FUNCTION privado.marcacoes_retencao_sistema(p_inicio date, p_fim date)
RETURNS TABLE (pessoa_id uuid, marcacoes jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH marcas AS (
    SELECT m.compromisso_id, m.pessoa_id, m.situacao
    FROM public.presenca_atual m
    JOIN public.compromissos c ON c.espaco_id = m.espaco_id AND c.id = m.compromisso_id
    WHERE m.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND c.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND c.dia BETWEEN p_inicio AND p_fim
    UNION ALL
    SELECT p.compromisso_id, pl.pessoa_id, 'experimental'
    FROM public.presencas p
    JOIN public.compromissos c ON c.espaco_id = p.espaco_id AND c.id = p.compromisso_id
    LEFT JOIN public.presencas_ligacoes pl ON pl.espaco_id = p.espaco_id AND pl.presenca_id = p.id
    WHERE p.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND c.dia BETWEEN p_inicio AND p_fim
      AND p.oportunidade_id IS NOT NULL
      AND p.situacao = 'falta'
  )
  -- Se houver mais de uma da mesma pessoa na aula, a marcação regular vem por último e vale.
  SELECT m.pessoa_id, pg_catalog.jsonb_object_agg(m.compromisso_id, m.situacao ORDER BY (m.situacao = 'experimental') DESC)
  FROM marcas m
  WHERE m.pessoa_id IS NOT NULL
  GROUP BY m.pessoa_id
  UNION ALL
  SELECT NULL::uuid, pg_catalog.jsonb_object_agg(s.compromisso_id, 'visitante')
  FROM (
    SELECT m.compromisso_id
    FROM marcas m
    GROUP BY m.compromisso_id
    HAVING pg_catalog.bool_and(m.situacao IN ('visitante', 'experimental'))
  ) s
  HAVING count(*) > 0
$$;
--> statement-breakpoint
-- Igual à 0052, com uma diferença: a marcação de um interessado não exige vínculo.
CREATE OR REPLACE FUNCTION privado.conferir_presenca()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_dia date;
  v_grupo uuid;
  v_situacao text;
  v_hoje date;
BEGIN
  NEW.marcado_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  NEW.recebido_em := pg_catalog.clock_timestamp();
  IF NEW.marcado_em > NEW.recebido_em THEN
    NEW.marcado_em := NEW.recebido_em;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_espaco := NULL;
  END;
  -- Fora do espaço ativo, a RLS recusa a linha (42501); não há o que conferir aqui.
  IF v_espaco IS NULL OR NEW.espaco_id IS DISTINCT FROM v_espaco THEN
    RETURN NEW;
  END IF;

  -- Reenvio de uma marcação já gravada: o ON CONFLICT do serviço a trata como repetida, mesmo fora do prazo.
  IF EXISTS (SELECT 1 FROM public.presencas p WHERE p.espaco_id = NEW.espaco_id AND p.id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT c.dia, c.grupo_id, c.situacao, (pg_catalog.now() AT TIME ZONE e.fuso)::date
    INTO v_dia, v_grupo, v_situacao, v_hoje
  FROM public.compromissos c
  JOIN public.espacos e ON e.id = c.espaco_id
  WHERE c.espaco_id = NEW.espaco_id
    AND c.id = NEW.compromisso_id;
  -- Aula de outro espaço ou inexistente: a chave estrangeira composta recusa (23503).
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Aula cancelada não recebe presença (AGD.5).
  IF v_situacao = 'cancelada' THEN
    RAISE EXCEPTION 'Aula cancelada' USING ERRCODE = 'PRE03';
  END IF;

  -- Aula de dia futuro também não: a marcação a tornaria realizada antes de acontecer.
  IF v_dia > v_hoje THEN
    RAISE EXCEPTION 'Aula de dia futuro' USING ERRCODE = 'PRE04';
  END IF;

  -- Equipe grava até o fim do dia seguinte ao da aula; dono e rahz, sempre.
  IF privado.papel_atual() = 'equipe' AND v_hoje > v_dia + 1 THEN
    RAISE EXCEPTION 'Prazo de correção encerrado' USING ERRCODE = 'PRE01';
  END IF;

  -- Presente e faltas exigem vínculo ativo na data (no grupo da aula, quando ela tem grupo).
  -- Experimental, visitante e interessado (VND.1) não exigem.
  IF NEW.oportunidade_id IS NULL AND NEW.situacao IN ('presente', 'falta', 'falta_justificada') AND NOT EXISTS (
    SELECT 1
    FROM public.vinculos v
    WHERE v.espaco_id = NEW.espaco_id
      AND v.pessoa_id = NEW.pessoa_id
      AND v.inicio_em <= v_dia
      AND (v.fim_em IS NULL OR v.fim_em > v_dia)
      AND (v_grupo IS NULL OR v.grupo_id = v_grupo)
  ) THEN
    RAISE EXCEPTION 'Sem vínculo ativo na data da aula' USING ERRCODE = 'PRE02';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Antes de gravar a marcação de um interessado: trava o interessado (duas marcações simultâneas esperam na fila) e usa o nome
-- do cadastro dele, não o que veio do celular. SECURITY DEFINER porque a equipe não lê oportunidades.
CREATE FUNCTION privado.preparar_presenca_experimental()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_nome text;
BEGIN
  -- Fora do espaço ativo, a RLS recusa a linha (42501).
  IF NEW.espaco_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT o.crianca_nome INTO v_nome
  FROM public.oportunidades o
  WHERE o.espaco_id = NEW.espaco_id AND o.id = NEW.oportunidade_id
  FOR NO KEY UPDATE;
  -- Interessado inexistente ou já apagado: a chave estrangeira composta recusa (23503).
  NEW.nome_visitante := COALESCE(v_nome, NEW.nome_visitante);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.preparar_presenca_experimental() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER presencas_preparar_experimental
  BEFORE INSERT ON public.presencas
  FOR EACH ROW WHEN (NEW.oportunidade_id IS NOT NULL)
  EXECUTE FUNCTION privado.preparar_presenca_experimental();
--> statement-breakpoint
-- Depois de gravar: a etapa acompanha a marcação mais recente daquela aula, na ordem em que foi feita no celular, não na de
-- chegada. Só mexe nas etapas da experimental; "perdido" não reabre sozinho.
CREATE FUNCTION privado.refletir_presenca_experimental()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_oportunidade public.oportunidades%ROWTYPE;
  v_situacao text;
  v_dia date;
  v_hoje date;
BEGIN
  SELECT * INTO v_oportunidade
  FROM public.oportunidades o
  WHERE o.espaco_id = NEW.espaco_id AND o.id = NEW.oportunidade_id;

  -- Marcação que chega depois do cadastro gravado: já nasce ligada à pessoa, sem virar visitante solto.
  IF v_oportunidade.etapa = 'matriculado' THEN
    INSERT INTO public.presencas_ligacoes (espaco_id, presenca_id, pessoa_id, ligado_por)
    VALUES (NEW.espaco_id, NEW.id, v_oportunidade.pessoa_id, NEW.marcado_por)
    ON CONFLICT DO NOTHING;
    RETURN NULL;
  END IF;

  -- Aula anterior a uma remarcação: a presença fica gravada, a etapa segue a aula nova.
  IF v_oportunidade.compromisso_id IS DISTINCT FROM NEW.compromisso_id
    OR v_oportunidade.etapa NOT IN ('experimental_marcada', 'compareceu', 'nao_compareceu') THEN
    RETURN NULL;
  END IF;

  SELECT p.situacao INTO v_situacao
  FROM public.presencas p
  WHERE p.espaco_id = NEW.espaco_id
    AND p.compromisso_id = NEW.compromisso_id
    AND p.oportunidade_id = NEW.oportunidade_id
  ORDER BY p.marcado_em DESC, p.recebido_em DESC, p.id DESC
  LIMIT 1;

  SELECT c.dia, (pg_catalog.now() AT TIME ZONE e.fuso)::date INTO v_dia, v_hoje
  FROM public.compromissos c
  JOIN public.espacos e ON e.id = c.espaco_id
  WHERE c.espaco_id = NEW.espaco_id AND c.id = NEW.compromisso_id;

  IF v_situacao = 'experimental' THEN
    UPDATE public.oportunidades
    SET etapa = 'compareceu', proxima_acao = 'perguntar_como_foi', proxima_acao_em = v_dia + 1
    WHERE espaco_id = NEW.espaco_id AND id = NEW.oportunidade_id AND etapa <> 'compareceu';
  ELSIF v_dia >= v_hoje THEN
    -- Desmarcada no próprio dia: volta a esperar. "Não compareceu" só no fim do dia.
    UPDATE public.oportunidades
    SET etapa = 'experimental_marcada', proxima_acao = NULL, proxima_acao_em = NULL
    WHERE espaco_id = NEW.espaco_id AND id = NEW.oportunidade_id AND etapa <> 'experimental_marcada';
  ELSE
    UPDATE public.oportunidades
    SET etapa = 'nao_compareceu', proxima_acao = 'remarcar', proxima_acao_em = v_hoje
    WHERE espaco_id = NEW.espaco_id AND id = NEW.oportunidade_id AND etapa <> 'nao_compareceu';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.refletir_presenca_experimental() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER presencas_refletir_experimental
  AFTER INSERT ON public.presencas
  FOR EACH ROW WHEN (NEW.oportunidade_id IS NOT NULL)
  EXECUTE FUNCTION privado.refletir_presenca_experimental();
--> statement-breakpoint
-- O que a lista de presença mostra da experimental marcada: identificador, nome da criança e a marcação atual.
-- Nunca responsável, telefone, idade ou origem. Vale para quem acessa o grupo da aula.
CREATE FUNCTION privado.experimentais_dos_compromissos(p_compromissos uuid[])
RETURNS TABLE (compromisso_id uuid, oportunidade_id uuid, nome text, situacao text, marcado_em timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, o.id, o.crianca_nome, atual.situacao, atual.marcado_em
  FROM public.oportunidades o
  JOIN public.compromissos c ON c.espaco_id = o.espaco_id AND c.id = o.compromisso_id
  LEFT JOIN LATERAL (
    SELECT p.situacao, p.marcado_em
    FROM public.presencas p
    WHERE p.espaco_id = o.espaco_id AND p.oportunidade_id = o.id AND p.compromisso_id = c.id
    ORDER BY p.marcado_em DESC, p.recebido_em DESC, p.id DESC
    LIMIT 1
  ) atual ON true
  WHERE o.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(o.espaco_id)
    AND o.compromisso_id = ANY (p_compromissos)
    AND o.etapa IN ('experimental_marcada', 'compareceu', 'nao_compareceu')
    AND privado.pode_acessar_grupo(c.grupo_id)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.experimentais_dos_compromissos(uuid[]) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.experimentais_dos_compromissos(uuid[]) TO app_usuario;
--> statement-breakpoint
-- Fim do dia (rotina): quem tinha experimental num dia já encerrado, numa aula com a lista feita, e não veio. Sem a lista, com
-- a aula cancelada ou fora da agenda, ninguém é dado como ausente, nem quem está marcado como "veio". Se alguém com o mesmo
-- primeiro nome foi lançado como visitante naquela aula (celular com a lista antiga), também não: o dono confere.
CREATE FUNCTION privado.encerrar_experimentais_do_dia(p_hoje date)
RETURNS TABLE (oportunidade_id uuid, compromisso_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.oportunidades o
  SET etapa = 'nao_compareceu', proxima_acao = 'remarcar', proxima_acao_em = p_hoje
  FROM public.compromissos c
  WHERE o.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND o.etapa = 'experimental_marcada'
    AND c.espaco_id = o.espaco_id
    AND c.id = o.compromisso_id
    AND c.dia < p_hoje
    AND c.situacao <> 'cancelada'
    AND EXISTS (
      SELECT 1 FROM public.presencas p WHERE p.espaco_id = c.espaco_id AND p.compromisso_id = c.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.presenca_atual pa
      WHERE pa.espaco_id = c.espaco_id AND pa.compromisso_id = c.id AND pa.oportunidade_id = o.id AND pa.situacao = 'experimental'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.presencas v
      WHERE v.espaco_id = c.espaco_id
        AND v.compromisso_id = c.id
        AND v.oportunidade_id IS NULL
        AND v.nome_visitante IS NOT NULL
        AND pg_catalog.split_part(privado.normalizar_nome_busca(v.nome_visitante), ' ', 1)
          = pg_catalog.split_part(privado.normalizar_nome_busca(o.crianca_nome), ' ', 1)
    )
  RETURNING o.id, c.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.encerrar_experimentais_do_dia(date) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.encerrar_experimentais_do_dia(date) TO app_sistema;
--> statement-breakpoint
-- LGPD. Remove interessados e o nome da criança nas marcações deles. Fica só a marcação que ainda vale de quem já virou cadastro
-- (é o histórico da pessoa cadastrada), sem apontar para o interessado. Uso interno das duas funções seguintes.
CREATE FUNCTION privado.apagar_oportunidades(e uuid, p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_mantidas uuid[];
BEGIN
  SELECT COALESCE(array_agg(pa.id), ARRAY[]::uuid[]) INTO v_mantidas
  FROM public.presenca_atual pa
  WHERE pa.espaco_id = e AND pa.oportunidade_id = ANY (p_ids) AND pa.pessoa_id IS NOT NULL;
  DELETE FROM public.presencas_ligacoes pl
    USING public.presencas p
    WHERE p.espaco_id = e AND p.oportunidade_id = ANY (p_ids) AND NOT p.id = ANY (v_mantidas)
      AND pl.espaco_id = p.espaco_id AND pl.presenca_id = p.id;
  DELETE FROM public.presencas WHERE espaco_id = e AND oportunidade_id = ANY (p_ids) AND NOT id = ANY (v_mantidas);
  UPDATE public.presencas SET oportunidade_id = NULL WHERE espaco_id = e AND oportunidade_id = ANY (p_ids);
  DELETE FROM public.oportunidades WHERE espaco_id = e AND id = ANY (p_ids);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.apagar_oportunidades(uuid, uuid[]) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Pedido de exclusão de quem não virou cadastro (o fluxo do titular parte de public.pessoas e não alcança essa pessoa).
CREATE FUNCTION privado.apagar_interessado(p uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := privado.espaco_titular();
BEGIN
  PERFORM 1 FROM public.oportunidades WHERE espaco_id = e AND id = p AND etapa <> 'matriculado' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM privado.apagar_oportunidades(e, ARRAY[p]);
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.apagar_interessado(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.apagar_interessado(uuid) TO app_usuario;
--> statement-breakpoint
-- Interessados de uma pessoa cadastrada: os que viraram o cadastro dela ou do dependente dela e os que têm o telefone dela,
-- mesmo já matriculados: quem fez o contato pode não ser quem ficou como responsável. O nono dígito não conta na comparação.
CREATE FUNCTION privado.oportunidades_titular(p uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.id FROM public.oportunidades o
  JOIN public.pessoas pessoa ON pessoa.espaco_id = o.espaco_id AND pessoa.id = p
  WHERE o.espaco_id = privado.espaco_titular()
    AND (
      o.pessoa_id = p
      OR o.responsavel_id = p
      OR privado.telefone_whatsapp(o.telefone) = privado.telefone_whatsapp(pessoa.telefone)
    )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.oportunidades_titular(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.oportunidades_titular(uuid) TO app_usuario;
--> statement-breakpoint
-- Partem das versões da 0152 (ATD.1), as mais novas, e só acrescentam "oportunidades".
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
      'respostas_saida', 'itens_elegibilidade', 'pedidos_avaliacao', 'avaliacoes', 'inscricoes', 'oportunidades',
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
    'oportunidades', (SELECT count(*) FROM privado.oportunidades_titular(p)),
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
  v_oportunidades uuid[];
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
  WHEN 'vendas' THEN
    SELECT COALESCE(array_agg(o.id), ARRAY[]::uuid[]) INTO v_oportunidades FROM privado.oportunidades_titular(p) o(id);
    PERFORM privado.apagar_oportunidades(e, v_oportunidades);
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
