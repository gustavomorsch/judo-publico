-- AUT.6. A porta do registro expõe só o estado da entrega, nunca o conteúdo.
-- O classificador também vale para o resumo da operação e a decisão sob trava.
CREATE FUNCTION privado.falha_tecnica_envio(codigo text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(codigo, '') NOT IN (
    'LIMITE_SEMANAL','PESSOA_SAIU','ORIGEM_RESOLVIDA','REGRA_ENVIO',
    'NAO_ELEGIVEL','BLOCO_DESLIGADO','RECEITA_DESLIGADA','SEM_ACEITE_MENSAGENS','SEM_CONSENTIMENTO',
    'SEM_ACEITE','HORARIO_SILENCIO','DADOS_REMOVIDOS','SEM_APROVACAO','DESCARTADA'
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.falha_tecnica_envio(text) FROM PUBLIC;
--> statement-breakpoint
-- Uma linha por execução. A tarefa de despacho individual ainda não tem execução.
-- A versão distingue duas falhas sucessivas da mesma linha, inclusive em abas antigas.
CREATE INDEX tarefas_execucao_receita_idx ON public.tarefas (espaco_id, (dados->>'execucaoId'), atualizado_em DESC, id DESC)
  WHERE tipo = 'automacoes.executar_receita';
--> statement-breakpoint
CREATE INDEX tarefas_envio_automacao_idx ON public.tarefas (espaco_id, (dados->>'mensagemId'))
  WHERE tipo = 'comunicacao.enviar_api';
--> statement-breakpoint
CREATE VIEW privado.falhas_receitas AS
SELECT e.espaco_id, e.id, r.id AS receita_id, r.chave, e.resultado,
  coalesce(CASE WHEN motor.depois THEN t.concluida_em END, m.atualizado_em, t.concluida_em, e.concluida_em, e.criado_em) AS momento,
  CASE WHEN m.id IS NULL THEN 'execucao' ELSE 'envio' END AS origem,
  coalesce(CASE WHEN motor.depois THEN coalesce(t.ultimo_erro, e.resultado->>'motivo') END,
    m.falha_codigo, t.ultimo_erro, e.resultado->>'motivo') AS codigo,
  t.id AS tarefa_id, m.id AS mensagem_id,
  extract(epoch from coalesce(CASE WHEN motor.depois THEN t.atualizado_em END, m.atualizado_em, t.atualizado_em, e.atualizado_em))::text AS versao,
  CASE
    WHEN e.gatilho_tipo <> 'horario' AND NOT EXISTS (
      SELECT 1 FROM public.eventos g WHERE g.espaco_id = e.espaco_id AND g.id = e.gatilho_id
        AND g.alvo_tipo <> 'pedido_titular'
    ) THEN 'DADOS_REMOVIDOS'
    WHEN NOT r.ligada OR e.criado_em < r.ligada_em THEN 'RECEITA_DESLIGADA'
    WHEN e.resultado->>'motivo' = 'DADOS_REMOVIDOS' THEN 'DADOS_REMOVIDOS'
    WHEN e.resultado ? 'mensagemId' AND m.id IS NULL THEN 'DADOS_REMOVIDOS'
    WHEN e.aprovacao_id IS NOT NULL AND e.aguardando_desde <= pg_catalog.now() - interval '48 hours'
      THEN 'PRAZO_VENCIDO'
    WHEN m.situacao = 'sem_confirmacao' THEN 'ENVIO_INCERTO'
    WHEN m.id IS NOT NULL AND (m.enviada_em IS NOT NULL OR m.resumo_externo IS NOT NULL) THEN 'ENVIO_REGISTRADO'
    WHEN m.id IS NOT NULL AND m.origem_bloco IS DISTINCT FROM 'automacoes' THEN 'ENVIO_REGISTRADO'
    WHEN m.id IS NOT NULL AND m.origem_id IS DISTINCT FROM e.id THEN 'ENVIO_REGISTRADO'
    WHEN m.falha_codigo IN ('SEM_RESPOSTA','ENVIO_INTERROMPIDO','RESPOSTA_INVALIDA') THEN 'ENVIO_INCERTO'
    WHEN m.tentativa_em IS NOT NULL AND coalesce(m.falha_codigo,'') !~ '^([0-9]{1,12}|HTTP_4[0-9][0-9])$'
      THEN 'ENVIO_INCERTO'
    WHEN m.id IS NOT NULL AND m.situacao NOT IN ('falhou','na_fila') THEN 'ENVIO_INCERTO'
    WHEN m.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.tarefas em_curso WHERE em_curso.espaco_id = e.espaco_id
        AND em_curso.tipo = 'comunicacao.enviar_api' AND em_curso.dados->>'mensagemId' = m.id::text
        AND em_curso.situacao IN ('pendente','rodando','falhou')
    ) THEN 'ENVIO_INCERTO'
    WHEN m.id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.tarefas a WHERE a.espaco_id = e.espaco_id
        AND a.tipo = 'comunicacao.enviar_api' AND a.dados->>'mensagemId' = m.id::text
        AND a.chave_idempotencia = 'comunicacao:enviar_api:' || m.id::text
        AND a.situacao IN ('feita','desistiu')
    ) THEN 'SEM_TAREFA'
    WHEN t.id IS NULL THEN 'SEM_TAREFA'
  END AS impedimento
