-- ============================================================================
-- Entrada dos sensores pela AWS IoT Core
--
-- Dois caminhos gravam nas mesmas tabelas:
--   * /api/pulsos (Vercel): o aparelho manda uma chave → registrar_pulsos()
--   * AWS IoT Core → Lambda: o aparelho já foi autenticado pelo certificado
--     X.509 e a regra pegou o serial do tópico → registrar_pulsos_iot()
--
-- A gravação em si fica numa função interna única (privado.gravar_leituras),
-- para os dois caminhos nunca divergirem.
-- ============================================================================

CREATE OR REPLACE FUNCTION privado.gravar_leituras(
  p_sensor uuid, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_lpp    numeric;
  v_novas  integer := 0;
  v_total  integer;
BEGIN
  SELECT litros_por_pulso INTO v_lpp FROM public.sensores WHERE id = p_sensor;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'sensor inválido');
  END IF;
  IF jsonb_typeof(p_leituras) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'leituras deve ser uma lista');
  END IF;
  v_total := jsonb_array_length(p_leituras);
  IF v_total > 240 THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'no máximo 240 leituras por envio');
  END IF;

  WITH entrada AS (
    SELECT (e->>'inicio')::timestamptz AS inicio,
           coalesce((e->>'segundos')::integer, 60) AS segundos,
           (e->>'pulsos')::integer AS pulsos
    FROM jsonb_array_elements(p_leituras) e
  ), validas AS (
    SELECT * FROM entrada
    WHERE inicio IS NOT NULL AND pulsos IS NOT NULL
      AND pulsos BETWEEN 0 AND 100000 AND segundos BETWEEN 1 AND 3600
      AND inicio <= now() + interval '5 minutes'
      AND inicio >= now() - interval '7 days'
  ), novas AS (
    INSERT INTO public.leituras (sensor_id, inicio, segundos, pulsos, litros)
    SELECT p_sensor, inicio, segundos, pulsos, pulsos * v_lpp FROM validas
    ON CONFLICT (sensor_id, inicio) DO NOTHING
    RETURNING inicio, pulsos, litros
  ), por_hora AS (
    INSERT INTO public.consumo_hora AS ch (sensor_id, hora, litros, pulsos, minutos_com_fluxo)
    SELECT p_sensor, date_trunc('hour', inicio), sum(litros), sum(pulsos), count(*) FILTER (WHERE pulsos > 0)
    FROM novas GROUP BY date_trunc('hour', inicio)
    ON CONFLICT (sensor_id, hora) DO UPDATE SET
      litros = ch.litros + excluded.litros,
      pulsos = ch.pulsos + excluded.pulsos,
      minutos_com_fluxo = least(60, ch.minutos_com_fluxo + excluded.minutos_com_fluxo)
    RETURNING 1
  )
  SELECT count(*) INTO v_novas FROM novas;

  UPDATE public.sensores SET
    ultimo_contato = now(),
    ultimo_rssi    = coalesce(p_rssi, ultimo_rssi),
    -- greatest(0, NULL) dá 0 no Postgres: sem o campo, mantém o valor anterior
    bateria        = CASE WHEN p_bateria IS NULL THEN bateria ELSE least(100, greatest(0, p_bateria)) END,
    firmware       = coalesce(left(p_firmware, 40), firmware)
  WHERE id = p_sensor;

  -- sensor voltou: fecha o alerta de "sem sinal", se houver
  UPDATE public.alertas SET status = 'resolvido', resolvido_em = now(), atualizado_em = now()
  WHERE sensor_id = p_sensor AND tipo = 'offline' AND status <> 'resolvido';

  RETURN jsonb_build_object('ok', true, 'recebidas', v_total, 'novas', v_novas);
END;
$$;
REVOKE ALL ON FUNCTION privado.gravar_leituras(uuid, jsonb, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION privado.gravar_leituras(uuid, jsonb, integer, integer, text) TO service_role;

-- Vercel: confere a chave do aparelho e grava.
CREATE OR REPLACE FUNCTION public.registrar_pulsos(
  p_serial text, p_chave text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  SELECT s.id INTO v_id FROM public.sensores s
  JOIN public.sensor_chaves k ON k.sensor_id = s.id
  WHERE s.serial = p_serial
    AND k.chave_hash = encode(extensions.digest(coalesce(p_chave, ''), 'sha256'), 'hex');
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'sensor ou chave inválidos');
  END IF;
  RETURN privado.gravar_leituras(v_id, p_leituras, p_rssi, p_bateria, p_firmware);
END;
$$;

-- AWS IoT Core: o certificado já autenticou; o serial vem do tópico (Thing).
CREATE OR REPLACE FUNCTION public.registrar_pulsos_iot(
  p_serial text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.sensores WHERE serial = p_serial;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'serial não cadastrado');
  END IF;
  RETURN privado.gravar_leituras(v_id, p_leituras, p_rssi, p_bateria, p_firmware);
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos_iot(text, jsonb, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos_iot(text, jsonb, integer, integer, text) TO service_role;
