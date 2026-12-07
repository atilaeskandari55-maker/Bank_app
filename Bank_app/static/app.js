(() => {
  let balanceHidden = false;
  let meCache = null;
  let devUsersCache = [];
  let confirmCb = null;
  let adjustCb = null;

  // ---------- Utils ----------
  const fmt = n => Math.round(Number(n) || 0).toLocaleString('fa-IR');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const initialOf = n => (n || '?').trim().charAt(0).toUpperCase();
  const persianToLatin = s => String(s).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const cleanNumInput = v => persianToLatin(v).replace(/[^\d]/g, '');
  const fmtDate = ts => {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d)) return '—';
    return d.toLocaleDateString('fa-IR') + ' · ' +
           d.toLocaleTimeString('fa-IR', {hour:'2-digit', minute:'2-digit'});
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) {}
    if (!res.ok) throw new Error((data && data.error) || `خطا (${res.status})`);
    return data;
  }

  function toast(msg, type = 'info', duration = 3000) {
    const wrap = document.getElementById('toast-wrap');
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
    }, duration);
  }

  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const el = document.getElementById('screen-' + id);
    if (el) el.classList.add('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Confirm ----------
  function showConfirm(title, sub, onYes) {
    document.getElementById('cf-title').textContent = title;
    document.getElementById('cf-sub').textContent = sub;
    confirmCb = onYes;
    document.getElementById('modal-confirm').classList.add('show');
  }
  document.getElementById('cf-yes').onclick = () => {
    document.getElementById('modal-confirm').classList.remove('show');
    if (confirmCb) { const cb = confirmCb; confirmCb = null; cb(); }
  };
  document.getElementById('cf-no').onclick = () => {
    document.getElementById('modal-confirm').classList.remove('show');
    confirmCb = null;
  };

  // ---------- Auth ----------
  async function handleRegister(e) {
    e.preventDefault();
    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value;
    const password2 = document.getElementById('reg-password2').value;
    if (password !== password2) return toast('رمزها یکسان نیستند', 'error');
    try {
      await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      toast('حساب ساخته شد ✓', 'success');
      document.getElementById('form-register').reset();
      meCache = null;
      await renderDashboard();
      showScreen('dashboard');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function handleLogin(e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    try {
      await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      toast('خوش آمدید', 'success');
      document.getElementById('form-login').reset();
      meCache = null;
      await renderDashboard();
      showScreen('dashboard');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) {}
    meCache = null;
    document.getElementById('form-login').reset();
    showScreen('login');
  }

  // ---------- Dashboard ----------
  async function renderDashboard() {
    let me;
    try { me = await api('/api/me'); }
    catch (e) { meCache = null; showScreen('login'); return; }
    meCache = me;

    document.getElementById('dash-username').textContent = me.username;
    document.getElementById('dash-avatar').textContent = initialOf(me.username);
    document.getElementById('dash-balance').textContent =
      balanceHidden ? '••••••' : fmt(me.balance);
    document.getElementById('dash-account-num').textContent =
      'شماره حساب: ' + me.account_id;
    document.getElementById('dash-tx-count').textContent =
      fmt(me.transactions.length) + ' تراکنش';
    document.getElementById('tx-count-badge').textContent =
      fmt(me.transactions.length);

    const list = document.getElementById('tx-list');
    if (!me.transactions.length) {
      list.innerHTML = '<div class="empty"><span class="em">📭</span>هنوز تراکنشی نداری</div>';
      return;
    }
    list.innerHTML = me.transactions.map(renderTxItem).join('');
  }

  function renderTxItem(tx) {
    let icon, cls, amountCls, title;
    const amountTxt = tx.type === 'register'
      ? '—'
      : ((tx.direction === 'in' ? '+' : '−') + fmt(Math.abs(tx.amount)) + ' تومان');

    if (tx.type === 'transfer') {
      if (tx.direction === 'in') { icon = '↓'; cls = 'in'; amountCls = 'in'; title = 'دریافت از ' + (tx.counterpart || '—'); }
      else                       { icon = '↑'; cls = 'out'; amountCls = 'out'; title = 'ارسال به ' + (tx.counterpart || '—'); }
    } else if (tx.type === 'credit') {
      icon = '★'; cls = 'sys'; amountCls = 'in'; title = 'واریز از سیستم';
    } else if (tx.type === 'debit') {
      icon = '⚡'; cls = 'sys'; amountCls = 'out'; title = 'برداشت توسط سیستم';
    } else {
      icon = '🎉'; cls = 'sys'; amountCls = ''; title = 'ایجاد حساب';
    }

    let meta = fmtDate(tx.created_at);
    if (tx.note) meta += ' · ' + esc(tx.note);

    return `<div class="tx-item">
      <div class="tx-icon ${cls}">${icon}</div>
      <div class="tx-body">
        <div class="tx-title">${esc(title)}</div>
        <div class="tx-meta">${meta}</div>
      </div>
      <div class="tx-amount ${amountCls}">${amountTxt}</div>
    </div>`;
  }

  async function handleTransfer(e) {
    e.preventDefault();
    const to = document.getElementById('transfer-to').value.trim();
    const amount = parseInt(
      cleanNumInput(document.getElementById('transfer-amount').value), 10) || 0;
    const note = document.getElementById('transfer-note').value.trim();

    if (!to) return toast('نام گیرنده را وارد کنید', 'error');
    if (!amount || amount <= 0) return toast('مبلغ معتبر وارد کنید', 'error');
    if (meCache && amount > meCache.balance) return toast('موجودی کافی نیست', 'error');

    showConfirm('تأیید انتقال', `${fmt(amount)} تومان به ${to} انتقال داده شود؟`, async () => {
      try {
        await api('/api/transfer', {
          method: 'POST',
          body: JSON.stringify({ to, amount, note }),
        });
        toast('انتقال انجام شد ✓', 'success');
        document.getElementById('form-transfer').reset();
        await renderDashboard();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ---------- Dev ----------
  async function openDevPanel() {
    await renderDevPanel();
    showScreen('dev');
  }

  async function renderDevPanel() {
    let stats, users;
    try {
      [stats, users] = await Promise.all([
        api('/api/dev/stats'),
        api('/api/dev/users'),
      ]);
    } catch (e) {
      toast(e.message, 'error');
      showScreen('login');
      return;
    }
    devUsersCache = users;

    document.getElementById('dev-total-users').textContent = fmt(stats.users);
    document.getElementById('dev-total-money').textContent = fmt(stats.money);
    document.getElementById('dev-total-tx').textContent = fmt(stats.transactions);
    document.getElementById('dev-user-count').textContent = fmt(users.length);

    const table = document.getElementById('dev-user-table');
    if (!users.length) {
      table.innerHTML = '<div class="empty"><span class="em">👤</span>هیچ کاربری وجود ندارد</div>';
      return;
    }

    table.innerHTML = users.map(u => `
      <div class="user-row" data-id="${u.id}">
        <div class="u-info">
          <div class="u-avatar">${esc(initialOf(u.username))}</div>
          <div>
            <div class="u-name">${esc(u.username)}</div>
            <div class="u-bal">${fmt(u.tx_count)} تراکنش · ${fmtDate(u.created_at)}</div>
          </div>
        </div>
        <div class="u-balance">${fmt(u.balance)} <span class="unit">تومان</span></div>
        <div class="u-actions">
          <button class="icon-btn green" data-act="add"  data-id="${u.id}" title="واریز">➕</button>
          <button class="icon-btn red"   data-act="sub"  data-id="${u.id}" title="برداشت">➖</button>
          <button class="icon-btn blue"  data-act="hist" data-id="${u.id}" title="تاریخچه">📋</button>
          <button class="icon-btn red"   data-act="del"  data-id="${u.id}" title="حذف">🗑</button>
        </div>
      </div>
    `).join('');

    table.querySelectorAll('[data-act]').forEach(btn => {
      btn.onclick = () => {
        const id = parseInt(btn.dataset.id, 10);
        const act = btn.dataset.act;
        if (act === 'add') openAdjustModal(id, 1);
        else if (act === 'sub') openAdjustModal(id, -1);
        else if (act === 'hist') openHistoryModal(id);
        else if (act === 'del') handleDeleteUser(id);
      };
    });
  }

  function openAdjustModal(userId, sign) {
    const user = devUsersCache.find(u => u.id === userId);
    if (!user) return;
    const isAdd = sign > 0;
    document.getElementById('adj-title').textContent =
      isAdd ? '➕ واریز به حساب' : '➖ برداشت از حساب';
    document.getElementById('adj-sub').textContent =
      `کاربر: ${user.username} · موجودی: ${fmt(user.balance)} تومان`;
    document.getElementById('adj-amount').value = '';
    document.getElementById('adj-note').value = '';

    adjustCb = async (amount, note) => {
      if (!amount || amount <= 0) return toast('مبلغ معتبر وارد کنید', 'error');
      try {
        await api('/api/dev/adjust', {
          method: 'POST',
          body: JSON.stringify({
            user_id: userId,
            amount: isAdd ? amount : -amount,
            note,
          }),
        });
        toast(isAdd ? 'واریز انجام شد ✓' : 'برداشت انجام شد ✓', 'success');
        await renderDevPanel();
      } catch (err) { toast(err.message, 'error'); }
    };

    document.getElementById('modal-adjust').classList.add('show');
    setTimeout(() => document.getElementById('adj-amount').focus(), 100);
  }

  document.getElementById('adj-submit').onclick = () => {
    const amount = parseInt(
      cleanNumInput(document.getElementById('adj-amount').value), 10) || 0;
    const note = document.getElementById('adj-note').value.trim();
    document.getElementById('modal-adjust').classList.remove('show');
    if (adjustCb) { const cb = adjustCb; adjustCb = null; cb(amount, note); }
  };
  document.getElementById('adj-cancel').onclick = () => {
    document.getElementById('modal-adjust').classList.remove('show');
    adjustCb = null;
  };

  async function openHistoryModal(userId) {
    try {
      const data = await api('/api/dev/users/' + userId + '/history');
      document.getElementById('hist-title').textContent = '📋 تاریخچه ' + data.username;
      document.getElementById('hist-sub').textContent =
        `موجودی: ${fmt(data.balance)} تومان · ${fmt(data.transactions.length)} تراکنش`;
      const list = document.getElementById('hist-list');
      list.innerHTML = data.transactions.length
        ? data.transactions.map(renderTxItem).join('')
        : '<div class="empty"><span class="em">📭</span>تراکنشی نیست</div>';
      document.getElementById('modal-history').classList.add('show');
    } catch (err) { toast(err.message, 'error'); }
  }
  document.getElementById('hist-close').onclick = () => {
    document.getElementById('modal-history').classList.remove('show');
  };

  function handleDeleteUser(userId) {
    const user = devUsersCache.find(u => u.id === userId);
    if (!user) return;
    showConfirm('حذف کاربر', `آیا "${user.username}" حذف شود؟`, async () => {
      try {
        await api('/api/dev/users/' + userId, { method: 'DELETE' });
        toast('کاربر حذف شد ✓', 'success');
        await renderDevPanel();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  async function handleDevAddUser(e) {
    e.preventDefault();
    const username = document.getElementById('dev-new-username').value.trim();
    const password = document.getElementById('dev-new-password').value;
    const balance = parseInt(
      cleanNumInput(document.getElementById('dev-new-balance').value), 10) || 0;
    try {
      await api('/api/dev/users', {
        method: 'POST',
        body: JSON.stringify({ username, password, balance }),
      });
      toast('کاربر ساخته شد ✓', 'success');
      document.getElementById('form-dev-add-user').reset();
      await renderDevPanel();
    } catch (err) { toast(err.message, 'error'); }
  }

  // ---------- Dev code modal ----------
  const devCodeModal = document.getElementById('modal-dev');
  document.getElementById('dev-trigger').onclick = () => {
    document.getElementById('dev-code-input').value = '';
    devCodeModal.classList.add('show');
    setTimeout(() => document.getElementById('dev-code-input').focus(), 100);
  };
  document.getElementById('dev-code-cancel').onclick = () => {
    devCodeModal.classList.remove('show');
  };
  document.getElementById('dev-code-submit').onclick = checkDevCode;
  document.getElementById('dev-code-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') checkDevCode();
  });

  async function checkDevCode() {
    const code = document.getElementById('dev-code-input').value.trim();
    try {
      await api('/api/dev/login', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      devCodeModal.classList.remove('show');
      toast('Developer mode فعال شد ⚡', 'success');
      await openDevPanel();
    } catch (err) {
      toast(err.message, 'error');
      document.getElementById('dev-code-input').value = '';
      document.getElementById('dev-code-input').focus();
    }
  }

  document.getElementById('dev-logout').onclick = async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) {}
    meCache = null;
    showScreen('login');
    toast('از حالت Developer خارج شدی', 'info');
  };

  // ---------- Bind events ----------
  document.querySelectorAll('.auth-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.auth-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
      document.getElementById('form-' + tab.dataset.tab).classList.add('active');
    };
  });

  document.querySelectorAll('.pw-toggle').forEach(btn => {
    btn.onclick = () => {
      const inp = document.getElementById(btn.dataset.target);
      inp.type = inp.type === 'password' ? 'text' : 'password';
      btn.textContent = inp.type === 'password' ? '👁' : '🙈';
    };
  });

  document.getElementById('form-login').addEventListener('submit', handleLogin);
  document.getElementById('form-register').addEventListener('submit', handleRegister);
  document.getElementById('form-transfer').addEventListener('submit', handleTransfer);
  document.getElementById('form-dev-add-user').addEventListener('submit', handleDevAddUser);
  document.getElementById('btn-logout').onclick = logout;

  document.getElementById('balance-eye').onclick = () => {
    balanceHidden = !balanceHidden;
    document.getElementById('balance-eye').textContent = balanceHidden ? '🙈' : '👁';
    renderDashboard();
  };

  document.getElementById('btn-max').onclick = async () => {
    if (!meCache) {
      try { meCache = await api('/api/me'); } catch (e) { return; }
    }
    document.getElementById('transfer-amount').value =
      String(Math.max(0, Math.floor(meCache.balance)));
  };

  ['transfer-amount', 'dev-new-balance', 'adj-amount'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', () => {
      el.value = cleanNumInput(el.value);
    });
  });

  document.querySelectorAll('.modal-overlay').forEach(ov => {
    ov.addEventListener('click', e => {
      if (e.target === ov) ov.classList.remove('show');
    });
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-overlay.show')
        .forEach(m => m.classList.remove('show'));
    }
  });

  // ---------- Init ----------
  (async () => {
    try {
      const s = await api('/api/session');
      if (s.is_dev) { await openDevPanel(); }
      else if (s.logged_in) { await renderDashboard(); showScreen('dashboard'); }
      else { showScreen('login'); }
    } catch (e) { showScreen('login'); }
  })();
})();