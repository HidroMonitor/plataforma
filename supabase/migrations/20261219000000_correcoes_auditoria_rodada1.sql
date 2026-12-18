-- ============================================================================
-- Correções da auditoria, rodada 1 (18/12/2026) — auditoria/rodada-2026-12-18-v1
--
--  HM03  fim de mandato: membros.valido_ate; síndico novo convidado por síndico nasce com 2 anos
--  HM05  acesso da equipe por chamado (acessos_suporte) — desligado por padrão (equipe.acesso_total = true)
--  HM06  desativar sensor sem apagar histórico (sensores.ativo); remover_sensor com histórico só desativa
--  HM07  pareamento não move mais o sensor (e o histórico) para outra unidade ou condomínio
--  HM13  leitura rejeitada fica guardada com motivo (leituras_rejeitadas); tipos validados no banco
--  HM14  ciclo fechado gravado (ciclos_fechados) e leitura tardia registrada (ajustes_ciclo)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- HM13 · leituras rejeitadas
-- ---------------------------------------------------------------------------
CREATE TABLE public.leituras_rejeitadas (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sensor_id    uuid NOT NULL REFERENCES public.sensores(id) ON DELETE CASCADE,
  recebido_em  timestamptz NOT NULL DEFAULT now(),
  motivo       text NOT NULL,
  bruto        jsonb NOT NULL
);
CREATE INDEX leituras_rejeitadas_sensor_idx ON public.leituras_rejeitadas (sensor_id, recebido_em DESC);

-- ---------------------------------------------------------------------------
-- HM14 · ciclo fechado e ajustes
-- ---------------------------------------------------------------------------
CREATE TABLE public.ciclos_fechados (
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  inicio         date NOT NULL,
  fim            date NOT NULL,
  litros         numeric(14,3) NOT NULL,        -- soma das unidades
  por_unidade    jsonb NOT NULL,                -- { "101": litros, ... }
  fechado_em     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (condominio_id, fim)
);
-- leitura medida dentro de um ciclo que já estava fechado quando chegou
CREATE TABLE public.ajustes_ciclo (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  ciclo_fim      date NOT NULL,
  sensor_id      uuid NOT NULL REFERENCES public.sensores(id) ON DELETE CASCADE,
  inicio         timestamptz NOT NULL,
  litros         numeric(12,3) NOT NULL,
  recebido_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ajustes_ciclo_cond_idx ON public.ajustes_ciclo (condominio_id, ciclo_fim);

-- ---------------------------------------------------------------------------
-- HM05 · acesso da equipe por chamado
-- ---------------------------------------------------------------------------
ALTER TABLE public.equipe ADD COLUMN acesso_total boolean NOT NULL DEFAULT true;  -- false = só com chamado aberto
CREATE TABLE public.acessos_suporte (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  usuario        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  motivo         text NOT NULL CHECK (length(trim(motivo)) >= 5),
  aberto_em      timestamptz NOT NULL DEFAULT now(),
  expira_em      timestamptz NOT NULL,
  encerrado_em   timestamptz
);
CREATE INDEX acessos_suporte_idx ON public.acessos_suporte (usuario, condominio_id);

-- ---------------------------------------------------------------------------
-- HM03 · mandato
-- ---------------------------------------------------------------------------
ALTER TABLE public.membros ADD COLUMN valido_ate timestamptz;   -- NULL = sem prazo
ALTER TABLE public.convites ADD COLUMN valido_ate timestamptz;

-- ---------------------------------------------------------------------------
-- HM06 · sensor ativo
-- ---------------------------------------------------------------------------
ALTER TABLE public.sensores ADD COLUMN ativo boolean NOT NULL DEFAULT true;

-- RLS das tabelas novas
ALTER TABLE public.leituras_rejeitadas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ciclos_fechados     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ajustes_ciclo       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.acessos_suporte     ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.leituras_rejeitadas, public.ciclos_fechados, public.ajustes_ciclo, public.acessos_suporte FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.leituras_rejeitadas, public.ciclos_fechados, public.ajustes_ciclo, public.acessos_suporte TO service_role;
GRANT SELECT ON public.leituras_rejeitadas, public.ciclos_fechados, public.ajustes_ciclo, public.acessos_suporte TO authenticated;

CREATE POLICY "síndico vê rejeitadas" ON public.leituras_rejeitadas FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.sensores s WHERE s.id = sensor_id AND privado.sou_sindico(s.condominio_id)));
CREATE POLICY "síndico vê ciclos" ON public.ciclos_fechados FOR SELECT TO authenticated
  USING (privado.sou_sindico(condominio_id));
