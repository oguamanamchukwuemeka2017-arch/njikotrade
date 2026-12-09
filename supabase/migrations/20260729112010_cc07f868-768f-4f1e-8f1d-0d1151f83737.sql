
CREATE OR REPLACE FUNCTION public.admin_list_users(_search text DEFAULT NULL, _limit int DEFAULT 50)
RETURNS TABLE(id uuid, handle text, display_name text, avatar_url text, credits int)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT p.id, p.handle, p.display_name, p.avatar_url, p.credits
    FROM public.profiles p
    WHERE _search IS NULL OR _search = '' OR p.handle ILIKE '%' || _search || '%'
    ORDER BY p.created_at DESC
    LIMIT _limit;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_list_users(text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, int) TO authenticated;
