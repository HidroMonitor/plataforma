-- ============================================================================
-- Entrada dos sensores por HTTPS (servidor próprio + Cloudflare Tunnel)
--
-- Substitui a AWS IoT sem mexer no painel:
--   * parear_dispositivo_chave(código, MAC): mesmo pareamento de 6 dígitos,
--     mas em vez de certificado X.509 devolve uma CHAVE para a placa guardar
--     (o banco fica só com o hash).
--   * registrar_pulsos(serial, chave, leituras, …, config_versao, wifi_resultado):
--     o caminho com chave passa a devolver a troca de Wi-Fi pendente, igual
--     ao da AWS. A regra da config fica numa função só (privado.config_do_envio).
-- Tudo só para service_role (quem chama é o servidor).
-- ============================================================================

-- Registra o que o aparelho disse sobre a config e devolve a pendente (ou NULL).
CREATE OR REPLACE FUNCTION privado.config_do_envio(p_sensor uuid, p_config_versao integer, p_wifi_resultado text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cfg public.sensor_config;
BEGIN
  SELECT * INTO v_cfg FROM public.sensor_config WHERE sensor_id = p_sensor FOR UPDATE;
  IF v_cfg.sensor_id IS NULL OR v_cfg.versao = 0 THEN RETURN NULL; END IF;
  IF coalesce(p_config_versao, 0) >= v_cfg.versao THEN
    IF v_cfg.resultado IS NULL THEN
      UPDATE public.sensor_config SET
        entregue_em = coalesce(entregue_em, now()),
        resultado = CASE WHEN p_wifi_resultado = 'falhou' THEN 'falhou' ELSE 'ok' END,
        resultado_em = now(), wifi_senha = NULL
      WHERE sensor_id = p_sensor;
    END IF;
    RETURN NULL;
  END IF;
  IF v_cfg.wifi_senha IS NULL THEN RETURN NULL; END IF;
  UPDATE public.sensor_config SET entregue_em = coalesce(entregue_em, now()) WHERE sensor_id = p_sensor;
  RETURN jsonb_build_object('versao', v_cfg.versao, 'wifi_ssid', v_cfg.wifi_ssid, 'wifi_senha', v_cfg.wifi_senha);
END;
$$;
REVOKE ALL ON FUNCTION privado.config_do_envio(uuid, integer, text) FROM PUBLIC, anon, authenticated;

-- A AWS passa a usar a mesma regra (comportamento igual ao da migração anterior).
CREATE OR REPLACE FUNCTION public.registrar_pulsos_iot(
  p_serial text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL,
  p_config_versao integer DEFAULT NULL, p_wifi_resultado text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_r jsonb; v_cfg jsonb;
BEGIN
  SELECT id INTO v_id FROM public.sensores WHERE serial = p_serial;
  IF v_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'serial não cadastrado'); END IF;
  v_r := privado.gravar_leituras(v_id, p_leituras, p_rssi, p_bateria, p_firmware);
  v_cfg := privado.config_do_envio(v_id, p_config_versao, p_wifi_resultado);
  IF v_cfg IS NOT NULL THEN v_r := v_r || jsonb_build_object('config', v_cfg); END IF;
  RETURN v_r;
END;
$$;

-- Caminho com chave (servidor próprio e /api/pulsos): agora com config de Wi-Fi.
DROP FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text);
CREATE FUNCTION public.registrar_pulsos(
  p_serial text, p_chave text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL,
  p_config_versao integer DEFAULT NULL, p_wifi_resultado text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_r jsonb; v_cfg jsonb;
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
  END IF;
  RETURN v_r || jsonb_build_object('proximo_envio_s', 60);
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text) TO service_role;

-- Pareamento por HTTPS: confere o código, cria/troca o sensor e gera a chave.
CREATE OR REPLACE FUNCTION public.parear_dispositivo_chave(p_codigo text, p_mac text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_r jsonb; v_chave text;
BEGIN
  v_r := public.parear_dispositivo(p_codigo, p_mac);
  IF NOT coalesce((v_r ->> 'ok')::boolean, false) THEN RETURN v_r; END IF;
  v_chave := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  INSERT INTO public.sensor_chaves (sensor_id, chave_hash)
  VALUES ((v_r ->> 'sensor_id')::uuid, encode(extensions.digest(v_chave, 'sha256'), 'hex'))
  ON CONFLICT (sensor_id) DO UPDATE SET chave_hash = EXCLUDED.chave_hash, criada_em = now();
  -- placa nova (ou resetada) começa sem config de Wi-Fi pendente antiga
  UPDATE public.sensor_config SET versao = 0, wifi_senha = NULL, resultado = NULL WHERE sensor_id = (v_r ->> 'sensor_id')::uuid;
  RETURN jsonb_build_object('ok', true, 'serial', v_r ->> 'serial', 'chave', v_chave);
END;
$$;
REVOKE ALL ON FUNCTION public.parear_dispositivo_chave(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.parear_dispositivo_chave(text, text) TO service_role;
