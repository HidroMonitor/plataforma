-- Preparo do WhatsApp: telefone do membro (E.164, ex.: +5541999998888).
-- Ainda sem envio: o provedor não foi escolhido. notificacoes.canal já é texto livre.
ALTER TABLE public.membros
  ADD COLUMN telefone text CHECK (telefone ~ '^\+[1-9][0-9]{9,14}$');
