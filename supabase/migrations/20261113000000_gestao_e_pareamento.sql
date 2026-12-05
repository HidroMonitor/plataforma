-- ============================================================================
-- Gestão do condomínio, acessos, pareamento de sensores e Wi-Fi pelo app
--
--  * Cadastro mais simples: sensores deixam de nascer no cadastro; nascem
--    quando o ESP32 é pareado com um código de 6 dígitos.
--  * Editar / excluir condomínio, unidades, acessos (vários e-mails),
--    convites (criar, cancelar), remover sensor.
--  * Pareamento pela AWS IoT (Fleet Provisioning): a Lambda do "hook" chama
--    parear_dispositivo(código, MAC) — serial do sensor = HM-<MAC>.
--  * Wi-Fi pelo app: o síndico grava a rede nova em sensor_config; a cada
--    envio o registrar_pulsos_iot devolve a config pendente e a Lambda a
--    publica no tópico do aparelho. A senha é apagada depois da entrega.
-- Todas as funções conferem a permissão por dentro (SECURITY DEFINER).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Cadastro: sensores só se pedido explicitamente (gerar_sensores = true)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cadastrar_condominio(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_cond      public.condominios;
  v_unidades  jsonb := coalesce(p -> 'unidades', '[]'::jsonb);
  v_gerar     boolean := coalesce((p ->> 'gerar_sensores')::boolean, false);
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
    trim(p ->> 'nome'), nullif(trim(p ->> 'endereco'), ''), nullif(trim(p ->> 'cidade'), ''),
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

    IF v_gerar THEN
      v_serial := left(regexp_replace(v_prefixo || '-' || left(v_cond.id::text, 4) || '-' || v_codigo, '[^A-Za-z0-9_-]', '', 'g'), 40);
      INSERT INTO public.sensores (condominio_id, unidade_id, tipo, serial, local, litros_por_pulso)
      VALUES (v_cond.id, v_unid.id, 'unidade', v_serial,
              CASE WHEN v_unid.andar IS NOT NULL THEN v_unid.andar || 'º andar' END, v_lpp)
      RETURNING id INTO v_sensor;
      v_chave := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
      INSERT INTO public.sensor_chaves (sensor_id, chave_hash)
      VALUES (v_sensor, encode(extensions.digest(v_chave, 'sha256'), 'hex'));
      v_aparelhos := v_aparelhos || jsonb_build_object('serial', v_serial, 'tipo', 'unidade', 'unidade', v_codigo, 'chave', v_chave);
    END IF;
  END LOOP;

  IF v_gerar AND coalesce((p -> 'medidor_geral' ->> 'ativo')::boolean, p ? 'medidor_geral') THEN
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

  RETURN jsonb_build_object('condominio_id', v_cond.id, 'nome', v_cond.nome, 'aparelhos', v_aparelhos,
                            'sindico_email', v_email, 'convite_token', v_token);
END;
$$;

-- ---------------------------------------------------------------------------
-- Condomínio: editar e excluir
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atualizar_condominio(p_condominio uuid, p jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Sem permissão para editar este condomínio.' USING ERRCODE = '42501';
  END IF;
  IF p ? 'nome' AND length(trim(coalesce(p ->> 'nome', ''))) = 0 THEN
    RAISE EXCEPTION 'Informe o nome do condomínio.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.condominios SET
    nome           = CASE WHEN p ? 'nome' THEN trim(p ->> 'nome') ELSE nome END,
    endereco       = CASE WHEN p ? 'endereco' THEN nullif(trim(p ->> 'endereco'), '') ELSE endereco END,
    cidade         = CASE WHEN p ? 'cidade' THEN nullif(trim(p ->> 'cidade'), '') ELSE cidade END,
    fechamento_dia = coalesce((p ->> 'fechamento_dia')::smallint, fechamento_dia),
    conta_valor    = coalesce((p ->> 'conta_valor')::numeric, conta_valor),
    area_comum_pct = coalesce((p ->> 'area_comum_pct')::numeric, area_comum_pct)
  WHERE id = p_condominio;
  IF NOT FOUND THEN RAISE EXCEPTION 'Condomínio não encontrado.' USING ERRCODE = 'P0002'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.excluir_condominio(p_condominio uuid, p_confirmacao text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_nome text;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor pode excluir condomínios.' USING ERRCODE = '42501';
  END IF;
  SELECT nome INTO v_nome FROM public.condominios WHERE id = p_condominio;
  IF v_nome IS NULL THEN RAISE EXCEPTION 'Condomínio não encontrado.' USING ERRCODE = 'P0002'; END IF;
  IF lower(trim(coalesce(p_confirmacao, ''))) <> lower(trim(v_nome)) THEN
    RAISE EXCEPTION 'Digite o nome exato do condomínio para confirmar.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.condominios WHERE id = p_condominio;   -- o resto vai em cascata
END;
$$;

-- ---------------------------------------------------------------------------
-- Unidades
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.salvar_unidade(
  p_condominio uuid, p_unidade uuid, p_codigo text, p_andar integer DEFAULT NULL, p_moradores integer DEFAULT 1
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_cod text := trim(coalesce(p_codigo, ''));
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Sem permissão para editar unidades.' USING ERRCODE = '42501';
  END IF;
  IF v_cod = '' OR length(v_cod) > 20 THEN RAISE EXCEPTION 'Número da unidade inválido.' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_moradores, 1) NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'Moradores: de 1 a 30.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.unidades WHERE condominio_id = p_condominio AND codigo = v_cod AND id IS DISTINCT FROM p_unidade) THEN
    RAISE EXCEPTION 'Já existe a unidade %.', v_cod USING ERRCODE = '23505';
  END IF;
  IF p_unidade IS NULL THEN
    INSERT INTO public.unidades (condominio_id, codigo, andar, moradores)
    VALUES (p_condominio, v_cod, p_andar, coalesce(p_moradores, 1)) RETURNING id INTO v_id;
  ELSE
    UPDATE public.unidades SET codigo = v_cod, andar = p_andar, moradores = coalesce(p_moradores, 1)
    WHERE id = p_unidade AND condominio_id = p_condominio RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Unidade não encontrada.' USING ERRCODE = 'P0002'; END IF;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.excluir_unidade(p_unidade uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.unidades WHERE id = p_unidade;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Unidade não encontrada ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  -- o sensor da unidade (se houver) fica no condomínio, sem unidade, para ser reaproveitado
  DELETE FROM public.unidades WHERE id = p_unidade;
END;
$$;

-- ---------------------------------------------------------------------------
-- Acessos e convites
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acessos_condominio(p_condominio uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'membros', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'user_id', m.user_id, 'nome', m.nome, 'email', coalesce(m.email, u.email), 'papel', m.papel,
        'unidade_id', m.unidade_id, 'unidade', un.codigo, 'ultimo_acesso', u.last_sign_in_at, 'desde', m.criado_em
      ) ORDER BY m.papel, un.codigo NULLS FIRST, coalesce(m.nome, m.email))
      FROM public.membros m
      LEFT JOIN auth.users u ON u.id = m.user_id
      LEFT JOIN public.unidades un ON un.id = m.unidade_id
      WHERE m.condominio_id = p_condominio), '[]'::jsonb),
    'convites', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'email', c.email, 'papel', c.papel, 'unidade_id', c.unidade_id, 'unidade', un.codigo,
        'expira_em', c.expira_em, 'criado_em', c.criado_em
      ) ORDER BY c.criado_em DESC)
      FROM public.convites c
      LEFT JOIN public.unidades un ON un.id = c.unidade_id
      WHERE c.condominio_id = p_condominio AND c.aceito_em IS NULL AND c.expira_em > now()), '[]'::jsonb)
  );
