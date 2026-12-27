-- EVT.2 sobre EVT.1 (0142): mesma função, com três mudanças. Nenhuma função da LGPD é refeita aqui.
-- 1. Evento cancelado não confirma ninguém.
-- 2. Isenção conta como taxa paga: cobrança cancelada como "Isenção ou cortesia", sem outra em aberto para a inscrição.
-- 3. Taxa devolvida pelo dono deixa de contar como paga.
-- A mesma regra da taxa está em referenciaEmDia (src/blocos/dinheiro/referencias.ts), usada no painel do evento.
CREATE OR REPLACE FUNCTION privado.conferir_confirmacao_inscricao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_termo uuid; v_taxa uuid; v_situacao text; v_faltas text[] := ARRAY[]::text[];
BEGIN
  IF NEW.situacao <> 'confirmado' THEN RETURN NEW; END IF;
  -- Editar uma inscrição que já estava confirmada não refaz a conferência.
  IF TG_OP = 'UPDATE' AND OLD.situacao = 'confirmado' AND OLD.evento_id = NEW.evento_id AND OLD.pessoa_id = NEW.pessoa_id THEN
    RETURN NEW;
  END IF;
  SELECT termo_exigido_id, oferta_taxa_id, situacao INTO v_termo, v_taxa, v_situacao
  FROM public.eventos_espaco WHERE espaco_id = NEW.espaco_id AND id = NEW.evento_id;
  IF v_situacao = 'cancelado' THEN
    RAISE EXCEPTION 'Evento cancelado.' USING ERRCODE = '23514', CONSTRAINT = 'inscricoes_evento_nao_cancelado';
  END IF;
  IF v_termo IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.aceites a
    WHERE a.espaco_id = NEW.espaco_id AND a.em_nome_de = NEW.pessoa_id
      AND a.termo_versao_id = (
        SELECT v.id FROM public.termo_versoes v
        WHERE v.espaco_id = NEW.espaco_id AND v.termo_id = v_termo
        ORDER BY v.versao DESC LIMIT 1
      )
  ) THEN
    v_faltas := v_faltas || 'autorizacao'::text;
  END IF;
  -- Uma leitura só das cobranças da inscrição: em dia se alguma está paga e vale, ou se há isenção e nada em aberto.
  IF v_taxa IS NOT NULL AND NOT (
    SELECT COALESCE(pg_catalog.bool_or(
        c.situacao = 'paga' AND c.pendencia_provedor IS DISTINCT FROM 'estorno' AND c.desfecho_devolucao IS DISTINCT FROM 'devolvida'
      ), false)
      OR (
        COALESCE(pg_catalog.bool_or(c.situacao = 'cancelada' AND c.motivo_cancelamento = 'isencao'), false)
        AND NOT COALESCE(pg_catalog.bool_or(c.situacao IN ('aberta', 'parcial')), false)
      )
    FROM public.cobranca_itens ci
    JOIN public.cobrancas c ON c.espaco_id = ci.espaco_id AND c.id = ci.cobranca_id
    WHERE ci.espaco_id = NEW.espaco_id AND ci.referencia_tipo = 'inscricao_evento' AND ci.referencia_id = NEW.id
  ) THEN
    v_faltas := v_faltas || 'pagamento'::text;
  END IF;
  IF pg_catalog.cardinality(v_faltas) > 0 THEN
    RAISE EXCEPTION 'Inscrição com pendências.'
      USING ERRCODE = '23514', CONSTRAINT = 'inscricoes_confirmacao_em_dia', DETAIL = pg_catalog.array_to_string(v_faltas, ',');
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
-- Todo o histórico do dinheiro (cobrança, recebimento, motivo e valor) fica fora do alcance da equipe, inclusive os tipos
-- que ainda vão nascer. As políticas anteriores, por tipo, continuam valendo.
CREATE POLICY eventos_evt2_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    NOT pg_catalog.starts_with(tipo, 'dinheiro.')
    OR privado.pode_ver_dinheiro()
  );
