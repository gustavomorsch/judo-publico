-- Conexão oficial do WhatsApp (COM.3): privilégios das colunas novas, busca do espaço pelo ID do número e avisos ignorados.
GRANT SELECT (conta_externa_id, numero_externo_id, numero_exibicao, teste_em, teste_situacao, teste_codigo) ON TABLE public.conexoes TO app_usuario;
--> statement-breakpoint
-- app_sistema grava só o andamento da mensagem de teste; número, credencial e situação continuam fora do alcance dele.
GRANT UPDATE (teste_em, teste_situacao, teste_codigo, teste_resumo) ON TABLE public.conexoes TO app_sistema;
--> statement-breakpoint
CREATE POLICY conexoes_sistema_update_teste ON public.conexoes
  FOR UPDATE TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
-- Nenhum papel lê nem grava direto: a única entrada é privado.registrar_avisos_ignorados.
ALTER TABLE privado.avisos_ignorados ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE privado.avisos_ignorados FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Função estreita: o aviso da Meta só traz o ID do número. Devolve só o par número e espaço dos números perguntados.
CREATE FUNCTION privado.espacos_dos_numeros_whatsapp(p_numeros text[])
RETURNS TABLE (numero_externo_id text, espaco_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.numero_externo_id, c.espaco_id
  FROM public.conexoes c
  WHERE c.tipo = 'whatsapp'
    AND c.situacao = 'ativa'
    AND c.numero_externo_id = ANY (p_numeros);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.espacos_dos_numeros_whatsapp(text[]) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.espacos_dos_numeros_whatsapp(text[]) TO app_sistema;
--> statement-breakpoint
-- Função estreita: registra avisos sem espaço, sem corpo e sem repetir, e devolve quantos eram novos.
CREATE FUNCTION privado.registrar_avisos_ignorados(p_origem text, p_avisos jsonb, p_recebido_em timestamptz)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_novos integer;
BEGIN
  INSERT INTO privado.avisos_ignorados (id, origem, id_externo, numero_externo_id, recebido_em)
  SELECT a.id, p_origem, a.id_externo, a.numero_externo_id, p_recebido_em
  FROM pg_catalog.jsonb_to_recordset(p_avisos) AS a(id uuid, id_externo text, numero_externo_id text)
  ON CONFLICT (origem, id_externo) DO NOTHING;
  GET DIAGNOSTICS v_novos = ROW_COUNT;
  RETURN v_novos;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.registrar_avisos_ignorados(text, jsonb, timestamptz) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.registrar_avisos_ignorados(text, jsonb, timestamptz) TO app_sistema;
