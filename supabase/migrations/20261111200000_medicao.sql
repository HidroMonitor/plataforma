-- ============================================================================
-- Medição individual: condomínios, unidades, sensores, leituras e alertas
--
-- Quem vê o quê (RLS):
--   * equipe HidroMonitor (tabela `equipe`): tudo, para cadastrar e dar suporte
--   * síndico: tudo do próprio condomínio
--   * morador: a própria unidade, o próprio sensor, os próprios alertas e
--     números agregados do prédio (sem identificar vizinhos)
--
-- Os sensores (ESP32) nunca falam direto com o banco: enviam para /api/pulsos,
-- que roda com a chave de serviço e chama registrar_pulsos(), onde a chave do
-- aparelho é conferida. Nenhuma permissão aqui é dada ao papel `anon`.
--
-- Tabela antiga `readings` (app anterior) não é tocada.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------------
CREATE TYPE public.papel_membro     AS ENUM ('sindico', 'morador');
CREATE TYPE public.tipo_alerta      AS ENUM ('vazamento', 'acima', 'offline', 'perda');
CREATE TYPE public.status_alerta    AS ENUM ('aberto', 'reconhecido', 'resolvido');
CREATE TYPE public.gravidade_alerta AS ENUM ('critico', 'aviso');

-- ---------------------------------------------------------------------------
-- Cadastro
-- ---------------------------------------------------------------------------
CREATE TABLE public.condominios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome            text NOT NULL CHECK (length(trim(nome)) > 0),
  endereco        text,
  cidade          text,
  fuso            text NOT NULL DEFAULT 'America/Sao_Paulo',
  fechamento_dia  smallint NOT NULL DEFAULT 5 CHECK (fechamento_dia BETWEEN 1 AND 28),
  conta_valor     numeric(12,2) NOT NULL DEFAULT 0 CHECK (conta_valor >= 0),
  area_comum_pct  numeric(5,2) NOT NULL DEFAULT 10 CHECK (area_comum_pct BETWEEN 0 AND 60),
  -- regras dos alertas, editáveis pelo síndico
  regras          jsonb NOT NULL DEFAULT '{
    "fluxo_continuo_horas": 3,
    "acima_padrao_pct": 50,
    "sem_sinal_horas": 2,
    "perda_pct": 5,
    "canais": { "painel": true, "email": true },
    "silencio_noturno": false
  }'::jsonb,
  criado_em       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.unidades (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  codigo         text NOT NULL CHECK (length(trim(codigo)) > 0),   -- "202", "B-104"
  andar          smallint,
  moradores      smallint NOT NULL DEFAULT 1 CHECK (moradores BETWEEN 1 AND 30),
  UNIQUE (condominio_id, codigo)
);
CREATE INDEX unidades_condominio_idx ON public.unidades (condominio_id);

-- Equipe HidroMonitor: cadastra condomínios e dá suporte.
CREATE TABLE public.equipe (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  criado_em  timestamptz NOT NULL DEFAULT now()
);

-- Quem tem acesso a qual condomínio, e como.
CREATE TABLE public.membros (
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  papel          public.papel_membro NOT NULL,
  unidade_id     uuid REFERENCES public.unidades(id) ON DELETE SET NULL,
  nome           text,
  email          text,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, condominio_id),
  CHECK (papel = 'sindico' OR unidade_id IS NOT NULL)
);
CREATE INDEX membros_condominio_idx ON public.membros (condominio_id);

-- Convite por e-mail (o token vai no link; aqui só o hash).
CREATE TABLE public.convites (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  unidade_id     uuid REFERENCES public.unidades(id) ON DELETE CASCADE,
  papel          public.papel_membro NOT NULL DEFAULT 'morador',
  email          text NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  token_hash     text NOT NULL UNIQUE,
  expira_em      timestamptz NOT NULL DEFAULT now() + interval '7 days',
  aceito_em      timestamptz,
  criado_por     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  CHECK (papel = 'sindico' OR unidade_id IS NOT NULL)
);
CREATE INDEX convites_condominio_idx ON public.convites (condominio_id);

