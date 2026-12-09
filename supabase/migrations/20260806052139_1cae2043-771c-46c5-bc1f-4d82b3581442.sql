DROP FUNCTION IF EXISTS public.admin_list_users(text, integer);
CREATE OR REPLACE FUNCTION public.admin_list_users(_search text DEFAULT NULL::text, _limit integer DEFAULT 50)
 RETURNS TABLE(id uuid, handle text, display_name text, avatar_url text, credits integer, signup_bonus_claimed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT p.id, p.handle, p.display_name, p.avatar_url, p.credits, p.signup_bonus_claimed
    FROM public.profiles p
    WHERE _search IS NULL OR _search = '' OR p.handle ILIKE '%' || _search || '%'
    ORDER BY p.created_at DESC
    LIMIT _limit;
END;
$function$;