(() => {
  'use strict';

  const CARTRIDGES = {
    '1': {
      id: '1',
      code: 'CR-01',
      label: 'SUBMIT A REPORT',
      oledSub: 'BROADCAST NODE',
      route: '/student/submit-report',
    },
    '2': {
      id: '2',
      code: 'CR-02',
      label: 'MY REPORTS',
      oledSub: 'SIGNAL TRACKER',
      route: '/student/my-reports',
    },
    '3': {
      id: '3',
      code: 'CR-03',
      label: 'PROFILE',
      oledSub: 'STUDENT IDENTITY',
      route: '/student/profile',
    },
  };

  const shell = document.getElementById('signal-room-shell');
  const slots = Array.from(document.querySelectorAll('.slot-btn'));
  const readoutCode = document.getElementById('readout-code');
  const readoutLabel = document.getElementById('readout-label');
  const oledId = document.getElementById('scanner-oled-id');
  const oledSub = document.getElementById('scanner-oled-sub');
  const touchBar = document.getElementById('touch-confirm-bar');
  const touchCode = document.getElementById('touch-confirm-code');
  const touchLabel = document.getElementById('touch-confirm-label');
  const touchConfirmBtn = document.getElementById('touch-confirm-btn');

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointerQuery = window.matchMedia('(pointer: coarse)');

  // Animation state kept strictly separate from navigation state
  let previewId = '';
  let lastPointerType = 'mouse';
  let hoverLeaveTimer = null;
  let isNavigating = false;
  let navTimer = null;

  function isTouchOrCompact() {
    return lastPointerType === 'touch' || coarsePointerQuery.matches || window.innerWidth < 860;
  }

  function clearHoverTimer() {
    if (hoverLeaveTimer !== null) {
      window.clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
  }

  /**
   * Update visual preview state across room, operator, scanner OLED, and slot buttons.
   */
  function setPreview(nextId) {
    if (isNavigating) return;

    clearHoverTimer();
    const id = CARTRIDGES[nextId] ? nextId : '';
    if (previewId === id) return;
    previewId = id;

    if (shell) {
      shell.setAttribute('data-preview', id);
    }

    slots.forEach((btn) => {
      const active = btn.dataset.cartridge === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const meta = CARTRIDGES[id];
    if (meta) {
      if (readoutCode) readoutCode.textContent = meta.code;
      if (readoutLabel) readoutLabel.textContent = meta.label;
      if (oledId) oledId.textContent = meta.code;
      if (oledSub) oledSub.textContent = meta.oledSub;

      if (touchBar && isTouchOrCompact()) {
        if (touchCode) touchCode.textContent = meta.code;
        if (touchLabel) touchLabel.textContent = meta.label;
        touchBar.hidden = false;
      }
    } else {
      if (readoutCode) readoutCode.textContent = 'STANDBY';
      if (readoutLabel) {
        readoutLabel.textContent = isTouchOrCompact()
          ? 'TAP A CARTRIDGE TO PREVIEW'
          : 'HOVER OR TAP A CARTRIDGE';
      }
      if (oledId) oledId.textContent = 'IDLE';
      if (oledSub) oledSub.textContent = 'AWAITING NODE';
      if (touchBar) touchBar.hidden = true;
    }
  }

  /**
   * Confirm selection: trigger brief muzzle burst, recoil, curved cartridge launch, then navigate.
   */
  function confirmAndNavigate(id) {
    const meta = CARTRIDGES[id];
    if (!meta || isNavigating) return;

    clearHoverTimer();
    setPreview(id);
    isNavigating = true;

    if (shell) {
      shell.setAttribute('data-confirming', 'true');
    }

    const delayMs = reducedMotionQuery.matches ? 20 : 780;
    navTimer = window.setTimeout(() => {
      window.location.assign(meta.route);
    }, delayMs);
  }

  function resetInteractionState() {
    if (navTimer !== null) {
      window.clearTimeout(navTimer);
      navTimer = null;
    }
    clearHoverTimer();
    isNavigating = false;
    if (shell) {
      shell.setAttribute('data-confirming', 'false');
    }
    setPreview('');
  }

  slots.forEach((btn) => {
    const id = btn.dataset.cartridge || '';

    btn.addEventListener('pointerdown', (event) => {
      lastPointerType = event.pointerType || 'mouse';
    });

    btn.addEventListener('pointerenter', (event) => {
      lastPointerType = event.pointerType || 'mouse';
      if (lastPointerType === 'touch' || window.innerWidth < 860) return;
      setPreview(id);
    });

    btn.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'touch' || window.innerWidth < 860 || isNavigating) return;
      clearHoverTimer();
      hoverLeaveTimer = window.setTimeout(() => {
        setPreview('');
      }, 45);
    });

    btn.addEventListener('focus', () => {
      if (!isNavigating) {
        setPreview(id);
      }
    });

    btn.addEventListener('blur', (event) => {
      if (isNavigating) return;
      const nextTarget = event.relatedTarget;
      const stayingInSlots = nextTarget instanceof Element && nextTarget.classList.contains('slot-btn');
      if (!stayingInSlots && lastPointerType !== 'touch') {
        setPreview('');
      }
    });

    btn.addEventListener('click', (event) => {
      if (isNavigating) return;
      const isTouchInteraction = isTouchOrCompact();

      // On touchscreens/mobile: first tap previews & opens confirmation bar; second tap on same cartridge navigates
      if (isTouchInteraction && event.detail !== 0 && previewId !== id) {
        setPreview(id);
        return;
      }

      confirmAndNavigate(id);
    });
  });

  if (touchConfirmBtn) {
    touchConfirmBtn.addEventListener('click', () => {
      if (previewId) {
        confirmAndNavigate(previewId);
      }
    });
  }

  // Clear touch preview when tapping neutral room space
  document.addEventListener('pointerdown', (event) => {
    if (isNavigating) return;
    if (event.pointerType !== 'touch' && !coarsePointerQuery.matches) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest('.slot-btn') && !target.closest('.touch-confirm-bar')) {
      setPreview('');
    }
  });

  // Restore clean state if browser returns via back/forward cache
  window.addEventListener('pageshow', resetInteractionState);

  // Set initial standby label matching device pointer capability
  if (readoutLabel && isTouchOrCompact()) {
    readoutLabel.textContent = 'TAP A CARTRIDGE TO PREVIEW';
  }
})();
