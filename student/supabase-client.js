(() => {
  'use strict';

  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
  const STUDENT_ID_KEY = 'cr_student_uuid';

  let clientInstance = null;

  function getConfig() {
    const cfg = window.CAMPUS_RADAR_CONFIG || {};
    const url = String(cfg.NEXT_PUBLIC_SUPABASE_URL || cfg.SUPABASE_URL || '').trim();
    const key = String(
      cfg.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        cfg.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        cfg.SUPABASE_ANON_KEY ||
        ''
    ).trim();

    if (!url || !key || url.includes('YOUR-PROJECT-REF') || key.includes('YOUR-SUPABASE-')) {
      throw new Error(
        'Supabase configuration missing. Ensure NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are configured (or defined in /config.js).'
      );
    }
    return { SUPABASE_URL: url, SUPABASE_ANON_KEY: key };
  }

  function getClient() {
    if (clientInstance) return clientInstance;
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      throw new Error('Supabase JS library failed to load.');
    }
    const cfg = getConfig();
    clientInstance = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    return clientInstance;
  }

  let cachedStudentId = null;
  let sessionPromise = null;

  async function ensureAnonymousSession() {
    if (cachedStudentId) return cachedStudentId;
    if (sessionPromise) return sessionPromise;

    sessionPromise = (async () => {
      const sb = getClient();
      try {
        const { data: sessionData } = await sb.auth.getSession();
        if (sessionData?.session?.user?.id) {
          cachedStudentId = sessionData.session.user.id;
          return cachedStudentId;
        }

        const { data: anonData, error: anonErr } = await sb.auth.signInAnonymously();
        if (!anonErr && anonData?.user?.id) {
          cachedStudentId = anonData.user.id;
          return cachedStudentId;
        }

        if (anonErr) {
          console.warn(
            '[Campus Radar] Supabase Anonymous Sign-Ins are disabled on the Auth server; using persistent local anonymous UUID fallback.',
            anonErr.message
          );
        }
      } catch (err) {
        console.warn('[Campus Radar] Anonymous session check failed; using persistent fallback UUID.', err);
      }

      cachedStudentId = getFallbackStudentId();
      return cachedStudentId;
    })();

    return sessionPromise;
  }

  function getFallbackStudentId() {
    let id = '';
    try {
      id = window.localStorage.getItem(STUDENT_ID_KEY) || '';
    } catch {
      id = '';
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      id =
        window.crypto && typeof window.crypto.randomUUID === 'function'
          ? window.crypto.randomUUID()
          : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
              const r = (Math.random() * 16) | 0;
              const v = c === 'x' ? r : (r & 0x3) | 0x8;
              return v.toString(16);
            });
      try {
        window.localStorage.setItem(STUDENT_ID_KEY, id);
      } catch {
        // Ignore storage write errors in restricted browsing modes
      }
    }
    return id;
  }

  async function requireAuth({ authContainer, appContainer, onAuthenticated }) {
    const sb = getClient();
    const studentId = await ensureAnonymousSession();

    if (authContainer) {
      authContainer.innerHTML = '';
      authContainer.hidden = true;
    }
    if (appContainer) {
      appContainer.hidden = false;
    }

    await onAuthenticated({ id: studentId }, sb);
  }

  function validateImageFile(file) {
    if (!file) return { valid: true };
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      return {
        valid: false,
        error: 'Unsupported image format. Please upload a JPG, PNG, or WebP image.',
      };
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return {
        valid: false,
        error: 'Image exceeds the 5 MB size limit. Please choose a smaller file.',
      };
    }
    return { valid: true };
  }

  async function uploadReportPhoto(userId, file) {
    const check = validateImageFile(file);
    if (!check.valid) {
      throw new Error(check.error);
    }

    const sb = getClient();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
    const safeExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext) ? ext : 'jpg';
    const filePath = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;

    const { error: uploadError } = await sb.storage
      .from('report-photos')
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type,
      });

    if (uploadError) {
      throw new Error(`Photo upload failed: ${uploadError.message}`);
    }

    const { data: urlData } = sb.storage.from('report-photos').getPublicUrl(filePath);
    if (!urlData || !urlData.publicUrl) {
      throw new Error('Photo uploaded, but public URL could not be resolved.');
    }

    return {
      photoPath: filePath,
      photoUrl: urlData.publicUrl,
    };
  }

  async function createReport({ userId, category, wing, location, description, urgency, photoFile }) {
    const sb = getClient();
    let photoPath = null;
    let photoUrl = null;

    if (photoFile) {
      const uploaded = await uploadReportPhoto(userId, photoFile);
      photoPath = uploaded.photoPath;
      photoUrl = uploaded.photoUrl;
    }

    const { data, error } = await sb
      .from('reports')
      .insert({
        student_id: userId,
        category,
        wing,
        location: location.trim(),
        description: description.trim(),
        urgency: Number(urgency),
        photo_path: photoPath,
        photo_url: photoUrl,
      })
      .select('id, category, wing, location, description, urgency, photo_path, photo_url, status, created_at')
      .single();

    if (error) {
      if (photoPath) {
        await sb.storage.from('report-photos').remove([photoPath]).catch(() => {});
      }
      throw new Error(error.message || 'Database rejected the report submission.');
    }

    return data;
  }

  async function fetchMyReports() {
    const sb = getClient();
    const studentId = await ensureAnonymousSession();
    const { data, error } = await sb.rpc('get_my_reports_with_votes', {
      p_student_id: studentId,
    });
    if (error) {
      throw new Error(error.message || 'Failed to load reports.');
    }
    return data || [];
  }

  async function castVote({ reportId, userId, currentVote, clickedVote }) {
    const sb = getClient();

    if (currentVote === clickedVote) {
      const { error } = await sb
        .from('report_votes')
        .delete()
        .eq('report_id', reportId)
        .eq('student_id', userId);
      if (error) throw new Error(error.message || 'Failed to remove vote.');
    } else if (currentVote === 0) {
      const { error } = await sb
        .from('report_votes')
        .insert({ report_id: reportId, student_id: userId, vote_value: clickedVote });
      if (error) throw new Error(error.message || 'Failed to record vote.');
    } else {
      const { error } = await sb
        .from('report_votes')
        .update({ vote_value: clickedVote })
        .eq('report_id', reportId)
        .eq('student_id', userId);
      if (error) throw new Error(error.message || 'Failed to update vote.');
    }

    const reports = await fetchMyReports();
    return reports.find((r) => Number(r.id) === Number(reportId)) || null;
  }

  async function deleteReport({ reportId, userId, photoPath }) {
    const sb = getClient();
    const { error } = await sb
      .from('reports')
      .delete()
      .eq('id', reportId)
      .eq('student_id', userId);

    if (error) {
      throw new Error(error.message || 'Failed to delete report.');
    }

    if (photoPath) {
      await sb.storage.from('report-photos').remove([photoPath]).catch(() => {});
    }
  }

  async function fetchProfile(userId) {
    const sb = getClient();
    const { data: rows, error } = await sb.rpc('get_student_dossier', {
      p_student_id: userId,
    });

    if (error) {
      throw new Error(error.message || 'Failed to load student dossier.');
    }

    const existing = Array.isArray(rows) ? rows[0] : rows;
    if (existing) {
      return existing;
    }

    const { error: insertError } = await sb
      .from('student_profiles')
      .insert({ student_id: userId });

    if (insertError) {
      throw new Error(insertError.message || 'Failed to initialize student dossier.');
    }

    const { data: createdRows, error: refetchError } = await sb.rpc('get_student_dossier', {
      p_student_id: userId,
    });
    if (refetchError) {
      throw new Error(refetchError.message || 'Failed to load student dossier.');
    }
    return Array.isArray(createdRows) ? createdRows[0] : createdRows;
  }

  async function fetchAuraPoints(userId) {
    const sb = getClient();
    const { data, error } = await sb.rpc('calculate_student_aura', {
      p_student_id: userId,
    });
    if (error) {
      throw new Error(error.message || 'Failed to calculate Aura Points.');
    }
    return Number(data ?? 0);
  }

  function subscribeToAuraUpdates(userId, onAuraChange) {
    const sb = getClient();
    const refresh = async () => {
      try {
        const nextAura = await fetchAuraPoints(userId);
        onAuraChange(nextAura);
      } catch {
        // Ignore transient realtime refresh errors
      }
    };

    const channel = sb
      .channel(`aura-watch-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'report_votes' },
        refresh
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'reports' },
        refresh
      )
      .subscribe();

    return () => {
      sb.removeChannel(channel);
    };
  }

  async function saveProfile(userId, { fullName, branch, division, passOutYear }) {
    const sb = getClient();
    const { data, error } = await sb
      .from('student_profiles')
      .update({
        full_name: fullName.trim(),
        branch: branch.trim(),
        division: division.trim(),
        pass_out_year: passOutYear ? Number(passOutYear) : null,
      })
      .eq('student_id', userId)
      .select('student_id, role, full_name, branch, division, pass_out_year, aura_points')
      .single();

    if (error) {
      throw new Error(error.message || 'Failed to save student dossier.');
    }
    return data;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.CampusRadarAPI = {
    ALLOWED_IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    getClient,
    getStudentId: getFallbackStudentId,
    ensureAnonymousSession,
    requireAuth,
    validateImageFile,
    createReport,
    fetchMyReports,
    castVote,
    deleteReport,
    fetchProfile,
    fetchAuraPoints,
    subscribeToAuraUpdates,
    saveProfile,
    escapeHtml,
  };
})();
