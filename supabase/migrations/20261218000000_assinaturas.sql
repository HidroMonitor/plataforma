-- ============================================================================
-- Assinatura mensal (Asaas): R$ 15 por condomínio + R$ 3 por unidade além da 1ª.
-- Meses grátis por código de uso único, gerado pela equipe.
--
-- Quem escreve em `assinaturas` é o servidor (api/assinatura.js e o webhook do
-- Asaas, com service_role). O navegador só lê (situacao_assinatura) e resgata
-- código (resgatar_codigo). O preço mora aqui, numa função só, para o painel,
-- o servidor e o Asaas nunca divergirem.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.assinaturas (
  condominio_id          uuid PRIMARY KEY REFERENCES public.condominios(id) ON DELETE CASCADE,
  status                 text NOT NULL DEFAULT 'sem_plano'
                         CHECK (status IN ('sem_plano', 'aguardando', 'ativa', 'inadimplente', 'cancelada')),
  gratis_ate             date,
  asaas_customer_id      text,
  asaas_subscription_id  text UNIQUE,
  atualizado_em          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.assinaturas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS assinaturas_ler ON public.assinaturas;
CREATE POLICY assinaturas_ler ON public.assinaturas FOR SELECT TO authenticated
  USING (privado.sou_sindico(condominio_id) OR privado.eh_equipe());

CREATE TABLE IF NOT EXISTS public.codigos_gratis (
  codigo         text PRIMARY KEY,
  meses          smallint NOT NULL CHECK (meses BETWEEN 1 AND 24),
  criado_por     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  condominio_id  uuid REFERENCES public.condominios(id) ON DELETE SET NULL,
  usado_em       timestamptz
);
ALTER TABLE public.codigos_gratis ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS codigos_gratis_ler ON public.codigos_gratis;
CREATE POLICY codigos_gratis_ler ON public.codigos_gratis FOR SELECT TO authenticated USING (privado.eh_equipe());

-- Hoje no fuso do Brasil (o servidor do banco é UTC).
CREATE OR REPLACE FUNCTION privado.hoje_br() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $$;

-- Preço mensal: R$ 15 (1 unidade incluída) + R$ 3 por unidade a mais.
CREATE OR REPLACE FUNCTION privado.valor_mensal(p_condominio uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 15 + 3 * greatest(count(*) - 1, 0) FROM public.unidades WHERE condominio_id = p_condominio
$$;

-- Só o servidor (service_role) lê o preço sem estar logado: é o valor que vai para o Asaas.
CREATE OR REPLACE FUNCTION public.valor_mensal(p_condominio uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT privado.valor_mensal(p_condominio) $$;
REVOKE ALL ON FUNCTION public.valor_mensal(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.valor_mensal(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.situacao_assinatura(p_condominio uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.assinaturas;
  v_unidades integer;
BEGIN
  IF NOT (privado.sou_membro(p_condominio) OR privado.eh_equipe()) THEN
    RAISE EXCEPTION 'Sem acesso a este condomínio.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.assinaturas WHERE condominio_id = p_condominio;
  SELECT count(*) INTO v_unidades FROM public.unidades WHERE condominio_id = p_condominio;
  RETURN jsonb_build_object(
    'liberado', coalesce(a.gratis_ate >= privado.hoje_br(), false) OR coalesce(a.status = 'ativa', false),
    'status', coalesce(a.status, 'sem_plano'),
    'gratis_ate', a.gratis_ate,
    'assinada', a.asaas_subscription_id IS NOT NULL AND a.status <> 'cancelada',
    'unidades', v_unidades,
    'valor_mensal', privado.valor_mensal(p_condominio)
  );
END $$;

-- O síndico digita o código; vale uma vez só e soma meses (a partir de hoje ou do fim do grátis atual).
CREATE OR REPLACE FUNCTION public.resgatar_codigo(p_condominio uuid, p_codigo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_meses smallint;
  v_ate date;
BEGIN
  IF NOT privado.sou_sindico(p_condominio) THEN
    RAISE EXCEPTION 'Só o síndico do condomínio pode usar um código.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.codigos_gratis SET condominio_id = p_condominio, usado_em = now()
   WHERE codigo = upper(trim(coalesce(p_codigo, ''))) AND usado_em IS NULL
  RETURNING meses INTO v_meses;
  IF v_meses IS NULL THEN
    RAISE EXCEPTION 'Código inválido ou já usado.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.assinaturas (condominio_id, gratis_ate)
  VALUES (p_condominio, (privado.hoje_br() + make_interval(months => v_meses))::date)
  ON CONFLICT (condominio_id) DO UPDATE
    SET gratis_ate = (greatest(coalesce(public.assinaturas.gratis_ate, privado.hoje_br()), privado.hoje_br())
                      + make_interval(months => v_meses))::date,
        atualizado_em = now()
  RETURNING gratis_ate INTO v_ate;
  RETURN jsonb_build_object('meses', v_meses, 'gratis_ate', v_ate);
END $$;

-- Equipe: gera códigos XXXXX-XXXXX (sem 0/O/1/I) de N meses.
CREATE OR REPLACE FUNCTION public.criar_codigos_gratis(p_meses integer, p_quantidade integer DEFAULT 1) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_codigos text[] := '{}';
  v_cod text;
BEGIN
  IF NOT privado.eh_equipe() THEN
    RAISE EXCEPTION 'Só a equipe HidroMonitor pode criar códigos.' USING ERRCODE = '42501';
  END IF;
  IF p_meses IS NULL OR p_meses NOT BETWEEN 1 AND 24 THEN
    RAISE EXCEPTION 'Meses grátis: de 1 a 24.' USING ERRCODE = '22023';
  END IF;
  IF p_quantidade IS NULL OR p_quantidade NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Quantidade de códigos: de 1 a 50.' USING ERRCODE = '22023';
  END IF;
  WHILE coalesce(array_length(v_codigos, 1), 0) < p_quantidade LOOP
    v_cod := '';
    FOR i IN 1..10 LOOP
      v_cod := v_cod || substr(alfabeto, 1 + get_byte(extensions.gen_random_bytes(1), 0) % 32, 1);
      IF i = 5 THEN v_cod := v_cod || '-'; END IF;
    END LOOP;
    INSERT INTO public.codigos_gratis (codigo, meses, criado_por) VALUES (v_cod, p_meses, auth.uid())
    ON CONFLICT DO NOTHING;
    IF FOUND THEN v_codigos := v_codigos || v_cod; END IF;
  END LOOP;
  RETURN v_codigos;
END $$;

REVOKE ALL ON FUNCTION public.situacao_assinatura(uuid), public.resgatar_codigo(uuid, text), public.criar_codigos_gratis(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.situacao_assinatura(uuid), public.resgatar_codigo(uuid, text), public.criar_codigos_gratis(integer, integer) TO authenticated;
REVOKE ALL ON FUNCTION privado.valor_mensal(uuid), privado.hoje_br() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION privado.valor_mensal(uuid), privado.hoje_br() TO service_role;
