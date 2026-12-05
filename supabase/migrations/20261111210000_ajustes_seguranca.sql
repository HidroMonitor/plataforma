-- ============================================================================
-- Ajustes apontados pelo verificador do Supabase (db advisors)
--
-- 1. As funções auxiliares das políticas (sou_sindico, pode_ver_unidade...)
--    saem do schema `public` — que a API REST expõe como /rpc — para `privado`.
--    As políticas guardam a função pelo identificador interno, então continuam
--    valendo sem precisar recriar nenhuma.
-- 2. pg_net sai do schema public (vai para extensions).
-- 3. Políticas que chamam auth.uid() passam a usar (select auth.uid()), que o
--    Postgres calcula uma vez por consulta, e não uma vez por linha.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS privado;
REVOKE ALL ON SCHEMA privado FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA privado TO authenticated, service_role;

ALTER FUNCTION public.eh_equipe()                SET SCHEMA privado;
ALTER FUNCTION public.sou_sindico(uuid)          SET SCHEMA privado;
ALTER FUNCTION public.sou_membro(uuid)           SET SCHEMA privado;
ALTER FUNCTION public.pode_ver_unidade(uuid)     SET SCHEMA privado;
ALTER FUNCTION public.pode_ver_sensor(uuid)      SET SCHEMA privado;

-- corpos atualizados para chamar umas às outras no schema novo
CREATE OR REPLACE FUNCTION privado.eh_equipe()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.equipe WHERE user_id = (SELECT auth.uid())); $$;

CREATE OR REPLACE FUNCTION privado.sou_sindico(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT privado.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros
    WHERE user_id = (SELECT auth.uid()) AND condominio_id = p_condominio AND papel = 'sindico'
  );
$$;

CREATE OR REPLACE FUNCTION privado.sou_membro(p_condominio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT privado.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros WHERE user_id = (SELECT auth.uid()) AND condominio_id = p_condominio
  );
$$;

CREATE OR REPLACE FUNCTION privado.pode_ver_unidade(p_unidade uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT privado.eh_equipe() OR EXISTS (
    SELECT 1 FROM public.membros m JOIN public.unidades u ON u.condominio_id = m.condominio_id
    WHERE u.id = p_unidade AND m.user_id = (SELECT auth.uid())
      AND (m.papel = 'sindico' OR m.unidade_id = p_unidade)
  );
$$;

CREATE OR REPLACE FUNCTION privado.pode_ver_sensor(p_sensor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sensores s
    WHERE s.id = p_sensor
      AND (privado.sou_sindico(s.condominio_id) OR (s.unidade_id IS NOT NULL AND privado.pode_ver_unidade(s.unidade_id)))
  );
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA privado FROM PUBLIC, anon;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA privado TO authenticated, service_role;

-- as RPCs públicas que usavam as auxiliares
CREATE OR REPLACE FUNCTION public.mudar_status_alerta(p_alerta uuid, p_status public.status_alerta)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_cond uuid;
BEGIN
  SELECT condominio_id INTO v_cond FROM public.alertas WHERE id = p_alerta;
  IF v_cond IS NULL OR NOT privado.sou_sindico(v_cond) THEN
    RAISE EXCEPTION 'sem permissão' USING ERRCODE = '42501';
  END IF;
  UPDATE public.alertas SET
    status = p_status, atualizado_em = now(),
    resolvido_em  = CASE WHEN p_status = 'resolvido' THEN now() END,
    resolvido_por = CASE WHEN p_status = 'resolvido' THEN (SELECT auth.uid()) END
  WHERE id = p_alerta;
END;
$$;

CREATE OR REPLACE FUNCTION public.resumo_predio(p_condominio uuid, p_desde timestamptz DEFAULT now() - interval '30 days')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v jsonb;
BEGIN
  IF NOT privado.sou_membro(p_condominio) THEN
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

-- políticas com auth.uid() direto: calcula uma vez por consulta
ALTER POLICY "vejo minha linha na equipe" ON public.equipe USING (user_id = (SELECT auth.uid()));
ALTER POLICY "membros visíveis" ON public.membros USING (user_id = (SELECT auth.uid()) OR privado.sou_sindico(condominio_id));

-- funil: a checagem do painel não precisa estar disponível sem login
DO $$
BEGIN
  IF to_regprocedure('public.eh_admin_painel()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.eh_admin_painel() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.eh_admin_painel() TO authenticated, service_role;
  END IF;
  IF to_regclass('public.painel_admins') IS NOT NULL THEN
    ALTER POLICY "admin vê a própria linha" ON public.painel_admins
      USING (lower(email) = lower((SELECT auth.jwt()) ->> 'email'));
  END IF;
END;
$$;

-- pg_net fora do schema public (não é realocável: recria em extensions)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
             WHERE e.extname = 'pg_net' AND n.nspname = 'public') THEN
    DROP EXTENSION pg_net;
    CREATE EXTENSION pg_net WITH SCHEMA extensions;
  END IF;
END;
$$;
