CREATE OR REPLACE FUNCTION public.credit_topup(_user_id uuid, _amount integer, _ref text, _naira integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
  VALUES (_user_id, 'topup', _amount, 'Korapay top-up ₦' || _naira::text, _ref);
  UPDATE public.profiles SET credits = credits + _amount WHERE id = _user_id;
END;
$function$;