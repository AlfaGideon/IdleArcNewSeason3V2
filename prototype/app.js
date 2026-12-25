(() => {
  'use strict';

  const API_BASE = 'https://idlearc.com';
  let authToken = '';
  let dashboardData = null;
  let inventoryPage = 1;
  let inventoryLastPage = 1;
  const actionLog = [];
  const resources = {
    battle: { title: 'Бой', path: '/api/combat/tick/status' },
    character: { title: 'Персонаж', path: '/api/dashboard' },
    pets: { title: 'Питомцы', path: '/api/pets' },
    guild: { title: 'Гильдия', path: '/api/guild' },
    activities: { title: 'Активности', path: '/api/dungeon' },
    runes: { title: 'Руны', path: '/api/runes' },
    skills: { title: 'Навыки', path: '/api/skills' },
    stats: { title: 'Статистика', path: '/api/stats' }
  };
  let currentResource = 'battle';

  const byId = (id) => document.getElementById(id);
  const setText = (id, value) => {
    byId(id).textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  };

  function showToast(message) {
    const toast = byId('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 4000);
  }

  function setStatus(id, message, type = 'info') {
    const element = byId(id);
    element.textContent = message;
    element.className = 'status visible ' + type;
  }

  function clearStatus(id) {
    const element = byId(id);
    element.textContent = '';
    element.className = 'status';
  }

  function extractToken(payload) {
    const keys = ['token', 'access_token', 'auth_token', 'jwt', 'api_token'];
    const sources = [payload, payload && payload.data];
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      for (const key of keys) {
        if (typeof source[key] === 'string' && source[key].trim()) return source[key].trim();
      }
    }
    return '';
  }

  function parseTokenInput(raw) {
    const value = String(raw || '').trim();
    if (!value) throw new Error('Вставьте токен доступа.');
    if (value.startsWith('{')) {
      let parsed;
      try { parsed = JSON.parse(value); } catch { throw new Error('Не удалось прочитать JSON.'); }
      const token = extractToken(parsed);
      if (!token) throw new Error('В JSON-ответе не найден токен.');
      return token;
    }
    const token = value.replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new Error('Токен пуст.');
    return token;
  }

  function errorMessage(error) {
    if (error && error.name === 'AbortError') return 'Превышено время ожидания ответа idlearc.com.';
    if (error instanceof TypeError) return 'Не удалось связаться с idlearc.com. Проверьте сеть или настройки браузера.';
    return error && error.message ? error.message : 'Не удалось выполнить запрос.';
  }

  async function request(path, { method = 'GET', body, authenticated = true } = {}) {
    if (authenticated && !authToken) throw new Error('Сначала выполните вход.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const headers = { Accept: 'application/json' };
    if (authenticated) headers.Authorization = 'Bearer ' + authToken;
    let requestBody;
    if (body !== undefined && body !== null) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body);
    }
    try {
      const response = await fetch(API_BASE + path, {
        method,
        headers,
        body: requestBody,
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal
      });
      const text = await response.text();
      let payload = null;
      if (text) {
        try { payload = JSON.parse(text); } catch { payload = null; }
      }
      if (!response.ok) {
        const serverMessage = payload && (payload.message || payload.error);
        const error = new Error(serverMessage || 'IdleArc вернул HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      if (payload && payload.success === false) {
        const error = new Error(payload.message || payload.error || 'IdleArc отклонил действие.');
        error.status = response.status;
        throw error;
      }
      if (text && payload === null) throw new Error('IdleArc вернул ответ в неподдерживаемом формате.');
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  const apiGet = (path) => request(path);
  const apiPost = (path, body = {}) => request(path, { method: 'POST', body });

  function setConnected(connected) {
    byId('connection-dot').classList.toggle('connected', connected);
    byId('connection-label').textContent = connected ? 'Аккаунт подключён' : 'Аккаунт не подключён';
    byId('account-badge').textContent = connected ? 'Аккаунт подключён' : 'Не подключён';
    byId('account-badge').classList.toggle('connected', connected);
  }

  function resetAccount() {
    dashboardData = null;
    ['stat-character', 'stat-level', 'stat-ml', 'stat-arcstone'].forEach((id) => setText(id, '—'));
    byId('dashboard-caption').textContent = 'Подключите аккаунт для загрузки';
    byId('dashboard-content').textContent = 'Здесь появятся реальные данные после успешного запроса к IdleArc.';
    byId('dashboard-json').textContent = '';
    byId('inventory-content').className = 'empty';
    byId('inventory-content').textContent = 'Подключите аккаунт, чтобы загрузить инвентарь.';
    byId('inventory-pagination').hidden = true;
    byId('forge-content').className = 'empty';
    byId('forge-content').textContent = 'Подключите аккаунт, чтобы увидеть снаряжение.';
    byId('forge-pagination').hidden = true;
    byId('resource-json').textContent = '';
    byId('console-response').textContent = '';
    clearStatus('inventory-status');
    clearStatus('forge-status');
    clearStatus('resource-status');
    clearStatus('console-status');
    setConnected(false);
  }

  function renderDashboard(data) {
    dashboardData = data;
    const profile = data && data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
    setText('stat-character', profile && (profile.characterName || profile.name));
    setText('stat-level', profile && profile.level);
    setText('stat-ml', profile && (profile.monsterLevel ?? profile.ml));
    setText('stat-arcstone', profile && (profile.arcstone ?? profile.account_arcstone));
    byId('dashboard-caption').textContent = 'Данные получены с idlearc.com';
    const content = byId('dashboard-content');
    content.replaceChildren();
    const list = document.createElement('dl');
    const fields = [
      ['ID персонажа', profile && (profile.characterId ?? profile.id)],
      ['Класс', profile && (profile.characterClassId ?? profile.characterClassName)],
      ['Уровень', profile && profile.level],
      ['Мастерство', profile && (profile.monsterLevel ?? profile.ml)],
      ['Золото', profile && profile.goldAmount],
      ['Аркстоун', profile && (profile.arcstone ?? profile.account_arcstone)]
    ];
    fields.forEach(([label, value]) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid #26344a';
      const name = document.createElement('dt');
      name.className = 'muted';
      name.textContent = label;
      const val = document.createElement('dd');
      val.style.margin = '0';
      val.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
      row.append(name, val);
      list.append(row);
    });
    content.append(list);
    byId('dashboard-json').textContent = JSON.stringify(data, null, 2);
    setConnected(true);
  }

  async function startSession(token) {
    authToken = token;
    resetAccount();
    const data = await apiGet('/api/dashboard');
    renderDashboard(data);
  }

  byId('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = byId('email').value.trim();
    const password = byId('password').value;
    byId('password').value = '';
    if (!email || !password) {
      setStatus('auth-status', 'Введите email и пароль.', 'error');
      return;
    }
    const button = byId('login-button');
    button.disabled = true;
    authToken = '';
    resetAccount();
    setStatus('auth-status', 'Выполняем вход через /api/login…', 'info');
    let tokenReceived = false;
    try {
      const payload = await request('/api/login', {
        method: 'POST',
        authenticated: false,
        body: { email, password, device_name: 'IdleArc Web Client' }
      });
      const token = extractToken(payload);
      if (!token) throw new Error('Сервер не вернул токен при входе.');
      tokenReceived = true;
      await startSession(token);
      setStatus('auth-status', 'Вход выполнен. Данные получены с idlearc.com.', 'success');
    } catch (error) {
      if (!tokenReceived || error.status === 401 || error.status === 403) {
        authToken = '';
        resetAccount();
      }
      const prefix = error.status === 401 || error.status === 403 ? 'IdleArc отклонил данные входа. ' : '';
      setStatus('auth-status', prefix + errorMessage(error), 'error');
    } finally {
      button.disabled = false;
      byId('password').value = '';
    }
  });

  byId('token-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = byId('token');
    let token;
    try { token = parseTokenInput(input.value); } catch (error) {
      setStatus('auth-status', errorMessage(error), 'error');
      return;
    }
    input.value = '';
    const button = byId('token-button');
    button.disabled = true;
    setStatus('auth-status', 'Проверяем токен…', 'info');
    try {
      await startSession(token);
      setStatus('auth-status', 'Токен проверен. Данные получены с idlearc.com.', 'success');
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        authToken = '';
        resetAccount();
      }
      setStatus('auth-status', errorMessage(error), 'error');
    } finally {
      button.disabled = false;
    }
  });

  async function refreshDashboardData() {
    const data = await apiGet('/api/dashboard');
    renderDashboard(data);
    return data;
  }

  byId('refresh-dashboard').addEventListener('click', async () => {
    if (!authToken) {
      setStatus('auth-status', 'Сначала выполните вход.', 'error');
      return;
    }
    setStatus('auth-status', 'Обновляем данные…', 'info');
    try {
      await refreshDashboardData();
      setStatus('auth-status', 'Данные обновлены.', 'success');
    } catch (error) {
      setStatus('auth-status', errorMessage(error), 'error');
    }
  });

  byId('logout').addEventListener('click', () => {
    authToken = '';
    byId('token').value = '';
    byId('password').value = '';
    resetAccount();
    clearStatus('auth-status');
    actionLog.length = 0;
    renderActionLog();
    showToast('Аккаунт отключён. Токен удалён из памяти страницы.');
  });

  function actionButton(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.style.cssText = 'padding:7px 10px;font-size:12px;margin:3px';
    button.addEventListener('click', handler);
    return button;
  }

  function logAction(message) {
    actionLog.unshift(new Date().toLocaleTimeString('ru-RU') + ' — ' + message);
    renderActionLog();
  }

  function renderActionLog() {
    byId('action-log').textContent = actionLog.length ? actionLog.join('\n') : 'Здесь будут отображаться результаты API-действий.';
  }

  async function performEquip(item, subSlot) {
    const name = item.name || item.title || 'предмет';
    const slotText = subSlot ? ' в слот ' + subSlot : '';
    if (!window.confirm('Надеть «' + name + '»' + slotText + ' в вашем аккаунте IdleArc? Это изменит снаряжение. Продолжить?')) return;
    setStatus('inventory-status', 'Отправляем equip-запрос…', 'info');
    try {
      const result = await apiPost('/api/equip-item/' + encodeURIComponent(String(item.id)), subSlot ? { sub_slot: String(subSlot) } : null);
      logAction('Надеть «' + name + '»' + slotText + ': успех');
      await Promise.allSettled([loadInventory(inventoryPage), refreshDashboardData()]);
      setStatus('inventory-status', 'Действие выполнено. ' + (result && result.message ? result.message : 'Сервер подтвердил equip.'), 'success');
      showToast('Equip выполнен через API.');
    } catch (error) {
      setStatus('inventory-status', errorMessage(error), 'error');
      logAction('Надеть «' + name + '»: ошибка — ' + errorMessage(error));
    }
  }

  function renderItems(items) {
    const content = byId('inventory-content');
    content.replaceChildren();
    if (!Array.isArray(items) || items.length === 0) {
      content.className = 'empty';
      content.textContent = 'В ответе нет предметов для отображения.';
      return;
    }
    content.className = 'table-wrap';
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Предмет', 'Слот', 'Редкость', 'Уровень', 'Статус', 'Действия'].forEach((label) => {
      const th = document.createElement('th'); th.textContent = label; headRow.append(th);
    });
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    items.forEach((item) => {
      const row = document.createElement('tr');
      const values = [
        item && (item.name || item.title) || 'Без названия',
        item && item.slot || '—',
        item && (item.rarity_name || item.rarity || item.tier) || '—',
        item ? (item.level ?? item.tier_level ?? '—') : '—',
        item && item.equipped ? 'Надето' : 'В инвентаре'
      ];
      values.forEach((value, index) => {
        const cell = document.createElement('td');
        if (index === 0) {
          const strong = document.createElement('strong'); strong.textContent = String(value); cell.append(strong);
        } else cell.textContent = String(value);
        row.append(cell);
      });
      const actions = document.createElement('td');
      if (item && item.id !== undefined && item.id !== null && item.can_equip !== false && !item.equipped) {
        if (item.slot === 'ring') {
          actions.append(actionButton('Надеть 1', () => performEquip(item, 1)), actionButton('Надеть 2', () => performEquip(item, 2)));
        } else actions.append(actionButton('Надеть', () => performEquip(item, null)));
      } else actions.textContent = '—';
      row.append(actions);
      tbody.append(row);
    });
    table.append(thead, tbody);
    content.append(table);
  }

  async function loadInventory(page = 1) {
    if (!authToken) {
      setStatus('inventory-status', 'Сначала выполните вход на вкладке «Обзор».', 'error');
      byId('inventory-content').className = 'empty';
      byId('inventory-content').textContent = 'Подключите аккаунт, чтобы загрузить инвентарь.';
      return;
    }
    setStatus('inventory-status', 'Загружаем инвентарь…', 'info');
    byId('inventory-refresh').disabled = true;
    try {
      const data = await apiGet('/api/items-page/' + page);
      const items = Array.isArray(data) ? data : data && Array.isArray(data.data) ? data.data : null;
      inventoryPage = page;
      inventoryLastPage = Math.max(1, Number(data && data.last_page) || 1);
      renderItems(items);
      byId('inventory-pagination').hidden = false;
      byId('inventory-page-label').textContent = 'Страница ' + inventoryPage + ' из ' + inventoryLastPage;
      byId('inventory-prev').disabled = inventoryPage <= 1;
      byId('inventory-next').disabled = inventoryPage >= inventoryLastPage;
      setStatus('inventory-status', 'Инвентарь загружен с idlearc.com.', 'success');
    } catch (error) {
      byId('inventory-pagination').hidden = true;
      byId('inventory-content').className = 'empty';
      byId('inventory-content').textContent = 'Не удалось загрузить инвентарь.';
      setStatus('inventory-status', errorMessage(error), 'error');
    } finally {
      byId('inventory-refresh').disabled = false;
    }
  }

  byId('inventory-refresh').addEventListener('click', () => loadInventory(inventoryPage));
  byId('inventory-prev').addEventListener('click', () => loadInventory(Math.max(1, inventoryPage - 1)));
  byId('inventory-next').addEventListener('click', () => loadInventory(inventoryPage + 1));

  async function performForge(item, action) {
    const labels = { 'upgrade-level': 'улучшить уровень', 'upgrade-tier': 'повысить тир', 'awaken': 'пробудить' };
    const name = item.name || item.title || 'предмет';
    const label = labels[action];
    if (!window.confirm('Выполнить «' + label + '» для «' + name + '» в вашем аккаунте IdleArc? Это изменит предмет. Продолжить?')) return;
    setStatus('forge-status', 'Отправляем Forge-запрос…', 'info');
    try {
      const result = await apiPost('/api/forge/' + action + '/' + encodeURIComponent(String(item.id)), {});
      logAction(label + ' «' + name + '»: успех');
      await Promise.allSettled([loadForge()]);
      setStatus('forge-status', 'Действие выполнено. ' + (result && result.message ? result.message : 'Сервер подтвердил Forge.'), 'success');
      showToast('Forge-действие выполнено через API.');
    } catch (error) {
      setStatus('forge-status', errorMessage(error), 'error');
      logAction(label + ' «' + name + '»: ошибка — ' + errorMessage(error));
    }
  }

  function renderForge(items) {
    const content = byId('forge-content');
    content.replaceChildren();
    if (!Array.isArray(items) || items.length === 0) {
      content.className = 'empty';
      content.textContent = 'В dashboard нет снаряжения для Forge.';
      return;
    }
    content.className = 'table-wrap';
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Предмет', 'ID', 'Слот', 'Действия'].forEach((label) => {
      const th = document.createElement('th'); th.textContent = label; headRow.append(th);
    });
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    items.forEach((item) => {
      item = item || {};
      const row = document.createElement('tr');
      [item.name || item.title || 'Без названия', item.id ?? '—', item.slot || '—'].forEach((value) => {
        const cell = document.createElement('td'); cell.textContent = String(value); row.append(cell);
      });
      const actions = document.createElement('td');
      if (item.id !== undefined && item.id !== null) {
        actions.append(
          actionButton('Уровень', () => performForge(item, 'upgrade-level')),
          actionButton('Тир', () => performForge(item, 'upgrade-tier')),
          actionButton('Пробудить', () => performForge(item, 'awaken'))
        );
      } else actions.textContent = '—';
      row.append(actions);
      tbody.append(row);
    });
    table.append(thead, tbody);
    content.append(table);
  }

  async function loadForge() {
    if (!authToken) {
      setStatus('forge-status', 'Сначала выполните вход.', 'error');
      return;
    }
    setStatus('forge-status', 'Загружаем снаряжение…', 'info');
    byId('forge-refresh').disabled = true;
    try {
      const data = await refreshDashboardData();
      const items = data && Array.isArray(data.characterEquippedItems) ? data.characterEquippedItems : [];
      renderForge(items);
      setStatus('forge-status', 'Снаряжение загружено. Действия отправляются через API.', 'success');
    } catch (error) {
      setStatus('forge-status', errorMessage(error), 'error');
    } finally {
      byId('forge-refresh').disabled = false;
    }
  }

  byId('forge-refresh').addEventListener('click', loadForge);

  async function loadResource(key) {
    const config = resources[key];
    if (!config) return;
    currentResource = key;
    if (!authToken) {
      setStatus('resource-status', 'Сначала выполните вход.', 'error');
      byId('resource-json').textContent = 'Для загрузки раздела нужна авторизация.';
      return;
    }
    setStatus('resource-status', 'Загружаем данные…', 'info');
    byId('resource-refresh').disabled = true;
    try {
      const data = await apiGet(config.path);
      byId('resource-json').textContent = JSON.stringify(data, null, 2);
      setStatus('resource-status', config.path + ' — данные получены с idlearc.com.', 'success');
    } catch (error) {
      byId('resource-json').textContent = errorMessage(error);
      setStatus('resource-status', errorMessage(error), 'error');
    } finally {
      byId('resource-refresh').disabled = false;
    }
  }

  function showResource(key) {
    const config = resources[key];
    if (!config) return;
    currentResource = key;
    document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.resource === key));
    document.querySelectorAll('.view').forEach((view) => { view.hidden = view.id !== 'view-resource'; });
    byId('resource-title').textContent = config.title;
    byId('resource-path').textContent = config.path;
    loadResource(key);
  }

  byId('resource-refresh').addEventListener('click', () => loadResource(currentResource));

  byId('console-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!authToken) {
      setStatus('console-status', 'Сначала выполните вход.', 'error');
      return;
    }
    const method = byId('console-method').value;
    const path = byId('console-path').value.trim();
    if (!/^\/api(?:\/|$)/.test(path)) {
      setStatus('console-status', 'Укажите путь, начинающийся с /api/.', 'error');
      return;
    }
    let body;
    if (method !== 'GET') {
      const rawBody = byId('console-body').value.trim();
      if (rawBody) {
        try { body = JSON.parse(rawBody); } catch { setStatus('console-status', 'Body должен быть корректным JSON.', 'error'); return; }
      }
    }
    if (method !== 'GET' && !window.confirm(method + ' ' + path + ' может изменить ваш аккаунт IdleArc. Продолжить?')) return;
    const button = byId('console-send');
    button.disabled = true;
    setStatus('console-status', 'Выполняем запрос…', 'info');
    try {
      const result = await request(path, { method, body });
      byId('console-response').textContent = JSON.stringify(result, null, 2);
      setStatus('console-status', method + ' ' + path + ' — сервер ответил успешно.', 'success');
      logAction(method + ' ' + path + ': успех');
    } catch (error) {
      byId('console-response').textContent = errorMessage(error);
      setStatus('console-status', errorMessage(error), 'error');
      logAction(method + ' ' + path + ': ошибка — ' + errorMessage(error));
    } finally {
      button.disabled = false;
    }
  });

  function showView(name) {
    document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === name));
    document.querySelectorAll('.view').forEach((view) => { view.hidden = view.id !== 'view-' + name; });
    if (name === 'inventory' && authToken) loadInventory(inventoryPage);
    if (name === 'forge' && authToken) loadForge();
    if (name === 'actions') renderActionLog();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.resource) showResource(button.dataset.resource);
      else showView(button.dataset.view);
    });
  });
  document.querySelectorAll('[data-open-view]').forEach((button) => {
    button.addEventListener('click', () => showView(button.dataset.openView));
  });

  renderActionLog();
})();
