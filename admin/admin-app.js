(() => {
  'use strict';

  const api = window.CampusRadarAdminAPI;
  const analytics = window.CampusRadarAdminAnalytics;
  const esc = api.escapeHtml;

  const PAGE_SIZE = 12;

  const state = {
    admin: null,
    isDemoMode: true,
    isDemoAdminSession: false,
    useSampleData: false,
    demoReports: null,
    demoNotes: new Map(),
    demoClusters: [],
    demoActivityLog: [],
    unsubscribeRealtime: null,
    reports: [],
    savedClusters: [],
    clusters: [],
    clusteredReportIds: new Set(),
    contributions: [],
    activityLog: [],
    settings: {
      auto_cluster_enabled: true,
      critical_urgency_threshold: 8,
      sla_hours: 48,
    },
    activeSection: 'command-center',
    reportPage: 1,
    studentFilterId: null,
    activeReportId: null,
    pendingAction: null,
  };

  function hasAdminControls() {
    return Boolean(state.admin || state.isDemoAdminSession);
  }

  // =========================================================================
  // Utilities
  // =========================================================================

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return String(iso);
    }
  }

  function formatDuration(hours) {
    if (hours === null || hours === undefined || Number.isNaN(hours)) return '—';
    if (hours < 1) return `${Math.round(hours * 60)}m`;
    if (hours < 48) return `${hours.toFixed(1)}h`;
    return `${(hours / 24).toFixed(1)}d`;
  }

  function animateCounter(el, target) {
    if (!el) return;
    const end = Number(target) || 0;
    const start = Number(el.dataset.val || 0);
    el.dataset.val = String(end);
    if (start === end) {
      el.textContent = String(end);
      return;
    }
    const duration = 360;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(start + (end - start) * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function statusBadge(status) {
    if (status === 'RESOLVED') return '<span class="badge badge--resolved">RESOLVED</span>';
    if (status === 'UNDER_REVIEW') return '<span class="badge badge--under-review">UNDER REVIEW</span>';
    return '<span class="badge badge--unresolved">UNRESOLVED</span>';
  }

  function verifyBadge(ver) {
    if (ver === 'VERIFIED') return '<span class="badge badge--verified">VERIFIED</span>';
    if (ver === 'FLAGGED') return '<span class="badge badge--under-review">FLAGGED</span>';
    if (ver === 'DISMISSED') return '<span class="badge badge--moderated">DISMISSED</span>';
    return '<span class="badge badge--unverified">UNVERIFIED</span>';
  }

  function urgencyBadge(u) {
    const n = Number(u) || 1;
    if (n >= 9) return `<span class="badge badge--critical">${n}/10 CRIT</span>`;
    if (n >= 7) return `<span class="badge badge--high">${n}/10 HIGH</span>`;
    if (n >= 4) return `<span class="badge badge--moderate">${n}/10 MOD</span>`;
    return `<span class="badge badge--low">${n}/10 LOW</span>`;
  }

  function showGlobalError(msg) {
    const el = document.getElementById('global-feedback');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = msg;
    el.hidden = false;
  }

  // =========================================================================
  // Clock & Navigation
  // =========================================================================

  function startUtcClock() {
    const el = document.getElementById('admin-utc-clock');
    if (!el) return;
    const tick = () => {
      const now = new Date();
      const hh = String(now.getUTCHours()).padStart(2, '0');
      const mm = String(now.getUTCMinutes()).padStart(2, '0');
      const ss = String(now.getUTCSeconds()).padStart(2, '0');
      el.textContent = `${hh}:${mm}:${ss} UTC`;
    };
    tick();
    setInterval(tick, 1000);
  }

  function switchSection(sectionId) {
    state.activeSection = sectionId;
    document.querySelectorAll('.section-view').forEach((sec) => {
      sec.hidden = sec.id !== `view-${sectionId}`;
    });
    document.querySelectorAll('#admin-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.section === sectionId);
    });

    // Close mobile sidebar
    const sidebar = document.getElementById('admin-sidebar');
    const toggle = document.getElementById('mobile-nav-toggle');
    if (sidebar) sidebar.classList.remove('is-open');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');

    if (sectionId === 'analytics') {
      renderAnalyticsView();
    }
  }

  // =========================================================================
  // Data Loading
  // =========================================================================

  async function refreshAllData() {
    showGlobalError('');
    try {
      if (state.admin) {
        const [reports, savedClusters, contributions, activityLog, settings] = await Promise.all([
          api.fetchAllReports(),
          api.fetchClusters(),
          api.fetchStudentContributions(),
          api.fetchActivityLog(),
          api.fetchSettings(),
        ]);

        state.reports = reports;
        state.savedClusters = savedClusters;
        state.contributions = contributions;
        state.activityLog = activityLog;
        if (settings) state.settings = settings;
      } else if (state.isDemoAdminSession) {
        if (!state.demoReports) {
          state.demoReports = analytics.getDemoSampleReports().map((r) => ({ ...r }));
        }
        state.reports = state.demoReports;
        state.savedClusters = state.demoClusters;
        state.contributions = buildDemoContributions(state.demoReports);
        state.activityLog = state.demoActivityLog;
      } else {
        state.savedClusters = [];
        state.contributions = [];
        state.activityLog = [];
        state.reports = state.useSampleData
          ? analytics.getDemoSampleReports()
          : await api.fetchPublicCommandCenterReports();
      }

      const detected = state.settings.auto_cluster_enabled
        ? analytics.detectRecurringClusters(state.reports, state.savedClusters)
        : { clusters: [], clusteredReportIds: new Set() };

      state.clusters = detected.clusters;
      state.clusteredReportIds = detected.clusteredReportIds;

      renderAllViews();
    } catch (err) {
      showGlobalError(err.message || 'Failed to synchronize Command Center data.');
    }
  }

  function buildDemoContributions(reports) {
    const map = new Map();
    reports
      .filter((r) => r.moderation_status !== 'MODERATED')
      .forEach((r, idx) => {
        const sid = r.student_id || `demo-student-${(idx % 4) + 1}`;
        if (!map.has(sid)) {
          map.set(sid, {
            student_id: sid,
            full_name: `DEMO STUDENT ${(idx % 4) + 1}`,
            branch: ['CSE', 'IT', 'ENTC', 'MECH'][idx % 4],
            division: ['A', 'B'][idx % 2],
            total_reports: 0,
            verified_reports: 0,
            resolved_reports: 0,
            aura_points: 0,
          });
        }
        const entry = map.get(sid);
        entry.total_reports += 1;
        if (r.verification_status === 'VERIFIED') entry.verified_reports += 1;
        if (r.status === 'RESOLVED') entry.resolved_reports += 1;
        entry.aura_points += Number(r.net_score || 0);
      });
    return Array.from(map.values()).sort((a, b) => b.total_reports - a.total_reports);
  }

  function renderAllViews() {
    renderCommandCenter();
    renderReportsTable();
    renderPriorityQueue();
    renderRecurringClusters();
    renderHotspots();
    renderStudentContributions();
    renderResolutionTracking();
    renderActivityLog();
    renderSettingsForm();
    if (state.activeSection === 'analytics') {
      renderAnalyticsView();
    }
  }

  // =========================================================================
  // 01. Command Center
  // =========================================================================

  function renderCommandCenter() {
    const active = state.reports.filter((r) => r.moderation_status !== 'MODERATED');
    const unresolved = active.filter((r) => r.status === 'UNRESOLVED');
    const resolved = active.filter((r) => r.status === 'RESOLVED');
    const review = active.filter((r) => r.status === 'UNDER_REVIEW');
    const critThresh = Number(state.settings.critical_urgency_threshold) || 8;
    const critical = active.filter((r) => r.status !== 'RESOLVED' && Number(r.urgency) >= critThresh);
    const activeClusters = state.clusters.filter((c) => c.status !== 'DISMISSED');

    animateCounter(document.getElementById('kpi-total'), active.length);
    animateCounter(document.getElementById('kpi-unresolved'), unresolved.length);
    animateCounter(document.getElementById('kpi-resolved'), resolved.length);
    animateCounter(document.getElementById('kpi-review'), review.length);
    animateCounter(document.getElementById('kpi-critical'), critical.length);
    animateCounter(document.getElementById('kpi-recurring'), activeClusters.length);

    document.getElementById('nav-badge-reports').textContent = String(active.length);
    document.getElementById('nav-badge-critical').textContent = String(critical.length);
    document.getElementById('nav-badge-clusters').textContent = String(activeClusters.length);

    // Watchlist
    const watchlistEl = document.getElementById('cc-watchlist');
    const topCritical = critical
      .sort((a, b) => Number(b.urgency) - Number(a.urgency) || new Date(a.created_at) - new Date(b.created_at))
      .slice(0, 5);

    if (!topCritical.length) {
      watchlistEl.innerHTML = '<div class="empty-state">NO UNRESOLVED CRITICAL INCIDENTS</div>';
    } else {
      watchlistEl.innerHTML = topCritical
        .map(
          (r) => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; padding:0.65rem 0; border-bottom:1px solid var(--border-grid); cursor:pointer;" data-open-report="${r.id}">
            <div>
              <div><span class="mono-id">#${esc(r.id)}</span> <strong>${esc(r.category)}</strong> — Wing ${esc(r.wing)} / ${esc(r.location)}</div>
              <div style="font-size:0.78rem; color:var(--ink-secondary); margin-top:0.15rem;">${esc(r.description.slice(0, 85))}${r.description.length > 85 ? '…' : ''}</div>
            </div>
            <div style="display:flex; gap:0.4rem; align-items:center;">
              ${urgencyBadge(r.urgency)}
              ${statusBadge(r.status)}
            </div>
          </div>`
        )
        .join('');
    }

    // Recent
    const recentEl = document.getElementById('cc-recent');
    const recent = active.slice(0, 5);
    if (!recent.length) {
      recentEl.innerHTML = '<div class="empty-state">NO INCIDENT SIGNALS RECORDED YET</div>';
    } else {
      recentEl.innerHTML = recent
        .map(
          (r) => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; padding:0.65rem 0; border-bottom:1px solid var(--border-grid); cursor:pointer;" data-open-report="${r.id}">
            <div>
              <div><span class="mono-id">#${esc(r.id)}</span> <strong>${esc(r.category)}</strong> — Wing ${esc(r.wing)} / ${esc(r.location)}</div>
              <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--ink-muted); margin-top:0.15rem;">${esc(formatDate(r.created_at))}</div>
            </div>
            <div style="display:flex; gap:0.4rem; align-items:center;">
              ${verifyBadge(r.verification_status)}
              ${statusBadge(r.status)}
            </div>
          </div>`
        )
        .join('');
    }
  }

  // =========================================================================
  // 02. Analytics
  // =========================================================================

  function renderAnalyticsView() {
    const rangeDays = document.getElementById('ana-range').value;
    const category = document.getElementById('ana-category').value;
    const wing = document.getElementById('ana-wing').value;
    const status = document.getElementById('ana-status').value;
    const granularity = document.getElementById('ana-granularity').value;

    const filtered = analytics.filterReportsForAnalytics(state.reports, {
      rangeDays,
      category,
      wing,
      status,
    });

    const metrics = analytics.computeResolutionMetrics(filtered);
    document.getElementById('ana-res-summary').textContent =
      `AVG: ${formatDuration(metrics.avgHours)} · ${metrics.resolutionPct}% RESOLVED`;

    analytics.renderAnalyticsCharts(filtered, {
      trendGranularity: granularity,
      onCategoryClick: (cat) => {
        document.getElementById('rep-filter-category').value = cat;
        document.getElementById('rep-filter-status').value = 'ALL';
        state.reportPage = 1;
        renderReportsTable();
        switchSection('reports');
      },
    });

    const hotspots = analytics.computeHotspots(filtered, state.clusters);
    const tbody = document.getElementById('ana-hotspot-tbody');
    if (!hotspots.length) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state">NO DATA FOR SELECTED FILTERS</div></td></tr>';
      return;
    }
    tbody.innerHTML = hotspots
      .slice(0, 12)
      .map(
        (h, i) => `
        <tr>
          <td class="mono-id">#${i + 1}</td>
          <td>Wing ${esc(h.wing)} — ${esc(h.location)}</td>
          <td>${h.total}</td>
          <td style="color:${h.unresolved > 0 ? '#ff8e8e' : '#7ee39b'}">${h.unresolved}</td>
          <td>${h.avg_urgency}/10</td>
          <td>${h.recurringCount}</td>
        </tr>`
      )
      .join('');
  }

  // =========================================================================
  // 03. Report Management
  // =========================================================================

  function getFilteredSortedReports() {
    const q = (document.getElementById('rep-search').value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('rep-filter-status').value;
    const catFilter = document.getElementById('rep-filter-category').value;
    const wingFilter = document.getElementById('rep-filter-wing').value;
    const sortBy = document.getElementById('rep-sort').value;

    let list = state.reports.filter((r) => {
      if (statusFilter === 'MODERATED') {
        if (r.moderation_status !== 'MODERATED') return false;
      } else {
        if (r.moderation_status === 'MODERATED') return false;
        if (statusFilter === 'UNRESOLVED' && r.status !== 'UNRESOLVED') return false;
        if (statusFilter === 'UNDER_REVIEW' && r.status !== 'UNDER_REVIEW') return false;
        if (statusFilter === 'RESOLVED' && r.status !== 'RESOLVED') return false;
        if (statusFilter === 'CRITICAL' && Number(r.urgency) < 9) return false;
        if (statusFilter === 'HIGH' && (Number(r.urgency) < 7 || Number(r.urgency) > 8)) return false;
        if (statusFilter === 'LOW' && Number(r.urgency) > 3) return false;
      }

      if (catFilter !== 'ALL' && r.category !== catFilter) return false;
      if (wingFilter !== 'ALL' && r.wing !== wingFilter) return false;
      if (state.studentFilterId && String(r.student_id || '') !== String(state.studentFilterId)) return false;

      if (q) {
        const hay = `#${r.id} ${r.category} wing ${r.wing} ${r.location} ${r.description} ${r.student_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'oldest') return new Date(a.created_at) - new Date(b.created_at);
      if (sortBy === 'urgency') return Number(b.urgency) - Number(a.urgency) || Number(b.id) - Number(a.id);
      if (sortBy === 'upvotes') return Number(b.upvotes) - Number(a.upvotes);
      if (sortBy === 'downvotes') return Number(b.downvotes) - Number(a.downvotes);
      if (sortBy === 'longest_unresolved') {
        const aUn = a.status !== 'RESOLVED' ? 0 : 1;
        const bUn = b.status !== 'RESOLVED' ? 0 : 1;
        if (aUn !== bUn) return aUn - bUn;
        return new Date(a.created_at) - new Date(b.created_at);
      }
      return new Date(b.created_at) - new Date(a.created_at) || Number(b.id) - Number(a.id);
    });

    return list;
  }

  function renderReportsTable() {
    const filtered = getFilteredSortedReports();
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (state.reportPage > totalPages) state.reportPage = totalPages;

    const start = (state.reportPage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    const tbody = document.getElementById('rep-tbody');
    if (!pageItems.length) {
      tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state">NO INCIDENT REPORTS MATCH CURRENT FILTERS</div></td></tr>';
    } else {
      tbody.innerHTML = pageItems
        .map(
          (r) => `
          <tr class="is-clickable" data-open-report="${r.id}">
            <td class="mono-id">#${esc(r.id)}</td>
            <td>
              <div style="font-weight:600;">${esc(r.category)} — Wing ${esc(r.wing)} / ${esc(r.location)}</div>
              <div style="font-size:0.76rem; color:var(--ink-secondary); margin-top:0.15rem;">
                ${esc(r.description.slice(0, 75))}${r.description.length > 75 ? '…' : ''}
              </div>
            </td>
            <td>${urgencyBadge(r.urgency)}</td>
            <td style="font-family:var(--font-mono); font-size:0.75rem;">
              <span style="color:#7ee39b;">▲${r.upvotes}</span> /
              <span style="color:#ff8e8e;">▼${r.downvotes}</span>
              <span style="color:var(--ink-secondary);">(${r.net_score >= 0 ? '+' : ''}${r.net_score})</span>
            </td>
            <td>${verifyBadge(r.verification_status)}</td>
            <td>${r.moderation_status === 'MODERATED' ? '<span class="badge badge--moderated">MODERATED</span>' : statusBadge(r.status)}</td>
            <td style="font-family:var(--font-mono); font-size:0.72rem; color:var(--ink-secondary);">${esc(formatDate(r.created_at))}</td>
            <td><button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" data-open-report="${r.id}">INSPECT</button></td>
          </tr>`
        )
        .join('');
    }

    document.getElementById('rep-page-info').textContent =
      `SHOWING ${filtered.length ? start + 1 : 0}–${Math.min(start + PAGE_SIZE, filtered.length)} OF ${filtered.length} RECORDS (PAGE ${state.reportPage}/${totalPages})`;
    document.getElementById('rep-prev-page').disabled = state.reportPage <= 1;
    document.getElementById('rep-next-page').disabled = state.reportPage >= totalPages;
  }

  // =========================================================================
  // Report Dossier Modal & Administrative Controls
  // =========================================================================

  function recordDemoLog(action, reportId, details) {
    state.demoActivityLog.unshift({
      id: Date.now(),
      admin_id: 'demo-admin',
      admin_email: 'DEMO ADMIN (SANDBOX)',
      action,
      report_id: reportId,
      cluster_id: null,
      details,
      created_at: new Date().toISOString(),
    });
  }

  async function execAdminAction(actionName, reportId, payload) {
    if (state.isDemoAdminSession) {
      const target = state.demoReports.find((item) => String(item.id) === String(reportId));
      if (!target) throw new Error('Demo report not found.');
      if (actionName === 'verify') {
        target.verification_status = payload.verificationStatus;
        recordDemoLog('REPORT_VERIFICATION_UPDATED', reportId, `Demo verification set to ${payload.verificationStatus}.`);
      } else if (actionName === 'under_review') {
        target.status = 'UNDER_REVIEW';
        recordDemoLog('REPORT_UNDER_REVIEW', reportId, 'Marked UNDER_REVIEW in Demo Admin Session.');
      } else if (actionName === 'resolve') {
        target.status = 'RESOLVED';
        target.resolved_at = new Date().toISOString();
        if (payload.note) target.resolution_notes = payload.note;
        recordDemoLog('REPORT_RESOLVED', reportId, payload.note ? `Resolved: ${payload.note}` : 'Marked RESOLVED.');
      } else if (actionName === 'reopen') {
        target.status = 'UNRESOLVED';
        const list = state.demoNotes.get(String(reportId)) || [];
        list.unshift({ admin_email: 'DEMO ADMIN', note: `[REOPENED] ${payload.reason}`, created_at: new Date().toISOString() });
        state.demoNotes.set(String(reportId), list);
        recordDemoLog('REPORT_REOPENED', reportId, `Reopened: ${payload.reason}`);
      } else if (actionName === 'moderate') {
        target.moderation_status = 'MODERATED';
        target.moderation_reason = payload.reason;
        recordDemoLog('REPORT_MODERATED', reportId, `Moderated: ${payload.reason}`);
      } else if (actionName === 'restore') {
        target.moderation_status = 'ACTIVE';
        target.moderation_reason = '';
        recordDemoLog('REPORT_RESTORED', reportId, 'Restored to ACTIVE.');
      }
      return;
    }

    if (!state.admin) {
      throw new Error('READ-ONLY MODE: Administrator authentication required.');
    }

    if (actionName === 'verify') return api.verifyReport(reportId, payload.verificationStatus, state.admin);
    if (actionName === 'under_review') return api.setUnderReview(reportId, state.admin);
    if (actionName === 'resolve') return api.resolveReport(reportId, payload.note, state.admin);
    if (actionName === 'reopen') return api.reopenReport(reportId, payload.reason, state.admin);
    if (actionName === 'moderate') return api.moderateReport(reportId, payload.reason, state.admin);
    if (actionName === 'restore') return api.restoreReport(reportId, state.admin);
  }

  async function openReportModal(reportId) {
    const r = state.reports.find((item) => String(item.id) === String(reportId));
    if (!r) return;
    state.activeReportId = r.id;

    const modal = document.getElementById('report-modal');
    const feedback = document.getElementById('rm-feedback');
    feedback.hidden = true;

    document.getElementById('rm-kicker').textContent = `INCIDENT DOSSIER // #${r.id} · WING ${r.wing}`;
    document.getElementById('rm-title').textContent = `${r.category.toUpperCase()} — ${r.location}`;
    document.getElementById('rm-date').textContent = formatDate(r.created_at);
    document.getElementById('rm-desc').textContent = r.description;

    const photoWrap = document.getElementById('rm-photo-wrap');
    photoWrap.innerHTML = r.photo_url
      ? `<img class="dossier-photo" src="${esc(r.photo_url)}" alt="Evidence photo for #${esc(r.id)}">`
      : `<div class="dossier-no-photo">NO PHOTOGRAPHIC EVIDENCE ATTACHED</div>`;

    const isAdminActive = hasAdminControls();
    const studentLabel = state.admin
      ? (r.student_name
          ? `${r.student_name}${r.student_branch ? ` (${r.student_branch} ${r.student_division})` : ''}`
          : `UUID: ${String(r.student_id || '').slice(0, 8)}…`)
      : state.isDemoAdminSession
        ? 'DEMO STUDENT (SANDBOX)'
        : 'REDACTED (READ-ONLY PREVIEW)';

    document.getElementById('rm-meta').innerHTML = `
      <div>STATUS: ${statusBadge(r.status)}</div>
      <div>VERIFICATION: ${verifyBadge(r.verification_status)}</div>
      <div>MODERATION: <span class="badge ${r.moderation_status === 'MODERATED' ? 'badge--moderated' : 'badge--resolved'}">${esc(r.moderation_status)}</span></div>
      <div>URGENCY: ${urgencyBadge(r.urgency)}</div>
      <div>VOTES: ▲ ${r.upvotes} · ▼ ${r.downvotes} · NET ${r.net_score >= 0 ? '+' : ''}${r.net_score}</div>
      <div>SUBMITTED BY: ${esc(studentLabel)}</div>
      ${r.resolved_at ? `<div>RESOLVED AT: ${esc(formatDate(r.resolved_at))}</div>` : ''}
      ${r.resolution_notes ? `<div>RESOLUTION NOTE: ${esc(r.resolution_notes)}</div>` : ''}
      ${r.moderation_reason ? `<div>MODERATION REASON: ${esc(r.moderation_reason)}</div>` : ''}
    `;

    const controls = document.getElementById('rm-controls');
    const isVerified = r.verification_status === 'VERIFIED';
    const isFlagged = r.verification_status === 'FLAGGED';
    const isResolved = r.status === 'RESOLVED';
    const isUnderReview = r.status === 'UNDER_REVIEW';
    const isModerated = r.moderation_status === 'MODERATED';

    const noteForm = document.getElementById('rm-note-form');
    const noteInput = document.getElementById('rm-note-input');
    const noteBtn = document.getElementById('rm-note-btn');
    if (noteForm) {
      noteForm.hidden = false;
      noteForm.style.display = 'flex';
      if (noteInput) {
        noteInput.disabled = !isAdminActive;
        noteInput.placeholder = isAdminActive
          ? 'Add internal investigation note...'
          : 'READ-ONLY MODE — Admin clearance required to add notes';
      }
      if (noteBtn) noteBtn.disabled = !isAdminActive;
    }

    const disabledAttr = isAdminActive ? '' : 'disabled';
    const readOnlyNotice = !isAdminActive
      ? `<div class="cr-feedback" style="margin:0 0 0.45rem; font-size:0.72rem; border-color:var(--border-lime); color:var(--ink-secondary);">
           READ-ONLY MODE — VIEWING ONLY: Activate Admin Mode to unlock controls (enforced by Supabase RLS).
         </div>`
      : '';

    controls.innerHTML = `
      ${readOnlyNotice}
      <button type="button" class="cr-btn cr-btn--sm ${isVerified ? 'cr-btn--secondary' : ''}" id="ctrl-verify" ${disabledAttr}>
        ${isVerified ? '✓ VERIFIED (CLICK TO UNVERIFY)' : '✓ VERIFY REPORT AUTHENTICITY'}
      </button>
      <button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" id="ctrl-flag" ${disabledAttr}>
        ${isFlagged ? '⚑ FLAGGED FOR REVIEW (UNFLAG)' : '⚑ FLAG FOR REVIEW'}
      </button>
      ${!isUnderReview && !isResolved ? `<button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" id="ctrl-review" ${disabledAttr}>⚑ MARK AS UNDER REVIEW</button>` : ''}
      ${!isResolved ? `<button type="button" class="cr-btn cr-btn--success cr-btn--sm" id="ctrl-resolve" ${disabledAttr}>✔ MARK AS RESOLVED</button>` : ''}
      ${isResolved ? `<button type="button" class="cr-btn cr-btn--danger cr-btn--sm" id="ctrl-reopen" ${disabledAttr}>↺ REOPEN AS UNRESOLVED</button>` : ''}
      ${!isModerated
        ? `<button type="button" class="cr-btn cr-btn--danger cr-btn--sm" id="ctrl-moderate" ${disabledAttr}>✕ MODERATE / SOFT-DELETE</button>`
        : `<button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" id="ctrl-restore" ${disabledAttr}>↺ RESTORE MODERATED REPORT</button>`
      }
    `;

    if (!isAdminActive) {
      modal.hidden = false;
      await loadModalNotes(r.id);
      return;
    }

    document.getElementById('ctrl-verify').addEventListener('click', async () => {
      try {
        await execAdminAction('verify', r.id, { verificationStatus: isVerified ? 'UNVERIFIED' : 'VERIFIED' });
        await refreshAllData();
        openReportModal(r.id);
      } catch (err) {
        feedback.textContent = err.message;
        feedback.hidden = false;
      }
    });

    document.getElementById('ctrl-flag').addEventListener('click', async () => {
      try {
        await execAdminAction('verify', r.id, { verificationStatus: isFlagged ? 'UNVERIFIED' : 'FLAGGED' });
        await refreshAllData();
        openReportModal(r.id);
      } catch (err) {
        feedback.textContent = err.message;
        feedback.hidden = false;
      }
    });

    const reviewBtn = document.getElementById('ctrl-review');
    if (reviewBtn) {
      reviewBtn.addEventListener('click', async () => {
        try {
          await execAdminAction('under_review', r.id, {});
          await refreshAllData();
          openReportModal(r.id);
        } catch (err) {
          feedback.textContent = err.message;
          feedback.hidden = false;
        }
      });
    }

    const resolveBtn = document.getElementById('ctrl-resolve');
    if (resolveBtn) {
      resolveBtn.addEventListener('click', () => {
        openActionModal({
          kicker: `RESOLVE INCIDENT // #${r.id}`,
          title: 'MARK REPORT AS RESOLVED',
          desc: 'Confirm resolution of this campus incident. You may include an optional resolution note.',
          label: 'RESOLUTION NOTE (OPTIONAL)',
          required: false,
          confirmText: 'CONFIRM RESOLVED',
          onConfirm: async (note) => {
            await execAdminAction('resolve', r.id, { note });
            await refreshAllData();
            openReportModal(r.id);
          },
        });
      });
    }

    const reopenBtn = document.getElementById('ctrl-reopen');
    if (reopenBtn) {
      reopenBtn.addEventListener('click', () => {
        openActionModal({
          kicker: `REOPEN INCIDENT // #${r.id}`,
          title: 'REOPEN AS UNRESOLVED',
          desc: 'Historical resolution timestamps will be preserved. Please provide a reason for reopening.',
          label: 'REASON FOR REOPENING (REQUIRED)',
          required: true,
          confirmText: 'REOPEN INCIDENT',
          onConfirm: async (reason) => {
            await execAdminAction('reopen', r.id, { reason });
            await refreshAllData();
            openReportModal(r.id);
          },
        });
      });
    }

    const modBtn = document.getElementById('ctrl-moderate');
    if (modBtn) {
      modBtn.addEventListener('click', () => {
        openActionModal({
          kicker: `MODERATE INCIDENT // #${r.id}`,
          title: 'MODERATE / ARCHIVE REPORT',
          desc: 'This soft-deletes the report from student views while preserving the audit trail and report ID.',
          label: 'MODERATION EXPLANATION (REQUIRED)',
          required: true,
          confirmText: 'MODERATE REPORT',
          onConfirm: async (reason) => {
            await execAdminAction('moderate', r.id, { reason });
            await refreshAllData();
            openReportModal(r.id);
          },
        });
      });
    }

    const restoreBtn = document.getElementById('ctrl-restore');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', async () => {
        try {
          await execAdminAction('restore', r.id, {});
          await refreshAllData();
          openReportModal(r.id);
        } catch (err) {
          feedback.textContent = err.message;
          feedback.hidden = false;
        }
      });
    }

    modal.hidden = false;
    await loadModalNotes(r.id);
  }

  async function loadModalNotes(reportId) {
    const listEl = document.getElementById('rm-notes-list');
    if (!hasAdminControls()) {
      listEl.innerHTML = '<div class="panel-sub">PROTECTED BY RLS // Internal admin notes are hidden in Read-Only Mode.</div>';
      return;
    }
    if (state.isDemoAdminSession) {
      const notes = state.demoNotes.get(String(reportId)) || [];
      if (!notes.length) {
        listEl.innerHTML = '<div class="panel-sub">No internal demo notes yet.</div>';
        return;
      }
      listEl.innerHTML = notes
        .map(
          (n) => `
          <div class="note-item">
            <div class="note-item__meta">${esc(n.admin_email)} · ${esc(formatDate(n.created_at))}</div>
            <div>${esc(n.note)}</div>
          </div>`
        )
        .join('');
      return;
    }
    listEl.innerHTML = '<div class="panel-sub">Loading internal notes...</div>';
    try {
      const notes = await api.fetchAdminNotes(reportId);
      if (!notes.length) {
        listEl.innerHTML = '<div class="panel-sub">No internal admin notes yet.</div>';
        return;
      }
      listEl.innerHTML = notes
        .map(
          (n) => `
          <div class="note-item">
            <div class="note-item__meta">${esc(n.admin_email || 'ADMIN')} · ${esc(formatDate(n.created_at))}</div>
            <div>${esc(n.note)}</div>
          </div>`
        )
        .join('');
    } catch (err) {
      listEl.innerHTML = `<div class="panel-sub" style="color:#ff8e8e;">${esc(err.message)}</div>`;
    }
  }

  function openActionModal(cfg) {
    state.pendingAction = cfg;
    document.getElementById('am-kicker').textContent = cfg.kicker;
    document.getElementById('am-title').textContent = cfg.title;
    document.getElementById('am-desc').textContent = cfg.desc;
    document.getElementById('am-note-label').textContent = cfg.label;
    document.getElementById('am-note-input').value = '';
    document.getElementById('am-confirm-btn').textContent = cfg.confirmText || 'CONFIRM';
    document.getElementById('am-error').hidden = true;
    document.getElementById('action-modal').hidden = false;
  }

  // =========================================================================
  // 04. Priority Queue
  // =========================================================================

  function renderPriorityQueue() {
    const tierFilter = document.getElementById('pri-tier-filter').value;
    const sortBy = document.getElementById('pri-sort').value;

    let queue = analytics.computePriorityQueue(state.reports, state.clusteredReportIds);
    if (tierFilter !== 'ALL') {
      queue = queue.filter((r) => r.priority_tier === tierFilter);
    }

    if (sortBy === 'newest') {
      queue.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    } else if (sortBy === 'age') {
      queue.sort((a, b) => b.age_hours - a.age_hours);
    } else if (sortBy === 'votes') {
      queue.sort((a, b) => Number(b.net_score) - Number(a.net_score));
    }

    const container = document.getElementById('pri-list');
    if (!queue.length) {
      container.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">NO UNRESOLVED INCIDENTS IN THIS PRIORITY TIER</div>';
      return;
    }

    container.innerHTML = queue
      .map(
        (r) => `
        <article class="intel-card">
          <div class="intel-card__top">
            <span class="mono-id">#${esc(r.id)} · SCORE ${r.priority_score}</span>
            ${urgencyBadge(r.urgency)}
          </div>
          <h3 class="intel-card__title">${esc(r.category)} — Wing ${esc(r.wing)} / ${esc(r.location)}</h3>
          <p style="font-size:0.84rem; color:var(--ink-secondary); margin:0; line-height:1.45;">
            ${esc(r.description.slice(0, 120))}${r.description.length > 120 ? '…' : ''}
          </p>
          <div class="intel-card__meta">
            <span>AGE: ${formatDuration(r.age_hours)}</span>
            <span>NET VOTES: ${r.net_score >= 0 ? '+' : ''}${r.net_score}</span>
            <span>STATUS: ${esc(r.status)}</span>
            <span>CLUSTER: ${r.is_recurring ? 'RECURRING' : 'STANDALONE'}</span>
          </div>
          <div class="intel-card__actions">
            <button type="button" class="cr-btn cr-btn--sm" data-open-report="${r.id}">INVESTIGATE →</button>
          </div>
        </article>`
      )
      .join('');
  }

  // =========================================================================
  // 05. Recurring Issues
  // =========================================================================

  function renderRecurringClusters() {
    const grid = document.getElementById('rec-grid');
    if (!state.clusters.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">NO RECURRING ISSUE CLUSTERS DETECTED YET</div>';
      return;
    }

    grid.innerHTML = state.clusters
      .map(
        (c, idx) => `
        <article class="intel-card">
          <div class="intel-card__top">
            <span class="mono-id">${esc(c.cluster_code)}</span>
            <span class="badge ${c.status === 'CONFIRMED' ? 'badge--verified' : c.status === 'DISMISSED' ? 'badge--moderated' : c.status === 'RESOLVED' ? 'badge--resolved' : 'badge--under-review'}">${esc(c.status)}</span>
          </div>
          <h3 class="intel-card__title">${esc(c.title)}</h3>
          <div class="intel-card__meta">
            <span>REPORTS: ${c.reports.length}</span>
            <span>AVG URGENCY: ${c.avg_urgency}/10</span>
            <span>VOTES: ▲${c.upvotes} / ▼${c.downvotes}</span>
            <span>OLDEST: ${esc(formatDate(c.oldest_created_at).split(',')[0])}</span>
          </div>
          <div style="font-family:var(--font-mono); font-size:0.7rem; color:var(--ink-secondary);">
            LINKED IDs: ${c.report_ids.map((id) => `#${id}`).join(', ')}
          </div>
          <div class="intel-card__actions">
            <button type="button" class="cr-btn cr-btn--sm" data-open-cluster="${idx}">INSPECT CLUSTER</button>
          </div>
        </article>`
      )
      .join('');
  }

  function openClusterModal(clusterIdx) {
    const c = state.clusters[clusterIdx];
    if (!c) return;

    document.getElementById('cm-kicker').textContent = `${c.cluster_code} · ${c.category.toUpperCase()} · WING ${c.wing}`;
    document.getElementById('cm-title').textContent = c.title;

    const body = document.getElementById('cm-body');
    const isAdminActive = hasAdminControls();
    const disabledAttr = isAdminActive ? '' : 'disabled';
    const clusterActionsMarkup = `
      ${!isAdminActive ? '<div class="panel-sub" style="margin-bottom:0.65rem;">READ-ONLY MODE — VIEWING ONLY: Cluster status mutations require Admin Control Mode.</div>' : ''}
      <div class="field-group">
        <label class="field-label" for="cm-notes">CLUSTER INVESTIGATION NOTES</label>
        <textarea class="cr-textarea" id="cm-notes" placeholder="Record cluster investigation or resolution notes..." ${disabledAttr}>${esc(c.notes || '')}</textarea>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem;">
        <button type="button" class="cr-btn cr-btn--sm" data-cluster-status="CONFIRMED" ${disabledAttr}>CONFIRM CLUSTER</button>
        <button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" data-cluster-status="INVESTIGATING" ${disabledAttr}>MARK INVESTIGATING</button>
        ${c.status === 'RESOLVED'
          ? `<button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" data-cluster-status="INVESTIGATING" ${disabledAttr}>↺ REOPEN CLUSTER</button>`
          : `<button type="button" class="cr-btn cr-btn--success cr-btn--sm" data-cluster-status="RESOLVED" ${disabledAttr}>MARK RESOLVED</button>`}
        <button type="button" class="cr-btn cr-btn--danger cr-btn--sm" data-cluster-status="DISMISSED" ${disabledAttr}>DISMISS FALSE MATCH</button>
      </div>
    `;

    body.innerHTML = `
      <div class="panel" style="margin-bottom:1rem;">
        <div class="panel-head">
          <span class="panel-title">CLUSTER ACTIONS</span>
          <span class="badge badge--under-review">${esc(c.status)}</span>
        </div>
        ${clusterActionsMarkup}
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">LINKED STUDENT REPORTS (${c.reports.length})</span>
          <span class="panel-sub">ORIGINAL REPORTS REMAIN INTACT</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:0.55rem;">
          ${c.reports
            .map(
              (r) => `
              <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; padding:0.65rem; background:var(--bg-panel); border:1px solid var(--border-grid);">
                <div>
                  <div><span class="mono-id">#${esc(r.id)}</span> · ${esc(r.location)}</div>
                  <div style="font-size:0.82rem; color:var(--ink-secondary); margin-top:0.2rem;">${esc(r.description)}</div>
                </div>
                <div style="display:flex; gap:0.4rem; align-items:center;">
                  ${statusBadge(r.status)}
                  <button type="button" class="cr-btn cr-btn--secondary cr-btn--sm" data-open-report="${r.id}">OPEN</button>
                </div>
              </div>`
            )
            .join('')}
        </div>
      </div>
    `;

    body.querySelectorAll('[data-cluster-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!hasAdminControls()) return;
        const newStatus = btn.dataset.clusterStatus;
        const notes = document.getElementById('cm-notes').value;
        try {
          if (state.isDemoAdminSession) {
            const existing = state.demoClusters.find((cl) => cl.cluster_code === c.cluster_code);
            if (existing) {
              existing.status = newStatus;
              existing.notes = notes;
            } else {
              state.demoClusters.push({
                id: Date.now(),
                cluster_code: c.cluster_code,
                title: c.title,
                category: c.category,
                wing: c.wing,
                location_key: c.location_key,
                status: newStatus,
                notes,
                report_ids: c.report_ids,
              });
            }
            recordDemoLog(`CLUSTER_${newStatus}`, null, `${c.cluster_code} marked ${newStatus}.`);
          } else if (c.id) {
            await api.updateClusterStatus(c.id, newStatus, notes, state.admin);
          } else {
            await api.saveCluster(
              {
                clusterCode: c.cluster_code,
                title: c.title,
                category: c.category,
                wing: c.wing,
                locationKey: c.location_key,
                status: newStatus,
                notes,
                reportIds: c.report_ids,
              },
              state.admin
            );
          }
          document.getElementById('cluster-modal').hidden = true;
          await refreshAllData();
        } catch (err) {
          showGlobalError(err.message);
        }
      });
    });

    document.getElementById('cluster-modal').hidden = false;
  }

  // =========================================================================
  // 06. Campus Hotspots
  // =========================================================================

  function renderHotspots() {
    const hotspots = analytics.computeHotspots(state.reports, state.clusters);
    const wingCounts = { A: 0, B: 0, C: 0 };
    state.reports
      .filter((r) => r.moderation_status !== 'MODERATED')
      .forEach((r) => {
        if (wingCounts[r.wing] !== undefined) wingCounts[r.wing] += 1;
      });
    const topWing = Object.entries(wingCounts).sort((a, b) => b[1] - a[1])[0];
    const topLoc = hotspots[0];
    const highestUnres = [...hotspots].sort((a, b) => b.unresolved - a.unresolved)[0];
    const highestUrg = [...hotspots].sort((a, b) => b.avg_urgency - a.avg_urgency)[0];

    document.getElementById('hotspot-kpis').innerHTML = `
      <article class="kpi-card kpi-card--lime">
        <span class="kpi-code">HOTSPOT // WING</span>
        <span class="kpi-label">MOST REPORTED WING</span>
        <span class="kpi-value">${topWing ? `WING ${topWing[0]}` : '—'}</span>
        <span class="kpi-meta">${topWing ? `${topWing[1]} TOTAL REPORTS` : ''}</span>
      </article>
      <article class="kpi-card">
        <span class="kpi-code">HOTSPOT // LOCATION</span>
        <span class="kpi-label">TOP REPORTED LOCATION</span>
        <span class="kpi-value" style="font-size:1.55rem;">${topLoc ? esc(topLoc.location) : '—'}</span>
        <span class="kpi-meta">${topLoc ? `WING ${topLoc.wing} · ${topLoc.total} REPORTS` : ''}</span>
      </article>
      <article class="kpi-card kpi-card--red">
        <span class="kpi-code">HOTSPOT // BACKLOG</span>
        <span class="kpi-label">HIGHEST UNRESOLVED</span>
        <span class="kpi-value" style="font-size:1.55rem;">${highestUnres ? esc(highestUnres.location) : '—'}</span>
        <span class="kpi-meta">${highestUnres ? `${highestUnres.unresolved} UNRESOLVED` : ''}</span>
      </article>
      <article class="kpi-card kpi-card--amber">
        <span class="kpi-code">HOTSPOT // SEVERITY</span>
        <span class="kpi-label">HIGHEST AVG URGENCY</span>
        <span class="kpi-value" style="font-size:1.55rem;">${highestUrg ? esc(highestUrg.location) : '—'}</span>
        <span class="kpi-meta">${highestUrg ? `${highestUrg.avg_urgency}/10 AVG URGENCY` : ''}</span>
      </article>
    `;

    const tbody = document.getElementById('hotspot-tbody');
    if (!hotspots.length) {
      tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state">NO LOCATION TELEMETRY AVAILABLE</div></td></tr>';
      return;
    }
    tbody.innerHTML = hotspots
      .map(
        (h, i) => `
        <tr class="is-clickable" data-hotspot-wing="${esc(h.wing)}" data-hotspot-loc="${esc(h.location)}">
          <td class="mono-id">#${i + 1}</td>
          <td>WING ${esc(h.wing)}</td>
          <td><strong>${esc(h.location)}</strong> <span style="color:var(--ink-muted); font-size:0.75rem;">(${esc(h.floor)})</span></td>
          <td>${esc(h.top_category)}</td>
          <td>${h.total}</td>
          <td style="color:${h.unresolved > 0 ? '#ff8e8e' : '#7ee39b'}">${h.unresolved}</td>
          <td>${h.avg_urgency}/10</td>
          <td>${h.recurringCount}</td>
        </tr>`
      )
      .join('');
  }

  // =========================================================================
  // 07. Student Contributions
  // =========================================================================

  function renderStudentContributions() {
    const list = state.contributions || [];
    const totalStudents = list.length;
    const totalReports = list.reduce((s, c) => s + Number(c.total_reports || 0), 0);
    const totalVerified = list.reduce((s, c) => s + Number(c.verified_reports || 0), 0);
    const totalAura = list.reduce((s, c) => s + Number(c.aura_points || 0), 0);

    document.getElementById('student-kpis').innerHTML = `
      <article class="kpi-card"><span class="kpi-code">CONTRIB // 01</span><span class="kpi-label">PARTICIPATING STUDENTS</span><span class="kpi-value">${totalStudents}</span></article>
      <article class="kpi-card"><span class="kpi-code">CONTRIB // 02</span><span class="kpi-label">TOTAL SUBMITTED</span><span class="kpi-value">${totalReports}</span></article>
      <article class="kpi-card kpi-card--lime"><span class="kpi-code">CONTRIB // 03</span><span class="kpi-label">VERIFIED REPORTS</span><span class="kpi-value">${totalVerified}</span></article>
      <article class="kpi-card kpi-card--green"><span class="kpi-code">CONTRIB // 04</span><span class="kpi-label">AGGREGATE AURA POINTS</span><span class="kpi-value">${totalAura}</span></article>
    `;

    const tbody = document.getElementById('student-tbody');
    if (!hasAdminControls()) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state">PROTECTED BY RLS // INDIVIDUAL STUDENT IDENTITIES &amp; DOSSIERS REQUIRE ADMIN CONTROL MODE</div></td></tr>';
      return;
    }
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state">NO STUDENT CONTRIBUTIONS RECORDED</div></td></tr>';
      return;
    }

    tbody.innerHTML = list
      .map(
        (c) => `
        <tr class="is-clickable" data-filter-student="${esc(c.student_id)}">
          <td>
            <strong>${esc(c.full_name || 'ANONYMOUS FIELD NODE')}</strong>
            <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--ink-muted);">${esc(String(c.student_id).slice(0, 8))}…</div>
          </td>
          <td>${esc(c.branch || '—')} ${c.division ? `/ ${esc(c.division)}` : ''}</td>
          <td>${c.total_reports}</td>
          <td>${c.verified_reports}</td>
          <td>${c.resolved_reports}</td>
          <td class="mono-id">${c.aura_points}</td>
        </tr>`
      )
      .join('');
  }

  // =========================================================================
  // 08. Resolution Tracking
  // =========================================================================

  function renderResolutionTracking() {
    const m = analytics.computeResolutionMetrics(state.reports);
    document.getElementById('resolution-kpis').innerHTML = `
      <article class="kpi-card"><span class="kpi-code">SLA // 01</span><span class="kpi-label">RESOLUTION RATE</span><span class="kpi-value">${m.resolutionPct}%</span></article>
      <article class="kpi-card kpi-card--lime"><span class="kpi-code">SLA // 02</span><span class="kpi-label">AVG RESOLUTION TIME</span><span class="kpi-value">${formatDuration(m.avgHours)}</span></article>
      <article class="kpi-card kpi-card--green"><span class="kpi-code">SLA // 03</span><span class="kpi-label">TOTAL RESOLVED</span><span class="kpi-value">${m.resolvedCount}</span></article>
      <article class="kpi-card kpi-card--red"><span class="kpi-code">SLA // 04</span><span class="kpi-label">PENDING BACKLOG</span><span class="kpi-value">${m.unresolvedCount + m.underReviewCount}</span></article>
    `;

    const longestEl = document.getElementById('resolution-longest');
    longestEl.innerHTML = m.longestUnresolved.length
      ? m.longestUnresolved
          .map(
            (r) => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:0.6rem 0; border-bottom:1px solid var(--border-grid); cursor:pointer;" data-open-report="${r.id}">
              <div>
                <span class="mono-id">#${esc(r.id)}</span> <strong>${esc(r.category)}</strong> — Wing ${esc(r.wing)} / ${esc(r.location)}
                <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--ink-muted);">OPEN SINCE ${esc(formatDate(r.created_at))}</div>
              </div>
              ${statusBadge(r.status)}
            </div>`
          )
          .join('')
      : '<div class="empty-state">NO UNRESOLVED REPORTS</div>';

    const recentResolved = state.reports
      .filter((r) => r.moderation_status !== 'MODERATED' && r.status === 'RESOLVED')
      .sort((a, b) => new Date(b.resolved_at || b.created_at) - new Date(a.resolved_at || a.created_at))
      .slice(0, 8);

    const recentEl = document.getElementById('resolution-recent');
    recentEl.innerHTML = recentResolved.length
      ? recentResolved
          .map(
            (r) => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:0.6rem 0; border-bottom:1px solid var(--border-grid); cursor:pointer;" data-open-report="${r.id}">
              <div>
                <span class="mono-id">#${esc(r.id)}</span> <strong>${esc(r.category)}</strong> — ${esc(r.location)}
                <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--ink-muted);">RESOLVED ${esc(formatDate(r.resolved_at))}</div>
              </div>
              <span class="badge badge--resolved">CLOSED</span>
            </div>`
          )
          .join('')
      : '<div class="empty-state">NO RESOLVED REPORTS YET</div>';
  }

  // =========================================================================
  // 09. Activity Log
  // =========================================================================

  function renderActivityLog() {
    const tbody = document.getElementById('activity-tbody');
    if (!hasAdminControls()) {
      const publicEvents = state.reports
        .filter((r) => r.moderation_status !== 'MODERATED')
        .slice(0, 10)
        .map((r) => ({
          created_at: r.resolved_at || r.created_at,
          actor: 'SYSTEM TELEMETRY',
          action: r.status === 'RESOLVED' ? 'PUBLIC_RESOLUTION_SUMMARY' : 'PUBLIC_SIGNAL_LOGGED',
          target: `#${r.id}`,
          details: `${r.category} — Wing ${r.wing} / ${r.location} (${r.status})`,
        }));
      if (!publicEvents.length) {
        tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state">PROTECTED BY RLS // ADMINISTRATIVE AUDIT LOGS REQUIRE ADMIN CONTROL MODE</div></td></tr>';
        return;
      }
      tbody.innerHTML = publicEvents
        .map(
          (ev) => `
          <tr>
            <td style="font-family:var(--font-mono); font-size:0.72rem; color:var(--ink-secondary); white-space:nowrap;">${esc(formatDate(ev.created_at))}</td>
            <td style="font-family:var(--font-mono); font-size:0.74rem; color:var(--ink-muted);">${esc(ev.actor)}</td>
            <td><span class="badge badge--unverified">${esc(ev.action)}</span></td>
            <td class="mono-id">${esc(ev.target)}</td>
            <td style="font-size:0.82rem; color:var(--ink-secondary);">${esc(ev.details)}</td>
          </tr>`
        )
        .join('');
      return;
    }
    if (!state.activityLog.length) {
      tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state">NO ADMINISTRATIVE ACTIONS LOGGED YET</div></td></tr>';
      return;
    }

    tbody.innerHTML = state.activityLog
      .map(
        (l) => `
        <tr>
          <td style="font-family:var(--font-mono); font-size:0.72rem; color:var(--ink-secondary); white-space:nowrap;">${esc(formatDate(l.created_at))}</td>
          <td style="font-family:var(--font-mono); font-size:0.74rem;">${esc(l.admin_email || String(l.admin_id).slice(0, 8))}</td>
          <td><span class="badge badge--verified">${esc(l.action)}</span></td>
          <td class="mono-id">${l.report_id ? `#${esc(l.report_id)}` : l.cluster_id ? `CL-${esc(l.cluster_id)}` : 'SYSTEM'}</td>
          <td style="font-size:0.82rem; color:var(--ink-secondary);">${esc(l.details)}</td>
        </tr>`
      )
      .join('');
  }

  // =========================================================================
  // 10. Settings
  // =========================================================================

  function renderSettingsForm() {
    const isAdminActive = hasAdminControls();
    const autoEl = document.getElementById('set-auto-cluster');
    const critEl = document.getElementById('set-critical-threshold');
    const slaEl = document.getElementById('set-sla-hours');
    autoEl.value = String(Boolean(state.settings.auto_cluster_enabled));
    critEl.value = String(state.settings.critical_urgency_threshold || 8);
    slaEl.value = String(state.settings.sla_hours || 48);
    autoEl.disabled = !isAdminActive;
    critEl.disabled = !isAdminActive;
    slaEl.disabled = !isAdminActive;
    const saveBtn = document.getElementById('settings-save-btn');
    if (saveBtn) {
      saveBtn.disabled = !isAdminActive;
      saveBtn.textContent = isAdminActive ? 'SAVE PARAMETERS' : 'READ-ONLY MODE (LOCKED)';
    }
  }

  // =========================================================================
  // Event Binding & Boot
  // =========================================================================

  function bindEvents() {
    document.getElementById('admin-refresh-btn').addEventListener('click', () => refreshAllData());

    const demoToggleBtn = document.getElementById('demo-toggle-sample-btn');
    if (demoToggleBtn) {
      demoToggleBtn.addEventListener('click', async () => {
        state.useSampleData = !state.useSampleData;
        updateDemoBanner();
        await refreshAllData();
      });
    }

    // Mobile nav toggle
    const mobileToggle = document.getElementById('mobile-nav-toggle');
    const sidebar = document.getElementById('admin-sidebar');
    mobileToggle.addEventListener('click', () => {
      const open = sidebar.classList.toggle('is-open');
      mobileToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    // Sidebar nav items & quick jump buttons
    document.querySelectorAll('#admin-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.dataset.section));
    });
    document.querySelectorAll('[data-jump]').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.dataset.jump));
    });

    // Global click delegation for opening reports, clusters, hotspots, and student filters
    document.addEventListener('click', (e) => {
      const repTrigger = e.target.closest('[data-open-report]');
      if (repTrigger) {
        openReportModal(repTrigger.dataset.openReport);
        return;
      }
      const clTrigger = e.target.closest('[data-open-cluster]');
      if (clTrigger) {
        openClusterModal(Number(clTrigger.dataset.openCluster));
        return;
      }
      const hotspotTrigger = e.target.closest('[data-hotspot-wing]');
      if (hotspotTrigger) {
        state.studentFilterId = null;
        document.getElementById('rep-filter-wing').value = hotspotTrigger.dataset.hotspotWing;
        document.getElementById('rep-search').value = hotspotTrigger.dataset.hotspotLoc;
        document.getElementById('rep-filter-status').value = 'ALL';
        state.reportPage = 1;
        renderReportsTable();
        switchSection('reports');
        return;
      }
      const studentTrigger = e.target.closest('[data-filter-student]');
      if (studentTrigger && hasAdminControls()) {
        state.studentFilterId = studentTrigger.dataset.filterStudent;
        document.getElementById('rep-search').value = '';
        document.getElementById('rep-filter-status').value = 'ALL';
        state.reportPage = 1;
        renderReportsTable();
        switchSection('reports');
      }
    });

    // Two-Stage Mode Toggle Button (ACTIVATE ADMIN MODE / EXIT ADMIN MODE)
    const modeToggleBtn = document.getElementById('admin-mode-toggle-btn');
    if (modeToggleBtn) {
      modeToggleBtn.addEventListener('click', async () => {
        if (hasAdminControls()) {
          if (state.admin) {
            await api.signOutAdmin().catch(() => {});
          }
          state.isDemoAdminSession = false;
          state.studentFilterId = null;
          await enterCommandCenter(null, true);
        } else {
          document.getElementById('auth-modal-error').hidden = true;
          document.getElementById('admin-auth-modal').hidden = false;
        }
      });
    }

    // Admin Clearance Modal events
    const authModal = document.getElementById('admin-auth-modal');
    document.getElementById('auth-modal-close').addEventListener('click', () => {
      authModal.hidden = true;
    });

    document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('auth-email').value;
      const password = document.getElementById('auth-password').value;
      const errEl = document.getElementById('auth-modal-error');
      const submitBtn = document.getElementById('auth-submit-btn');
      errEl.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'VERIFYING CLEARANCE...';
      try {
        const adminUser = await api.signInAdmin(email, password);
        state.isDemoAdminSession = false;
        state.useSampleData = false;
        authModal.hidden = true;
        document.getElementById('auth-password').value = '';
        await enterCommandCenter(adminUser, true);
      } catch (err) {
        errEl.textContent = err.message || 'Authentication failed.';
        errEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'AUTHENTICATE & ACTIVATE';
      }
    });

    document.getElementById('auth-demo-admin-btn').addEventListener('click', async () => {
      state.isDemoAdminSession = true;
      state.useSampleData = false;
      authModal.hidden = true;
      await enterCommandCenter(null, true);
    });

    // Report filters & pagination
    ['rep-search', 'rep-filter-status', 'rep-filter-category', 'rep-filter-wing', 'rep-sort'].forEach((id) => {
      document.getElementById(id).addEventListener('input', () => {
        state.studentFilterId = null;
        state.reportPage = 1;
        renderReportsTable();
      });
    });

    document.getElementById('rep-prev-page').addEventListener('click', () => {
      if (state.reportPage > 1) {
        state.reportPage -= 1;
        renderReportsTable();
      }
    });
    document.getElementById('rep-next-page').addEventListener('click', () => {
      state.reportPage += 1;
      renderReportsTable();
    });

    // Analytics filters
    ['ana-range', 'ana-category', 'ana-wing', 'ana-status', 'ana-granularity'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => renderAnalyticsView());
    });

    // Priority filters
    ['pri-tier-filter', 'pri-sort'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => renderPriorityQueue());
    });

    // CSV exports
    document.getElementById('cc-export-csv').addEventListener('click', () => {
      analytics.exportReportsCsv(state.reports.filter((r) => r.moderation_status !== 'MODERATED'));
    });
    document.getElementById('rep-export-csv').addEventListener('click', () => {
      analytics.exportReportsCsv(getFilteredSortedReports());
    });

    // Report modal close & notes form
    document.getElementById('rm-close').addEventListener('click', () => {
      document.getElementById('report-modal').hidden = true;
    });

    document.getElementById('rm-note-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!hasAdminControls()) return;
      const input = document.getElementById('rm-note-input');
      if (!state.activeReportId || !input.value.trim()) return;
      try {
        if (state.isDemoAdminSession) {
          const list = state.demoNotes.get(String(state.activeReportId)) || [];
          list.unshift({ admin_email: 'DEMO ADMIN (SANDBOX)', note: input.value.trim(), created_at: new Date().toISOString() });
          state.demoNotes.set(String(state.activeReportId), list);
          recordDemoLog('ADMIN_NOTE_ADDED', state.activeReportId, `Added demo note: ${input.value.trim().slice(0, 120)}`);
        } else {
          await api.addAdminNote(state.activeReportId, input.value.trim(), state.admin);
          state.activityLog = await api.fetchActivityLog();
        }
        input.value = '';
        await loadModalNotes(state.activeReportId);
        renderActivityLog();
      } catch (err) {
        const fb = document.getElementById('rm-feedback');
        fb.textContent = err.message;
        fb.hidden = false;
      }
    });

    // Action confirmation modal
    const closeActionModal = () => {
      state.pendingAction = null;
      document.getElementById('action-modal').hidden = true;
    };
    document.getElementById('am-cancel').addEventListener('click', closeActionModal);
    document.getElementById('am-cancel-btn').addEventListener('click', closeActionModal);
    document.getElementById('am-confirm-btn').addEventListener('click', async () => {
      if (!state.pendingAction) return;
      const val = document.getElementById('am-note-input').value.trim();
      const errEl = document.getElementById('am-error');
      if (state.pendingAction.required && !val) {
        errEl.textContent = 'This field is required before confirming.';
        errEl.hidden = false;
        return;
      }
      const btn = document.getElementById('am-confirm-btn');
      btn.disabled = true;
      try {
        await state.pendingAction.onConfirm(val);
        closeActionModal();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    // Cluster modal close
    document.getElementById('cm-close').addEventListener('click', () => {
      document.getElementById('cluster-modal').hidden = true;
    });

    // Settings form
    document.getElementById('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!hasAdminControls()) return;
      const fb = document.getElementById('settings-feedback');
      fb.hidden = true;
      const nextPatch = {
        auto_cluster_enabled: document.getElementById('set-auto-cluster').value === 'true',
        critical_urgency_threshold: Number(document.getElementById('set-critical-threshold').value),
        sla_hours: Number(document.getElementById('set-sla-hours').value),
      };
      try {
        if (state.isDemoAdminSession) {
          state.settings = { ...state.settings, ...nextPatch };
          recordDemoLog('SETTINGS_UPDATED', null, `Demo settings updated: sla=${nextPatch.sla_hours}h`);
        } else {
          const updated = await api.updateSettings(nextPatch, state.admin);
          state.settings = updated;
        }
        fb.className = 'cr-feedback is-success';
        fb.textContent = state.isDemoAdminSession
          ? 'Demo Command Center parameters updated (sandbox only).'
          : 'Command Center parameters saved to Supabase.';
        fb.hidden = false;
        await refreshAllData();
      } catch (err) {
        fb.className = 'cr-feedback is-error';
        fb.textContent = err.message;
        fb.hidden = false;
      }
    });
  }

  function updateModeUI(animate = false) {
    const indicator = document.getElementById('admin-mode-indicator');
    const toggleBtn = document.getElementById('admin-mode-toggle-btn');
    const mainEl = document.querySelector('.admin-main');

    if (indicator) {
      indicator.classList.remove('is-readonly', 'is-admin', 'is-demo-admin');
      if (state.admin) {
        indicator.textContent = 'ADMIN CONTROL MODE — ACTIVE';
        indicator.classList.add('is-admin');
      } else if (state.isDemoAdminSession) {
        indicator.textContent = 'DEMO ADMIN SESSION — SAMPLE DATA';
        indicator.classList.add('is-demo-admin');
      } else {
        indicator.textContent = 'READ-ONLY MODE — VIEWING ONLY';
        indicator.classList.add('is-readonly');
      }
    }

    if (toggleBtn) {
      if (hasAdminControls()) {
        toggleBtn.textContent = 'EXIT ADMIN MODE';
        toggleBtn.classList.add('cr-btn--secondary');
      } else {
        toggleBtn.textContent = 'ACTIVATE ADMIN MODE';
        toggleBtn.classList.remove('cr-btn--secondary');
      }
    }

    if (animate && mainEl) {
      mainEl.classList.remove('is-mode-switching');
      void mainEl.offsetWidth;
      mainEl.classList.add('is-mode-switching');
    }
  }

  function updateDemoBanner() {
    const banner = document.getElementById('demo-mode-banner');
    const textEl = document.getElementById('demo-mode-text');
    const btn = document.getElementById('demo-toggle-sample-btn');
    if (!banner) return;

    if (state.admin) {
      banner.hidden = true;
      return;
    }

    banner.hidden = false;
    if (state.isDemoAdminSession) {
      textEl.innerHTML = '<strong style="color:var(--accent-amber);">DEMO ADMIN SESSION ACTIVE</strong> // SANDBOXED SAMPLE DATASET (REAL CAMPUS RECORDS PROTECTED)';
      btn.hidden = true;
    } else if (state.useSampleData) {
      btn.hidden = false;
      textEl.innerHTML = '<strong style="color:var(--accent-amber);">SAMPLE DEMO DATASET ACTIVE</strong> // SEPARATE DEMONSTRATION RECORDS (NOT MIXED WITH LIVE STUDENT REPORTS)';
      btn.textContent = 'VIEW LIVE DATABASE';
    } else {
      btn.hidden = false;
      textEl.innerHTML = '<strong style="color:var(--accent-lime);">READ-ONLY MODE — VIEWING ONLY</strong> // LIVE SUPABASE TELEMETRY (ADMIN MUTATIONS LOCKED BY RLS)';
      btn.textContent = 'LOAD SAMPLE DATASET';
    }
  }

  async function enterCommandCenter(adminUser, animate = false) {
    state.admin = adminUser;
    state.isDemoMode = !hasAdminControls();

    updateModeUI(animate);
    updateDemoBanner();
    await refreshAllData();

    if (!state.unsubscribeRealtime) {
      state.unsubscribeRealtime = api.subscribeToLiveUpdates(() => {
        if (!state.useSampleData && !state.isDemoAdminSession) {
          refreshAllData();
        }
      });
    }
  }

  async function boot() {
    startUtcClock();
    bindEvents();
    try {
      const adminUser = await api.getAdminSession();
      await enterCommandCenter(adminUser, false);
    } catch (err) {
      showGlobalError(err.message || 'Unable to initialize Supabase session.');
      renderAllViews();
    }
  }

  boot();
})();
