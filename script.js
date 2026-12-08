(() => {
  'use strict';

  const SWEEP_DURATION_MS = 9000;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointerQuery = window.matchMedia('(pointer: fine)');

  /**
   * Update live UTC clock readout (real system time, no synthetic metrics).
   */
  function startUtcClock() {
    const clockEl = document.getElementById('live-utc');
    if (!clockEl) return;

    const renderClock = () => {
      const now = new Date();
      const hh = String(now.getUTCHours()).padStart(2, '0');
      const mm = String(now.getUTCMinutes()).padStart(2, '0');
      const ss = String(now.getUTCSeconds()).padStart(2, '0');
      clockEl.textContent = `${hh}:${mm}:${ss} UTC`;
    };

    renderClock();
    window.setInterval(renderClock, 1000);
  }

  /**
   * Keep the azimuth readout synced with the rotating radar sweep
   * and apply subtle damped pointer parallax when motion is allowed.
   */
  function initMotionController() {
    const rootStyle = document.documentElement.style;
    const azimuthEl = document.getElementById('live-azimuth');

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let rafId = null;
    const startTime = performance.now();

    const onPointerMove = (event) => {
      if (reducedMotionQuery.matches || !finePointerQuery.matches) return;
      const normX = event.clientX / window.innerWidth - 0.5;
      const normY = event.clientY / window.innerHeight - 0.5;
      targetX = normX * -18;
      targetY = normY * -14;
    };

    const resetParallax = () => {
      targetX = 0;
      targetY = 0;
      currentX = 0;
      currentY = 0;
      rootStyle.setProperty('--px', '0px');
      rootStyle.setProperty('--py', '0px');
    };

    const tick = (now) => {
      if (reducedMotionQuery.matches) {
        if (azimuthEl) azimuthEl.textContent = '038°';
        resetParallax();
        rafId = null;
        return;
      }

      if (azimuthEl) {
        const elapsed = (now - startTime) % SWEEP_DURATION_MS;
        const deg = Math.floor((elapsed / SWEEP_DURATION_MS) * 360);
        azimuthEl.textContent = `${String(deg).padStart(3, '0')}°`;
      }

      currentX += (targetX - currentX) * 0.08;
      currentY += (targetY - currentY) * 0.08;

      if (Math.abs(currentX) > 0.01 || Math.abs(currentY) > 0.01) {
        rootStyle.setProperty('--px', `${currentX.toFixed(2)}px`);
        rootStyle.setProperty('--py', `${currentY.toFixed(2)}px`);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const syncMotionState = () => {
      if (reducedMotionQuery.matches) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (azimuthEl) azimuthEl.textContent = '038°';
        resetParallax();
      } else if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', resetParallax, { passive: true });
    reducedMotionQuery.addEventListener('change', syncMotionState);

    syncMotionState();
  }

  startUtcClock();
  initMotionController();
})();
