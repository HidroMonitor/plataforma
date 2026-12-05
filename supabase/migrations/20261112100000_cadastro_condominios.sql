-- ============================================================================
-- Cadastro de condomínios pelo painel (/app/#/equipe)
--
-- Faz no banco, numa transação só, o mesmo que scripts/cadastrar-condominio.mjs:
-- condomínio + unidades + sensores (com chave de aparelho) + convite do síndico.
-- Só a equipe HidroMonitor (tabela public.equipe) pode chamar.
--
-- As chaves dos aparelhos e o token do convite saem UMA vez no retorno; o banco
-- guarda só o hash (sha256), igual ao script.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cadastrar_condominio(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_cond      public.condominios;
  v_unidades  jsonb := coalesce(p -> 'unidades', '[]'::jsonb);
  v_prefixo   text  := left(regexp_replace(coalesce(nullif(p ->> 'prefixo_serial', ''), 'HM'), '[^A-Za-z0-9]', '', 'g'), 8);
  v_lpp       numeric := coalesce((p ->> 'litros_por_pulso')::numeric, 1);
  v_email     text  := lower(nullif(trim(p -> 'sindico' ->> 'email'), ''));
  v_u         jsonb;
  v_unid      public.unidades;
  v_sensor    uuid;
  v_serial    text;
  v_chave     text;
  v_token     text;
  v_aparelhos jsonb := '[]'::jsonb;
  v_codigos   text[] := '{}';
  v_codigo    text;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor pode cadastrar condomínios.' USING ERRCODE = '42501';
  END IF;
  IF length(trim(coalesce(p ->> 'nome', ''))) = 0 THEN
    RAISE EXCEPTION 'Informe o nome do condomínio.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_unidades) <> 'array' OR jsonb_array_length(v_unidades) = 0 OR jsonb_array_length(v_unidades) > 500 THEN
    RAISE EXCEPTION 'Cadastre de 1 a 500 unidades.' USING ERRCODE = '22023';
  END IF;
  IF v_prefixo = '' THEN v_prefixo := 'HM'; END IF;
  IF v_lpp <= 0 THEN RAISE EXCEPTION 'Litros por pulso deve ser maior que zero.' USING ERRCODE = '22023'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'E-mail do síndico inválido.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.condominios (nome, endereco, cidade, fechamento_dia, conta_valor, area_comum_pct)
  VALUES (
    trim(p ->> 'nome'),
    nullif(trim(p ->> 'endereco'), ''),
    nullif(trim(p ->> 'cidade'), ''),
    coalesce((p ->> 'fechamento_dia')::smallint, 5),
    coalesce((p ->> 'conta_valor')::numeric, 0),
    coalesce((p ->> 'area_comum_pct')::numeric, 10)
  ) RETURNING * INTO v_cond;

  FOR v_u IN SELECT * FROM jsonb_array_elements(v_unidades) LOOP
    v_codigo := trim(coalesce(v_u ->> 'codigo', ''));
    IF v_codigo = '' THEN RAISE EXCEPTION 'Há uma unidade sem número.' USING ERRCODE = '22023'; END IF;
    IF v_codigo = ANY (v_codigos) THEN
      RAISE EXCEPTION 'A unidade % aparece duas vezes.', v_codigo USING ERRCODE = '22023';
    END IF;
    v_codigos := v_codigos || v_codigo;

    INSERT INTO public.unidades (condominio_id, codigo, andar, moradores)
    VALUES (v_cond.id, v_codigo, (v_u ->> 'andar')::smallint, coalesce((v_u ->> 'moradores')::smallint, 1))
    RETURNING * INTO v_unid;

    v_serial := left(regexp_replace(v_prefixo || '-' || left(v_cond.id::text, 4) || '-' || v_codigo, '[^A-Za-z0-9_-]', '', 'g'), 40);
    INSERT INTO public.sensores (condominio_id, unidade_id, tipo, serial, local, litros_por_pulso)
    VALUES (v_cond.id, v_unid.id, 'unidade', v_serial,
            CASE WHEN v_unid.andar IS NOT NULL THEN v_unid.andar || 'º andar' END, v_lpp)
    RETURNING id INTO v_sensor;

    v_chave := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
    INSERT INTO public.sensor_chaves (sensor_id, chave_hash)
    VALUES (v_sensor, encode(extensions.digest(v_chave, 'sha256'), 'hex'));
    v_aparelhos := v_aparelhos || jsonb_build_object('serial', v_serial, 'tipo', 'unidade', 'unidade', v_codigo, 'chave', v_chave);
  END LOOP;

  IF coalesce((p -> 'medidor_geral' ->> 'ativo')::boolean, p ? 'medidor_geral') THEN
    v_serial := v_prefixo || '-' || left(v_cond.id::text, 4) || '-GERAL';
    INSERT INTO public.sensores (condominio_id, unidade_id, tipo, serial, local, litros_por_pulso)
    VALUES (v_cond.id, NULL, 'geral', v_serial, 'Entrada do prédio',
            coalesce((p -> 'medidor_geral' ->> 'litros_por_pulso')::numeric, 10))
    RETURNING id INTO v_sensor;
    v_chave := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
    INSERT INTO public.sensor_chaves (sensor_id, chave_hash)
    VALUES (v_sensor, encode(extensions.digest(v_chave, 'sha256'), 'hex'));
    v_aparelhos := v_aparelhos || jsonb_build_object('serial', v_serial, 'tipo', 'geral', 'unidade', NULL, 'chave', v_chave);
  END IF;

  IF v_email IS NOT NULL THEN
    v_token := translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
    INSERT INTO public.convites (condominio_id, papel, email, token_hash, criado_por)
    VALUES (v_cond.id, 'sindico', v_email, encode(extensions.digest(v_token, 'sha256'), 'hex'), (SELECT auth.uid()));
  END IF;

  RETURN jsonb_build_object(
    'condominio_id', v_cond.id,
    'nome', v_cond.nome,
    'aparelhos', v_aparelhos,
    'sindico_email', v_email,
    'convite_token', v_token
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cadastrar_condominio(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cadastrar_condominio(jsonb) TO authenticated, service_role;

-- Lista para a tela da equipe (contagens prontas, sem N consultas no navegador).
CREATE OR REPLACE FUNCTION public.condominios_da_equipe()
RETURNS TABLE (id uuid, nome text, cidade text, criado_em timestamptz, unidades bigint, sensores bigint, sindicos bigint, convites_pendentes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.id, c.nome, c.cidade, c.criado_em,
    (SELECT count(*) FROM public.unidades u WHERE u.condominio_id = c.id),
    (SELECT count(*) FROM public.sensores s WHERE s.condominio_id = c.id),
    (SELECT count(*) FROM public.membros m WHERE m.condominio_id = c.id AND m.papel = 'sindico'),
    (SELECT count(*) FROM public.convites v WHERE v.condominio_id = c.id AND v.aceito_em IS NULL AND v.expira_em > now())
  FROM public.condominios c
  ORDER BY c.criado_em DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.condominios_da_equipe() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.condominios_da_equipe() TO authenticated, service_role;
