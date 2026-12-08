-- ============================================================================
-- CAMPUS RADAR — Initial Supabase Schema, Triggers, Storage & RLS Policies
-- Run this script in the Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. STUDENT PROFILES & ROLES
CREATE TABLE IF NOT EXISTS public.student_profiles (
  student_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  full_name TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  division TEXT NOT NULL DEFAULT '',
  pass_out_year INTEGER CHECK (pass_out_year IS NULL OR (pass_out_year BETWEEN 2020 AND 2040)),
  aura_points INTEGER NOT NULL DEFAULT 0 CHECK (aura_points >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. REPORTS (Sequential IDs starting at #1001, never reused after deletion)
CREATE TABLE IF NOT EXISTS public.reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY (START WITH 1001 INCREMENT BY 1) PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (
    category IN (
      'Electrical',
      'Classroom',
      'Sanitation',
      'Water',
      'Accessibility',
      'Infrastructure',
      'Connectivity'
    )
  ),
  wing TEXT NOT NULL CHECK (wing IN ('A', 'B', 'C')),
  location TEXT NOT NULL CHECK (char_length(trim(location)) BETWEEN 1 AND 120),
  description TEXT NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 1000),
  urgency INTEGER NOT NULL CHECK (urgency BETWEEN 1 AND 10),
  photo_path TEXT,
  photo_url TEXT,
  status TEXT NOT NULL DEFAULT 'UNRESOLVED' CHECK (status IN ('UNRESOLVED', 'RESOLVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. REPORT VOTES (One vote per student per report)
CREATE TABLE IF NOT EXISTS public.report_votes (
  report_id BIGINT NOT NULL REFERENCES public.reports(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vote_value SMALLINT NOT NULL CHECK (vote_value IN (-1, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (report_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_reports_student_id_created
  ON public.reports(student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_report_votes_report_id
  ON public.report_votes(report_id);

-- ============================================================================
-- 4. HELPER FUNCTIONS & TRIGGERS
-- ============================================================================

-- Non-recursive admin check for RLS policies
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.student_profiles
    WHERE student_id = auth.uid()
      AND role = 'admin'
  );
$$;

-- Automatically create a student profile when a new user signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.student_profiles (student_id, full_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', '')
  )
  ON CONFLICT (student_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Prevent students from modifying restricted fields (role, aura_points)
CREATE OR REPLACE FUNCTION public.protect_profile_restricted_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := NOW();

  IF NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Only administrators can modify user roles.';
    END IF;
    IF NEW.aura_points IS DISTINCT FROM OLD.aura_points THEN
      RAISE EXCEPTION 'Students cannot modify their own Aura Points.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.student_profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.student_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_restricted_fields();

-- Prevent students from modifying admin-controlled report status
CREATE OR REPLACE FUNCTION public.protect_report_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Only administrators can change report resolution status.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_report_status ON public.reports;
CREATE TRIGGER trg_protect_report_status
  BEFORE UPDATE ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_report_status();

-- Backend vote aggregation helper for the authenticated user's reports
CREATE OR REPLACE FUNCTION public.get_my_reports_with_votes()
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
    COALESCE(MAX(CASE WHEN v.student_id = auth.uid() THEN v.vote_value ELSE NULL END), 0)::SMALLINT AS my_vote
  FROM public.reports r
  LEFT JOIN public.report_votes v ON v.report_id = r.id
  WHERE r.student_id = auth.uid() OR public.is_admin()
  GROUP BY r.id
  ORDER BY r.created_at DESC, r.id DESC;
$$;

-- ============================================================================
-- 5. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_votes ENABLE ROW LEVEL SECURITY;

-- Profiles: students view/edit own row; admins view/update all
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.student_profiles;
CREATE POLICY "profiles_select_own_or_admin"
  ON public.student_profiles
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "profiles_insert_own" ON public.student_profiles;
CREATE POLICY "profiles_insert_own"
  ON public.student_profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (student_id = auth.uid() AND role = 'student' AND aura_points = 0);

DROP POLICY IF EXISTS "profiles_update_own_or_admin" ON public.student_profiles;
CREATE POLICY "profiles_update_own_or_admin"
  ON public.student_profiles
  FOR UPDATE
  TO authenticated
  USING (student_id = auth.uid() OR public.is_admin())
  WITH CHECK (student_id = auth.uid() OR public.is_admin());

-- Reports: students view/insert/delete own; admins view/update/delete all
DROP POLICY IF EXISTS "reports_select_own_or_admin" ON public.reports;
CREATE POLICY "reports_select_own_or_admin"
  ON public.reports
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "reports_insert_own" ON public.reports;
CREATE POLICY "reports_insert_own"
  ON public.reports
  FOR INSERT
  TO authenticated
  WITH CHECK (student_id = auth.uid() AND status = 'UNRESOLVED');

DROP POLICY IF EXISTS "reports_update_admin_only" ON public.reports;
CREATE POLICY "reports_update_admin_only"
  ON public.reports
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "reports_delete_own_or_admin" ON public.reports;
CREATE POLICY "reports_delete_own_or_admin"
  ON public.reports
  FOR DELETE
  TO authenticated
  USING (student_id = auth.uid() OR public.is_admin());

-- Report Votes: students manage their own vote on accessible reports
DROP POLICY IF EXISTS "votes_select_accessible" ON public.report_votes;
CREATE POLICY "votes_select_accessible"
  ON public.report_votes
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.reports r
      WHERE r.id = report_id
        AND (r.student_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "votes_insert_own" ON public.report_votes;
CREATE POLICY "votes_insert_own"
  ON public.report_votes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.reports r
      WHERE r.id = report_id
        AND (r.student_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "votes_update_own" ON public.report_votes;
CREATE POLICY "votes_update_own"
  ON public.report_votes
  FOR UPDATE
  TO authenticated
  USING (student_id = auth.uid())
  WITH CHECK (student_id = auth.uid());

DROP POLICY IF EXISTS "votes_delete_own" ON public.report_votes;
CREATE POLICY "votes_delete_own"
  ON public.report_votes
  FOR DELETE
  TO authenticated
  USING (student_id = auth.uid());

-- ============================================================================
-- 6. SUPABASE STORAGE BUCKET FOR REPORT PHOTOS
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'report-photos',
  'report-photos',
  TRUE,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Storage RLS: users can upload/delete only inside their own <auth.uid()>/ folder
DROP POLICY IF EXISTS "report_photos_public_read" ON storage.objects;
CREATE POLICY "report_photos_public_read"
  ON storage.objects
  FOR SELECT
  TO public
  USING (bucket_id = 'report-photos');

DROP POLICY IF EXISTS "report_photos_authenticated_upload_own" ON storage.objects;
CREATE POLICY "report_photos_authenticated_upload_own"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'report-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS "report_photos_delete_own_or_admin" ON storage.objects;
CREATE POLICY "report_photos_delete_own_or_admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'report-photos'
    AND ((storage.foldername(name))[1] = auth.uid()::TEXT OR public.is_admin())
  );