END;
$$;

-- Cria o convite e devolve o token (uma vez). Síndico convida moradores e
-- outros síndicos (administradora, subsíndico); a equipe convida qualquer um.
CREATE OR REPLACE FUNCTION public.criar_convite(
  p_condominio uuid, p_email text, p_papel public.papel_membro DEFAULT 'morador', p_unidade uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_token text;
  v_cod   text;
  v_nome  text;
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Só o síndico ou a equipe podem convidar.' USING ERRCODE = '42501';
  END IF;
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'E-mail inválido.' USING ERRCODE = '22023'; END IF;
  SELECT nome INTO v_nome FROM public.condominios WHERE id = p_condominio;
  IF p_papel = 'morador' THEN
    SELECT codigo INTO v_cod FROM public.unidades WHERE id = p_unidade AND condominio_id = p_condominio;
    IF v_cod IS NULL THEN RAISE EXCEPTION 'Escolha a unidade do morador.' USING ERRCODE = '22023'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.membros m JOIN auth.users u ON u.id = m.user_id
    WHERE m.condominio_id = p_condominio AND lower(u.email) = v_email
      AND m.papel = p_papel AND m.unidade_id IS NOT DISTINCT FROM (CASE WHEN p_papel = 'morador' THEN p_unidade END)
  ) THEN
    RAISE EXCEPTION 'Este e-mail já tem esse acesso.' USING ERRCODE = '23505';
  END IF;
  -- um convite pendente por e-mail e condomínio: o novo substitui o antigo
  DELETE FROM public.convites WHERE condominio_id = p_condominio AND email = v_email AND aceito_em IS NULL;
  v_token := translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
  INSERT INTO public.convites (condominio_id, unidade_id, papel, email, token_hash, criado_por)
  VALUES (p_condominio, CASE WHEN p_papel = 'morador' THEN p_unidade END, p_papel, v_email,
          encode(extensions.digest(v_token, 'sha256'), 'hex'), (SELECT auth.uid()));
  RETURN jsonb_build_object('token', v_token, 'email', v_email, 'papel', p_papel, 'unidade', v_cod, 'condominio', v_nome);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancelar_convite(p_convite uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.convites WHERE id = p_convite;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Convite não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.convites WHERE id = p_convite;
END;
$$;

CREATE OR REPLACE FUNCTION public.remover_acesso(p_condominio uuid, p_usuario uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501';
  END IF;
  IF p_usuario = (SELECT auth.uid()) THEN
    RAISE EXCEPTION 'Você não pode remover o seu próprio acesso.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.membros WHERE condominio_id = p_condominio AND user_id = p_usuario;
  IF NOT FOUND THEN RAISE EXCEPTION 'Acesso não encontrado.' USING ERRCODE = 'P0002'; END IF;
END;
$$;

-- Usado pela Edge Function "convite" (service_role): aceita e liga o usuário.
CREATE OR REPLACE FUNCTION public.aceitar_convite(p_token text, p_usuario uuid, p_nome text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.convites;
BEGIN
  SELECT * INTO v FROM public.convites
  WHERE token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex') FOR UPDATE;
  IF v.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'convite não encontrado'); END IF;
  IF v.aceito_em IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'este convite já foi usado'); END IF;
  IF v.expira_em < now() THEN RETURN jsonb_build_object('ok', false, 'erro', 'este convite expirou; peça outro'); END IF;
  INSERT INTO public.membros (user_id, condominio_id, papel, unidade_id, nome, email)
  VALUES (p_usuario, v.condominio_id, v.papel, v.unidade_id, nullif(trim(p_nome), ''), v.email)
  ON CONFLICT (user_id, condominio_id) DO UPDATE SET
    -- síndico nunca vira morador por um convite novo
    papel = CASE WHEN public.membros.papel = 'sindico' THEN 'sindico'::public.papel_membro ELSE EXCLUDED.papel END,
    unidade_id = coalesce(EXCLUDED.unidade_id, public.membros.unidade_id),
    nome = coalesce(EXCLUDED.nome, public.membros.nome);
  UPDATE public.convites SET aceito_em = now() WHERE id = v.id;
  RETURN jsonb_build_object('ok', true, 'email', v.email, 'papel', v.papel);
END;
$$;

-- ---------------------------------------------------------------------------
-- Sensores: remover, pareamento, Wi-Fi
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remover_sensor(p_sensor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.sensores WHERE id = p_sensor;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Sensor não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.sensores WHERE id = p_sensor;
END;
$$;

CREATE TABLE public.pareamentos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id     uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  unidade_id        uuid REFERENCES public.unidades(id) ON DELETE CASCADE,
  tipo              text NOT NULL DEFAULT 'unidade' CHECK (tipo IN ('unidade', 'geral')),
  litros_por_pulso  numeric(8,3) NOT NULL DEFAULT 1 CHECK (litros_por_pulso > 0),
  codigo_hash       text NOT NULL,
  criado_por        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  criado_em         timestamptz NOT NULL DEFAULT now(),
  expira_em         timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
  usado_em          timestamptz,
  serial            text,
  CHECK (tipo = 'geral' OR unidade_id IS NOT NULL)
);
CREATE INDEX pareamentos_codigo ON public.pareamentos (codigo_hash) WHERE usado_em IS NULL;
ALTER TABLE public.pareamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pareamentos FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pareamentos TO service_role;

-- Código de 6 dígitos para parear um ESP32 com uma unidade (ou o medidor geral).
CREATE OR REPLACE FUNCTION public.gerar_codigo_pareamento(
  p_condominio uuid, p_unidade uuid DEFAULT NULL, p_tipo text DEFAULT 'unidade', p_litros_por_pulso numeric DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_codigo text; v_exp timestamptz; v_lpp numeric; v_tentativa int := 0;
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Sem permissão para adicionar sensores.' USING ERRCODE = '42501';
  END IF;
  IF p_tipo NOT IN ('unidade', 'geral') THEN RAISE EXCEPTION 'Tipo de sensor inválido.' USING ERRCODE = '22023'; END IF;
  IF p_tipo = 'unidade' AND NOT EXISTS (SELECT 1 FROM public.unidades WHERE id = p_unidade AND condominio_id = p_condominio) THEN
    RAISE EXCEPTION 'Escolha a unidade do sensor.' USING ERRCODE = '22023';
  END IF;
  v_lpp := coalesce(p_litros_por_pulso, CASE WHEN p_tipo = 'geral' THEN 10 ELSE 1 END);
  IF v_lpp <= 0 THEN RAISE EXCEPTION 'Litros por pulso deve ser maior que zero.' USING ERRCODE = '22023'; END IF;

  -- código anterior para o mesmo lugar deixa de valer
  UPDATE public.pareamentos SET expira_em = now()
  WHERE condominio_id = p_condominio AND usado_em IS NULL AND expira_em > now()
    AND tipo = p_tipo AND unidade_id IS NOT DISTINCT FROM (CASE WHEN p_tipo = 'unidade' THEN p_unidade END);

  LOOP
    v_tentativa := v_tentativa + 1;
    v_codigo := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.pareamentos
      WHERE codigo_hash = encode(extensions.digest(v_codigo, 'sha256'), 'hex') AND usado_em IS NULL AND expira_em > now());
    IF v_tentativa > 20 THEN RAISE EXCEPTION 'Tente de novo.'; END IF;
  END LOOP;

  INSERT INTO public.pareamentos (condominio_id, unidade_id, tipo, litros_por_pulso, codigo_hash, criado_por)
  VALUES (p_condominio, CASE WHEN p_tipo = 'unidade' THEN p_unidade END, p_tipo, v_lpp,
          encode(extensions.digest(v_codigo, 'sha256'), 'hex'), (SELECT auth.uid()))
  RETURNING expira_em INTO v_exp;
  RETURN jsonb_build_object('codigo', v_codigo, 'expira_em', v_exp);
END;
$$;

-- Chamado pela Lambda do Fleet Provisioning (service_role). Cria o sensor ou,
-- se a unidade já tinha um, troca a placa mantendo o histórico.
CREATE OR REPLACE FUNCTION public.parear_dispositivo(p_codigo text, p_mac text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mac    text := upper(regexp_replace(coalesce(p_mac, ''), '[^0-9A-Fa-f]', '', 'g'));
  v_serial text;
  v_p      public.pareamentos;
  v_atual  uuid;   -- sensor que já existe com este serial
  v_lugar  uuid;   -- sensor que já ocupa a unidade (ou o geral)
  v_id     uuid;
BEGIN
  IF length(v_mac) <> 12 THEN RETURN jsonb_build_object('ok', false, 'erro', 'MAC inválido'); END IF;
  IF coalesce(p_codigo, '') !~ '^[0-9]{6}$' THEN RETURN jsonb_build_object('ok', false, 'erro', 'código inválido'); END IF;
  v_serial := 'HM-' || v_mac;

  SELECT * INTO v_p FROM public.pareamentos
  WHERE codigo_hash = encode(extensions.digest(p_codigo, 'sha256'), 'hex') AND usado_em IS NULL AND expira_em > now()
  ORDER BY criado_em DESC LIMIT 1 FOR UPDATE;
  IF v_p.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'código não encontrado ou vencido'); END IF;

  SELECT id INTO v_atual FROM public.sensores WHERE serial = v_serial;
  IF v_p.tipo = 'unidade' THEN
    SELECT id INTO v_lugar FROM public.sensores WHERE unidade_id = v_p.unidade_id;
  ELSE
    SELECT id INTO v_lugar FROM public.sensores WHERE condominio_id = v_p.condominio_id AND tipo = 'geral' ORDER BY criado_em LIMIT 1;
  END IF;

  IF v_atual IS NOT NULL AND v_lugar IS NOT NULL AND v_atual <> v_lugar THEN
    -- a placa estava em outro lugar: libera o lugar antigo dela
    UPDATE public.sensores SET unidade_id = NULL WHERE id = v_atual;
    v_id := v_lugar;
    DELETE FROM public.sensores WHERE id = v_atual;
    UPDATE public.sensores SET serial = v_serial, litros_por_pulso = v_p.litros_por_pulso,
      ultimo_contato = NULL, firmware = NULL WHERE id = v_id;
  ELSIF v_atual IS NOT NULL THEN
    v_id := v_atual;
    UPDATE public.sensores SET condominio_id = v_p.condominio_id, unidade_id = v_p.unidade_id, tipo = v_p.tipo,
      litros_por_pulso = v_p.litros_por_pulso WHERE id = v_id;
  ELSIF v_lugar IS NOT NULL THEN
    v_id := v_lugar;   -- troca de placa: mesmo sensor, histórico preservado
    UPDATE public.sensores SET serial = v_serial, litros_por_pulso = v_p.litros_por_pulso,
      ultimo_contato = NULL, firmware = NULL WHERE id = v_id;
  ELSE
    INSERT INTO public.sensores (condominio_id, unidade_id, tipo, serial, local, litros_por_pulso)
    SELECT v_p.condominio_id, v_p.unidade_id, v_p.tipo, v_serial,
           CASE WHEN v_p.tipo = 'geral' THEN 'Entrada do prédio' WHEN u.andar IS NOT NULL THEN u.andar || 'º andar' END,
           v_p.litros_por_pulso
    FROM (SELECT 1) x LEFT JOIN public.unidades u ON u.id = v_p.unidade_id
    RETURNING id INTO v_id;
  END IF;

  UPDATE public.pareamentos SET usado_em = now(), serial = v_serial WHERE id = v_p.id;
  RETURN jsonb_build_object('ok', true, 'serial', v_serial, 'sensor_id', v_id);
END;
$$;

CREATE TABLE public.sensor_config (
  sensor_id     uuid PRIMARY KEY REFERENCES public.sensores(id) ON DELETE CASCADE,
  versao        integer NOT NULL DEFAULT 0,
  wifi_ssid     text,
  wifi_senha    text,            -- só até o aparelho confirmar; depois vira NULL
  pedido_em     timestamptz,
  pedido_por    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  entregue_em   timestamptz,
  resultado     text,            -- 'ok' | 'falhou' | NULL (aguardando)
  resultado_em  timestamptz
);
ALTER TABLE public.sensor_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sensor_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.sensor_config TO service_role;
-- o painel lê o estado, nunca a senha
GRANT SELECT (sensor_id, versao, wifi_ssid, pedido_em, entregue_em, resultado, resultado_em) ON public.sensor_config TO authenticated;
CREATE POLICY "síndico vê a config do sensor" ON public.sensor_config FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.sensores s WHERE s.id = sensor_id AND privado.sou_sindico(s.condominio_id)));

