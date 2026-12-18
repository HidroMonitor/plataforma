-- Preço da assinatura: R$ 15 (1 unidade incluída) + R$ 5 por unidade a partir da 2ª
-- (antes R$ 3). Só muda a função; o painel e o Asaas leem o valor daqui. Assinaturas
-- já criadas no Asaas se ajustam quando o síndico abre a tela de Assinatura.
CREATE OR REPLACE FUNCTION privado.valor_mensal(p_condominio uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 15 + 5 * greatest(count(*) - 1, 0) FROM public.unidades WHERE condominio_id = p_condominio
$$;
