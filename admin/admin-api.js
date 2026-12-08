(() => {
  'use strict';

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

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function verifyAdminClearance(sb, user) {
    if (!user) return null;
    const { data: isAdmin, error: rpcErr } = await sb.rpc('is_admin');
    if (rpcErr || !isAdmin) {
      return null;
    }

    const { data: profile } = await sb
      .from('student_profiles')
      .select('student_id, full_name, role')
      .eq('student_id', user.id)
      .maybeSingle();

    if (!profile || profile.role !== 'admin') {
      return null;
    }

    return {
      id: user.id,
      email: user.email || '',
      fullName: profile.full_name || user.email || 'ADMIN OPERATOR',
      role: profile.role,
    };
  }

  async function getAdminSession() {
    const sb = getClient();
    const { data, error } = await sb.auth.getSession();
    if (error || !data?.session?.user) {
      return null;
    }
    return verifyAdminClearance(sb, data.session.user);
  }

  async function signInAdmin(email, password) {
    const sb = getClient();
    const { data, error } = await sb.auth.signInWithPassword({
      email: String(email || '').trim(),
      password: String(password || ''),
    });

    if (error) {
      throw new Error(error.message || 'Authentication failed.');
    }

    const adminUser = await verifyAdminClearance(sb, data?.user);
    if (!adminUser) {
      await sb.auth.signOut().catch(() => {});
      throw new Error('ACCESS DENIED: This account does not have administrator clearance.');
    }

    await logAdminAction(adminUser, 'ADMIN_LOGIN', null, null, 'Operator authenticated into Command Center.');
    return adminUser;
  }

  async function signOutAdmin() {
    const sb = getClient();
    await sb.auth.signOut();
  }

  async function logAdminAction(adminUser, action, reportId = null, clusterId = null, details = '') {
    if (!adminUser) return;
    const sb = getClient();
    await sb.from('admin_activity_log').insert({
      admin_id: adminUser.id,
      admin_email: adminUser.email || '',
      action,
      report_id: reportId ? Number(reportId) : null,
      cluster_id: clusterId ? Number(clusterId) : null,
      details: String(details || '').slice(0, 1000),
    });
  }

  async function fetchAllReports() {
    const sb = getClient();
    const { data, error } = await sb.rpc('get_admin_reports_with_votes');
    if (error) throw new Error(error.message || 'Failed to load incident reports.');
    return data || [];
  }

  async function fetchPublicCommandCenterReports() {
    const sb = getClient();
    const { data, error } = await sb.rpc('get_public_command_center_reports');
    if (error) throw new Error(error.message || 'Failed to load public Command Center telemetry.');
    return (data || []).map((r) => ({
      ...r,
      student_id: null,
      student_name: 'REDACTED (DEMO)',
      student_branch: '',
      student_division: '',
      moderation_status: 'ACTIVE',
    }));
  }

  function subscribeToLiveUpdates(onChange) {
    const sb = getClient();
    let timer = null;
    const trigger = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (typeof onChange === 'function') onChange();
      }, 350);
    };

    const channel = sb
      .channel('admin-command-center-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reports' }, trigger)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'report_votes' }, trigger)
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      sb.removeChannel(channel);
    };
  }

  async function verifyReport(reportId, verificationStatus, adminUser) {
    const sb = getClient();
    const { error } = await sb
      .from('reports')
      .update({ verification_status: verificationStatus })
      .eq('id', reportId);

    if (error) throw new Error(error.message || 'Failed to update verification status.');

    await logAdminAction(
      adminUser,
      verificationStatus === 'VERIFIED' ? 'REPORT_VERIFIED' : 'REPORT_VERIFICATION_UPDATED',
      reportId,
      null,
      `Verification status set to ${verificationStatus}.`
    );
  }

  async function setUnderReview(reportId, adminUser) {
    const sb = getClient();
    const { error } = await sb
      .from('reports')
      .update({ status: 'UNDER_REVIEW' })
      .eq('id', reportId);

    if (error) throw new Error(error.message || 'Failed to mark report under review.');

    await logAdminAction(
      adminUser,
      'REPORT_UNDER_REVIEW',
      reportId,
      null,
      'Report marked as UNDER_REVIEW for investigation.'
    );
  }

  async function resolveReport(reportId, resolutionNotes, adminUser) {
    const sb = getClient();
    const note = String(resolutionNotes || '').trim();
    const patch = {
      status: 'RESOLVED',
      resolved_at: new Date().toISOString(),
      resolved_by: adminUser.id,
    };
    if (note) {
      patch.resolution_notes = note;
    }

    const { error } = await sb.from('reports').update(patch).eq('id', reportId);
    if (error) throw new Error(error.message || 'Failed to resolve report.');

    await logAdminAction(
      adminUser,
      'REPORT_RESOLVED',
      reportId,
      null,
      note ? `Resolved with note: ${note}` : 'Marked as RESOLVED.'
    );
  }

  async function reopenReport(reportId, reason, adminUser) {
    const sb = getClient();
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new Error('An explanatory reason is required to reopen a report.');
    }

    // Preserve historical resolved_at & resolved_by; only update status to UNRESOLVED
    const { error } = await sb
      .from('reports')
      .update({ status: 'UNRESOLVED' })
      .eq('id', reportId);

    if (error) throw new Error(error.message || 'Failed to reopen report.');

    await addAdminNote(reportId, `[REOPENED] ${cleanReason}`, adminUser, true);
    await logAdminAction(
      adminUser,
      'REPORT_REOPENED',
      reportId,
      null,
      `Reopened to UNRESOLVED. Reason: ${cleanReason}`
    );
  }

  async function moderateReport(reportId, reason, adminUser) {
    const sb = getClient();
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new Error('A moderation explanation is required.');
    }

    const { error } = await sb
      .from('reports')
      .update({
        moderation_status: 'MODERATED',
        moderated_at: new Date().toISOString(),
        moderated_by: adminUser.id,
        moderation_reason: cleanReason,
      })
      .eq('id', reportId);

    if (error) throw new Error(error.message || 'Failed to moderate report.');

    await logAdminAction(
      adminUser,
      'REPORT_MODERATED',
      reportId,
      null,
      `Report moderated (soft-deleted). Reason: ${cleanReason}`
    );
  }

  async function restoreReport(reportId, adminUser) {
    const sb = getClient();
    const { error } = await sb
      .from('reports')
      .update({
        moderation_status: 'ACTIVE',
        moderation_reason: '',
      })
      .eq('id', reportId);

    if (error) throw new Error(error.message || 'Failed to restore report.');

    await logAdminAction(
      adminUser,
      'REPORT_RESTORED',
      reportId,
      null,
      'Moderated report restored to ACTIVE.'
    );
  }

  async function fetchAdminNotes(reportId) {
    const sb = getClient();
    const { data, error } = await sb
      .from('admin_notes')
      .select('id, report_id, admin_id, admin_email, note, created_at')
      .eq('report_id', reportId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message || 'Failed to load internal admin notes.');
    return data || [];
  }

  async function addAdminNote(reportId, note, adminUser, skipLog = false) {
    const sb = getClient();
    const cleanNote = String(note || '').trim();
    if (!cleanNote) throw new Error('Note cannot be empty.');

    const { data, error } = await sb
      .from('admin_notes')
      .insert({
        report_id: Number(reportId),
        admin_id: adminUser.id,
        admin_email: adminUser.email || '',
        note: cleanNote,
      })
      .select('id, report_id, admin_id, admin_email, note, created_at')
      .single();

    if (error) throw new Error(error.message || 'Failed to add internal admin note.');

    if (!skipLog) {
      await logAdminAction(
        adminUser,
        'ADMIN_NOTE_ADDED',
        reportId,
        null,
        `Added internal note: ${cleanNote.slice(0, 120)}`
      );
    }
    return data;
  }

  async function fetchClusters() {
    const sb = getClient();
    const { data: clusters, error: cErr } = await sb
      .from('issue_clusters')
      .select('*')
      .order('created_at', { ascending: false });

    if (cErr) throw new Error(cErr.message || 'Failed to load issue clusters.');

    const { data: members, error: mErr } = await sb
      .from('issue_cluster_members')
      .select('cluster_id, report_id');

    if (mErr) throw new Error(mErr.message || 'Failed to load cluster members.');

    const memberMap = new Map();
    (members || []).forEach((m) => {
      if (!memberMap.has(m.cluster_id)) memberMap.set(m.cluster_id, []);
      memberMap.get(m.cluster_id).push(Number(m.report_id));
    });

    return (clusters || []).map((c) => ({
      ...c,
      report_ids: memberMap.get(c.id) || [],
    }));
  }

  async function saveCluster({ clusterCode, title, category, wing, locationKey, status, notes, reportIds }, adminUser) {
    const sb = getClient();
    const { data: cluster, error: cErr } = await sb
      .from('issue_clusters')
      .upsert(
        {
          cluster_code: clusterCode,
          title,
          category,
          wing,
          location_key: locationKey,
          status,
          notes: notes || '',
          created_by: adminUser.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'cluster_code' }
      )
      .select('*')
      .single();

    if (cErr) throw new Error(cErr.message || 'Failed to save issue cluster.');

    if (Array.isArray(reportIds) && reportIds.length) {
      const rows = reportIds.map((rid) => ({
        cluster_id: cluster.id,
        report_id: Number(rid),
      }));
      const { error: mErr } = await sb
        .from('issue_cluster_members')
        .upsert(rows, { onConflict: 'cluster_id,report_id' });
      if (mErr) throw new Error(mErr.message || 'Failed to link cluster reports.');
    }

    await logAdminAction(
      adminUser,
      `CLUSTER_${status}`,
      null,
      cluster.id,
      `${clusterCode} (${title}) marked ${status} with ${reportIds.length} linked reports.`
    );

    return cluster;
  }

  async function updateClusterStatus(clusterId, status, notes, adminUser) {
    const sb = getClient();
    const patch = {
      status,
      updated_at: new Date().toISOString(),
    };
    if (typeof notes === 'string') {
      patch.notes = notes;
    }

    const { error } = await sb
      .from('issue_clusters')
      .update(patch)
      .eq('id', clusterId);

    if (error) throw new Error(error.message || 'Failed to update cluster status.');

    await logAdminAction(
      adminUser,
      `CLUSTER_${status}`,
      null,
      clusterId,
      `Cluster #${clusterId} updated to ${status}${notes ? `: ${notes}` : '.'}`
    );
  }

  async function fetchStudentContributions() {
    const sb = getClient();
    const { data, error } = await sb.rpc('get_admin_student_contributions');
    if (error) throw new Error(error.message || 'Failed to load student contributions.');
    return data || [];
  }

  async function fetchActivityLog(limit = 200) {
    const sb = getClient();
    const { data, error } = await sb
      .from('admin_activity_log')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw new Error(error.message || 'Failed to load administrative activity log.');
    return data || [];
  }

  async function fetchSettings() {
    const sb = getClient();
    const { data, error } = await sb
      .from('admin_settings')
      .select('*')
      .eq('id', 1)
      .single();

    if (error) throw new Error(error.message || 'Failed to load command center settings.');
    return data;
  }

  async function updateSettings(patch, adminUser) {
    const sb = getClient();
    const { data, error } = await sb
      .from('admin_settings')
      .update({
        auto_cluster_enabled: Boolean(patch.auto_cluster_enabled),
        critical_urgency_threshold: Number(patch.critical_urgency_threshold),
        sla_hours: Number(patch.sla_hours),
        updated_at: new Date().toISOString(),
        updated_by: adminUser.id,
      })
      .eq('id', 1)
      .select('*')
      .single();

    if (error) throw new Error(error.message || 'Failed to update settings.');

    await logAdminAction(
      adminUser,
      'SETTINGS_UPDATED',
      null,
      null,
      `Settings updated: auto_cluster=${data.auto_cluster_enabled}, critical_threshold=${data.critical_urgency_threshold}, sla_hours=${data.sla_hours}h.`
    );

    return data;
  }

  window.CampusRadarAdminAPI = {
    escapeHtml,
    getAdminSession,
    signInAdmin,
    signOutAdmin,
    fetchAllReports,
    fetchPublicCommandCenterReports,
    subscribeToLiveUpdates,
    verifyReport,
    setUnderReview,
    resolveReport,
    reopenReport,
    moderateReport,
    restoreReport,
    fetchAdminNotes,
    addAdminNote,
    fetchClusters,
    saveCluster,
    updateClusterStatus,
    fetchStudentContributions,
    fetchActivityLog,
    fetchSettings,
    updateSettings,
    logAdminAction,
  };
})();