CREATE OR REPLACE FUNCTION public.alterar_wifi(p_sensor uuid, p_ssid text, p_senha text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid; v_versao int;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.sensores WHERE id = p_sensor;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Sensor não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(p_ssid, '')) NOT BETWEEN 1 AND 32 THEN RAISE EXCEPTION 'Nome da rede: de 1 a 32 caracteres.' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_senha, '')) <> 0 AND length(p_senha) NOT BETWEEN 8 AND 63 THEN
    RAISE EXCEPTION 'Senha do Wi-Fi: de 8 a 63 caracteres (ou vazia, para rede aberta).' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.sensor_config (sensor_id, versao, wifi_ssid, wifi_senha, pedido_em, pedido_por)
  VALUES (p_sensor, 1, p_ssid, coalesce(p_senha, ''), now(), (SELECT auth.uid()))
  ON CONFLICT (sensor_id) DO UPDATE SET
    versao = public.sensor_config.versao + 1, wifi_ssid = EXCLUDED.wifi_ssid, wifi_senha = EXCLUDED.wifi_senha,
    pedido_em = now(), pedido_por = EXCLUDED.pedido_por, entregue_em = NULL, resultado = NULL, resultado_em = NULL
  RETURNING versao INTO v_versao;
  RETURN jsonb_build_object('versao', v_versao);
