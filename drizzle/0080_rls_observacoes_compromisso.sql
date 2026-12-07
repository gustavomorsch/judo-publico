-- PRE.5: impede que equipe grave observação ligada a um compromisso de grupo fora da sua alocação.
ALTER POLICY observacoes_alocacao_insert ON public.observacoes
WITH CHECK (
  privado.pode_acessar_pessoa(pessoa_id)
  AND (
    compromisso_id IS NULL
    OR privado.papel_atual() IN ('dono', 'rahz')
    OR EXISTS (
      SELECT 1
      FROM public.compromissos c
      WHERE c.espaco_id = observacoes.espaco_id
        AND c.id = observacoes.compromisso_id
        AND privado.pode_acessar_grupo(c.grupo_id)
    )
  )
);
--> statement-breakpoint
-- PRE.5: permite distinguir reenvio idempotente no mesmo espaço de colisão em outro espaço,
-- sem abrir leitura de observações de saúde para equipe auxiliar.
CREATE FUNCTION privado.observacao_ja_existe_no_espaco(p_id uuid, p_pessoa_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.observacoes o
    WHERE o.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND privado.e_membro(o.espaco_id)
      AND o.id = p_id
      AND o.pessoa_id = p_pessoa_id
      AND privado.pode_acessar_pessoa(o.pessoa_id)
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.observacao_ja_existe_no_espaco(uuid, uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.observacao_ja_existe_no_espaco(uuid, uuid) TO app_usuario;