-- ---------------------------------------------------------------------------
-- Sistema físico
-- ---------------------------------------------------------------------------
-- Um sensor de pulso por hidrômetro. tipo 'geral' = medidor da entrada do
-- prédio (sem unidade). A chave do aparelho fica em sensor_chaves (só hash).
CREATE TABLE public.sensores (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id     uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  unidade_id        uuid REFERENCES public.unidades(id) ON DELETE SET NULL,
  tipo              text NOT NULL DEFAULT 'unidade' CHECK (tipo IN ('unidade', 'geral')),
  serial            text NOT NULL UNIQUE CHECK (serial ~ '^[A-Za-z0-9_-]{3,40}$'),
  local             text,
  litros_por_pulso  numeric(8,3) NOT NULL DEFAULT 1 CHECK (litros_por_pulso > 0),
  firmware          text,
  ultimo_contato    timestamptz,
  ultimo_rssi       smallint,
  bateria           smallint CHECK (bateria BETWEEN 0 AND 100),
  criado_em         timestamptz NOT NULL DEFAULT now(),
  CHECK ((tipo = 'geral') = (unidade_id IS NULL))
);
CREATE UNIQUE INDEX sensores_uma_por_unidade ON public.sensores (unidade_id) WHERE unidade_id IS NOT NULL;
CREATE INDEX sensores_condominio_idx ON public.sensores (condominio_id);

-- Segredo de cada aparelho (hash SHA-256). Separado para que nenhum usuário
-- logado consiga lê-lo, nem com SELECT * em sensores.
CREATE TABLE public.sensor_chaves (
  sensor_id   uuid PRIMARY KEY REFERENCES public.sensores(id) ON DELETE CASCADE,
  chave_hash  text NOT NULL CHECK (chave_hash ~ '^[0-9a-f]{64}$'),
  criada_em   timestamptz NOT NULL DEFAULT now()
);

-- Contagem bruta enviada pelo aparelho (normalmente uma linha por minuto).
-- A chave (sensor, inicio) torna o reenvio inofensivo.
CREATE TABLE public.leituras (
  sensor_id    uuid NOT NULL REFERENCES public.sensores(id) ON DELETE CASCADE,
  inicio       timestamptz NOT NULL,
  segundos     integer NOT NULL CHECK (segundos BETWEEN 1 AND 3600),
  pulsos       integer NOT NULL CHECK (pulsos BETWEEN 0 AND 100000),
  litros       numeric(12,3) NOT NULL,
  recebido_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sensor_id, inicio)
);

-- Consumo agregado por hora: é o que o painel e os alertas leem.
CREATE TABLE public.consumo_hora (
  sensor_id          uuid NOT NULL REFERENCES public.sensores(id) ON DELETE CASCADE,
  hora               timestamptz NOT NULL,   -- início da hora (UTC)
  litros             numeric(12,3) NOT NULL DEFAULT 0,
  pulsos             integer NOT NULL DEFAULT 0,
  minutos_com_fluxo  smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (sensor_id, hora)
);