CREATE POLICY "síndico vê ajustes" ON public.ajustes_ciclo FOR SELECT TO authenticated
  USING (privado.sou_sindico(condominio_id));
CREATE POLICY "síndico vê acessos do suporte" ON public.acessos_suporte FOR SELECT TO authenticated
  USING (privado.sou_sindico(condominio_id) OR usuario = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- Acesso: equipe só com chamado (se acesso_total = false) e mandato vencido sem acesso
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION privado.equipe_acessa(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.equipe e
    WHERE e.user_id = (SELECT auth.uid())
      AND (e.acesso_total OR EXISTS (
        SELECT 1 FROM public.acessos_suporte a
        WHERE a.usuario = e.user_id AND a.condominio_id = p_condominio
          AND a.encerrado_em IS NULL AND a.expira_em > now()))
  );
$$;

CREATE OR REPLACE FUNCTION privado.sou_sindico(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT privado.equipe_acessa(p_condominio) OR EXISTS (
    SELECT 1 FROM public.membros
    WHERE user_id = (SELECT auth.uid()) AND condominio_id = p_condominio AND papel = 'sindico'
      AND (valido_ate IS NULL OR valido_ate > now())
  );
$$;

CREATE OR REPLACE FUNCTION privado.sou_membro(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT privado.equipe_acessa(p_condominio) OR EXISTS (
    SELECT 1 FROM public.membros
    WHERE user_id = (SELECT auth.uid()) AND condominio_id = p_condominio
      AND (valido_ate IS NULL OR valido_ate > now())
  );
$$;

CREATE OR REPLACE FUNCTION privado.pode_ver_unidade(p_unidade uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.unidades u WHERE u.id = p_unidade AND privado.equipe_acessa(u.condominio_id)
  ) OR EXISTS (
    SELECT 1 FROM public.membros m JOIN public.unidades u ON u.condominio_id = m.condominio_id
    WHERE u.id = p_unidade AND m.user_id = (SELECT auth.uid())
      AND (m.valido_ate IS NULL OR m.valido_ate > now())
      AND (m.papel = 'sindico' OR m.unidade_id = p_unidade)
  );
$$;

REVOKE ALL ON FUNCTION privado.equipe_acessa(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION privado.equipe_acessa(uuid) TO authenticated, service_role;

-- Equipe: abrir e encerrar chamado. A tabela guarda quem, onde, por quê e até quando (nunca dados de consumo).
CREATE OR REPLACE FUNCTION public.abrir_acesso_suporte(p_condominio uuid, p_motivo text, p_horas integer DEFAULT 4)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT privado.eh_equipe() THEN RAISE EXCEPTION 'Só a equipe HidroMonitor.' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.condominios WHERE id = p_condominio) THEN
    RAISE EXCEPTION 'Condomínio não encontrado.' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.acessos_suporte (condominio_id, usuario, motivo, expira_em)
  VALUES (p_condominio, (SELECT auth.uid()), p_motivo, now() + least(greatest(coalesce(p_horas, 4), 1), 24) * interval '1 hour')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
CREATE OR REPLACE FUNCTION public.encerrar_acesso_suporte(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.eh_equipe() THEN RAISE EXCEPTION 'Só a equipe HidroMonitor.' USING ERRCODE = '42501'; END IF;
  UPDATE public.acessos_suporte SET encerrado_em = now()
  WHERE id = p_id AND usuario = (SELECT auth.uid()) AND encerrado_em IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Chamado não encontrado.' USING ERRCODE = 'P0002'; END IF;
END;
$$;

-- Síndico (ou equipe) define até quando outro síndico vale. Só a equipe tira o prazo; ninguém mexe no próprio.
CREATE OR REPLACE FUNCTION public.definir_mandato(p_condominio uuid, p_usuario uuid, p_ate timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501'; END IF;
  IF NOT privado.eh_equipe() THEN
    IF p_usuario = (SELECT auth.uid()) THEN RAISE EXCEPTION 'Você não pode alterar o seu próprio mandato.' USING ERRCODE = '42501'; END IF;
    IF p_ate IS NULL THEN RAISE EXCEPTION 'Só a equipe HidroMonitor pode tirar o prazo do mandato.' USING ERRCODE = '42501'; END IF;
    IF p_ate > now() + interval '2 years' THEN RAISE EXCEPTION 'O mandato pode ir até 2 anos; prazo maior só pela equipe.' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.membros SET valido_ate = p_ate
  WHERE condominio_id = p_condominio AND user_id = p_usuario AND papel = 'sindico';
  IF NOT FOUND THEN RAISE EXCEPTION 'Síndico não encontrado.' USING ERRCODE = 'P0002'; END IF;
END;
$$;

-- Convite de síndico feito por síndico nasce com mandato de 2 anos (a equipe convida sem prazo).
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
      AND (m.valido_ate IS NULL OR m.valido_ate > now())
      AND m.papel = p_papel AND m.unidade_id IS NOT DISTINCT FROM (CASE WHEN p_papel = 'morador' THEN p_unidade END)
  ) THEN
    RAISE EXCEPTION 'Este e-mail já tem esse acesso.' USING ERRCODE = '23505';
  END IF;
  DELETE FROM public.convites WHERE condominio_id = p_condominio AND email = v_email AND aceito_em IS NULL;
  v_token := translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
  INSERT INTO public.convites (condominio_id, unidade_id, papel, email, token_hash, criado_por, valido_ate)
  VALUES (p_condominio, CASE WHEN p_papel = 'morador' THEN p_unidade END, p_papel, v_email,
          encode(extensions.digest(v_token, 'sha256'), 'hex'), (SELECT auth.uid()),
          CASE WHEN p_papel = 'sindico' AND NOT privado.eh_equipe() THEN now() + interval '2 years' END);
  RETURN jsonb_build_object('token', v_token, 'email', v_email, 'papel', p_papel, 'unidade', v_cod, 'condominio', v_nome);
END;
$$;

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
  -- convite de quem já não é síndico (nem equipe) não vale mais
  IF v.criado_por IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.equipe WHERE user_id = v.criado_por)
     AND NOT EXISTS (SELECT 1 FROM public.membros m WHERE m.user_id = v.criado_por AND m.condominio_id = v.condominio_id
                       AND m.papel = 'sindico' AND (m.valido_ate IS NULL OR m.valido_ate > now())) THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'quem criou este convite já não é síndico; peça outro');
  END IF;
  INSERT INTO public.membros (user_id, condominio_id, papel, unidade_id, nome, email, valido_ate)
  VALUES (p_usuario, v.condominio_id, v.papel, v.unidade_id, nullif(trim(p_nome), ''), v.email,
          CASE WHEN v.valido_ate IS NOT NULL THEN now() + interval '2 years' END)
  ON CONFLICT (user_id, condominio_id) DO UPDATE SET
    papel = CASE WHEN public.membros.papel = 'sindico' THEN 'sindico'::public.papel_membro ELSE EXCLUDED.papel END,
    unidade_id = coalesce(EXCLUDED.unidade_id, public.membros.unidade_id),
    nome = coalesce(EXCLUDED.nome, public.membros.nome),
    -- síndico vigente não ganha nem perde prazo por um convite novo; vencido é renovado
    valido_ate = CASE WHEN public.membros.papel = 'sindico' AND (public.membros.valido_ate IS NULL OR public.membros.valido_ate > now())
                      THEN public.membros.valido_ate ELSE EXCLUDED.valido_ate END;
  UPDATE public.convites SET aceito_em = now() WHERE id = v.id;
  RETURN jsonb_build_object('ok', true, 'email', v.email, 'papel', v.papel);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.abrir_acesso_suporte(uuid, text, integer), public.encerrar_acesso_suporte(uuid),
  public.definir_mandato(uuid, uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.abrir_acesso_suporte(uuid, text, integer), public.encerrar_acesso_suporte(uuid),
  public.definir_mandato(uuid, uuid, timestamptz) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.aceitar_convite(text, uuid, text) FROM authenticated;

-- ---------------------------------------------------------------------------
-- HM13 + HM14 + HM06 · gravação das leituras
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION privado.numero_inteiro(j jsonb)
RETURNS bigint LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN jsonb_typeof(j) = 'number' AND (j #>> '{}') ~ '^-?[0-9]{1,15}$' THEN (j #>> '{}')::bigint END $$;

CREATE OR REPLACE FUNCTION privado.instante(p text)
RETURNS timestamptz LANGUAGE plpgsql STABLE
AS $$ BEGIN IF p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]' THEN RETURN NULL; END IF; RETURN p::timestamptz; EXCEPTION WHEN others THEN RETURN NULL; END $$;

CREATE OR REPLACE FUNCTION privado.gravar_leituras(
  p_sensor uuid, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_lpp    numeric;
  v_ativo  boolean;
  v_cond   uuid;
  v_fuso   text;
  v_novas  integer := 0;
  v_rej    integer := 0;
  v_total  integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_sensor::text));   -- envios do mesmo sensor entram um de cada vez
  SELECT s.litros_por_pulso, s.ativo, s.condominio_id, c.fuso INTO v_lpp, v_ativo, v_cond, v_fuso
  FROM public.sensores s JOIN public.condominios c ON c.id = s.condominio_id WHERE s.id = p_sensor;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'sensor inválido');
  END IF;
  IF NOT v_ativo THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'sensor desativado');
  END IF;
  IF jsonb_typeof(p_leituras) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'leituras deve ser uma lista');
  END IF;
  v_total := jsonb_array_length(p_leituras);
  IF v_total > 240 THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'no máximo 240 leituras por envio');
  END IF;

  WITH entrada AS (
    SELECT e AS bruto,
           privado.instante(e->>'inicio') AS inicio,
           CASE WHEN e->'segundos' IS NULL THEN 60 ELSE privado.numero_inteiro(e->'segundos') END AS segundos,
           privado.numero_inteiro(e->'pulsos') AS pulsos
    FROM jsonb_array_elements(p_leituras) e
  ), avaliada AS (
    SELECT avaliada_base.*, CASE
        WHEN inicio IS NULL THEN 'início inválido'
        WHEN pulsos IS NULL THEN 'pulsos não é número inteiro'
        WHEN pulsos NOT BETWEEN 0 AND 100000 THEN 'pulsos fora da faixa'
        WHEN segundos IS NULL OR segundos NOT BETWEEN 1 AND 3600 THEN 'segundos fora da faixa'
        WHEN inicio > now() + interval '5 minutes' THEN 'início no futuro'
        WHEN inicio < now() - interval '7 days' THEN 'mais de 7 dias de atraso'
        WHEN EXISTS (SELECT 1 FROM public.leituras l WHERE l.sensor_id = p_sensor AND l.inicio = avaliada_base.inicio
                       AND l.pulsos <> avaliada_base.pulsos) THEN 'mesmo início com valor diferente'
        WHEN EXISTS (SELECT 1 FROM public.leituras l WHERE l.sensor_id = p_sensor AND l.inicio <> avaliada_base.inicio
                       AND l.inicio > avaliada_base.inicio - interval '1 hour'
                       AND l.inicio < avaliada_base.inicio + avaliada_base.segundos * interval '1 second'
                       AND l.inicio + l.segundos * interval '1 second' > avaliada_base.inicio) THEN 'janela sobreposta a outra leitura'
      END AS motivo
    FROM entrada avaliada_base
  ), ordenada AS (
    SELECT a.*, lag(a.inicio) OVER w AS ini_ant, lag(a.segundos) OVER w AS seg_ant, lag(a.pulsos) OVER w AS pul_ant
    FROM avaliada a WHERE a.motivo IS NULL
    WINDOW w AS (ORDER BY a.inicio, a.pulsos)
  ), final AS (
    SELECT o.*, CASE
        WHEN o.ini_ant = o.inicio AND o.pul_ant = o.pulsos THEN 'repetida'
        WHEN o.ini_ant = o.inicio THEN 'mesmo início com valor diferente no mesmo envio'
        WHEN o.ini_ant + o.seg_ant * interval '1 second' > o.inicio THEN 'janela sobreposta no mesmo envio'
      END AS motivo2
    FROM ordenada o
  ), recusadas AS (
    SELECT bruto, motivo FROM avaliada WHERE motivo IS NOT NULL
    UNION ALL
    SELECT bruto, motivo2 FROM final WHERE motivo2 IS NOT NULL AND motivo2 <> 'repetida'
  ), rejeitadas AS (
    INSERT INTO public.leituras_rejeitadas (sensor_id, motivo, bruto)
    SELECT p_sensor, motivo, to_jsonb(left(bruto::text, 500)) FROM recusadas LIMIT 20
    RETURNING 1
  ), novas AS (
    INSERT INTO public.leituras (sensor_id, inicio, segundos, pulsos, litros)
    SELECT p_sensor, inicio, segundos::integer, pulsos::integer, pulsos * v_lpp FROM final
    WHERE motivo2 IS NULL OR motivo2 = 'repetida'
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
  ), ajustes AS (
    INSERT INTO public.ajustes_ciclo (condominio_id, ciclo_fim, sensor_id, inicio, litros)
    SELECT v_cond, cf.fim, p_sensor, n.inicio, n.litros
    FROM novas n JOIN public.ciclos_fechados cf
      ON cf.condominio_id = v_cond AND (n.inicio AT TIME ZONE v_fuso)::date BETWEEN cf.inicio AND cf.fim
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM novas), (SELECT count(*) FROM recusadas) INTO v_novas, v_rej;

  UPDATE public.sensores SET
    ultimo_contato = now(),
    ultimo_rssi    = coalesce(p_rssi, ultimo_rssi),
    bateria        = CASE WHEN p_bateria IS NULL THEN bateria ELSE least(100, greatest(0, p_bateria)) END,
    firmware       = coalesce(left(p_firmware, 40), firmware)
  WHERE id = p_sensor;

  UPDATE public.alertas SET status = 'resolvido', resolvido_em = now(), atualizado_em = now()
  WHERE sensor_id = p_sensor AND tipo = 'offline' AND status <> 'resolvido';

  RETURN jsonb_build_object('ok', true, 'recebidas', v_total, 'novas', v_novas, 'rejeitadas', v_rej);
