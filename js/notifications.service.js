/**
 * ============================================================================
 * BAXIS PROTOCOL — REAL-TIME NOTIFICATION SERVICE (`js/notifications.service.js`)
 * Self-contained Navbar Preview (Latest 5) + Live Sync with `notifications.html`
 * ============================================================================
 */

class NotificationService {
  constructor() {
    this.currentUserId = null;
    this.notifications = [];
    this.unreadCount = 0;
    this.isOpen = false;
    this.realtimeChannel = null;
    this.hasStarted = false;
    this.init();
  }

  ensureStylesheet() {
    if (document.querySelector('link[href*="notifications.css"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/notifications.css';
    document.head.appendChild(link);
  }

  getClient() {
    if (window.baxisSupabase && window.baxisSupabase.auth) return window.baxisSupabase;
    if (window.supabaseClient && window.supabaseClient.auth) return window.supabaseClient;
    if (window.supabase && window.supabase.auth) return window.supabase;
    return null;
  }

  isRead(n) {
    if (typeof n?.is_read === 'boolean') return n.is_read;
    if (typeof n?.read === 'boolean') return n.read;
    return false;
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

  formatRelativeTime(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    const now = new Date();
    const diffInSeconds = Math.floor((now - date) / 1000);

    if (diffInSeconds < 60) return 'Just now';
    const diffInMinutes = Math.floor(diffInSeconds / 60);
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours}h ago`;
    const diffInDays = Math.floor(diffInHours / 24);
    if (diffInDays === 1) return 'Yesterday';
    if (diffInDays < 7) return `${diffInDays}d ago`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  broadcastUpdate(detail = {}) {
    window.dispatchEvent(new CustomEvent('baxis:notifications-updated', {
      detail: {
        unreadCount: this.unreadCount,
        notifications: this.notifications,
        ...detail
      }
    }));
  }

  init() {
    const start = async () => {
      if (this.hasStarted) return;
      this.hasStarted = true;

      this.ensureStylesheet();

      const topbarActions = document.querySelector('.topbar-actions');
      if (!topbarActions) return;

      // Inject bell immediately with [hidden] on the dropdown so nothing flashes unstyled
      this.injectBellUI();

      const supabase = this.getClient();
      if (!supabase) {
        console.error('[NotificationService] No Supabase client found on window.');
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user?.id) {
        this.currentUserId = session.user.id;
        await this.loadNotifications();
        this.subscribeRealtime();
      } else {
        this.renderNotifications();
      }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start);
    } else {
      start();
    }
  }

  injectBellUI() {
    const topbarActions = document.querySelector('.topbar-actions');
    if (!topbarActions) return;

    // Remove legacy static bell if present on any page
    const legacyBell = document.getElementById('btn-notifications-toggle');
    if (legacyBell) {
      const legacyWrapper = legacyBell.closest('.dropdown-wrapper') || legacyBell;
      legacyWrapper.remove();
    }

    if (document.getElementById('bx-bell-wrapper')) return;

    const bellWrapper = document.createElement('div');
    bellWrapper.id = 'bx-bell-wrapper';
    bellWrapper.className = 'bx-bell-wrapper';

    const btnBell = document.createElement('button');
    btnBell.type = 'button';
    btnBell.id = 'bx-btn-bell-toggle';
    btnBell.className = 'bx-bell-btn';
    btnBell.setAttribute('aria-label', 'Notifications');
    btnBell.setAttribute('aria-expanded', 'false');
    btnBell.setAttribute('aria-controls', 'bx-notif-dropdown-menu');
    btnBell.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
        <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
      </svg>
      <span id="bx-bell-unread-badge" class="bx-bell-badge" hidden style="display: none;"></span>
    `;

    const dropdown = document.createElement('div');
    dropdown.id = 'bx-notif-dropdown-menu';
    dropdown.className = 'bx-notif-dropdown';
    dropdown.hidden = true;
    dropdown.setAttribute('role', 'region');
    dropdown.setAttribute('aria-label', 'Notifications Preview');

    dropdown.innerHTML = `
      <div class="bx-notif-header">
        <div class="bx-notif-header-left">
          <span class="bx-notif-title">Notifications</span>
          <span id="bx-notif-unread-count-pill" class="bx-notif-pill" hidden style="display: none;">0 new</span>
        </div>
        <button type="button" id="bx-btn-mark-all-read" class="bx-notif-action-btn">Mark all read</button>
      </div>

      <div id="bx-notif-scroll-box" class="bx-notif-list" role="list">
        <div id="bx-notif-empty-state" class="bx-notif-empty">Loading notifications...</div>
      </div>

      <div class="bx-notif-footer">
        <a href="notifications.html" id="bx-notif-view-all" class="bx-notif-view-all-link">
          <span>View all activity</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="5" y1="12" x2="19" y2="12"></line>
            <polyline points="12 5 19 12 12 19"></polyline>
          </svg>
        </a>
      </div>
    `;

    bellWrapper.appendChild(btnBell);
    bellWrapper.appendChild(dropdown);
    topbarActions.prepend(bellWrapper);

    btnBell.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleDropdown();
    });

    document.addEventListener('click', (e) => {
      if (this.isOpen && !bellWrapper.contains(e.target)) {
        this.closeDropdown();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.closeDropdown();
      }
    });

    const markReadBtn = document.getElementById('bx-btn-mark-all-read');
    if (markReadBtn) {
      markReadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.markAllAsRead();
      });
    }
  }

  toggleDropdown() {
    this.isOpen ? this.closeDropdown() : this.openDropdown();
  }

  openDropdown() {
    const dropdown = document.getElementById('bx-notif-dropdown-menu');
    const btnBell = document.getElementById('bx-btn-bell-toggle');
    if (!dropdown || !btnBell) return;

    const profilePanel = document.getElementById('dropdown-profile');
    const profileBtn = document.getElementById('btn-profile-toggle');
    if (profilePanel && !profilePanel.hasAttribute('hidden')) {
      profilePanel.setAttribute('hidden', 'true');
      if (profileBtn) profileBtn.setAttribute('aria-expanded', 'false');
    }

    const topbar = dropdown.closest('.topbar');
    if (topbar) topbar.classList.add('bx-notif-topbar-active');

    dropdown.hidden = false;
    dropdown.classList.add('is-open');
    btnBell.setAttribute('aria-expanded', 'true');
    btnBell.classList.add('is-active');
    this.isOpen = true;
  }

  closeDropdown() {
    const dropdown = document.getElementById('bx-notif-dropdown-menu');
    const btnBell = document.getElementById('bx-btn-bell-toggle');
    if (!dropdown || !btnBell) return;

    const topbar = dropdown.closest('.topbar');
    if (topbar) topbar.classList.remove('bx-notif-topbar-active');

    dropdown.classList.remove('is-open');
    dropdown.hidden = true;
    btnBell.setAttribute('aria-expanded', 'false');
    btnBell.classList.remove('is-active');
    this.isOpen = false;
  }

  async loadNotifications() {
    const supabase = this.getClient();
    if (!supabase || !this.currentUserId) return;

    try {
      const [{ data, error }, { count, error: countErr }] = await Promise.all([
        supabase
          .from('notifications')
          .select('*')
          .eq('user_id', this.currentUserId)
          .order('created_at', { ascending: false })
          .limit(5),
        supabase
          .from('notifications')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', this.currentUserId)
          .eq('is_read', false)
      ]);

      if (!error && Array.isArray(data)) {
        this.notifications = data;
      }

      if (!countErr && typeof count === 'number') {
        this.unreadCount = count;
      } else {
        this.unreadCount = this.notifications.filter(n => !this.isRead(n)).length;
      }

      this.renderNotifications();
      this.broadcastUpdate({ type: 'loaded' });
    } catch (err) {
      console.warn('[NotificationService] Failed to load notifications:', err);
    }
  }

  renderNotifications() {
    const badge = document.getElementById('bx-bell-unread-badge');
    const pill = document.getElementById('bx-notif-unread-count-pill');
    const markAllBtn = document.getElementById('bx-btn-mark-all-read');
    const container = document.getElementById('bx-notif-scroll-box');
    if (!container) return;

    if (badge) {
      badge.hidden = this.unreadCount <= 0;
      badge.style.display = this.unreadCount > 0 ? 'block' : 'none';
    }

    if (pill) {
      if (this.unreadCount > 0) {
        pill.textContent = `${this.unreadCount} new`;
        pill.hidden = false;
        pill.style.display = 'inline-block';
      } else {
        pill.hidden = true;
        pill.style.display = 'none';
      }
    }

    if (markAllBtn) {
      markAllBtn.disabled = this.unreadCount <= 0;
    }

    if (this.notifications.length === 0) {
      container.innerHTML = `
        <div class="bx-notif-empty">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#6B6B6B" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
          </svg>
          <span>No notifications yet</span>
        </div>
      `;
      return;
    }

    container.innerHTML = '';
    const displayList = this.notifications.slice(0, 5);

    displayList.forEach((n) => {
      const read = this.isRead(n);
      const destination = this.resolveLink(n);

      const a = document.createElement('a');
      a.className = `bx-notif-item ${!read ? 'unread' : 'read'}`;
      a.href = destination || 'notifications.html';
      a.setAttribute('role', 'listitem');

      const relativeTime = this.formatRelativeTime(n.created_at);

      a.innerHTML = `
        <div class="bx-notif-status-col">
          ${!read ? '<span class="bx-notif-unread-dot" title="Unread"></span>' : '<span class="bx-notif-dot-placeholder"></span>'}
        </div>
        <div class="bx-notif-body">
          <div class="bx-notif-row">
            <span class="bx-notif-item-title">${this.escapeHtml(n.title || 'Notification')}</span>
            <span class="bx-notif-item-time">${relativeTime}</span>
          </div>
          <p class="bx-notif-item-msg">${this.escapeHtml(n.message || '')}</p>
        </div>
      `;

      a.addEventListener('click', async (e) => {
        e.preventDefault();
        await this.markAsRead(n.id);
        this.closeDropdown();
        window.location.href = destination || 'notifications.html';
      });

      container.appendChild(a);
    });
  }

  async markAsRead(id) {
    if (!id) return;
    const item = this.notifications.find(n => n.id === id);
    const wasUnread = item ? !this.isRead(item) : true;

    if (item && wasUnread) {
      item.is_read = true;
      if (this.unreadCount > 0) this.unreadCount--;
      this.renderNotifications();
      this.broadcastUpdate({ type: 'mark_one', id });
    }

    const supabase = this.getClient();
    if (supabase && this.currentUserId) {
      try {
        await supabase
          .from('notifications')
          .update({ is_read: true })
          .eq('id', id)
          .eq('user_id', this.currentUserId);
      } catch (err) {
        console.warn('[NotificationService] Mark read error:', err);
      }
    }
  }

  async markAllAsRead() {
    if (this.unreadCount === 0) return;

    this.unreadCount = 0;
    this.notifications.forEach(n => { n.is_read = true; });
    this.renderNotifications();
    this.broadcastUpdate({ type: 'mark_all' });

    const supabase = this.getClient();
    if (supabase && this.currentUserId) {
      try {
        await supabase
          .from('notifications')
          .update({ is_read: true })
          .eq('user_id', this.currentUserId)
          .eq('is_read', false);
      } catch (err) {
        console.warn('[NotificationService] Mark all read error:', err);
      }
    }
  }

  subscribeRealtime() {
    const supabase = this.getClient();
    if (!supabase || !this.currentUserId || this.realtimeChannel) return;

    this.realtimeChannel = supabase
      .channel(`user-notifications-${this.currentUserId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${this.currentUserId}`
      }, (payload) => {
        if (!payload?.new) return;
        this.notifications.unshift(payload.new);
        if (this.notifications.length > 5) {
          this.notifications.pop();
        }
        if (!this.isRead(payload.new)) {
          this.unreadCount++;
        }
        this.renderNotifications();
        this.broadcastUpdate({ type: 'insert', notification: payload.new });
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${this.currentUserId}`
      }, () => {
        this.loadNotifications();
      })
      .subscribe();
  }
}

window.notificationService = new NotificationService();