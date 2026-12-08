-- ============================================================================
-- CAMPUS RADAR — Admin Command Center Schema, Audit Logs, Clusters & RLS
-- ============================================================================

-- 1. Extend reports table for Verification, Under Review, Resolution & Moderation
ALTER TABLE public.reports
  DROP CONSTRAINT IF EXISTS reports_status_check;

ALTER TABLE public.reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('UNRESOLVED', 'UNDER_REVIEW', 'RESOLVED'));

ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (verification_status IN ('UNVERIFIED', 'VERIFIED', 'DISMISSED')),
  ADD COLUMN IF NOT EXISTS resolution_notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by UUID,
  ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (moderation_status IN ('ACTIVE', 'MODERATED')),
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS moderated_by UUID,
  ADD COLUMN IF NOT EXISTS moderation_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_reports_status_created
  ON public.reports(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reports_moderation_status
  ON public.reports(moderation_status);

-- Protect all admin-controlled report columns from student/anon modification
CREATE OR REPLACE FUNCTION public.protect_report_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    IF NEW.status IS DISTINCT FROM OLD.status
      OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
      OR NEW.resolution_notes IS DISTINCT FROM OLD.resolution_notes
      OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
      OR NEW.resolved_by IS DISTINCT FROM OLD.resolved_by
      OR NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
      OR NEW.moderated_at IS DISTINCT FROM OLD.moderated_at
      OR NEW.moderated_by IS DISTINCT FROM OLD.moderated_by
      OR NEW.moderation_reason IS DISTINCT FROM OLD.moderation_reason
    THEN
      RAISE EXCEPTION 'Only administrators can modify report verification, resolution, or moderation fields.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_report_status() FROM PUBLIC, anon, authenticated;

-- Update student archive RPC to exclude moderated/soft-deleted reports
CREATE OR REPLACE FUNCTION public.get_my_reports_with_votes(p_student_id UUID DEFAULT NULL)
RETURNS TABLE (
  id BIGINT,
  student_id UUID,
  category TEXT,
  wing TEXT,
  location TEXT,
  description TEXT,
  urgency INTEGER,
  photo_path TEXT,
  photo_url TEXT,
  status TEXT,
  created_at TIMESTAMPTZ,
  upvotes BIGINT,
  downvotes BIGINT,
  net_score BIGINT,
  my_vote SMALLINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH target AS (
    SELECT COALESCE(p_student_id, auth.uid()) AS sid
  )
  SELECT
    r.id,
    r.student_id,
    r.category,
    r.wing,
    r.location,
    r.description,
    r.urgency,
    r.photo_path,
    r.photo_url,
    r.status,
    r.created_at,
    COALESCE(SUM(CASE WHEN v.vote_value = 1 THEN 1 ELSE 0 END), 0)::BIGINT AS upvotes,
    COALESCE(SUM(CASE WHEN v.vote_value = -1 THEN 1 ELSE 0 END), 0)::BIGINT AS downvotes,
    COALESCE(SUM(v.vote_value), 0)::BIGINT AS net_score,
    COALESCE(MAX(CASE WHEN v.student_id = (SELECT sid FROM target) THEN v.vote_value ELSE NULL END), 0)::SMALLINT AS my_vote
  FROM public.reports r
  LEFT JOIN public.report_votes v ON v.report_id = r.id
  WHERE (r.student_id = (SELECT sid FROM target) OR public.is_admin())
    AND r.moderation_status = 'ACTIVE'
  GROUP BY r.id
  ORDER BY r.created_at DESC, r.id DESC;
$$;

GRANT EXECUTE ON FUNCTION public.get_my_reports_with_votes(UUID) TO anon, authenticated;

-- 2. INTERNAL ADMIN NOTES (Admin-only)
CREATE TABLE IF NOT EXISTS public.admin_notes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id BIGINT NOT NULL REFERENCES public.reports(id) ON DELETE CASCADE,
  admin_id UUID NOT NULL,
  admin_email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL CHECK (char_length(trim(note)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_notes_report_id
  ON public.admin_notes(report_id, created_at DESC);

ALTER TABLE public.admin_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_notes_admin_all" ON public.admin_notes;
CREATE POLICY "admin_notes_admin_all"
  ON public.admin_notes
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 3. RECURRING ISSUE CLUSTERS (Admin-only)
CREATE TABLE IF NOT EXISTS public.issue_clusters (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cluster_code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  wing TEXT NOT NULL,
  location_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'CONFIRMED'
    CHECK (status IN ('SUGGESTED', 'CONFIRMED', 'DISMISSED', 'INVESTIGATING', 'RESOLVED')),
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.issue_cluster_members (
  cluster_id BIGINT NOT NULL REFERENCES public.issue_clusters(id) ON DELETE CASCADE,
  report_id BIGINT NOT NULL REFERENCES public.reports(id) ON DELETE CASCADE,
  PRIMARY KEY (cluster_id, report_id)
);

ALTER TABLE public.issue_clusters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.issue_cluster_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "issue_clusters_admin_all" ON public.issue_clusters;
CREATE POLICY "issue_clusters_admin_all"
  ON public.issue_clusters
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "issue_cluster_members_admin_all" ON public.issue_cluster_members;
CREATE POLICY "issue_cluster_members_admin_all"
  ON public.issue_cluster_members
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4. ADMIN ACTIVITY LOG (Append-only for Admins; completely hidden from students)
CREATE TABLE IF NOT EXISTS public.admin_activity_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id UUID NOT NULL,
  admin_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  report_id BIGINT REFERENCES public.reports(id) ON DELETE SET NULL,
  cluster_id BIGINT REFERENCES public.issue_clusters(id) ON DELETE SET NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_activity_created
  ON public.admin_activity_log(created_at DESC);

ALTER TABLE public.admin_activity_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "activity_log_admin_select" ON public.admin_activity_log;
CREATE POLICY "activity_log_admin_select"
  ON public.admin_activity_log
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "activity_log_admin_insert" ON public.admin_activity_log;
CREATE POLICY "activity_log_admin_insert"
  ON public.admin_activity_log
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

-- 5. ADMIN SETTINGS (Admin-only)
CREATE TABLE IF NOT EXISTS public.admin_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  auto_cluster_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  critical_urgency_threshold INTEGER NOT NULL DEFAULT 8 CHECK (critical_urgency_threshold BETWEEN 5 AND 10),
  sla_hours INTEGER NOT NULL DEFAULT 48 CHECK (sla_hours BETWEEN 1 AND 720),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID
);

INSERT INTO public.admin_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_settings_admin_all" ON public.admin_settings;
CREATE POLICY "admin_settings_admin_all"
  ON public.admin_settings
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 6. ADMIN RPCs (Strictly guarded by public.is_admin())
CREATE OR REPLACE FUNCTION public.get_admin_reports_with_votes()
RETURNS TABLE (
  id BIGINT,
  student_id UUID,
  student_name TEXT,
  student_branch TEXT,
  student_division TEXT,
  category TEXT,
  wing TEXT,
  location TEXT,
  description TEXT,
  urgency INTEGER,
  photo_path TEXT,
  photo_url TEXT,
  status TEXT,
  verification_status TEXT,
  resolution_notes TEXT,
  resolved_at TIMESTAMPTZ,
  resolved_by UUID,
  moderation_status TEXT,
  moderated_at TIMESTAMPTZ,
  moderation_reason TEXT,
  created_at TIMESTAMPTZ,
  upvotes BIGINT,
  downvotes BIGINT,
  net_score BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Administrator clearance required.';
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.student_id,
    COALESCE(p.full_name, '') AS student_name,
    COALESCE(p.branch, '') AS student_branch,
    COALESCE(p.division, '') AS student_division,
    r.category,
    r.wing,
    r.location,
    r.description,
    r.urgency,
    r.photo_path,
    r.photo_url,
    r.status,
    r.verification_status,
    r.resolution_notes,
    r.resolved_at,
    r.resolved_by,
    r.moderation_status,
    r.moderated_at,
    r.moderation_reason,
    r.created_at,
    COALESCE(SUM(CASE WHEN v.vote_value = 1 THEN 1 ELSE 0 END), 0)::BIGINT AS upvotes,
    COALESCE(SUM(CASE WHEN v.vote_value = -1 THEN 1 ELSE 0 END), 0)::BIGINT AS downvotes,
    COALESCE(SUM(v.vote_value), 0)::BIGINT AS net_score
  FROM public.reports r
  LEFT JOIN public.student_profiles p ON p.student_id = r.student_id
  LEFT JOIN public.report_votes v ON v.report_id = r.id
  GROUP BY r.id, p.full_name, p.branch, p.division
  ORDER BY r.created_at DESC, r.id DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_reports_with_votes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_reports_with_votes() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_admin_student_contributions()
RETURNS TABLE (
  student_id UUID,
  full_name TEXT,
  branch TEXT,
  division TEXT,
  pass_out_year INTEGER,
  total_reports BIGINT,
  verified_reports BIGINT,
  resolved_reports BIGINT,
  aura_points INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Administrator clearance required.';
  END IF;

  RETURN QUERY
  SELECT
    r.student_id,
    COALESCE(MAX(p.full_name), '') AS full_name,
    COALESCE(MAX(p.branch), '') AS branch,
    COALESCE(MAX(p.division), '') AS division,
    MAX(p.pass_out_year) AS pass_out_year,
    COUNT(DISTINCT r.id)::BIGINT AS total_reports,
    COUNT(DISTINCT CASE WHEN r.verification_status = 'VERIFIED' THEN r.id END)::BIGINT AS verified_reports,
    COUNT(DISTINCT CASE WHEN r.status = 'RESOLVED' THEN r.id END)::BIGINT AS resolved_reports,
    public.calculate_student_aura(r.student_id) AS aura_points
  FROM public.reports r
  LEFT JOIN public.student_profiles p ON p.student_id = r.student_id
  WHERE r.moderation_status = 'ACTIVE'
  GROUP BY r.student_id
  ORDER BY total_reports DESC, aura_points DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_student_contributions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_student_contributions() TO authenticated;