END;
$$;

-- sensor desativado não gera alerta de "sem sinal"
DO $$
DECLARE v_def text; v_novo text;
BEGIN
  v_def := pg_get_functiondef('public.avaliar_alertas(timestamptz)'::regprocedure);
  v_novo := replace(v_def, 'AND coalesce(s.ultimo_contato, s.criado_em) < p_agora', 'AND s.ativo AND coalesce(s.ultimo_contato, s.criado_em) < p_agora');
  IF v_novo = v_def THEN RAISE EXCEPTION 'avaliar_alertas mudou: ajustar o filtro de sensor ativo'; END IF;
  -- HM15: com sensor de unidade sem sinal, a soma das unidades está incompleta e "perda" seria alarme falso
  v_def := v_novo;
  v_novo := replace(v_def, 'IF v_geral >= 100 AND (v_geral - v_soma)',
    'IF v_geral >= 100 AND NOT EXISTS (SELECT 1 FROM public.sensores so WHERE so.condominio_id = c.id AND so.tipo = ''unidade'' AND so.ativo AND coalesce(so.ultimo_contato, so.criado_em) < p_agora - v_sinal * interval ''1 hour'') AND (v_geral - v_soma)');
  IF v_novo = v_def THEN RAISE EXCEPTION 'avaliar_alertas mudou: ajustar o filtro de perda'; END IF;
  EXECUTE v_novo;
  -- HM15: vazamento só fecha com hora medida igual a zero (hora sem dado não é zero)
  v_def := pg_get_functiondef('privado.encerrar_alertas(timestamptz)'::regprocedure);
  v_novo := replace(v_def, 'WHERE coalesce((SELECT ch.litros FROM public.consumo_hora ch WHERE ch.sensor_id = s.id AND ch.hora = h.hora), 0) = 0',
    'WHERE (SELECT ch.litros FROM public.consumo_hora ch WHERE ch.sensor_id = s.id AND ch.hora = h.hora) = 0');
  IF v_novo = v_def THEN RAISE EXCEPTION 'encerrar_alertas mudou: ajustar o fechamento de vazamento'; END IF;
  EXECUTE v_novo;