-- ---------------------------------------------------------------------------
-- Alertas
-- ---------------------------------------------------------------------------
CREATE TABLE public.alertas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES public.condominios(id) ON DELETE CASCADE,
  unidade_id     uuid REFERENCES public.unidades(id) ON DELETE CASCADE,
  sensor_id      uuid REFERENCES public.sensores(id) ON DELETE CASCADE,
  tipo           public.tipo_alerta NOT NULL,
  gravidade      public.gravidade_alerta NOT NULL DEFAULT 'aviso',
  status         public.status_alerta NOT NULL DEFAULT 'aberto',
  titulo         text NOT NULL,
  detalhe        text NOT NULL,
  impacto        text,
  dados          jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  resolvido_em   timestamptz,
  resolvido_por  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  notificado_em  timestamptz
);
CREATE INDEX alertas_condominio_idx ON public.alertas (condominio_id, criado_em DESC);
-- No máximo um alerta não resolvido por (condomínio, tipo, alvo).
CREATE UNIQUE INDEX alertas_um_aberto ON public.alertas (
  condominio_id, tipo,
  coalesce(unidade_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(sensor_id,  '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE status <> 'resolvido';

-- Registro dos avisos enviados (e-mail), para não repetir e para auditoria.
CREATE TABLE public.notificacoes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alerta_id   uuid NOT NULL REFERENCES public.alertas(id) ON DELETE CASCADE,
  canal       text NOT NULL,
  destino     text NOT NULL,
  enviado_em  timestamptz NOT NULL DEFAULT now(),
  erro        text
);

-- ---------------------------------------------------------------------------
-- Funções de acesso (SECURITY DEFINER: as policies as chamam sem recursão)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.eh_equipe()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.equipe WHERE user_id = auth.uid()); $$;

CREATE OR REPLACE FUNCTION public.sou_sindico(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros
    WHERE user_id = auth.uid() AND condominio_id = p_condominio AND papel = 'sindico'
  );
$$;

CREATE OR REPLACE FUNCTION public.sou_membro(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros WHERE user_id = auth.uid() AND condominio_id = p_condominio
  );
$$;

CREATE OR REPLACE FUNCTION public.pode_ver_unidade(p_unidade uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros m JOIN public.unidades u ON u.condominio_id = m.condominio_id
    WHERE u.id = p_unidade AND m.user_id = auth.uid()
      AND (m.papel = 'sindico' OR m.unidade_id = p_unidade)
  );
$$;

CREATE OR REPLACE FUNCTION public.pode_ver_sensor(p_sensor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sensores s
    WHERE s.id = p_sensor
      AND (public.sou_sindico(s.condominio_id) OR (s.unidade_id IS NOT NULL AND public.pode_ver_unidade(s.unidade_id)))
  );
$$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.condominios  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unidades     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipe       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membros      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.convites     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensores     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leituras     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumo_hora ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alertas      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notificacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensor_chaves ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.condominios, public.unidades, public.equipe, public.membros, public.convites,
  public.sensores, public.leituras, public.consumo_hora, public.alertas, public.notificacoes, public.sensor_chaves FROM anon, authenticated;
GRANT ALL ON public.condominios, public.unidades, public.equipe, public.membros, public.convites,
  public.sensores, public.leituras, public.consumo_hora, public.alertas, public.notificacoes, public.sensor_chaves TO service_role;

-- leitura
GRANT SELECT ON public.condominios, public.unidades, public.equipe, public.membros, public.convites,
  public.sensores, public.leituras, public.consumo_hora, public.alertas TO authenticated;
-- sensor_chaves: sem nenhuma permissão para usuários (só service_role)
-- escrita do síndico (só estas colunas; o resto passa pelas APIs/funções)
GRANT UPDATE (nome, endereco, cidade, fechamento_dia, conta_valor, area_comum_pct, regras) ON public.condominios TO authenticated;
GRANT UPDATE (moradores, andar) ON public.unidades TO authenticated;
GRANT UPDATE (local) ON public.sensores TO authenticated;

CREATE POLICY "membros veem o condomínio" ON public.condominios FOR SELECT TO authenticated
  USING (public.sou_membro(id));
CREATE POLICY "síndico edita o condomínio" ON public.condominios FOR UPDATE TO authenticated
  USING (public.sou_sindico(id)) WITH CHECK (public.sou_sindico(id));

CREATE POLICY "unidades visíveis" ON public.unidades FOR SELECT TO authenticated
  USING (public.sou_sindico(condominio_id) OR public.pode_ver_unidade(id));
CREATE POLICY "síndico edita unidades" ON public.unidades FOR UPDATE TO authenticated
  USING (public.sou_sindico(condominio_id)) WITH CHECK (public.sou_sindico(condominio_id));

CREATE POLICY "vejo minha linha na equipe" ON public.equipe FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "membros visíveis" ON public.membros FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.sou_sindico(condominio_id));

CREATE POLICY "síndico vê convites" ON public.convites FOR SELECT TO authenticated
  USING (public.sou_sindico(condominio_id));

CREATE POLICY "sensores visíveis" ON public.sensores FOR SELECT TO authenticated
  USING (public.pode_ver_sensor(id));
CREATE POLICY "síndico edita sensores" ON public.sensores FOR UPDATE TO authenticated
  USING (public.sou_sindico(condominio_id)) WITH CHECK (public.sou_sindico(condominio_id));

CREATE POLICY "leituras visíveis" ON public.leituras FOR SELECT TO authenticated
  USING (public.pode_ver_sensor(sensor_id));
CREATE POLICY "consumo visível" ON public.consumo_hora FOR SELECT TO authenticated
  USING (public.pode_ver_sensor(sensor_id));

CREATE POLICY "alertas visíveis" ON public.alertas FOR SELECT TO authenticated
  USING (public.sou_sindico(condominio_id) OR (unidade_id IS NOT NULL AND public.pode_ver_unidade(unidade_id)));

-- ---------------------------------------------------------------------------
-- Consumo por dia (no fuso do condomínio). security_invoker: respeita a RLS.
-- ---------------------------------------------------------------------------
CREATE VIEW public.vw_consumo_dia WITH (security_invoker = true) AS
SELECT ch.sensor_id,
       (ch.hora AT TIME ZONE c.fuso)::date AS dia,
       sum(ch.litros)::numeric(14,3)      AS litros
