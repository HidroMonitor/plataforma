-- ============================================================================
-- Alertas não podem ser ignorados
--
--  * Ninguém fecha alerta na mão: o síndico só marca "Estou vendo" (reconhecido),
--    e o alerta continua aparecendo até o problema acabar de verdade.
--  * O sistema fecha sozinho (privado.encerrar_alertas, a cada ciclo de 10 min):
--      vazamento  → houve pelo menos 1 hora sem consumo nas 2 últimas horas
--                   (com o sensor online), ou seja, a água parou de correr;
--      acima      → a média dos últimos 7 dias voltou para dentro do limite;
--      perda      → o medidor geral voltou para dentro do limite hoje;
--      offline    → já fechava sozinho quando o sensor volta a enviar.
--    Quem fechou fica registrado em dados.fechado_por = 'sistema'.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.mudar_status_alerta(p_alerta uuid, p_status public.status_alerta)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid; v_status public.status_alerta;
BEGIN
  SELECT condominio_id, status INTO v_cond, v_status FROM public.alertas WHERE id = p_alerta;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'sem permissão' USING ERRCODE = '42501';
  END IF;
  IF p_status <> 'reconhecido' THEN
    RAISE EXCEPTION 'Alertas não podem ser fechados na mão: eles fecham sozinhos quando o problema acaba. Use "Estou vendo".'
      USING ERRCODE = '22023';
  END IF;
  IF v_status = 'resolvido' THEN RETURN; END IF;
  UPDATE public.alertas SET status = 'reconhecido', atualizado_em = now() WHERE id = p_alerta;
END;
$$;

CREATE OR REPLACE FUNCTION privado.encerrar_alertas(p_agora timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_total int := 0; v_n int;
  c record;
  v_pct numeric; v_perda numeric; v_hoje timestamptz;
  v_geral numeric; v_soma numeric;
BEGIN
  -- vazamento: a água parou (alguma das 2 últimas horas completas sem consumo, sensor online)
  UPDATE public.alertas a SET status = 'resolvido', resolvido_em = p_agora, atualizado_em = p_agora,
    dados = a.dados || jsonb_build_object('fechado_por', 'sistema', 'motivo', 'o fluxo parou')
  FROM public.sensores s
  WHERE a.tipo = 'vazamento' AND a.status <> 'resolvido' AND s.id = a.sensor_id
    AND a.criado_em < p_agora - interval '1 hour'
    AND s.ultimo_contato > p_agora - interval '1 hour'
    AND EXISTS (
      SELECT 1 FROM generate_series(date_trunc('hour', p_agora) - interval '2 hours',
                                    date_trunc('hour', p_agora) - interval '1 hour', interval '1 hour') h(hora)
      WHERE coalesce((SELECT ch.litros FROM public.consumo_hora ch WHERE ch.sensor_id = s.id AND ch.hora = h.hora), 0) = 0
    );
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;

  FOR c IN SELECT * FROM public.condominios LOOP
    v_pct   := greatest(10, coalesce((c.regras->>'acima_padrao_pct')::numeric, 50));
    v_perda := greatest(1, coalesce((c.regras->>'perda_pct')::numeric, 5));
    v_hoje  := date_trunc('day', p_agora AT TIME ZONE c.fuso) AT TIME ZONE c.fuso;

    -- acima do padrão: a média dos últimos 7 dias voltou para dentro do limite
    UPDATE public.alertas a SET status = 'resolvido', resolvido_em = p_agora, atualizado_em = p_agora,
      dados = a.dados || jsonb_build_object('fechado_por', 'sistema', 'motivo', 'o consumo voltou ao padrão')
    WHERE a.condominio_id = c.id AND a.tipo = 'acima' AND a.status <> 'resolvido'
      AND a.criado_em < v_hoje   -- só reavalia em outro dia
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT sum(ch.litros) FILTER (WHERE ch.hora >= v_hoje - interval '7 days') / 7.0 AS recente,
                 sum(ch.litros) FILTER (WHERE ch.hora <  v_hoje - interval '7 days') / 23.0 AS antes
          FROM public.consumo_hora ch
          WHERE ch.sensor_id = a.sensor_id AND ch.hora >= v_hoje - interval '30 days' AND ch.hora < v_hoje
        ) d
        WHERE d.antes > 0 AND d.recente > d.antes * (1 + v_pct / 100)
      );
    GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;

    -- perda: hoje o medidor geral está dentro do limite (alerta de outro dia)
    SELECT coalesce(sum(ch.litros) FILTER (WHERE s.tipo = 'geral'), 0),
           coalesce(sum(ch.litros) FILTER (WHERE s.tipo = 'unidade'), 0)
      INTO v_geral, v_soma
    FROM public.sensores s JOIN public.consumo_hora ch ON ch.sensor_id = s.id
    WHERE s.condominio_id = c.id AND ch.hora >= v_hoje AND ch.hora < p_agora;
    IF NOT (v_geral >= 100 AND (v_geral - v_soma) / v_geral * 100 > v_perda) THEN
      UPDATE public.alertas a SET status = 'resolvido', resolvido_em = p_agora, atualizado_em = p_agora,
        dados = a.dados || jsonb_build_object('fechado_por', 'sistema', 'motivo', 'a perda voltou ao limite')
      WHERE a.condominio_id = c.id AND a.tipo = 'perda' AND a.status <> 'resolvido' AND a.criado_em < v_hoje;
      GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
    END IF;
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION privado.encerrar_alertas(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION privado.encerrar_alertas(timestamptz) TO service_role;

-- O ciclo agendado (a cada 10 min) primeiro fecha o que acabou, depois abre o que começou.
CREATE OR REPLACE FUNCTION public.rodar_ciclo_alertas()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_url text; v_segredo text;
BEGIN
  PERFORM privado.encerrar_alertas();
  SELECT array_agg(id) INTO v_ids FROM public.avaliar_alertas() AS id;
  IF v_ids IS NULL THEN RETURN 0; END IF;
  IF to_regnamespace('net') IS NOT NULL AND to_regclass('vault.decrypted_secrets') IS NOT NULL THEN
    EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'hm_app_url'$q$ INTO v_url;
    EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'hm_notificar_segredo'$q$ INTO v_segredo;
    IF v_url IS NOT NULL AND v_segredo IS NOT NULL THEN
      EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3)'
        USING v_url || '/api/notificar',
              jsonb_build_object('alertas', to_jsonb(v_ids)),
              jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_segredo);
    END IF;
  END IF;
  RETURN array_length(v_ids, 1);
END;
$$;
REVOKE ALL ON FUNCTION public.rodar_ciclo_alertas() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rodar_ciclo_alertas() TO service_role;