END $$;

-- ---------------------------------------------------------------------------
-- HM14 · fechamento do ciclo (roda no ciclo agendado, a cada 10 min; só grava uma vez por ciclo)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION privado.dia_de_fechamento(p_mes date, p_dia integer)
RETURNS date LANGUAGE sql IMMUTABLE
AS $$ SELECT p_mes + (least(p_dia, extract(day FROM (date_trunc('month', p_mes) + interval '1 month - 1 day'))::int) - 1) $$;

CREATE OR REPLACE FUNCTION privado.fechar_ciclos(p_agora timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record; v_hoje date; v_mes date; v_fim date; v_ini date; v_n int := 0; v_k int;
BEGIN
  FOR c IN SELECT id, fuso, fechamento_dia FROM public.condominios LOOP
    v_hoje := (p_agora AT TIME ZONE c.fuso)::date;
    v_mes  := date_trunc('month', v_hoje)::date;
    v_fim  := privado.dia_de_fechamento(v_mes, c.fechamento_dia);
    IF v_fim >= v_hoje THEN   -- o ciclo deste mês ainda não acabou: fecha o do mês anterior
      v_mes := (v_mes - interval '1 month')::date;
      v_fim := privado.dia_de_fechamento(v_mes, c.fechamento_dia);
    END IF;
    v_ini := privado.dia_de_fechamento((v_mes - interval '1 month')::date, c.fechamento_dia) + 1;
    -- já fechado (ou sobreposto a um ciclo antigo, se o dia de fechamento mudou) ou sem nenhum consumo: pula
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.ciclos_fechados f WHERE f.condominio_id = c.id AND f.inicio <= v_fim AND f.fim >= v_ini);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.consumo_hora ch JOIN public.sensores s ON s.id = ch.sensor_id
                              WHERE s.condominio_id = c.id AND (ch.hora AT TIME ZONE c.fuso)::date BETWEEN v_ini AND v_fim);
    INSERT INTO public.ciclos_fechados (condominio_id, inicio, fim, litros, por_unidade)
    SELECT c.id, v_ini, v_fim,
           coalesce(sum(x.litros) FILTER (WHERE x.codigo IS NOT NULL), 0),
           coalesce(jsonb_object_agg(x.codigo, x.litros) FILTER (WHERE x.codigo IS NOT NULL), '{}'::jsonb)
    FROM (
      SELECT u.codigo, sum(ch.litros) AS litros
      FROM public.sensores s
      LEFT JOIN public.unidades u ON u.id = s.unidade_id
      JOIN public.consumo_hora ch ON ch.sensor_id = s.id
        AND (ch.hora AT TIME ZONE c.fuso)::date BETWEEN v_ini AND v_fim
      WHERE s.condominio_id = c.id
      GROUP BY u.codigo
    ) x
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_k = ROW_COUNT; v_n := v_n + v_k;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION privado.fechar_ciclos(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION privado.fechar_ciclos(timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.rodar_ciclo_alertas()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_url text; v_segredo text;
BEGIN
  BEGIN
    PERFORM privado.fechar_ciclos();
    DELETE FROM public.leituras_rejeitadas WHERE recebido_em < now() - interval '90 days';
  EXCEPTION WHEN others THEN
    RAISE WARNING 'fechar_ciclos falhou: %', SQLERRM;   -- não pode derrubar os alertas
  END;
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

-- ---------------------------------------------------------------------------
-- HM06 · remover sensor: com histórico só desativa (apaga a chave, guarda as leituras)
-- ---------------------------------------------------------------------------
DROP FUNCTION public.remover_sensor(uuid);
CREATE FUNCTION public.remover_sensor(p_sensor uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.sensores WHERE id = p_sensor;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'Sensor não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.leituras WHERE sensor_id = p_sensor)
     OR EXISTS (SELECT 1 FROM public.consumo_hora WHERE sensor_id = p_sensor) THEN
    UPDATE public.sensores SET ativo = false WHERE id = p_sensor;
    DELETE FROM public.sensor_chaves WHERE sensor_id = p_sensor;
    UPDATE public.sensor_config SET wifi_senha = NULL, versao = 0 WHERE sensor_id = p_sensor;   -- nada pendente para um aparelho desativado
    UPDATE public.alertas SET status = 'resolvido', resolvido_em = now(), atualizado_em = now(),
      dados = dados || jsonb_build_object('fechado_por', 'sistema', 'motivo', 'sensor desativado')
    WHERE sensor_id = p_sensor AND status <> 'resolvido';
    RETURN jsonb_build_object('desativado', true);
  END IF;
  DELETE FROM public.sensores WHERE id = p_sensor;
  RETURN jsonb_build_object('removido', true);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.remover_sensor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remover_sensor(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- HM07 · pareamento: a placa nunca leva o sensor (e o histórico) para outro lugar
--   * mesma placa, mesmo lugar: atualiza
--   * placa nova num lugar que já tem sensor: troca de placa (mesmo sensor, histórico fica, reativa)
--   * placa que já tem sensor em outro lugar: recusa; se o sensor antigo está desativado, ele é arquivado
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parear_dispositivo(p_codigo text, p_mac text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mac    text := upper(regexp_replace(coalesce(p_mac, ''), '[^0-9A-Fa-f]', '', 'g'));
  v_serial text;
  v_p      public.pareamentos;
  v_atual  public.sensores;   -- sensor que já existe com este serial
  v_lugar  uuid;              -- sensor que já ocupa a unidade (ou o geral)
  v_id     uuid;
BEGIN
  IF length(v_mac) <> 12 THEN RETURN jsonb_build_object('ok', false, 'erro', 'MAC inválido'); END IF;
  IF coalesce(p_codigo, '') !~ '^[0-9]{6}$' THEN RETURN jsonb_build_object('ok', false, 'erro', 'código inválido'); END IF;
  v_serial := 'HM-' || v_mac;

  SELECT * INTO v_p FROM public.pareamentos
  WHERE codigo_hash = encode(extensions.digest(p_codigo, 'sha256'), 'hex') AND usado_em IS NULL AND expira_em > now()
  ORDER BY criado_em DESC LIMIT 1 FOR UPDATE;
  IF v_p.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'erro', 'código não encontrado ou vencido'); END IF;

  SELECT * INTO v_atual FROM public.sensores WHERE serial = v_serial;
  IF v_p.tipo = 'unidade' THEN
    SELECT id INTO v_lugar FROM public.sensores WHERE unidade_id = v_p.unidade_id;
  ELSE
    SELECT id INTO v_lugar FROM public.sensores WHERE condominio_id = v_p.condominio_id AND tipo = 'geral' ORDER BY criado_em LIMIT 1;
  END IF;

  IF v_atual.id IS NOT NULL AND v_atual.id IS DISTINCT FROM v_lugar THEN
    IF v_atual.ativo THEN
      RETURN jsonb_build_object('ok', false, 'erro', 'esta placa já está pareada em outro lugar; remova o sensor antigo antes');
    END IF;
    -- sensor antigo já desativado: guarda o histórico com outro nome e libera o serial
    UPDATE public.sensores SET serial = left(serial, 27) || '_old_' || left(id::text, 8) WHERE id = v_atual.id;
  END IF;

  IF v_lugar IS NOT NULL THEN
    v_id := v_lugar;   -- troca de placa (ou a mesma): mesmo sensor, histórico preservado
    UPDATE public.sensores SET serial = v_serial, litros_por_pulso = v_p.litros_por_pulso, ativo = true,
      ultimo_contato = CASE WHEN v_atual.id = v_lugar THEN ultimo_contato ELSE NULL END,
      firmware = CASE WHEN v_atual.id = v_lugar THEN firmware ELSE NULL END
    WHERE id = v_id;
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

-- ---------------------------------------------------------------------------
-- HM07 · excluir unidade: o sensor não pode ficar sem unidade (sensores_check). Sem histórico ele sai junto;
-- com histórico a unidade fica (desative o sensor e mantenha a unidade, ou peça à equipe).
-- ---------------------------------------------------------------------------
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
  IF EXISTS (SELECT 1 FROM public.leituras l JOIN public.sensores s ON s.id = l.sensor_id WHERE s.unidade_id = p_unidade)
     OR EXISTS (SELECT 1 FROM public.consumo_hora ch JOIN public.sensores s ON s.id = ch.sensor_id WHERE s.unidade_id = p_unidade) THEN
    RAISE EXCEPTION 'Esta unidade tem histórico de consumo e não pode ser excluída.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.sensores WHERE unidade_id = p_unidade;
  DELETE FROM public.unidades WHERE id = p_unidade;
END;
$$;

-- ---------------------------------------------------------------------------
-- HM06 · caminho legado por serial: só devolve a config de Wi-Fi se o envio foi aceito
-- ---------------------------------------------------------------------------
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
  IF coalesce((v_r ->> 'ok')::boolean, false) THEN
    v_cfg := privado.config_do_envio(v_id, p_config_versao, p_wifi_resultado);
    IF v_cfg IS NOT NULL THEN v_r := v_r || jsonb_build_object('config', v_cfg); END IF;
  END IF;
  RETURN v_r;
END;
$$;

-- ---------------------------------------------------------------------------
-- HM05 · excluir condomínio exige acesso ao condomínio (chamado aberto, se acesso_total = false)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.excluir_condominio(p_condominio uuid, p_confirmacao text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_nome text;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor pode excluir condomínios.' USING ERRCODE = '42501';
  END IF;
  IF NOT privado.equipe_acessa(p_condominio) THEN
    RAISE EXCEPTION 'Abra um chamado de suporte para este condomínio antes de excluí-lo.' USING ERRCODE = '42501';
  END IF;
  SELECT nome INTO v_nome FROM public.condominios WHERE id = p_condominio;
  IF v_nome IS NULL THEN RAISE EXCEPTION 'Condomínio não encontrado.' USING ERRCODE = 'P0002'; END IF;
  IF lower(trim(coalesce(p_confirmacao, ''))) <> lower(trim(v_nome)) THEN
    RAISE EXCEPTION 'Digite o nome exato do condomínio para confirmar.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.condominios WHERE id = p_condominio;
END;
$$;

-- ---------------------------------------------------------------------------
-- HM03/HM05 · as APIs da Vercel (service_role) perguntam ao banco quem pode administrar,
-- em vez de ler membros e equipe por conta própria (assim valem mandato e chamado).
--   p_modo: 'sindico' (síndico vigente) · 'equipe' (equipe com acesso ao condomínio) · 'qualquer'
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pode_administrar(p_usuario uuid, p_condominio uuid, p_modo text DEFAULT 'sindico')
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT (p_modo IN ('equipe', 'qualquer') AND EXISTS (
            SELECT 1 FROM public.equipe e
            WHERE e.user_id = p_usuario
              AND (e.acesso_total OR EXISTS (
                SELECT 1 FROM public.acessos_suporte a
                WHERE a.usuario = e.user_id AND a.condominio_id = p_condominio AND a.encerrado_em IS NULL AND a.expira_em > now()))))
      OR (p_modo IN ('sindico', 'qualquer') AND EXISTS (
            SELECT 1 FROM public.membros m
            WHERE m.user_id = p_usuario AND m.condominio_id = p_condominio AND m.papel = 'sindico'
              AND (m.valido_ate IS NULL OR m.valido_ate > now())));
$$;
REVOKE ALL ON FUNCTION public.pode_administrar(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pode_administrar(uuid, uuid, text) TO service_role;