FROM public.execucoes e
JOIN public.receitas r ON (r.espaco_id,r.id) = (e.espaco_id,e.receita_id)
LEFT JOIN public.mensagens m ON m.espaco_id = e.espaco_id
  AND m.id = CASE WHEN e.resultado->>'mensagemId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (e.resultado->>'mensagemId')::uuid END AND m.canal = 'api' AND e.situacao IN ('executada','falhou')
LEFT JOIN LATERAL (
  SELECT a.id, a.ultimo_erro, a.atualizado_em, a.concluida_em FROM public.tarefas a
  WHERE a.espaco_id = e.espaco_id AND a.tipo = 'automacoes.executar_receita'
    AND a.dados->>'execucaoId' = e.id::text
    AND a.chave_idempotencia IN ('automacoes.executar_receita:' || e.id::text,
                                'automacoes.aprovacao:' || e.aprovacao_id::text)
    -- Com mensagem, a retomada pode falhar por desistência ou por uma recusa decidida pelo motor (tarefa feita).
    AND (a.situacao = CASE WHEN e.situacao = 'falhou' THEN 'desistiu' ELSE 'feita' END
      OR (e.situacao = 'falhou' AND m.id IS NOT NULL AND a.situacao = 'feita'))
  ORDER BY a.atualizado_em DESC, a.id DESC LIMIT 1
) t ON true
-- A execução só fica em falhou com mensagem depois de uma retomada: vale a falha do motor, a mais recente.
CROSS JOIN LATERAL (SELECT e.situacao = 'falhou' AND t.atualizado_em >= m.atualizado_em AS depois) motor
WHERE (e.situacao = 'falhou' AND m.id IS NULL AND t.id IS NOT NULL AND privado.falha_tecnica_envio(e.resultado->>'motivo'))
   OR (m.situacao IN ('falhou','sem_confirmacao') AND privado.falha_tecnica_envio(m.falha_codigo))
   OR (m.situacao = 'na_fila' AND EXISTS (
     SELECT 1 FROM public.tarefas envio WHERE envio.espaco_id = e.espaco_id
       AND envio.tipo = 'comunicacao.enviar_api' AND envio.dados->>'mensagemId' = m.id::text
       AND envio.situacao = 'desistiu'
       AND NOT EXISTS (SELECT 1 FROM public.tarefas ativa
         WHERE ativa.espaco_id = e.espaco_id AND ativa.tipo = envio.tipo AND ativa.dados->>'mensagemId' = m.id::text
           AND ativa.situacao IN ('pendente','rodando','falhou'))
   ))
UNION ALL
SELECT t.espaco_id, t.id, r.id, r.chave, '{}'::jsonb, coalesce(t.concluida_em,t.atualizado_em),
  'despacho', t.ultimo_erro, t.id, NULL::uuid, extract(epoch from t.atualizado_em)::text,
  CASE WHEN NOT r.ligada OR t.criado_em < r.ligada_em THEN 'RECEITA_DESLIGADA' END
FROM public.tarefas t JOIN public.receitas r ON r.espaco_id = t.espaco_id AND r.chave = t.dados->>'receita'
WHERE t.situacao = 'desistiu' AND t.tipo = 'automacoes.despachar_receitas'
  -- A mais nova só substitui esta se terminou bem ou se já desistiu, mesmo que tenha voltado à fila por reprocessamento.
  AND NOT EXISTS (
    SELECT 1 FROM public.tarefas depois WHERE depois.espaco_id = t.espaco_id
      AND depois.tipo = t.tipo AND depois.dados->>'receita' = r.chave
      AND (depois.criado_em, depois.id) > (t.criado_em, t.id)
      AND (depois.situacao IN ('feita','desistiu') OR EXISTS (
        SELECT 1 FROM public.eventos g WHERE g.espaco_id = depois.espaco_id
          AND g.tipo = 'automacoes.reprocessada' AND g.alvo_id = depois.id))
  );
