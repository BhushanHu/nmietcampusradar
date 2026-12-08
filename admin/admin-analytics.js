(() => {
  'use strict';

  const CATEGORIES = [
    'Electrical',
    'Classroom',
    'Sanitation',
    'Water',
    'Accessibility',
    'Infrastructure',
    'Connectivity',
  ];

  const WINGS = ['A', 'B', 'C'];

  const STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'been', 'are',
    'was', 'were', 'not', 'but', 'all', 'any', 'can', 'has', 'had', 'its', 'our',
    'out', 'too', 'very', 'near', 'room', 'wing', 'floor', 'issue', 'problem',
    'please', 'there', 'here', 'into', 'also', 'some', 'when', 'they',
  ]);

  const chartInstances = {};

  function destroyChart(id) {
    if (chartInstances[id]) {
      chartInstances[id].destroy();
      delete chartInstances[id];
    }
  }

  function tokenize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  }

  function jaccardSimilarity(tokensA, tokensB) {
    if (!tokensA.length || !tokensB.length) return 0;
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    let intersection = 0;
    setA.forEach((t) => {
      if (setB.has(t)) intersection += 1;
    });
    const union = setA.size + setB.size - intersection;
    return union > 0 ? intersection / union : 0;
  }

  function normalizeLocationKey(wing, location) {
    const cleanLoc = String(location || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    return `${String(wing || '').toUpperCase()}::${cleanLoc}`;
  }

  function extractFloorLabel(location) {
    const str = String(location || '');
    const m = str.match(/(?:floor|flr|f)\s*[-:#]?\s*(\d+|ground|g|basement|b)/i)
      || str.match(/(\d+)(?:st|nd|rd|th)\s*floor/i);
    if (m) return `Floor ${m[1].toUpperCase()}`;
    return str.trim() || 'Unspecified';
  }

  function detectRecurringClusters(reports, savedClusters = []) {
    const activeReports = reports.filter((r) => r.moderation_status !== 'MODERATED');
    const savedByCode = new Map();
    const savedReportIds = new Set();

    savedClusters.forEach((c) => {
      savedByCode.set(c.cluster_code, c);
      (c.report_ids || []).forEach((id) => savedReportIds.add(Number(id)));
    });

    // Group candidate pairs by same category + wing
    const n = activeReports.length;
    const parent = Array.from({ length: n }, (_, i) => i);

    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const tokensList = activeReports.map((r) => tokenize(`${r.location} ${r.description}`));

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = activeReports[i];
        const b = activeReports[j];
        if (a.category !== b.category || a.wing !== b.wing) continue;

        const locA = normalizeLocationKey(a.wing, a.location);
        const locB = normalizeLocationKey(b.wing, b.location);
        const sameLocation = locA === locB;

        const sim = jaccardSimilarity(tokensList[i], tokensList[j]);
        const hoursApart = Math.abs(new Date(a.created_at) - new Date(b.created_at)) / 36e5;
        const closeInTime = hoursApart <= 24 * 30; // within 30 days

        if ((sameLocation && (sim >= 0.15 || closeInTime)) || (sim >= 0.35 && closeInTime)) {
          union(i, j);
        }
      }
    }

    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(activeReports[i]);
    }

    const clusters = [];
    const clusteredReportIds = new Set();

    groups.forEach((items) => {
      if (items.length < 2) return;
      const sorted = [...items].sort((a, b) => Number(a.id) - Number(b.id));
      const ids = sorted.map((r) => Number(r.id));
      ids.forEach((id) => clusteredReportIds.add(id));

      const first = sorted[0];
      const code = `CL-${first.wing}-${first.category.slice(0, 3).toUpperCase()}-${ids[0]}`;
      const persisted = savedByCode.get(code) || savedClusters.find((c) =>
        (c.report_ids || []).some((rid) => ids.includes(Number(rid)))
      );

      const upvotes = sorted.reduce((s, r) => s + (Number(r.upvotes) || 0), 0);
      const downvotes = sorted.reduce((s, r) => s + (Number(r.downvotes) || 0), 0);
      const avgUrgency = sorted.reduce((s, r) => s + (Number(r.urgency) || 0), 0) / sorted.length;
      const unresolvedCount = sorted.filter((r) => r.status !== 'RESOLVED').length;

      let clusterStatus = persisted ? persisted.status : 'SUGGESTED';
      const resolutionStatus = unresolvedCount === 0 ? 'RESOLVED' : unresolvedCount === sorted.length ? 'UNRESOLVED' : 'PARTIAL';

      clusters.push({
        id: persisted ? persisted.id : null,
        cluster_code: persisted ? persisted.cluster_code : code,
        title: persisted ? persisted.title : `${first.category} Cluster — Wing ${first.wing} (${first.location})`,
        category: first.category,
        wing: first.wing,
        location: first.location,
        location_key: normalizeLocationKey(first.wing, first.location),
        status: clusterStatus,
        resolution_status: resolutionStatus,
        notes: persisted ? persisted.notes : '',
        reports: sorted,
        report_ids: ids,
        upvotes,
        downvotes,
        avg_urgency: Number(avgUrgency.toFixed(1)),
        oldest_created_at: sorted.reduce((min, r) => (r.created_at < min ? r.created_at : min), sorted[0].created_at),
      });
    });

    // Also include any persisted clusters whose reports might not have auto-matched
    savedClusters.forEach((sc) => {
      if (clusters.some((c) => c.id === sc.id || c.cluster_code === sc.cluster_code)) return;
      const linked = activeReports.filter((r) => (sc.report_ids || []).includes(Number(r.id)));
      if (!linked.length) return;
      linked.forEach((r) => clusteredReportIds.add(Number(r.id)));
      const upvotes = linked.reduce((s, r) => s + (Number(r.upvotes) || 0), 0);
      const downvotes = linked.reduce((s, r) => s + (Number(r.downvotes) || 0), 0);
      const avgUrgency = linked.reduce((s, r) => s + (Number(r.urgency) || 0), 0) / linked.length;
      const unresolvedCount = linked.filter((r) => r.status !== 'RESOLVED').length;

      clusters.push({
        id: sc.id,
        cluster_code: sc.cluster_code,
        title: sc.title,
        category: sc.category,
        wing: sc.wing,
        location: linked[0].location,
        location_key: sc.location_key,
        status: sc.status,
        resolution_status: unresolvedCount === 0 ? 'RESOLVED' : 'UNRESOLVED',
        notes: sc.notes || '',
        reports: linked,
        report_ids: linked.map((r) => Number(r.id)),
        upvotes,
        downvotes,
        avg_urgency: Number(avgUrgency.toFixed(1)),
        oldest_created_at: linked.reduce((min, r) => (r.created_at < min ? r.created_at : min), linked[0].created_at),
      });
    });

    clusters.sort((a, b) => b.reports.length - a.reports.length || b.avg_urgency - a.avg_urgency);
    return { clusters, clusteredReportIds };
  }

  function computePriorityQueue(reports, clusteredReportIds) {
    const now = Date.now();
    return reports
      .filter((r) => r.moderation_status !== 'MODERATED' && r.status !== 'RESOLVED')
      .map((r) => {
        const urgency = Number(r.urgency) || 1;
        const ageHours = Math.max(0, (now - new Date(r.created_at).getTime()) / 36e5);
        const ageDays = ageHours / 24;
        const netScore = Number(r.net_score) || 0;
        const voteActivity = (Number(r.upvotes) || 0) + (Number(r.downvotes) || 0);
        const isRecurring = clusteredReportIds.has(Number(r.id));

        // Transparent weighted priority score (0-100+ scale)
        const priorityScore =
          urgency * 10 +
          Math.min(ageDays * 2.5, 30) +
          Math.max(0, netScore) * 3 +
          voteActivity * 0.5 +
          (isRecurring ? 15 : 0);

        let tier = 'LOW';
        if (urgency >= 9) tier = 'CRITICAL';
        else if (urgency >= 7) tier = 'HIGH';
        else if (urgency >= 4) tier = 'MODERATE';

        return {
          ...r,
          age_hours: ageHours,
          age_days: ageDays,
          is_recurring: isRecurring,
          priority_score: Math.round(priorityScore),
          priority_tier: tier,
        };
      })
      .sort((a, b) => b.priority_score - a.priority_score || Number(b.urgency) - Number(a.urgency));
  }

  function computeHotspots(reports, clusters) {
    const active = reports.filter((r) => r.moderation_status !== 'MODERATED');
    const byLocation = new Map();

    const clusterCountsByLoc = new Map();
    clusters.forEach((c) => {
      if (c.status === 'DISMISSED') return;
      const key = normalizeLocationKey(c.wing, c.location);
      clusterCountsByLoc.set(key, (clusterCountsByLoc.get(key) || 0) + 1);
    });

    active.forEach((r) => {
      const key = normalizeLocationKey(r.wing, r.location);
      if (!byLocation.has(key)) {
        byLocation.set(key, {
          key,
          wing: r.wing,
          location: r.location,
          floor: extractFloorLabel(r.location),
          total: 0,
          unresolved: 0,
          urgencySum: 0,
          categories: {},
          recurringCount: clusterCountsByLoc.get(key) || 0,
        });
      }
      const entry = byLocation.get(key);
      entry.total += 1;
      if (r.status !== 'RESOLVED') entry.unresolved += 1;
      entry.urgencySum += Number(r.urgency) || 0;
      entry.categories[r.category] = (entry.categories[r.category] || 0) + 1;
    });

    const list = Array.from(byLocation.values()).map((e) => {
      const topCat = Object.entries(e.categories).sort((a, b) => b[1] - a[1])[0];
      return {
        ...e,
        avg_urgency: e.total ? Number((e.urgencySum / e.total).toFixed(1)) : 0,
        top_category: topCat ? topCat[0] : 'N/A',
      };
    });

    list.sort((a, b) => b.total - a.total || b.unresolved - a.unresolved || b.avg_urgency - a.avg_urgency);
    return list;
  }

  function filterReportsForAnalytics(reports, { rangeDays, category, wing, status }) {
    const now = Date.now();
    return reports.filter((r) => {
      if (r.moderation_status === 'MODERATED') return false;
      if (rangeDays && rangeDays !== 'ALL') {
        const cutoff = now - Number(rangeDays) * 86400000;
        if (new Date(r.created_at).getTime() < cutoff) return false;
      }
      if (category && category !== 'ALL' && r.category !== category) return false;
      if (wing && wing !== 'ALL' && r.wing !== wing) return false;
      if (status && status !== 'ALL' && r.status !== status) return false;
      return true;
    });
  }

  function renderAnalyticsCharts(reports, opts = {}) {
    if (!window.Chart) return;

    const { trendGranularity = 'daily', onCategoryClick } = opts;

    Chart.defaults.color = '#8B9A8F';
    Chart.defaults.borderColor = 'rgba(33, 46, 37, 0.7)';
    Chart.defaults.font.family = "'JetBrains Mono', monospace";
    Chart.defaults.font.size = 11;

    // A. Bar Graph — Issues by Category
    const catCounts = CATEGORIES.map((c) => reports.filter((r) => r.category === c).length);
    destroyChart('chart-category');
    const ctxCat = document.getElementById('chart-category');
    if (ctxCat) {
      chartInstances['chart-category'] = new Chart(ctxCat, {
        type: 'bar',
        data: {
          labels: CATEGORIES,
          datasets: [{
            label: 'Reports',
            data: catCounts,
            backgroundColor: 'rgba(185, 255, 56, 0.72)',
            borderColor: '#B9FF38',
            borderWidth: 1,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          onClick: (_, elements) => {
            if (elements && elements.length && typeof onCategoryClick === 'function') {
              const idx = elements[0].index;
              onCategoryClick(CATEGORIES[idx]);
            }
          },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                afterLabel: () => 'Click bar to open filtered reports',
              },
            },
          },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // B. Donut Chart — Resolution Distribution
    const resolved = reports.filter((r) => r.status === 'RESOLVED').length;
    const unresolved = reports.filter((r) => r.status === 'UNRESOLVED').length;
    const underReview = reports.filter((r) => r.status === 'UNDER_REVIEW').length;
    const total = Math.max(1, resolved + unresolved + underReview);

    destroyChart('chart-resolution');
    const ctxRes = document.getElementById('chart-resolution');
    if (ctxRes) {
      chartInstances['chart-resolution'] = new Chart(ctxRes, {
        type: 'doughnut',
        data: {
          labels: [
            `Resolved (${resolved} · ${Math.round((resolved / total) * 100)}%)`,
            `Unresolved (${unresolved} · ${Math.round((unresolved / total) * 100)}%)`,
            `Under Review (${underReview} · ${Math.round((underReview / total) * 100)}%)`,
          ],
          datasets: [{
            data: [resolved, unresolved, underReview],
            backgroundColor: ['#47A863', '#FF4D4D', '#F5B041'],
            borderColor: '#090D0C',
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
          plugins: {
            legend: { position: 'bottom' },
          },
        },
      });
    }

    // C. Line Graph — Submission Trends (Daily or Weekly)
    const buckets = new Map();
    reports.forEach((r) => {
      const d = new Date(r.created_at);
      let key;
      if (trendGranularity === 'weekly') {
        const day = d.getUTCDay();
        const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
        key = monday.toISOString().slice(0, 10);
      } else {
        key = d.toISOString().slice(0, 10);
      }
      buckets.set(key, (buckets.get(key) || 0) + 1);
    });
    const sortedKeys = Array.from(buckets.keys()).sort();

    destroyChart('chart-trends');
    const ctxTrend = document.getElementById('chart-trends');
    if (ctxTrend) {
      chartInstances['chart-trends'] = new Chart(ctxTrend, {
        type: 'line',
        data: {
          labels: sortedKeys.length ? sortedKeys : ['No Data'],
          datasets: [{
            label: trendGranularity === 'weekly' ? 'Weekly Reports' : 'Daily Reports',
            data: sortedKeys.length ? sortedKeys.map((k) => buckets.get(k)) : [0],
            borderColor: '#B9FF38',
            backgroundColor: 'rgba(185, 255, 56, 0.14)',
            fill: true,
            tension: 0.28,
            pointRadius: 4,
            pointBackgroundColor: '#B9FF38',
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // D. Bar Graph — Wing-wise Distribution
    const wingCounts = WINGS.map((w) => reports.filter((r) => r.wing === w).length);
    destroyChart('chart-wing');
    const ctxWing = document.getElementById('chart-wing');
    if (ctxWing) {
      chartInstances['chart-wing'] = new Chart(ctxWing, {
        type: 'bar',
        data: {
          labels: WINGS.map((w) => `Wing ${w}`),
          datasets: [{
            label: 'Reports',
            data: wingCounts,
            backgroundColor: ['rgba(185,255,56,0.75)', 'rgba(71,168,99,0.75)', 'rgba(245,176,65,0.75)'],
            borderColor: ['#B9FF38', '#47A863', '#F5B041'],
            borderWidth: 1,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // F. Bar Graph — Urgency Distribution
    const urgLow = reports.filter((r) => r.urgency >= 1 && r.urgency <= 3).length;
    const urgMod = reports.filter((r) => r.urgency >= 4 && r.urgency <= 6).length;
    const urgHigh = reports.filter((r) => r.urgency >= 7 && r.urgency <= 8).length;
    const urgCrit = reports.filter((r) => r.urgency >= 9 && r.urgency <= 10).length;

    destroyChart('chart-urgency');
    const ctxUrg = document.getElementById('chart-urgency');
    if (ctxUrg) {
      chartInstances['chart-urgency'] = new Chart(ctxUrg, {
        type: 'bar',
        data: {
          labels: ['1-3 LOW', '4-6 MODERATE', '7-8 HIGH', '9-10 CRITICAL'],
          datasets: [{
            label: 'Reports',
            data: [urgLow, urgMod, urgHigh, urgCrit],
            backgroundColor: ['#5A6B5F', '#B9FF38', '#F5B041', '#FF4D4D'],
            borderWidth: 0,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // G. Resolution Performance Over Time
    const resolvedBuckets = new Map();
    reports
      .filter((r) => r.status === 'RESOLVED' && r.resolved_at)
      .forEach((r) => {
        const key = new Date(r.resolved_at).toISOString().slice(0, 10);
        resolvedBuckets.set(key, (resolvedBuckets.get(key) || 0) + 1);
      });
    const resKeys = Array.from(resolvedBuckets.keys()).sort();

    destroyChart('chart-resolution-trend');
    const ctxResTrend = document.getElementById('chart-resolution-trend');
    if (ctxResTrend) {
      chartInstances['chart-resolution-trend'] = new Chart(ctxResTrend, {
        type: 'line',
        data: {
          labels: resKeys.length ? resKeys : ['No Resolutions Yet'],
          datasets: [{
            label: 'Resolved Reports',
            data: resKeys.length ? resKeys.map((k) => resolvedBuckets.get(k)) : [0],
            borderColor: '#47A863',
            backgroundColor: 'rgba(71, 168, 99, 0.16)',
            fill: true,
            tension: 0.25,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }
  }

  function computeResolutionMetrics(reports) {
    const active = reports.filter((r) => r.moderation_status !== 'MODERATED');
    const resolved = active.filter((r) => r.status === 'RESOLVED');
    const unresolved = active.filter((r) => r.status === 'UNRESOLVED');
    const underReview = active.filter((r) => r.status === 'UNDER_REVIEW');

    const durationsHours = resolved
      .filter((r) => r.resolved_at && r.created_at)
      .map((r) => Math.max(0, (new Date(r.resolved_at) - new Date(r.created_at)) / 36e5));

    const avgHours = durationsHours.length
      ? durationsHours.reduce((a, b) => a + b, 0) / durationsHours.length
      : null;

    const resolutionPct = active.length ? Math.round((resolved.length / active.length) * 100) : 0;

    const longestUnresolved = active
      .filter((r) => r.status !== 'RESOLVED')
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .slice(0, 10);

    return {
      total: active.length,
      resolvedCount: resolved.length,
      unresolvedCount: unresolved.length,
      underReviewCount: underReview.length,
      avgHours,
      resolutionPct,
      longestUnresolved,
    };
  }

  function exportReportsCsv(reports) {
    const headers = [
      'Report ID',
      'Category',
      'Wing',
      'Location',
      'Urgency',
      'Verification Status',
      'Resolution Status',
      'Submission Date',
      'Resolution Date',
      'Upvotes',
      'Downvotes',
      'Net Votes',
      'Moderation Status',
    ];

    const escapeCsv = (val) => {
      const s = String(val ?? '');
      if (/[",\n\r]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const rows = reports.map((r) => [
      `#${r.id}`,
      r.category,
      `Wing ${r.wing}`,
      r.location,
      r.urgency,
      r.verification_status || 'UNVERIFIED',
      r.status,
      r.created_at ? new Date(r.created_at).toISOString() : '',
      r.resolved_at ? new Date(r.resolved_at).toISOString() : '',
      r.upvotes ?? 0,
      r.downvotes ?? 0,
      r.net_score ?? 0,
      r.moderation_status || 'ACTIVE',
    ]);

    const csvContent = [headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `campus-radar-reports-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function getDemoSampleReports() {
    const now = Date.now();
    const h = (hrs) => new Date(now - hrs * 3600000).toISOString();
    return [
      {
        id: 'DEMO-01', is_demo_sample: true, category: 'Electrical', wing: 'B', location: 'Floor 2 — Lab 204',
        description: '[SAMPLE] Ceiling fans and AC breaker tripping repeatedly during afternoon lab sessions.',
        urgency: 9, photo_url: null, status: 'UNRESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(6), upvotes: 14, downvotes: 1, net_score: 13, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-02', is_demo_sample: true, category: 'Electrical', wing: 'B', location: 'Floor 2 — Lab 204',
        description: '[SAMPLE] Three overhead fans not working in Lab 204, power board sparking near switch.',
        urgency: 8, photo_url: null, status: 'UNDER_REVIEW', verification_status: 'VERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(18), upvotes: 9, downvotes: 0, net_score: 9, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-03', is_demo_sample: true, category: 'Water', wing: 'C', location: 'Floor 2 — Drinking Cooler',
        description: '[SAMPLE] Water cooler leaking onto corridor floor creating slip hazard.',
        urgency: 8, photo_url: null, status: 'UNRESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(28), upvotes: 11, downvotes: 1, net_score: 10, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-04', is_demo_sample: true, category: 'Sanitation', wing: 'A', location: 'Floor 1 — Washroom Block',
        description: '[SAMPLE] Exhaust fan offline and water supply low in Wing A ground/1st floor washroom.',
        urgency: 7, photo_url: null, status: 'RESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '[SAMPLE] Maintenance replaced valve and exhaust motor.', resolved_at: h(12), created_at: h(64), upvotes: 8, downvotes: 0, net_score: 8, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-05', is_demo_sample: true, category: 'Connectivity', wing: 'C', location: 'Floor 3 — Seminar Hall',
        description: '[SAMPLE] Campus Wi-Fi access point drops every 10 minutes during lectures.',
        urgency: 6, photo_url: null, status: 'UNDER_REVIEW', verification_status: 'UNVERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(40), upvotes: 12, downvotes: 2, net_score: 10, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-06', is_demo_sample: true, category: 'Classroom', wing: 'A', location: 'Floor 2 — Room 201',
        description: '[SAMPLE] Projector HDMI port damaged and whiteboard mounting loose.',
        urgency: 5, photo_url: null, status: 'RESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '[SAMPLE] Replaced HDMI wall plate and tightened bracket.', resolved_at: h(24), created_at: h(96), upvotes: 5, downvotes: 0, net_score: 5, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-07', is_demo_sample: true, category: 'Accessibility', wing: 'B', location: 'Ground Floor — Main Ramp',
        description: '[SAMPLE] Tactile paving tiles loose near Wing B wheelchair ramp entrance.',
        urgency: 9, photo_url: null, status: 'UNRESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(50), upvotes: 19, downvotes: 0, net_score: 19, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-08', is_demo_sample: true, category: 'Infrastructure', wing: 'A', location: 'Floor 3 — Corridor',
        description: '[SAMPLE] Cracked floor tile and exposed cable conduit near staircase.',
        urgency: 7, photo_url: null, status: 'RESOLVED', verification_status: 'VERIFIED',
        resolution_notes: '[SAMPLE] Conduit re-anchored and tile replaced.', resolved_at: h(36), created_at: h(120), upvotes: 6, downvotes: 1, net_score: 5, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-09', is_demo_sample: true, category: 'Water', wing: 'C', location: 'Floor 2 — Drinking Cooler',
        description: '[SAMPLE] Cooler tap still dripping continuously in Wing C 2nd floor.',
        urgency: 7, photo_url: null, status: 'UNRESOLVED', verification_status: 'UNVERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(10), upvotes: 7, downvotes: 0, net_score: 7, moderation_status: 'ACTIVE',
      },
      {
        id: 'DEMO-10', is_demo_sample: true, category: 'Classroom', wing: 'B', location: 'Floor 1 — Room 105',
        description: '[SAMPLE] Two benches have broken hinges.',
        urgency: 3, photo_url: null, status: 'UNRESOLVED', verification_status: 'UNVERIFIED',
        resolution_notes: '', resolved_at: null, created_at: h(72), upvotes: 2, downvotes: 1, net_score: 1, moderation_status: 'ACTIVE',
      },
    ];
  }

  window.CampusRadarAdminAnalytics = {
    CATEGORIES,
    WINGS,
    detectRecurringClusters,
    computePriorityQueue,
    computeHotspots,
    filterReportsForAnalytics,
    renderAnalyticsCharts,
    computeResolutionMetrics,
    exportReportsCsv,
    getDemoSampleReports,
  };
})();
