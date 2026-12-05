-- ============================================================================
-- Válvula de interrupção (borne A4 da placa): abrir/fechar pelo painel
--
--  * comandar_valvula(sensor, 'aberta'|'fechada'): síndico/equipe grava o
--    estado DESEJADO (com versão), como na troca de Wi-Fi.
--  * registrar_pulsos(...) recebe do aparelho a versão aplicada e o estado
--    atual da válvula, e devolve o comando pendente em "valvula".
--  * O estado desejado continua valendo se a placa for trocada: a placa nova
--    recebe o comando de novo no primeiro envio.
-- ============================================================================

ALTER TABLE public.sensor_config
  ADD COLUMN valvula_cmd             text CHECK (valvula_cmd IN ('aberta', 'fechada')),
  ADD COLUMN valvula_versao          integer NOT NULL DEFAULT 0,
  ADD COLUMN valvula_pedido_em       timestamptz,
  ADD COLUMN valvula_pedido_por      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN valvula_estado          text CHECK (valvula_estado IN ('aberta', 'fechada')),   -- o que o aparelho informou
  ADD COLUMN valvula_versao_aplicada integer,
  ADD COLUMN valvula_relatada_em     timestamptz;

GRANT SELECT (valvula_cmd, valvula_versao, valvula_pedido_em, valvula_estado, valvula_versao_aplicada, valvula_relatada_em)
  ON public.sensor_config TO authenticated;

-- Síndico/equipe pede para abrir ou fechar.
CREATE OR REPLACE FUNCTION public.comandar_valvula(p_sensor uuid, p_estado text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid; v_versao int;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.sensores WHERE id = p_sensor;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Sensor não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('aberta', 'fechada') THEN
    RAISE EXCEPTION 'Estado da válvula inválido.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.sensor_config (sensor_id, valvula_cmd, valvula_versao, valvula_pedido_em, valvula_pedido_por)
  VALUES (p_sensor, p_estado, 1, now(), (SELECT auth.uid()))
  ON CONFLICT (sensor_id) DO UPDATE SET
    valvula_cmd = EXCLUDED.valvula_cmd,
    valvula_versao = public.sensor_config.valvula_versao + 1,
    valvula_pedido_em = now(),
    valvula_pedido_por = EXCLUDED.valvula_pedido_por
  RETURNING valvula_versao INTO v_versao;
  RETURN jsonb_build_object('versao', v_versao, 'estado', p_estado);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.comandar_valvula(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.comandar_valvula(uuid, text) TO authenticated, service_role;

-- Registra o que o aparelho disse sobre a válvula e devolve o comando pendente (ou NULL).
CREATE OR REPLACE FUNCTION privado.valvula_do_envio(p_sensor uuid, p_versao_aplicada integer, p_estado text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cfg public.sensor_config;
BEGIN
  IF p_estado IN ('aberta', 'fechada') THEN
    INSERT INTO public.sensor_config (sensor_id, valvula_estado, valvula_versao_aplicada, valvula_relatada_em)
    VALUES (p_sensor, p_estado, p_versao_aplicada, now())
    ON CONFLICT (sensor_id) DO UPDATE SET
      valvula_estado = EXCLUDED.valvula_estado,
      valvula_versao_aplicada = EXCLUDED.valvula_versao_aplicada,
      valvula_relatada_em = now();
  END IF;
  SELECT * INTO v_cfg FROM public.sensor_config WHERE sensor_id = p_sensor;
  IF v_cfg.sensor_id IS NULL OR v_cfg.valvula_cmd IS NULL THEN RETURN NULL; END IF;
  IF coalesce(p_versao_aplicada, 0) >= v_cfg.valvula_versao THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('versao', v_cfg.valvula_versao, 'estado', v_cfg.valvula_cmd);
END;
$$;
REVOKE ALL ON FUNCTION privado.valvula_do_envio(uuid, integer, text) FROM PUBLIC, anon, authenticated;

-- Caminho com chave (servidor próprio): agora também com a válvula.
DROP FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text);
CREATE FUNCTION public.registrar_pulsos(
  p_serial text, p_chave text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL,
  p_config_versao integer DEFAULT NULL, p_wifi_resultado text DEFAULT NULL,
  p_valvula_versao integer DEFAULT NULL, p_valvula_estado text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_r jsonb; v_cfg jsonb; v_val jsonb;
BEGIN
  SELECT s.id INTO v_id FROM public.sensores s
  JOIN public.sensor_chaves k ON k.sensor_id = s.id
  WHERE s.serial = p_serial
    AND k.chave_hash = encode(extensions.digest(coalesce(p_chave, ''), 'sha256'), 'hex');
  IF v_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'sensor ou chave inválidos'); END IF;
  v_r := privado.gravar_leituras(v_id, p_leituras, p_rssi, p_bateria, p_firmware);
  IF coalesce((v_r ->> 'ok')::boolean, false) THEN
    v_cfg := privado.config_do_envio(v_id, p_config_versao, p_wifi_resultado);
    IF v_cfg IS NOT NULL THEN v_r := v_r || jsonb_build_object('config', v_cfg); END IF;
    v_val := privado.valvula_do_envio(v_id, p_valvula_versao, p_valvula_estado);
    IF v_val IS NOT NULL THEN v_r := v_r || jsonb_build_object('valvula', v_val); END IF;
  END IF;
  RETURN v_r || jsonb_build_object('proximo_envio_s', 60);
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text, integer, text) TO service_role;

-- Placa nova (pareamento) recebe de novo o estado desejado da válvula.
CREATE OR REPLACE FUNCTION public.parear_dispositivo_chave(p_codigo text, p_mac text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_r jsonb; v_chave text; v_sensor uuid;
BEGIN
  v_r := public.parear_dispositivo(p_codigo, p_mac);
  IF NOT coalesce((v_r ->> 'ok')::boolean, false) THEN RETURN v_r; END IF;
  v_sensor := (v_r ->> 'sensor_id')::uuid;
  v_chave := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  INSERT INTO public.sensor_chaves (sensor_id, chave_hash)
  VALUES (v_sensor, encode(extensions.digest(v_chave, 'sha256'), 'hex'))
  ON CONFLICT (sensor_id) DO UPDATE SET chave_hash = EXCLUDED.chave_hash, criada_em = now();
  -- Wi-Fi pendente antigo não vale para a placa nova; a válvula, sim (estado desejado)
  UPDATE public.sensor_config SET versao = 0, wifi_senha = NULL, resultado = NULL,
    valvula_versao_aplicada = NULL, valvula_estado = NULL
  WHERE sensor_id = v_sensor;
  RETURN jsonb_build_object('ok', true, 'serial', v_r ->> 'serial', 'chave', v_chave);
END;
$$;
