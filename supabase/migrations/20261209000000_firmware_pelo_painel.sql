-- ============================================================================
-- Firmware publicado pelo painel (equipe) em vez de scp + script no VPS
--
--  * firmware_versoes: cada versão publicada, com o binário (bytea, ~1,2 MB).
--    A mais nova (maior versão) é a que as placas baixam.
--  * publicar_firmware(base64, atualizar_todos): só a equipe. O banco confere
--    tudo (é a fronteira de confiança): binário de app do ESP32 (0xE9), cabe na
--    partição, uma única versão "https-X.Y.Z" dentro dele, maior que a publicada.
--    O SHA-256 é calculado aqui. Com atualizar_todos, pede a todas as placas.
--  * pedir_atualizacao_todos(): só a equipe; todas as placas procuram versão nova
--    no próximo envio (cada uma ainda adia se houver água correndo/válvula fechada).
--  * firmware_painel(): só a equipe; versões publicadas e a versão de cada placa.
--  * firmware_publicado() / firmware_binario(versao): só o servidor (service_role).
-- ============================================================================

BEGIN;

CREATE TABLE public.firmware_versoes (
  versao        text PRIMARY KEY CHECK (versao ~ '^\d{1,6}\.\d{1,6}\.\d{1,6}$'),
  binario       bytea NOT NULL,
  sha256        text NOT NULL,
  tamanho       integer NOT NULL,
  publicado_em  timestamptz NOT NULL DEFAULT now(),
  publicado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
-- ninguém lê direto: só pelas funções abaixo
ALTER TABLE public.firmware_versoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.firmware_versoes FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION privado.versao_num(p text)
RETURNS integer[] LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT string_to_array(p, '.')::integer[] $$;

CREATE OR REPLACE FUNCTION public.publicar_firmware(p_binario_base64 text, p_atualizar_todos boolean DEFAULT true)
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
  SELECT versao INTO v_atual FROM public.firmware_versoes ORDER BY privado.versao_num(versao) DESC LIMIT 1 FOR UPDATE;
  IF v_atual IS NOT NULL AND privado.versao_num(v_versao) <= privado.versao_num(v_atual) THEN
    RAISE EXCEPTION 'A versão % não é maior que a publicada (%). Suba VERSAO_SEMVER no .ino e exporte de novo.', v_versao, v_atual USING ERRCODE = '22023';
  END IF;
  v_sha := encode(sha256(v_bin), 'hex');
  INSERT INTO public.firmware_versoes (versao, binario, sha256, tamanho, publicado_por)
  VALUES (v_versao, v_bin, v_sha, length(v_bin), (SELECT auth.uid()));
  IF p_atualizar_todos THEN v_n := public.pedir_atualizacao_todos(); END IF;
  RETURN jsonb_build_object('ok', true, 'versao', v_versao, 'sha256', v_sha, 'tamanho', length(v_bin), 'placas_avisadas', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.pedir_atualizacao_todos()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor atualiza todas as placas.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.sensor_config (sensor_id, ota_pedido_em, ota_pedido_por)
  SELECT id, now(), (SELECT auth.uid()) FROM public.sensores
  ON CONFLICT (sensor_id) DO UPDATE SET ota_pedido_em = now(), ota_pedido_por = EXCLUDED.ota_pedido_por;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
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
    'versoes', coalesce((SELECT jsonb_agg(jsonb_build_object('versao', versao, 'tamanho', tamanho, 'sha256', sha256, 'publicado_em', publicado_em)
                         ORDER BY privado.versao_num(versao) DESC) FROM public.firmware_versoes), '[]'::jsonb),
    'placas', coalesce((SELECT jsonb_agg(jsonb_build_object(
                          'id', s.id, 'serial', s.serial, 'condominio', c.nome, 'condominio_id', c.id,
                          'firmware', s.firmware, 'ultimo_contato', s.ultimo_contato,
                          'ota', cfg.estado_aparelho -> 'ota', 'pedido_em', cfg.ota_pedido_em)
                         ORDER BY c.nome, s.serial)
                        FROM public.sensores s
                        JOIN public.condominios c ON c.id = s.condominio_id
                        LEFT JOIN public.sensor_config cfg ON cfg.sensor_id = s.id), '[]'::jsonb)
  );
END;
$$;

-- servidor: manifesto da versão mais nova (NULL se nada publicado) e o binário em base64
CREATE OR REPLACE FUNCTION public.firmware_publicado()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('versao', versao, 'arquivo', 'hidromonitor-https-' || versao || '.bin', 'sha256', sha256, 'tamanho', tamanho)
  FROM public.firmware_versoes ORDER BY privado.versao_num(versao) DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.firmware_binario(p_versao text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT encode(binario, 'base64') FROM public.firmware_versoes WHERE versao = p_versao; $$;

REVOKE EXECUTE ON FUNCTION public.publicar_firmware(text, boolean), public.pedir_atualizacao_todos(), public.firmware_painel(),
  public.firmware_publicado(), public.firmware_binario(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publicar_firmware(text, boolean), public.pedir_atualizacao_todos(), public.firmware_painel() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.firmware_publicado(), public.firmware_binario(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.firmware_publicado(), public.firmware_binario(text) TO service_role;

COMMIT;
