/**
 * ============================================================================
 * BAXIS PROTOCOL — NOTIFICATIONS PAGE CONTROLLER (`js/notifications-page.js`)
 * Parallel Loading, Instant Cache, Accurate Categorization, Pagination & Sync
 * ============================================================================
 */

(function () {
  'use strict';

  const PAGE_SIZE = 25;

  class NotificationsPage {
    constructor() {
      this.userId = null;
      this.items = [];
      this.totalCount = 0;
      this.unreadCount = 0;
      this.activeFilter = 'all';   // 'all' | 'unread' | 'escrow' | 'payment' | 'dispute'
      this.loadedMode = 'all';     // 'all' | 'unread'
      this.requestedMode = 'all';  // Tracks latest requested server mode
      this.searchQuery = '';
      this.hasMore = false;
      this.isLoadingMore = false;
      this.fetchRequestId = 0;

      this.initShell();
      this.bindControls();
      this.initAuthAndLoad();
    }

    getSupabase() {
      if (window.baxisSupabase && window.baxisSupabase.auth) return window.baxisSupabase;
      if (window.supabaseClient && window.supabaseClient.auth) return window.supabaseClient;
      if (window.supabase && window.supabase.auth) return window.supabase;
      return null;
    }

    getCacheKey() {
      return this.userId ? `bx_notif_page_${this.userId}` : null;
    }

    hydrateFromCache() {
      const key = this.getCacheKey();
      if (!key) return false;
      try {
        const raw = sessionStorage.getItem(key);
        if (!raw) return false;
        const cached = JSON.parse(raw);
        if (Array.isArray(cached.items)) {
          this.items = cached.items;
          this.totalCount = typeof cached.totalCount === 'number' ? cached.totalCount : cached.items.length;
          this.unreadCount = typeof cached.unreadCount === 'number' ? cached.unreadCount : 0;
          this.updateCountsUI();
          this.render();
          return true;
        }
      } catch (_) { /* ignore cache parse errors */ }
      return false;
    }

    saveCache() {
      const key = this.getCacheKey();
      if (!key) return;
      try {
        if (this.loadedMode === 'all') {
          sessionStorage.setItem(key, JSON.stringify({
            items: this.items.slice(0, PAGE_SIZE),
            totalCount: this.totalCount,
            unreadCount: this.unreadCount
          }));
        } else {
          const raw = sessionStorage.getItem(key);
          if (!raw) return;
          const cached = JSON.parse(raw);
          if (Array.isArray(cached.items)) {
            const readIds = new Set(this.items.filter(n => this.isRead(n)).map(n => n.id));
            cached.items.forEach((n) => {
              if (this.unreadCount === 0 || readIds.has(n.id)) n.is_read = true;
            });
            cached.unreadCount = this.unreadCount;
            sessionStorage.setItem(key, JSON.stringify(cached));
          }
        }
      } catch (_) { /* ignore storage quota errors */ }
    }

    clearCache() {
      try {
        Object.keys(sessionStorage).forEach((k) => {
          if (k.startsWith('bx_notif_')) sessionStorage.removeItem(k);
        });
      } catch (_) { /* ignore */ }
    }

    initShell() {
      const layout = document.getElementById('dashboard-layout');
      const toggleBtn = document.getElementById('sidebar-collapse-toggle');
      const mobileToggle = document.getElementById('btn-mobile-sidebar-toggle');
      const backdrop = document.getElementById('sidebar-backdrop');

      if (layout && localStorage.getItem('baxis_sidebar_collapsed') === 'true') {
        layout.classList.add('sidebar-collapsed');
      }
      if (toggleBtn && layout) {
        toggleBtn.addEventListener('click', () => {
          const collapsed = layout.classList.toggle('sidebar-collapsed');
          localStorage.setItem('baxis_sidebar_collapsed', collapsed ? 'true' : 'false');
        });
      }
      if (mobileToggle && layout) {
        mobileToggle.addEventListener('click', () => layout.classList.toggle('mobile-menu-open'));
      }
      if (backdrop && layout) {
        backdrop.addEventListener('click', () => layout.classList.remove('mobile-menu-open'));
      }

      const profileBtn = document.getElementById('btn-profile-toggle');
      const profilePanel = document.getElementById('dropdown-profile');
      if (profileBtn && profilePanel) {
        profileBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const hidden = profilePanel.hasAttribute('hidden');
          if (hidden) {
            if (window.notificationService) window.notificationService.closeDropdown();
            profilePanel.removeAttribute('hidden');
            profileBtn.setAttribute('aria-expanded', 'true');
          } else {
            profilePanel.setAttribute('hidden', 'true');
            profileBtn.setAttribute('aria-expanded', 'false');
          }
        });

        document.addEventListener('click', (e) => {
          if (!e.target.closest('.dropdown-wrapper') && !profilePanel.hasAttribute('hidden')) {
            profilePanel.setAttribute('hidden', 'true');
            profileBtn.setAttribute('aria-expanded', 'false');
          }
        });

        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && !profilePanel.hasAttribute('hidden')) {
            profilePanel.setAttribute('hidden', 'true');
            profileBtn.setAttribute('aria-expanded', 'false');
          }
        });
      }

      const logoutBtn = document.getElementById('btn-logout');
      if (logoutBtn) {
        logoutBtn.addEventListener('click', async (e) => {
          e.preventDefault();
          this.clearCache();
          const supabase = this.getSupabase();
          if (supabase) {
            await supabase.auth.signOut();
            window.location.href = 'auth.html';
          }
        });
      }
    }

    bindControls() {
      const filterTabs = document.querySelectorAll('.notif-tabs-bar [data-filter]');
      filterTabs.forEach((btn) => {
        btn.addEventListener('click', () => {
          filterTabs.forEach((b) => {
            b.classList.remove('active');
            b.setAttribute('aria-selected', 'false');
          });
          btn.classList.add('active');
          btn.setAttribute('aria-selected', 'true');

          const nextFilter = btn.getAttribute('data-filter') || 'all';
          this.activeFilter = nextFilter;

          const neededMode = nextFilter === 'unread' ? 'unread' : 'all';
          if (neededMode !== this.requestedMode) {
            this.fetchPage(true);
          } else {
            this.render();
          }
        });
      });

      const searchInput = document.getElementById('notif-search-input');
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          this.searchQuery = e.target.value.trim().toLowerCase();
          this.render();
        });
      }

      const markAllBtn = document.getElementById('btn-page-mark-all');
      if (markAllBtn) {
        markAllBtn.addEventListener('click', () => this.markAllRead());
      }

      const loadMoreBtn = document.getElementById('btn-load-more');
      if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => this.fetchPage(false));
      }

      window.addEventListener('baxis:notifications-updated', (e) => {
        const detail = e.detail || {};
        if (detail.type === 'mark_all') {
          this.items.forEach((n) => { n.is_read = true; });
          this.unreadCount = 0;
          if (this.loadedMode === 'unread') {
            this.hasMore = false;
            const footer = document.getElementById('notif-page-footer');
            if (footer) footer.hidden = true;
          }
          this.updateCountsUI();
          this.saveCache();
          this.render();
        } else if (detail.type === 'mark_one' && detail.id) {
          const item = this.items.find((n) => n.id === detail.id);
          if (item && !this.isRead(item)) {
            item.is_read = true;
            if (this.unreadCount > 0) this.unreadCount--;
            this.updateCountsUI();
            this.saveCache();
            this.render();
          }
        } else if (detail.type === 'insert' && detail.notification) {
          if (!this.items.some((n) => n.id === detail.notification.id)) {
            this.items.unshift(detail.notification);
            this.totalCount++;
            if (!this.isRead(detail.notification)) this.unreadCount++;
            this.updateCountsUI();
            this.saveCache();
            this.render();
          }
        } else if (detail.type === 'loaded' && typeof detail.unreadCount === 'number') {
          this.unreadCount = detail.unreadCount;
          this.updateCountsUI();
        }
      });
    }

    async initAuthAndLoad() {
      const supabase = this.getSupabase();
      if (!supabase) return;

      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        this.clearCache();
        window.location.href = 'auth.html';
        return;
      }

      this.userId = session.user.id;
      this.hydrateFromCache();

      await Promise.all([
        this.loadUserProfile(session.user),
        this.checkAndRenderAdminNav(this.userId),
        this.fetchUnreadCount(),
        this.fetchPage(true)
      ]);
    }

    async loadUserProfile(user) {
      const supabase = this.getSupabase();
      const { data: profile } = await supabase
        .from('profiles')
        .select('display_name')
        .eq('id', user.id)
        .maybeSingle();

      const displayName =
        profile?.display_name?.trim() ||
        user.user_metadata?.full_name ||
        user.email?.split('@')[0] ||
        'User';

      const initials = displayName
        .trim()
        .split(/\s+/)
        .map((p) => p[0])
        .join('')
        .substring(0, 2)
        .toUpperCase();

      const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
      };

      setText('sidebar-user-name', displayName);
      setText('sidebar-user-avatar', initials);
      setText('topbar-avatar-initials', initials);
      setText('dropdown-prof-name', displayName);
      setText('dropdown-prof-email', user.email || '');
    }

    async checkAndRenderAdminNav(userId) {
      const supabase = this.getSupabase();
      if (!supabase || !userId) return;

      const { data: roleRow, error } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', userId)
        .in('role', ['admin', 'arbitrator'])
        .maybeSingle();

      if (error || !roleRow) return;

      const navLists = document.querySelectorAll('.sidebar-nav .nav-list');
      const targetList = navLists.length ? navLists[navLists.length - 1] : null;
      if (targetList && !document.getElementById('nav-item-admin-portal')) {
        const li = document.createElement('li');
        li.id = 'nav-item-admin-portal';
        li.className = 'nav-item';
        li.style.cssText = 'margin-top: 12px; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 12px;';
        li.innerHTML = `
          <a href="admin.html" class="nav-link" style="color: #38BDF8 !important; font-weight: 700;">
            <svg class="nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#38BDF8" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            <span class="nav-label">Admin Panel</span>
          </a>
        `;
        targetList.appendChild(li);
      }
    }

    async fetchUnreadCount() {
      const supabase = this.getSupabase();
      if (!supabase || !this.userId) return;

      const { count } = await supabase
        .from('notifications')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', this.userId)
        .eq('is_read', false);

      if (typeof count === 'number') {
        this.unreadCount = count;
        this.updateCountsUI();
      }
    }

    updateCountsUI() {
      const allEl = document.getElementById('count-all');
      const unreadEl = document.getElementById('count-unread');
      const pillEl = document.getElementById('page-unread-pill');
      const markAllBtn = document.getElementById('btn-page-mark-all');

      if (allEl) allEl.textContent = String(this.totalCount);
      if (unreadEl) unreadEl.textContent = String(this.unreadCount);
      if (pillEl) {
        pillEl.textContent = `${this.unreadCount} unread`;
        pillEl.hidden = this.unreadCount <= 0;
      }
      if (markAllBtn) {
        markAllBtn.disabled = this.unreadCount <= 0;
      }
    }

    async fetchPage(reset = false) {
      if (!reset && this.isLoadingMore) return;
      const supabase = this.getSupabase();
      if (!supabase || !this.userId) return;

      const requestId = ++this.fetchRequestId;
      if (!reset) this.isLoadingMore = true;

      const mode = this.activeFilter === 'unread' ? 'unread' : 'all';
      this.requestedMode = mode;
      const offset = reset ? 0 : this.items.length;

      try {
        let query = supabase
          .from('notifications')
          .select('*', { count: 'exact' })
          .eq('user_id', this.userId)
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);

        if (mode === 'unread') {
          query = query.eq('is_read', false);
        }

        const { data, count, error } = await query;
        if (error) throw error;
        if (requestId !== this.fetchRequestId) return;

        const batch = Array.isArray(data) ? data : [];
        this.loadedMode = mode;
        this.items = reset ? batch : [...this.items, ...batch];
        this.hasMore = batch.length === PAGE_SIZE;

        if (typeof count === 'number') {
          if (mode === 'all') this.totalCount = count;
          if (mode === 'unread') this.unreadCount = count;
          this.updateCountsUI();
        }

        const footer = document.getElementById('notif-page-footer');
        if (footer) footer.hidden = !this.hasMore;

        this.saveCache();
        this.render();
      } catch (err) {
        if (requestId !== this.fetchRequestId) return;
        console.error('[NotificationsPage] Load failed:', err);
        const container = document.getElementById('notif-page-content');
        if (container && this.items.length === 0) {
          container.innerHTML = `<div class="notif-empty-state">Unable to load notifications. Please refresh.</div>`;
        }
      } finally {
        if (!reset) this.isLoadingMore = false;
      }
    }

    isRead(n) {
      if (typeof n?.is_read === 'boolean') return n.is_read;
      if (typeof n?.read === 'boolean') return n.read;
      return false;
    }

    getCategory(n) {
      const combined = [
        n?.type,
        n?.title,
        n?.message
      ].filter(Boolean).join(' ').toLowerCase();

      // 1. Disputes & Arbitration first (handles "Dispute Opened on Escrow" before escrow check)
      if (
        combined.includes('dispute') ||
        combined.includes('arbitrat') ||
        combined.includes('cancel') ||
        combined.includes('escalat') ||
        combined.includes('flagged')
      ) {
        return 'dispute';
      }

      // 2. Payments & Funds movement
      if (
        combined.includes('deposit') ||
        combined.includes('payment') ||
        combined.includes('payout') ||
        combined.includes('released') ||
        combined.includes('release') ||
        combined.includes('funds') ||
        combined.includes('funded') ||
        combined.includes('settled') ||
        combined.includes('refund') ||
        combined.includes('usdc')
      ) {
        return 'payment';
      }

      // 3. Escrows & Deliverables
      if (
        combined.includes('escrow') ||
        combined.includes('agreement') ||
        combined.includes('deliverable') ||
        combined.includes('milestone') ||
        combined.includes('review') ||
        combined.includes('vault') ||
        Boolean(n?.escrow_id)
      ) {
        return 'escrow';
      }

      return 'system';
    }

    resolveLink(n) {
      const raw = typeof n?.link === 'string' ? n.link.trim() : '';
      if (raw && raw !== '#') {
        const lower = raw.toLowerCase();
        if (!lower.startsWith('javascript:') && !lower.startsWith('data:')) {
          return raw;
        }
      }
      if (n?.escrow_id) {
        return `escrow-details.html?id=${encodeURIComponent(n.escrow_id)}`;
      }
      return null;
    }

    escapeHtml(str) {
      if (str === null || str === undefined || str === '') return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    formatRelativeTime(dateString) {
      if (!dateString) return '';
      const date = new Date(dateString);
      const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
      if (diffSec < 60) return 'Just now';
      const mins = Math.floor(diffSec / 60);
      if (mins < 60) return `${mins}m ago`;
      const hrs = Math.floor(mins / 60);
      if (hrs < 24) return `${hrs}h ago`;
      const days = Math.floor(hrs / 24);
      if (days === 1) return 'Yesterday';
      if (days < 7) return `${days}d ago`;
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }

    getDateGroup(dateString) {
      const d = new Date(dateString);
      const today = new Date();
      const yesterday = new Date();
      yesterday.setDate(today.getDate() - 1);

      if (d.toDateString() === today.toDateString()) return 'Today';
      if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
      return 'Earlier';
    }

    getFilteredItems() {
      return this.items.filter((n) => {
        if (this.activeFilter === 'unread' && this.isRead(n)) return false;

        if (this.activeFilter === 'escrow' || this.activeFilter === 'payment' || this.activeFilter === 'dispute') {
          if (this.getCategory(n) !== this.activeFilter) return false;
        }

        if (this.searchQuery) {
          const hay = `${n.title || ''} ${n.message || ''} ${n.escrow_id || ''}`.toLowerCase();
          if (!hay.includes(this.searchQuery)) return false;
        }
        return true;
      });
    }

    getIconSvg(category) {
      if (category === 'payment') {
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`;
      }
      if (category === 'dispute') {
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
      }
      if (category === 'escrow') {
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
      }
      return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
    }

    render() {
      const container = document.getElementById('notif-page-content');
      if (!container) return;

      const list = this.getFilteredItems();

      if (list.length === 0) {
        const msg = this.activeFilter === 'unread'
          ? 'You are all caught up — no unread notifications.'
          : 'No notifications match your current filter.';
        container.innerHTML = `
          <div class="notif-empty-state">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#6B6B6B" stroke-width="1.5"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            <p>${msg}</p>
          </div>
        `;
        return;
      }

      const groups = { Today: [], Yesterday: [], Earlier: [] };
      list.forEach((n) => {
        groups[this.getDateGroup(n.created_at)].push(n);
      });

      const categoryLabels = {
        escrow: 'Escrow',
        payment: 'Payment',
        dispute: 'Dispute',
        system: 'System'
      };

      container.innerHTML = '';

      Object.entries(groups).forEach(([groupName, groupItems]) => {
        if (groupItems.length === 0) return;

        const label = document.createElement('div');
        label.className = 'notif-group-label';
        label.textContent = groupName;
        container.appendChild(label);

        const ul = document.createElement('ul');
        ul.className = 'notif-full-list';

        groupItems.forEach((n) => {
          const read = this.isRead(n);
          const category = this.getCategory(n);
          const badgeLabel = categoryLabels[category] || '';
          const dest = this.resolveLink(n);
          const exactTime = n.created_at ? new Date(n.created_at).toLocaleString() : '';

          const li = document.createElement('li');
          li.className = `notif-full-row ${read ? 'read' : 'unread'}`;

          li.innerHTML = `
            <div class="notif-full-left">
              <div class="notif-type-icon type-${category}">
                ${this.getIconSvg(category)}
              </div>
              <div class="notif-full-content">
                <div class="notif-full-title-line">
                  ${!read ? '<span class="notif-unread-marker" title="Unread"></span>' : ''}
                  <span class="notif-full-title">${this.escapeHtml(n.title || 'Notification')}</span>
                  ${badgeLabel ? `<span class="notif-category-badge">${this.escapeHtml(badgeLabel)}</span>` : ''}
                </div>
                <p class="notif-full-message">${this.escapeHtml(n.message || '')}</p>
                <div class="notif-full-meta">
                  <span title="${this.escapeHtml(exactTime)}">${this.formatRelativeTime(n.created_at)}</span>
                  ${n.escrow_id ? `<span>Escrow #${this.escapeHtml(n.escrow_id)}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="notif-full-actions">
              ${!read ? '<button type="button" class="btn btn-ghost btn-xs btn-mark-single">Mark read</button>' : ''}
              ${dest ? `<a href="${this.escapeHtml(dest)}" class="btn btn-secondary btn-xs btn-open-deal">Open</a>` : ''}
            </div>
          `;

          const markBtn = li.querySelector('.btn-mark-single');
          if (markBtn) {
            markBtn.addEventListener('click', () => this.markSingleRead(n.id));
          }

          const openLink = li.querySelector('.btn-open-deal');
          if (openLink) {
            openLink.addEventListener('click', async (e) => {
              if (!read) {
                e.preventDefault();
                await this.markSingleRead(n.id, false);
                window.location.href = dest;
              }
            });
          }

          ul.appendChild(li);
        });

        container.appendChild(ul);
      });
    }

    async markSingleRead(id, refreshBell = true) {
      const item = this.items.find((n) => n.id === id);
      if (item && !this.isRead(item)) {
        item.is_read = true;
        if (this.unreadCount > 0) this.unreadCount--;
        this.updateCountsUI();
        this.saveCache();
        this.render();
      }

      const supabase = this.getSupabase();
      if (supabase && this.userId) {
        try {
          await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('id', id)
            .eq('user_id', this.userId);
        } catch (err) {
          console.warn('[NotificationsPage] Mark single read error:', err);
        }
      }

      if (refreshBell && window.notificationService) {
        await window.notificationService.loadNotifications();
      }
    }

    async markAllRead() {
      if (this.unreadCount === 0) return;

      this.items.forEach((n) => { n.is_read = true; });
      this.unreadCount = 0;
      if (this.loadedMode === 'unread') {
        this.hasMore = false;
        const footer = document.getElementById('notif-page-footer');
        if (footer) footer.hidden = true;
      }
      this.updateCountsUI();
      this.saveCache();
      this.render();

      const supabase = this.getSupabase();
      if (supabase && this.userId) {
        try {
          await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('user_id', this.userId)
            .eq('is_read', false);
        } catch (err) {
          console.warn('[NotificationsPage] Mark all read error:', err);
        }
      }

      if (window.notificationService) {
        await window.notificationService.loadNotifications();
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    new NotificationsPage();
  });
})();