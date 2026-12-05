-- ============================================================================
-- Atualização remota do firmware (OTA) — servidor próprio, firmware ≥ 1.4.0
--
--  * pedir_atualizacao_firmware(sensor): síndico/equipe pede "atualizar agora".
--    A resposta do próximo /pulsos leva { ota: { verificar: true } } uma vez.
--  * registrar_pulsos(..., p_estado): a placa relata versão, partição ativa,
--    resultado da última atualização (sucesso/falha/rollback) e motivo, e os
--    dados do último reinício (motivo, válvula refechada, tempo sem medir).
--    Fica em sensor_config.estado_aparelho (jsonb), mesclado por chave
--    ("ota" a cada envio, "boot" só no 1º envio depois de ligar).
--  * O firmware em si (versao.json + .bin) fica numa pasta do servidor, não no banco.
-- ============================================================================

-- tudo ou nada: se qualquer comando falhar, nada fica aplicado
BEGIN;

ALTER TABLE public.sensor_config
  ADD COLUMN ota_pedido_em      timestamptz,   -- "atualizar agora" pendente; vira NULL quando a placa recebe
  ADD COLUMN ota_pedido_por     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN estado_aparelho    jsonb,         -- { ota: {versao, particao, pendente, resultado, motivo, alvo, adiada}, boot: {...} }
  ADD COLUMN estado_relatado_em timestamptz;

GRANT SELECT (ota_pedido_em, estado_aparelho, estado_relatado_em) ON public.sensor_config TO authenticated;

-- Síndico/equipe pede para a placa procurar versão nova agora (ela ainda adia se houver água correndo ou válvula fechada).
CREATE OR REPLACE FUNCTION public.pedir_atualizacao_firmware(p_sensor uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.sensores WHERE id = p_sensor;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Sensor não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.sensor_config (sensor_id, ota_pedido_em, ota_pedido_por)
  VALUES (p_sensor, now(), (SELECT auth.uid()))
  ON CONFLICT (sensor_id) DO UPDATE SET ota_pedido_em = now(), ota_pedido_por = EXCLUDED.ota_pedido_por;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.pedir_atualizacao_firmware(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pedir_atualizacao_firmware(uuid) TO authenticated, service_role;

-- Grava o relato da placa e devolve o pedido de "atualizar agora" (uma vez) ou NULL.
CREATE OR REPLACE FUNCTION privado.estado_do_envio(p_sensor uuid, p_estado jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_pedido timestamptz;
BEGIN
  IF jsonb_typeof(p_estado) = 'object' THEN
    INSERT INTO public.sensor_config (sensor_id, estado_aparelho, estado_relatado_em)
    VALUES (p_sensor, p_estado, now())
    ON CONFLICT (sensor_id) DO UPDATE SET
      estado_aparelho = coalesce(public.sensor_config.estado_aparelho, '{}'::jsonb) || EXCLUDED.estado_aparelho,
      estado_relatado_em = now();
  END IF;
  SELECT ota_pedido_em INTO v_pedido FROM public.sensor_config WHERE sensor_id = p_sensor FOR UPDATE;
  IF v_pedido IS NULL THEN RETURN NULL; END IF;
  UPDATE public.sensor_config SET ota_pedido_em = NULL WHERE sensor_id = p_sensor;
  RETURN jsonb_build_object('verificar', true);
END;
$$;
REVOKE ALL ON FUNCTION privado.estado_do_envio(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- Caminho com chave (servidor próprio): igual ao da válvula, mais o relato do aparelho.
DROP FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text, integer, text);
CREATE FUNCTION public.registrar_pulsos(
  p_serial text, p_chave text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL,
  p_config_versao integer DEFAULT NULL, p_wifi_resultado text DEFAULT NULL,
  p_valvula_versao integer DEFAULT NULL, p_valvula_estado text DEFAULT NULL,
  p_estado jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_r jsonb; v_cfg jsonb; v_val jsonb; v_ota jsonb;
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
    v_ota := privado.estado_do_envio(v_id, p_estado);
    IF v_ota IS NOT NULL THEN v_r := v_r || jsonb_build_object('ota', v_ota); END IF;
  END IF;
  RETURN v_r || jsonb_build_object('proximo_envio_s', 60);
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text, integer, text, integer, text, jsonb) TO service_role;

COMMIT;
