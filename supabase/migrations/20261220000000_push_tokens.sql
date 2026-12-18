-- Tokens de notificação push (Expo Push / FCM / APNs) para o aplicativo mobile.
-- Cada usuário autenticado pode cadastrar/remover apenas os próprios aparelhos.
-- O envio é feito pelo endpoint /api/notificar (service_role).

CREATE TABLE IF NOT EXISTS public.dispositivos_push (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token         text NOT NULL UNIQUE,
  plataforma    text NOT NULL CHECK (plataforma IN ('android', 'ios')),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dispositivos_push_user_idx ON public.dispositivos_push (user_id);

ALTER TABLE public.dispositivos_push ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.dispositivos_push FROM anon, authenticated;
GRANT ALL ON public.dispositivos_push TO service_role;

CREATE POLICY dispositivos_push_proprio ON public.dispositivos_push
  FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.registrar_dispositivo_push(p_token text, p_plataforma text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tok text := btrim(coalesce(p_token, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'É preciso estar logado.';
  END IF;
  IF v_tok = '' OR length(v_tok) > 255 OR v_tok !~ '^(ExponentPushToken|ExpoPushToken)\[.+\]$' THEN
    RAISE EXCEPTION 'Token de notificação inválido.';
  END IF;
  IF p_plataforma NOT IN ('android', 'ios') THEN
    RAISE EXCEPTION 'Plataforma inválida.';
  END IF;

  INSERT INTO public.dispositivos_push (user_id, token, plataforma, atualizado_em)
  VALUES (v_uid, v_tok, p_plataforma, now())
  ON CONFLICT (token) DO UPDATE
    SET user_id = excluded.user_id,
        plataforma = excluded.plataforma,
        atualizado_em = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.remover_dispositivo_push(p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  DELETE FROM public.dispositivos_push
   WHERE token = btrim(coalesce(p_token, ''))
     AND user_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_dispositivo_push(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_dispositivo_push(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.remover_dispositivo_push(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remover_dispositivo_push(text) TO authenticated;