FROM public.consumo_hora ch
JOIN public.sensores s    ON s.id = ch.sensor_id
JOIN public.condominios c ON c.id = s.condominio_id
GROUP BY ch.sensor_id, (ch.hora AT TIME ZONE c.fuso)::date;
GRANT SELECT ON public.vw_consumo_dia TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Entrada dos sensores. Chamada só por /api/pulsos (service_role).
-- p_leituras: [{ "inicio": "2026-11-11T18:00:00Z", "segundos": 60, "pulsos": 7 }, ...]
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.registrar_pulsos(
  p_serial text, p_chave text, p_leituras jsonb,
  p_rssi integer DEFAULT NULL, p_bateria integer DEFAULT NULL, p_firmware text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sensor  public.sensores%ROWTYPE;
  v_novas   integer := 0;
  v_total   integer;
BEGIN
  SELECT s.* INTO v_sensor FROM public.sensores s
  JOIN public.sensor_chaves k ON k.sensor_id = s.id
  WHERE s.serial = p_serial
    AND k.chave_hash = encode(extensions.digest(coalesce(p_chave, ''), 'sha256'), 'hex');
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'sensor ou chave inválidos');
  END IF;

  IF jsonb_typeof(p_leituras) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'leituras deve ser uma lista');
  END IF;
  v_total := jsonb_array_length(p_leituras);
  IF v_total > 240 THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'no máximo 240 leituras por envio');
  END IF;

  -- insere só as novas e válidas; agrega na hora apenas o que entrou agora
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
    SELECT v_sensor.id, inicio, segundos, pulsos, pulsos * v_sensor.litros_por_pulso FROM validas
    ON CONFLICT (sensor_id, inicio) DO NOTHING
    RETURNING inicio, pulsos, litros
  ), por_hora AS (
    INSERT INTO public.consumo_hora AS ch (sensor_id, hora, litros, pulsos, minutos_com_fluxo)
    SELECT v_sensor.id, date_trunc('hour', inicio), sum(litros), sum(pulsos), count(*) FILTER (WHERE pulsos > 0)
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
  WHERE id = v_sensor.id;

  -- sensor voltou: fecha o alerta de "sem sinal", se houver
  UPDATE public.alertas SET status = 'resolvido', resolvido_em = now(), atualizado_em = now()
  WHERE sensor_id = v_sensor.id AND tipo = 'offline' AND status <> 'resolvido';

  RETURN jsonb_build_object('ok', true, 'recebidas', v_total, 'novas', v_novas);
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pulsos(text, text, jsonb, integer, integer, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Síndico muda o status de um alerta (o morador só lê).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mudar_status_alerta(p_alerta uuid, p_status public.status_alerta)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.alertas WHERE id = p_alerta;
  IF v_cond IS NULL OR NOT public.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'sem permissão' USING ERRCODE = '42501';
  END IF;
  UPDATE public.alertas SET
    status = p_status, atualizado_em = now(),
    resolvido_em  = CASE WHEN p_status = 'resolvido' THEN now() END,
    resolvido_por = CASE WHEN p_status = 'resolvido' THEN auth.uid() END
  WHERE id = p_alerta;
END;
$$;
REVOKE ALL ON FUNCTION public.mudar_status_alerta(uuid, public.status_alerta) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mudar_status_alerta(uuid, public.status_alerta) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Números do prédio para o morador: totais, sem identificar ninguém.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resumo_predio(p_condominio uuid, p_desde timestamptz DEFAULT now() - interval '30 days')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.sou_membro(p_condominio) THEN
    RAISE EXCEPTION 'sem permissão' USING ERRCODE = '42501';
  END IF;
  WITH por_unidade AS (
    SELECT u.id, u.moradores, coalesce(sum(ch.litros), 0) AS litros
    FROM public.unidades u
    LEFT JOIN public.sensores s ON s.unidade_id = u.id
    LEFT JOIN public.consumo_hora ch ON ch.sensor_id = s.id AND ch.hora >= p_desde
    WHERE u.condominio_id = p_condominio
    GROUP BY u.id, u.moradores
  )
  SELECT jsonb_build_object(
    'unidades', count(*),
    'moradores', sum(moradores),
    'litros', sum(litros),
    'litros_por_morador', CASE WHEN sum(moradores) > 0 THEN sum(litros) / sum(moradores) ELSE 0 END,
    'menor_por_morador', min(litros / moradores)
  ) INTO v FROM por_unidade;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.resumo_predio(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resumo_predio(uuid, timestamptz) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Motor de alertas. Idempotente: pode rodar quantas vezes quiser; nunca abre
-- um segundo alerta igual enquanto o primeiro não for resolvido.
-- Devolve os ids dos alertas criados nesta rodada (para notificar).
-- p_agora existe para os testes poderem simular horários.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.avaliar_alertas(p_agora timestamptz DEFAULT now())
RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  r record;
  v_id uuid;
  v_horas int; v_pct numeric; v_sinal int; v_perda numeric;
  v_hoje timestamptz;
  v_geral numeric; v_soma numeric;
BEGIN
  FOR c IN SELECT * FROM public.condominios LOOP
    v_horas := greatest(1, coalesce((c.regras->>'fluxo_continuo_horas')::int, 3));
    v_pct   := greatest(10, coalesce((c.regras->>'acima_padrao_pct')::numeric, 50));
    v_sinal := greatest(1, coalesce((c.regras->>'sem_sinal_horas')::int, 2));
    v_perda := greatest(1, coalesce((c.regras->>'perda_pct')::numeric, 5));
    v_hoje  := date_trunc('day', p_agora AT TIME ZONE c.fuso) AT TIME ZONE c.fuso;  -- 0h local, em UTC

    -- 1) Vazamento: fluxo em N horas seguidas da madrugada (0h–6h local) de hoje.
    FOR r IN
      WITH horas AS (
        SELECT s.id AS sensor_id, s.unidade_id, ch.hora, ch.litros,
               row_number() OVER (PARTITION BY s.id ORDER BY ch.hora) AS rn
        FROM public.sensores s
        JOIN public.consumo_hora ch ON ch.sensor_id = s.id
        WHERE s.condominio_id = c.id AND s.tipo = 'unidade'
          AND ch.hora >= v_hoje AND ch.hora < least(v_hoje + interval '6 hours', date_trunc('hour', p_agora))
          AND ch.litros > 0
      ), ilhas AS (
        SELECT sensor_id, unidade_id, count(*) AS seguidas, avg(litros) AS media, min(hora) AS desde
        FROM horas
        GROUP BY sensor_id, unidade_id, hora - (rn * interval '1 hour')
      )
      SELECT DISTINCT ON (sensor_id) * FROM ilhas WHERE seguidas >= v_horas ORDER BY sensor_id, seguidas DESC
    LOOP
      INSERT INTO public.alertas (condominio_id, unidade_id, sensor_id, tipo, gravidade, titulo, detalhe, impacto, dados)
      VALUES (c.id, r.unidade_id, r.sensor_id, 'vazamento', 'critico',
        format('Fluxo contínuo há %s horas', r.seguidas),
        format('Entre %s e %s o consumo nunca chegou a zero (média de %s L/h). Pode ser descarga ou torneira vazando.',
          to_char(r.desde AT TIME ZONE c.fuso, 'FMHH24"h"'),
          to_char((r.desde + r.seguidas * interval '1 hour') AT TIME ZONE c.fuso, 'FMHH24"h"'),
          round(r.media)),
        format('≈ %s L por dia', round(r.media * 24)),
        jsonb_build_object('horas', r.seguidas, 'litros_hora', round(r.media, 1)))
      ON CONFLICT DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN RETURN NEXT v_id; v_id := NULL; END IF;
    END LOOP;

    -- 2) Acima do padrão: média dos últimos 7 dias vs. dos 23 anteriores.
    FOR r IN
      WITH dias AS (
        SELECT s.id AS sensor_id, s.unidade_id,
               sum(ch.litros) FILTER (WHERE ch.hora >= v_hoje - interval '7 days')  / 7.0  AS recente,
               sum(ch.litros) FILTER (WHERE ch.hora <  v_hoje - interval '7 days')  / 23.0 AS antes,
               count(DISTINCT (ch.hora AT TIME ZONE c.fuso)::date) FILTER (WHERE ch.hora < v_hoje - interval '7 days') AS dias_antes
        FROM public.sensores s
        JOIN public.consumo_hora ch ON ch.sensor_id = s.id
        WHERE s.condominio_id = c.id AND s.tipo = 'unidade'
          AND ch.hora >= v_hoje - interval '30 days' AND ch.hora < v_hoje
        GROUP BY s.id, s.unidade_id
      )
      SELECT * FROM dias WHERE dias_antes >= 14 AND antes > 0 AND recente > antes * (1 + v_pct / 100)
    LOOP
      INSERT INTO public.alertas (condominio_id, unidade_id, sensor_id, tipo, gravidade, titulo, detalhe, impacto, dados)
      VALUES (c.id, r.unidade_id, r.sensor_id, 'acima', 'aviso',
        format('Consumo %s%% acima do padrão', round((r.recente / r.antes - 1) * 100)),
        'Nos últimos 7 dias a unidade usou bem mais que a própria média dos 30 dias anteriores.',
        format('+ %s L por dia em relação à média', round(r.recente - r.antes)),
        jsonb_build_object('media_recente', round(r.recente), 'media_antes', round(r.antes)))
      ON CONFLICT DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN RETURN NEXT v_id; v_id := NULL; END IF;
    END LOOP;

    -- 3) Sensor sem sinal.
    FOR r IN
      SELECT s.* FROM public.sensores s
      WHERE s.condominio_id = c.id
        AND coalesce(s.ultimo_contato, s.criado_em) < p_agora - v_sinal * interval '1 hour'
    LOOP
      INSERT INTO public.alertas (condominio_id, unidade_id, sensor_id, tipo, gravidade, titulo, detalhe, impacto, dados)
      VALUES (c.id, r.unidade_id, r.id, 'offline', 'aviso',
        format('Sensor sem sinal há %s horas', floor(extract(epoch FROM p_agora - coalesce(r.ultimo_contato, r.criado_em)) / 3600)),
        format('O sensor %s parou de enviar pulsos.%s', r.serial,
          CASE WHEN r.bateria IS NOT NULL THEN format(' A bateria estava em %s%% na última leitura.', r.bateria) ELSE '' END),
        CASE WHEN r.unidade_id IS NULL THEN 'Consumo do medidor geral sem registro desde então'
             ELSE 'Consumo da unidade sem registro desde então' END,
        jsonb_build_object('serial', r.serial, 'bateria', r.bateria))
      ON CONFLICT DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN RETURN NEXT v_id; v_id := NULL; END IF;
    END LOOP;

    -- 4) Perda: medidor geral acima da soma das unidades, hoje.
    SELECT coalesce(sum(ch.litros) FILTER (WHERE s.tipo = 'geral'), 0),
           coalesce(sum(ch.litros) FILTER (WHERE s.tipo = 'unidade'), 0)
      INTO v_geral, v_soma
    FROM public.sensores s JOIN public.consumo_hora ch ON ch.sensor_id = s.id
    WHERE s.condominio_id = c.id AND ch.hora >= v_hoje AND ch.hora < p_agora;
    IF v_geral >= 100 AND (v_geral - v_soma) / v_geral * 100 > v_perda THEN
      INSERT INTO public.alertas (condominio_id, tipo, gravidade, titulo, detalhe, impacto, dados)
      VALUES (c.id, 'perda', 'aviso',
        format('Medidor geral %s%% acima da soma das unidades', round((v_geral - v_soma) / v_geral * 100, 1)),
        'Hoje entrou mais água no prédio do que passou pelos apartamentos. A diferença pode ser uso da área comum ou vazamento na tubulação.',
        format('%s L hoje sem unidade de origem', round(v_geral - v_soma)),
        jsonb_build_object('geral', round(v_geral), 'unidades', round(v_soma)))
      ON CONFLICT DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN RETURN NEXT v_id; v_id := NULL; END IF;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.avaliar_alertas(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avaliar_alertas(timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- Ciclo agendado: avalia e, se nasceu alerta, chama /api/notificar.
-- URL e segredo ficam no Vault (nomes: hm_app_url, hm_notificar_segredo).
-- Sem pg_net/Vault (ex.: testes locais), só avalia.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rodar_ciclo_alertas()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_url text; v_segredo text;
BEGIN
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

-- Agenda a cada 10 minutos, quando pg_cron estiver disponível.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    PERFORM cron.schedule('hidromonitor-alertas', '*/10 * * * *', 'SELECT public.rodar_ciclo_alertas()');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_net;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'pg_cron/pg_net não puderam ser ativados por aqui: ative no painel do Supabase (Database → Extensions).';
END;
$$;

-- Painel em tempo real: consumo e alertas mudam sem recarregar.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.consumo_hora, public.alertas, public.sensores;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Para o aceite de convite: acha a conta pelo e-mail (só o servidor usa).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.usuario_por_email(p_email text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT id FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1; $$;
REVOKE ALL ON FUNCTION public.usuario_por_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usuario_por_email(text) TO service_role;