END;
$$;

-- AWS IoT: agora também recebe a versão de config que o aparelho aplicou e
-- devolve a config pendente (a Lambda publica no tópico do aparelho).
DROP FUNCTION public.registrar_pulsos_iot(text, jsonb, integer, integer, text);
CREATE FUNCTION public.registrar_pulsos_iot(
  p_serial text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL,
  p_config_versao integer DEFAULT NULL, p_wifi_resultado text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_r jsonb; v_cfg public.sensor_config;
BEGIN
  SELECT id INTO v_id FROM public.sensores WHERE serial = p_serial;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'serial não cadastrado');
  END IF;
  v_r := privado.gravar_leituras(v_id, p_leituras, p_rssi, p_bateria, p_firmware);

  SELECT * INTO v_cfg FROM public.sensor_config WHERE sensor_id = v_id FOR UPDATE;
  IF v_cfg.sensor_id IS NOT NULL AND v_cfg.versao > 0 THEN
    IF coalesce(p_config_versao, 0) >= v_cfg.versao THEN
      -- o aparelho já tentou esta versão: registra o resultado e apaga a senha
      IF v_cfg.resultado IS NULL THEN
        UPDATE public.sensor_config SET
          entregue_em = coalesce(entregue_em, now()),
          resultado = CASE WHEN p_wifi_resultado = 'falhou' THEN 'falhou' ELSE 'ok' END,
          resultado_em = now(), wifi_senha = NULL
        WHERE sensor_id = v_id;
      END IF;
    ELSIF v_cfg.wifi_senha IS NOT NULL THEN
      UPDATE public.sensor_config SET entregue_em = coalesce(entregue_em, now()) WHERE sensor_id = v_id;
      v_r := v_r || jsonb_build_object('config', jsonb_build_object(
        'versao', v_cfg.versao, 'wifi_ssid', v_cfg.wifi_ssid, 'wifi_senha', v_cfg.wifi_senha));
    END IF;
  END IF;
  RETURN v_r;
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos_iot(text, jsonb, integer, integer, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos_iot(text, jsonb, integer, integer, text, integer, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Permissões das funções
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION
  public.atualizar_condominio(uuid, jsonb), public.excluir_condominio(uuid, text),
  public.salvar_unidade(uuid, uuid, text, integer, integer), public.excluir_unidade(uuid),
  public.acessos_condominio(uuid), public.criar_convite(uuid, text, public.papel_membro, uuid),
  public.cancelar_convite(uuid), public.remover_acesso(uuid, uuid), public.remover_sensor(uuid),
  public.gerar_codigo_pareamento(uuid, uuid, text, numeric), public.alterar_wifi(uuid, text, text),
  public.aceitar_convite(text, uuid, text), public.parear_dispositivo(text, text)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.atualizar_condominio(uuid, jsonb), public.excluir_condominio(uuid, text),
  public.salvar_unidade(uuid, uuid, text, integer, integer), public.excluir_unidade(uuid),
  public.acessos_condominio(uuid), public.criar_convite(uuid, text, public.papel_membro, uuid),
  public.cancelar_convite(uuid), public.remover_acesso(uuid, uuid), public.remover_sensor(uuid),
  public.gerar_codigo_pareamento(uuid, uuid, text, numeric), public.alterar_wifi(uuid, text, text)
TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.aceitar_convite(text, uuid, text), public.parear_dispositivo(text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.aceitar_convite(text, uuid, text), public.parear_dispositivo(text, text) TO service_role;

-- o painel acompanha a config de Wi-Fi em tempo real
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sensor_config;
  END IF;
END $$;
