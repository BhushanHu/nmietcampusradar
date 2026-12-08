-- ============================================================================
-- CAMPUS RADAR — Public Read-Only Command Center RPC & Vote/Profile Hardening
-- ============================================================================

-- 1. Read-only RPC for Public / Hackathon Judge Demo Mode
--    Exposes ONLY active report telemetry and vote aggregates from the live
--    reports/report_votes tables. Never exposes student PII, internal admin_notes,
--    admin_activity_log, or moderation records.
CREATE OR REPLACE FUNCTION public.get_public_command_center_reports()
RETURNS TABLE (
  id BIGINT,
  category TEXT,
  wing TEXT,
  location TEXT,
  description TEXT,
  urgency INTEGER,
  photo_url TEXT,
  status TEXT,
  verification_status TEXT,
  resolution_notes TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  upvotes BIGINT,
  downvotes BIGINT,
  net_score BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.id,
    r.category,
    r.wing,
    r.location,
    r.description,
    r.urgency,
    r.photo_url,
    r.status,
    r.verification_status,
    r.resolution_notes,
    r.resolved_at,
    r.created_at,
    COALESCE(SUM(CASE WHEN v.vote_value = 1 THEN 1 ELSE 0 END), 0)::BIGINT AS upvotes,
    COALESCE(SUM(CASE WHEN v.vote_value = -1 THEN 1 ELSE 0 END), 0)::BIGINT AS downvotes,
    COALESCE(SUM(v.vote_value), 0)::BIGINT AS net_score
  FROM public.reports r
  LEFT JOIN public.report_votes v ON v.report_id = r.id
  WHERE r.moderation_status = 'ACTIVE'
  GROUP BY r.id
  ORDER BY r.created_at DESC, r.id DESC;
$$;

REVOKE EXECUTE ON FUNCTION public.get_public_command_center_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_command_center_reports() TO anon, authenticated;

-- 2. Harden vote & profile RLS when Supabase Auth session (including Anonymous) is active
DROP POLICY IF EXISTS "votes_insert_own" ON public.report_votes;
CREATE POLICY "votes_insert_own"
  ON public.report_votes
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    auth.uid() IS NULL OR student_id = auth.uid()
  );

DROP POLICY IF EXISTS "votes_update_own" ON public.report_votes;
CREATE POLICY "votes_update_own"
  ON public.report_votes
  FOR UPDATE
  TO anon, authenticated
  USING (auth.uid() IS NULL OR student_id = auth.uid())
  WITH CHECK (auth.uid() IS NULL OR student_id = auth.uid());

DROP POLICY IF EXISTS "votes_delete_own" ON public.report_votes;
CREATE POLICY "votes_delete_own"
  ON public.report_votes
  FOR DELETE
  TO anon, authenticated
  USING (auth.uid() IS NULL OR student_id = auth.uid());

DROP POLICY IF EXISTS "profiles_update_own_or_admin" ON public.student_profiles;
CREATE POLICY "profiles_update_own_or_admin"
  ON public.student_profiles
  FOR UPDATE
  TO anon, authenticated
  USING (auth.uid() IS NULL OR student_id = auth.uid() OR public.is_admin())
  WITH CHECK (auth.uid() IS NULL OR student_id = auth.uid() OR public.is_admin());