--> statement-breakpoint
REVOKE ALL ON privado.falhas_receitas FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
CREATE FUNCTION privado.falhas_espaco()
RETURNS SETOF privado.falhas_receitas LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.* FROM privado.falhas_receitas f
  WHERE f.espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true),'')::uuid
    AND privado.e_membro(f.espaco_id) AND privado.papel_atual() IN ('dono','rahz')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.falhas_espaco() FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.falhas_espaco() TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.reprocessar_automacao(p_id uuid, p_versao text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  esp uuid := nullif(pg_catalog.current_setting('app.espaco_id',true),'')::uuid;
  f privado.falhas_receitas%ROWTYPE;
  instante timestamptz;
BEGIN
  IF esp IS NULL OR NOT privado.e_membro(esp) OR coalesce(privado.papel_atual(),'') NOT IN ('dono','rahz') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO f FROM privado.falhas_receitas WHERE espaco_id = esp AND id = p_id;
  IF NOT FOUND THEN RETURN 'INDISPONIVEL'; END IF;
  PERFORM 1 FROM public.receitas WHERE espaco_id = esp AND id = f.receita_id FOR UPDATE;
  IF f.origem <> 'despacho' THEN
    PERFORM 1 FROM public.execucoes WHERE espaco_id = esp AND id = p_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.tarefas WHERE espaco_id = esp AND id = f.tarefa_id FOR UPDATE;
  IF f.mensagem_id IS NOT NULL THEN
    PERFORM 1 FROM public.mensagens WHERE espaco_id = esp AND id = f.mensagem_id FOR UPDATE;
  END IF;
  SELECT * INTO f FROM privado.falhas_receitas WHERE espaco_id = esp AND id = p_id;
  IF NOT FOUND OR f.versao IS DISTINCT FROM p_versao THEN RETURN 'INDISPONIVEL'; END IF;
  IF f.impedimento IS NOT NULL THEN RETURN f.impedimento; END IF;
  instante := pg_catalog.clock_timestamp();
  -- O gatilho da 0125 reagenda a execução que desistiu. Para uma recusa da API,
  -- o motor precisa primeiro refazer as verificações, antes de liberar a tarefa externa.
  UPDATE public.tarefas SET situacao = 'pendente', tentativas = 0, proxima_tentativa_em = instante,
    iniciada_em = NULL, ultimo_erro = NULL, concluida_em = NULL
  WHERE espaco_id = esp AND id = f.tarefa_id
    AND (situacao = 'desistiu' OR (f.origem = 'envio' AND situacao = 'feita'));
  IF NOT FOUND THEN RETURN 'INDISPONIVEL'; END IF;
  IF f.origem <> 'despacho' THEN
    UPDATE public.execucoes SET situacao = 'agendada', concluida_em = NULL,
      resultado = CASE WHEN f.origem = 'envio'
        THEN f.resultado || pg_catalog.jsonb_build_object('retomarId',f.mensagem_id)
        ELSE '{"motivo":"REPROCESSANDO"}'::jsonb END
    WHERE espaco_id = esp AND id = p_id;
  END IF;
  INSERT INTO public.eventos (id,espaco_id,tipo,alvo_tipo,alvo_id,dados)
  VALUES (pg_catalog.gen_random_uuid(),esp,'automacoes.reprocessada',
    CASE WHEN f.origem = 'despacho' THEN 'tarefa' ELSE 'execucao' END,p_id,
    pg_catalog.jsonb_build_object('tarefaId',f.tarefa_id,'receitaId',f.receita_id));
  RETURN 'AGENDADA';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reprocessar_automacao(uuid,text) FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reprocessar_automacao(uuid,text) TO app_usuario;
--> statement-breakpoint
-- A 0150 troca o resultado ao aprovar. A 0125 também o troca quando a fila
-- desiste. Preserve a referência só enquanto o motor ainda precisa dela.
CREATE FUNCTION privado.manter_retomada() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.resultado ? 'retomarId' AND NEW.situacao IN ('agendada','aguardando_aprovacao','falhou')
     AND NEW.resultado->>'motivo' IS DISTINCT FROM 'DADOS_REMOVIDOS' THEN
    NEW.resultado := NEW.resultado || pg_catalog.jsonb_build_object(
      'retomarId',OLD.resultado->>'retomarId','mensagemId',OLD.resultado->>'retomarId');
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.manter_retomada() FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
CREATE TRIGGER execucoes_manter_retomada BEFORE UPDATE OF situacao ON public.execucoes
  FOR EACH ROW EXECUTE FUNCTION privado.manter_retomada();
--> statement-breakpoint
CREATE POLICY eventos_reprocessamento ON public.eventos AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (tipo <> 'automacoes.reprocessada' OR privado.papel_atual() IN ('dono','rahz'));
--> statement-breakpoint
-- O resumo já lê as tarefas em desistiu. A junção entrega os IDs das tarefas do envio e da execução para eliminar linhas repetidas.
CREATE FUNCTION privado.falhas_envio_sistema()
RETURNS TABLE (id uuid, espaco_id uuid, fuso text, codigo text, momento timestamptz, tarefa_id uuid, execucao_tarefa_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id,f.espaco_id,e.fuso,coalesce(f.codigo,t.ultimo_erro),f.momento,t.id,f.tarefa_id
  FROM privado.falhas_receitas f JOIN public.espacos e ON e.id = f.espaco_id
  LEFT JOIN LATERAL (
    SELECT a.id,a.ultimo_erro FROM public.tarefas a WHERE a.espaco_id = f.espaco_id
      AND a.tipo = 'comunicacao.enviar_api' AND a.situacao = 'desistiu'
      AND a.dados->>'mensagemId' = f.mensagem_id::text
    ORDER BY a.atualizado_em DESC,a.id DESC LIMIT 1
  ) t ON true
  WHERE f.origem = 'envio'
  ORDER BY f.momento DESC, f.id DESC LIMIT 200
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.falhas_envio_sistema() FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.falhas_envio_sistema() TO app_sistema;
