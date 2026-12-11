-- ============================================================================
-- Placas de teste: uma versão nova vai primeiro só para elas
--
--  * sensores.placa_teste: a equipe marca pelo painel (marcar_placa_teste).
--  * firmware_versoes.liberada_em: NULL = só as placas de teste recebem.
--    Ao liberar, as outras recebem o MESMO binário (mesmo SHA-256) que foi testado.
--  * publicar_firmware(..., p_so_teste): publica em teste (e avisa só as de teste).
--  * liberar_firmware(versao, atualizar_todos): libera para todas.
--  * firmware_publicado(serial, chave): a placa de teste (serial + chave válidos)
--    recebe a mais nova; as outras, e quem não se identifica (firmware < 1.4.1),
--    recebem a mais nova LIBERADA.
-- ============================================================================

BEGIN;

ALTER TABLE public.sensores ADD COLUMN placa_teste boolean NOT NULL DEFAULT false;

ALTER TABLE public.firmware_versoes ADD COLUMN liberada_em timestamptz;
UPDATE public.firmware_versoes SET liberada_em = publicado_em;   -- o que já foi publicado continua valendo para todas

-- só a equipe marca/desmarca
CREATE OR REPLACE FUNCTION public.marcar_placa_teste(p_sensor uuid, p_teste boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor escolhe as placas de teste.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sensores SET placa_teste = coalesce(p_teste, false) WHERE id = p_sensor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Placa não encontrada.' USING ERRCODE = 'P0002'; END IF;
END;
$$;

-- pede atualização às placas de teste (ou a todas)
CREATE OR REPLACE FUNCTION privado.pedir_atualizacao(p_so_teste boolean)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.sensor_config (sensor_id, ota_pedido_em, ota_pedido_por)
  SELECT id, now(), (SELECT auth.uid()) FROM public.sensores WHERE placa_teste OR NOT p_so_teste
  ON CONFLICT (sensor_id) DO UPDATE SET ota_pedido_em = now(), ota_pedido_por = EXCLUDED.ota_pedido_por;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION privado.pedir_atualizacao(boolean) FROM PUBLIC, anon, authenticated;

DROP FUNCTION public.publicar_firmware(text, boolean);
CREATE FUNCTION public.publicar_firmware(p_binario_base64 text, p_atualizar_todos boolean DEFAULT true, p_so_teste boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_bin bytea; v_versoes text[]; v_versao text; v_atual text; v_sha text; v_n integer := 0;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor publica firmware.' USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_bin := decode(p_binario_base64, 'base64');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Arquivo ilegível.' USING ERRCODE = '22023';
  END;
  IF v_bin IS NULL OR length(v_bin) < 1024 OR get_byte(v_bin, 0) <> 233 THEN   -- 0xE9 = cabeçalho de app do ESP32
    RAISE EXCEPTION 'Não é o binário do firmware: use o arquivo .ino.bin (não o merged nem o bootloader).' USING ERRCODE = '22023';
  END IF;
  IF length(v_bin) > 1966080 THEN   -- app0/app1 do partitions.csv (0x1E0000)
    RAISE EXCEPTION 'O binário tem % bytes e não cabe na partição (1.966.080).', length(v_bin) USING ERRCODE = '22023';
  END IF;
  -- "https-1.4.1\0" gravado no firmware por VERSAO_SEMVER; no formato escape o \0 vira \000
  SELECT array_agg(DISTINCT m[1]) INTO v_versoes
  FROM regexp_matches(encode(v_bin, 'escape'), 'https-(\d{1,6}\.\d{1,6}\.\d{1,6})\\000', 'g') AS m;
  IF coalesce(array_length(v_versoes, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'Não achei a versão (VERSAO_SEMVER) dentro do binário.' USING ERRCODE = '22023';
  END IF;
  v_versao := v_versoes[1];
  -- maior que qualquer publicada, inclusive as que ainda estão em teste
  SELECT versao INTO v_atual FROM public.firmware_versoes ORDER BY privado.versao_num(versao) DESC LIMIT 1 FOR UPDATE;
  IF v_atual IS NOT NULL AND privado.versao_num(v_versao) <= privado.versao_num(v_atual) THEN
    RAISE EXCEPTION 'A versão % não é maior que a publicada (%). Suba VERSAO_SEMVER no .ino e exporte de novo.', v_versao, v_atual USING ERRCODE = '22023';
  END IF;
  v_sha := encode(sha256(v_bin), 'hex');
  INSERT INTO public.firmware_versoes (versao, binario, sha256, tamanho, publicado_por, liberada_em)
  VALUES (v_versao, v_bin, v_sha, length(v_bin), (SELECT auth.uid()), CASE WHEN p_so_teste THEN NULL ELSE now() END);
  IF p_atualizar_todos THEN v_n := privado.pedir_atualizacao(coalesce(p_so_teste, false)); END IF;
  RETURN jsonb_build_object('ok', true, 'versao', v_versao, 'sha256', v_sha, 'tamanho', length(v_bin),
                            'so_teste', coalesce(p_so_teste, false), 'placas_avisadas', v_n);
END;
$$;

-- libera para todas uma versão que estava só em teste
CREATE OR REPLACE FUNCTION public.liberar_firmware(p_versao text, p_atualizar_todos boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer := 0;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor libera firmware.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.firmware_versoes SET liberada_em = now() WHERE versao = p_versao AND liberada_em IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A versão % não existe ou já foi liberada.', p_versao USING ERRCODE = '22023';
  END IF;
  IF p_atualizar_todos THEN v_n := privado.pedir_atualizacao(false); END IF;
  RETURN jsonb_build_object('ok', true, 'versao', p_versao, 'placas_avisadas', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.pedir_atualizacao_todos()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor atualiza todas as placas.' USING ERRCODE = '42501';
  END IF;
  RETURN privado.pedir_atualizacao(false);
END;
$$;

CREATE OR REPLACE FUNCTION public.firmware_painel()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor.' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'versoes', coalesce((SELECT jsonb_agg(jsonb_build_object('versao', versao, 'tamanho', tamanho, 'sha256', sha256, 'publicado_em', publicado_em, 'liberada_em', liberada_em)
                         ORDER BY privado.versao_num(versao) DESC) FROM public.firmware_versoes), '[]'::jsonb),
    'placas', coalesce((SELECT jsonb_agg(jsonb_build_object(
                          'id', s.id, 'serial', s.serial, 'condominio', c.nome, 'condominio_id', c.id,
                          'firmware', s.firmware, 'ultimo_contato', s.ultimo_contato, 'teste', s.placa_teste,
                          'ota', cfg.estado_aparelho -> 'ota', 'pedido_em', cfg.ota_pedido_em)
                         ORDER BY s.placa_teste DESC, c.nome, s.serial)
                        FROM public.sensores s
                        JOIN public.condominios c ON c.id = s.condominio_id
                        LEFT JOIN public.sensor_config cfg ON cfg.sensor_id = s.id), '[]'::jsonb)
  );
END;
$$;

-- servidor: manifesto da versão que ESTA placa deve ter (NULL se nada publicado para ela)
DROP FUNCTION public.firmware_publicado();
CREATE FUNCTION public.firmware_publicado(p_serial text DEFAULT NULL, p_chave text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('versao', v.versao, 'arquivo', 'hidromonitor-https-' || v.versao || '.bin', 'sha256', v.sha256, 'tamanho', v.tamanho)
  FROM public.firmware_versoes v
  WHERE v.liberada_em IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.sensores s JOIN public.sensor_chaves k ON k.sensor_id = s.id
                WHERE s.placa_teste AND s.serial = p_serial
                  AND k.chave_hash = encode(extensions.digest(coalesce(p_chave, ''), 'sha256'), 'hex'))
  ORDER BY privado.versao_num(v.versao) DESC LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.publicar_firmware(text, boolean, boolean), public.liberar_firmware(text, boolean),
  public.marcar_placa_teste(uuid, boolean), public.firmware_publicado(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publicar_firmware(text, boolean, boolean), public.liberar_firmware(text, boolean),
  public.marcar_placa_teste(uuid, boolean) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.firmware_publicado(text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.firmware_publicado(text, text) TO service_role;

COMMIT;
