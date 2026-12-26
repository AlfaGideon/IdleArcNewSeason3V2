(() => {
  'use strict';

  const API_BASE = 'https://idlearc.com';
  const AUTH_STORAGE_KEY = 'idlearc.session.token';
  const FORGE = window.IdleArcForge;
  // Пока нет живой проверки каждого write-контракта, интерфейс только читает данные.
  // Login здесь отдельно: он необходим для установления сессии, а не изменения игрового состояния.
  const GAME_WRITES_ENABLED = false;
  const WRITE_BLOCK_MESSAGE = 'Изменяющие запросы сейчас отключены: контракт еще не проверен на живом аккаунте. Данные можно читать.';
  let authToken = '';
  let dashboardData = null;
  let gameConfig = null;
  let configError = '';
  let inventoryPage = 1;
  let inventoryLastPage = 1;
  let inventoryTotal = 0;
  let inventoryItems = [];
  let inventoryEquipped = [];
  let inventoryRequest = 0;
  let currentResource = 'battle';
  let activeView = 'overview';
  let resourceData = {};
  let resourceTimer = null;
  let resourceBusy = false;
  let resourceGeneration = 0;
  let sessionGeneration = 0;
  const actionLog = [];
  const resources = {
    battle: { title: 'Бой', path: '/api/combat/tick/status?packs=1', description: 'Схватка, противник, здоровье и награды' },
    character: { title: 'Персонаж', path: '/api/dashboard', description: 'Характеристики, снаряжение и материалы' },
    pets: { title: 'Питомцы', path: '/api/pets', description: 'Команда, хранилище и развитие питомцев' },
    guild: { title: 'Гильдия', path: '/api/guild', description: 'Состав, бонусы и новости гильдии' },
    activities: { title: 'Активности', path: '/api/dungeon', description: 'Подземелья, башня, босс и сезонный пропуск' },
    runes: { title: 'Руны', path: '/api/runes', description: 'Коллекция, надетые руны и рунные слова' },
    skills: { title: 'Навыки', path: '/api/skills', description: 'Деревья навыков и доступные очки' },
    stats: { title: 'Статистика', path: '/api/dashboard', description: 'Боевые параметры, бонусы и набор снаряжения' }
  };
  const battleState = {
    live: false, timer: null, uiTimer: null, busy: false, actionBusy: false,
    generation: 0, request: 0, pollRequest: 0, data: null, nextAt: 0, interval: 1000, lastError: ''
  };

  const byId = (id) => document.getElementById(id);

  function readStoredAuthToken() {
    try { return window.sessionStorage.getItem(AUTH_STORAGE_KEY) || ''; } catch { return ''; }
  }

  function storeAuthToken(token) {
    try {
      if (token) window.sessionStorage.setItem(AUTH_STORAGE_KEY, token);
      else window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // Если хранилище недоступно, сессия останется только в памяти вкладки.
    }
  }

  function clearStoredAuthToken() {
    storeAuthToken('');
  }

  const setText = (id, value) => {
    const element = byId(id);
    if (element) element.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  };
  const finite = (value, fallback = 0) => value == null || value === '' || Number.isNaN(+value) ? fallback : +value;
  const fmt = (value, depth = 0) => {
    if (value === undefined || value === null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
    if (Array.isArray(value)) {
      if (!value.length) return '—';
      if (depth >= 2) return value.length + ' элементов';
      return value.map((entry) => fmt(entry, depth + 1)).join(', ');
    }
    if (typeof value === 'object') {
      const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
      if (!entries.length) return '—';
      if (depth >= 2) return entries.length + ' параметров';
      const shown = entries.slice(0, 6).map(([key, entry]) => titleCase(key) + ': ' + fmt(entry, depth + 1));
      return shown.join(' · ') + (entries.length > 6 ? ' · ещё ' + (entries.length - 6) : '');
    }
    const number = +value;
    if (!Number.isFinite(number)) return String(value);
    return number.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  };
  const titleCase = (value) => String(value || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  const slotNames = {
    main_hand: 'Оружие', off_hand: 'Вторая рука', torch: 'Факел', head: 'Шлем', chest: 'Броня',
    hands: 'Перчатки', feet: 'Сапоги', belt: 'Пояс', amulet: 'Амулет', ring: 'Кольцо'
  };
  const slotName = (slot) => slotNames[slot] || titleCase(slot) || '—';
  const rarityNames = { 1: 'Обычный', 2: 'Необычный', 3: 'Редкий', 4: 'Эпический', 5: 'Легендарный', 6: 'Адский' };
  const statNames = {
    attack_damage: 'Урон', attack_damage_percent: 'Урон, %', pet_damage: 'Урон питомца',
    pet_damage_percent: 'Урон питомца, %', max_health: 'Здоровье', max_health_percent: 'Здоровье, %',
    defense: 'Защита', defense_percent: 'Защита, %', critical_strike_chance: 'Шанс крита',
    critical_damage: 'Критический урон', gold_gain: 'Бонус золота', exp_gain: 'Бонус опыта',
    item_drop_chance: 'Шанс предмета', material_drop_chance: 'Шанс материалов', strength: 'Сила',
    dexterity: 'Ловкость', intelligence: 'Интеллект', life_on_hit: 'Здоровье за удар',
    life_on_kill: 'Здоровье за убийство', dodge_chance: 'Уклонение', retaliation_damage: 'Возмездие'
  };
  const statName = (key) => statNames[key] || titleCase(key);

  function append(parent, ...children) {
    children.flat(Infinity).forEach((child) => {
      if (child === undefined || child === null || child === false) return;
      parent.append(child && child.nodeType ? child : document.createTextNode(String(child)));
    });
    return parent;
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (['disabled', 'hidden', 'checked', 'selected'].includes(key)) node[key] = !!value;
      else node.setAttribute(key, value === true ? '' : String(value));
    });
    return append(node, ...children);
  }

  function fragment(...children) {
    return append(document.createDocumentFragment(), ...children);
  }

  function clear(node) {
    if (node) node.replaceChildren();
    return node;
  }

  function showToast(message) {
    const toast = byId('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 4500);
  }

  function setStatus(id, message, type = 'info') {
    const element = byId(id);
    if (!element) return;
    element.textContent = message || '';
    element.className = 'status visible ' + type;
  }

  function clearStatus(id) {
    const element = byId(id);
    if (!element) return;
    element.textContent = '';
    element.className = 'status';
  }

  function errorMessage(error) {
    if (error && error.name === 'AbortError') return 'Превышено время ожидания ответа idlearc.com.';
    if (error instanceof TypeError) return 'Не удалось связаться с idlearc.com. Проверьте сеть или настройки CORS браузера.';
    return error && error.message ? error.message : 'Не удалось выполнить запрос.';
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
      try { parsed = JSON.parse(value); } catch { throw new Error('Не удалось прочитать данные токена.'); }
      const token = extractToken(parsed);
      if (!token) throw new Error('В данных токена не найден токен.');
      return token;
    }
    const token = value.replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new Error('Токен пуст.');
    return token;
  }

  function apiPayloadError(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const code = typeof payload.error_code === 'string' ? payload.error_code : '';
    // IdleArc иногда кладёт success.* в error_code; это не ошибка.
    const failed = payload.success === false || /^error[._]/.test(code) ||
      (typeof payload.error === 'string' && payload.error.trim());
    if (!failed) return null;
    return payload.message || payload.error || code || 'IdleArc отклонил действие.';
  }

  async function request(path, { method = 'GET', body, authenticated = true } = {}) {
    if (authenticated && !authToken) throw new Error('Сначала выполните вход.');
    const upperMethod = String(method).toUpperCase();
    const route = String(path).split('?')[0].replace(/\/+$/, '');
    // Этот GET изменяет бой, поэтому его нельзя использовать как «чтение» в консоли.
    if (upperMethod === 'GET' && route === '/api/combat/tick') assertGameWriteAllowed();
    if (authenticated && !['GET', 'HEAD', 'OPTIONS'].includes(upperMethod)) assertGameWriteAllowed();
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
        method, headers, body: requestBody, cache: 'no-store', credentials: 'omit', signal: controller.signal
      });
      const text = await response.text();
      let payload = null;
      if (text) {
        try { payload = JSON.parse(text); } catch { payload = null; }
      }
      if (!response.ok) {
        const serverMessage = payload && (payload.message || payload.error || payload.error_code);
        const error = new Error(serverMessage || 'IdleArc вернул HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      const payloadError = apiPayloadError(payload);
      if (payloadError) {
        const error = new Error(payloadError);
        error.status = response.status;
        error.code = payload && payload.error_code;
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

  function blockGameWrite(statusId) {
    if (!GAME_WRITES_ENABLED) {
      setStatus(statusId, WRITE_BLOCK_MESSAGE, 'error');
      return true;
    }
    return false;
  }

  function assertGameWriteAllowed() {
    if (GAME_WRITES_ENABLED) return;
    const error = new Error(WRITE_BLOCK_MESSAGE);
    error.code = 'WRITE_CONTRACT_UNVERIFIED';
    throw error;
  }

  function entity(payload) {
    if (payload && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data) &&
        payload.characterId === undefined && payload.characterName === undefined) return payload.data;
    return payload && typeof payload === 'object' ? payload : {};
  }

  function setConnected(connected) {
    byId('connection-dot').classList.toggle('connected', connected);
    byId('connection-label').textContent = connected ? 'Аккаунт подключён' : 'Аккаунт не подключён';
    byId('account-badge').textContent = connected ? 'Аккаунт подключён' : 'Не подключён';
    byId('account-badge').classList.toggle('connected', connected);
  }

  function stopResourceTimer() {
    clearTimeout(resourceTimer);
    resourceTimer = null;
  }

  function resetAccount() {
    stopBattlePolling();
    stopResourceTimer();
    sessionGeneration += 1;
    inventoryRequest += 1;
    resourceGeneration += 1;
    resourceBusy = false;
    dashboardData = null;
    gameConfig = null;
    configError = '';
    inventoryItems = [];
    inventoryEquipped = [];
    inventoryPage = 1;
    inventoryLastPage = 1;
    inventoryTotal = 0;
    resourceData = {};
    battleState.data = null;
    battleState.actionBusy = false;
    actionLog.length = 0;
    renderActionLog();
    ['stat-character', 'stat-level', 'stat-ml', 'stat-arcstone'].forEach((id) => setText(id, '—'));
    byId('dashboard-caption').textContent = 'Подключите аккаунт для загрузки';
    byId('dashboard-content').textContent = 'Здесь появятся реальные данные после успешного запроса к IdleArc.';
    byId('inventory-content').className = 'empty';
    byId('inventory-content').textContent = 'Подключите аккаунт, чтобы загрузить инвентарь.';
    byId('inventory-equipped-card').hidden = true;
    clear(byId('inventory-equipped'));
    byId('inventory-pagination').hidden = true;
    byId('forge-summary').replaceChildren();
    byId('forge-content').className = 'empty';
    byId('forge-content').textContent = 'Подключите аккаунт, чтобы увидеть снаряжение.';
    byId('resource-content').textContent = 'Подключите аккаунт, чтобы загрузить данные раздела.';
    clearStatus('inventory-status');
    clearStatus('forge-status');
    clearStatus('resource-status');
    setConnected(false);
  }

  function showToastError(error) {
    showToast(errorMessage(error));
  }

  function actionButton(label, handler, options = {}) {
    const writeBlocked = !!options.write && !GAME_WRITES_ENABLED;
    const button = el('button', {
      type: 'button', class: options.className || 'secondary', text: label,
      disabled: !!options.disabled || writeBlocked,
      title: writeBlocked ? WRITE_BLOCK_MESSAGE : (options.title || ''),
      style: options.style || 'padding:8px 11px;font-size:12px;'
    });
    button.addEventListener('click', () => handler());
    return button;
  }

  function logAction(message) {
    actionLog.unshift({ time: new Date().toLocaleTimeString('ru-RU'), message });
    renderActionLog();
  }

  function renderActionLog() {
    const content = byId('action-log');
    clear(content);
    if (!actionLog.length) {
      content.append(el('p', { class: 'empty', text: 'Здесь появятся результаты действий.' }));
      return;
    }
    content.append(...actionLog.map((entry) => el('div', { class: 'list-row action-history-row' },
      el('div', {}, el('strong', { text: entry.message }), el('small', { text: entry.time })),
      chip('Записано', 'good')
    )));
  }

  function dataCard(title, ...children) {
    return el('section', { class: 'data-card' }, title ? el('h3', { text: title }) : null, ...children);
  }

  function kvList(rows) {
    const list = el('dl', { class: 'kv' });
    rows.filter((row) => row && row[0]).forEach(([label, value]) => {
      list.append(el('div', { class: 'kv-row' }, el('dt', { text: label }), el('dd', { text: fmt(value) })));
    });
    return list;
  }

  function progressBar(label, value, max, kind = '') {
    const current = finite(value, 0);
    const maximum = finite(max, 0);
    const percent = maximum > 0 ? Math.max(0, Math.min(100, current / maximum * 100)) : 0;
    return el('div', {},
      el('div', { class: 'bar-label' }, el('span', { text: label }), el('span', { text: fmt(current) + ' / ' + fmt(maximum) })),
      el('div', { class: 'bar ' + kind }, el('i', { style: { width: percent + '%' } }))
    );
  }

  function chip(text, kind = '') {
    return el('span', { class: 'chip ' + kind, text: String(text) });
  }

  function materialName(slug) {
    const materials = gameConfig && Array.isArray(gameConfig.materials) ? gameConfig.materials : [];
    const material = materials.find((row) => row && row.slug === slug);
    return (material && material.name) || titleCase(slug);
  }

  function materialRows(cost, afford) {
    const rows = Object.entries((cost && cost.mats) || {}).map(([slug, needed]) => {
      const row = (afford && afford.missingMaterials || []).find((entry) => entry.slug === slug) || {};
      const have = row.have;
      const missing = row.missing;
      return el('div', { class: 'kv-row' },
        el('dt', { text: materialName(slug) }),
        el('dd', { class: missing > 0 ? 'resource-error' : have == null ? 'warning-text' : 'success-text' },
          (have == null ? '?' : fmt(have)) + ' / ' + fmt(needed) + (missing > 0 ? ' · не хватает ' + fmt(missing) : '')));
    });
    return rows.length ? el('dl', { class: 'kv' }, ...rows) : el('span', { class: 'muted-small', text: 'Материалы не требуются.' });
  }

  function openModal(title, ...content) {
    closeModal();
    const root = byId('modal-root');
    const modal = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal-head' }, el('h2', { text: title }),
        actionButton('Закрыть', closeModal, { className: 'secondary modal-close' })),
      el('div', { class: 'modal-body' }, ...content));
    const backdrop = el('div', { class: 'modal-backdrop' }, modal);
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) closeModal(); });
    root.append(backdrop);
    document.addEventListener('keydown', modalKeydown);
    const first = modal.querySelector('button');
    if (first) first.focus();
  }

  function modalKeydown(event) {
    if (event.key === 'Escape') closeModal();
  }

  function closeModal() {
    const root = byId('modal-root');
    if (root) clear(root);
    document.removeEventListener('keydown', modalKeydown);
  }

  function renderDashboard(data) {
    dashboardData = entity(data);
    const profile = dashboardData;
    setText('stat-character', profile.characterName || profile.name);
    setText('stat-level', profile.level);
    setText('stat-ml', profile.monsterLevel ?? profile.ml);
    setText('stat-arcstone', profile.arcstone ?? profile.account_arcstone);
    byId('dashboard-caption').textContent = 'Обновлено ' + new Date().toLocaleTimeString('ru-RU') + ' · idlearc.com';
    const content = byId('dashboard-content');
    clear(content);
    const currentMonster = profile.currentMonsterInstance && (profile.currentMonsterInstance.monster || profile.currentMonsterInstance);
    const activePet = profile.activePet && (profile.activePet.pet || profile.activePet);
    content.append(fragment(
      el('div', { class: 'grid-2' },
        dataCard('Персонаж', kvList([
          ['Имя', profile.characterName || profile.name], ['Класс', profile.characterClassName || profile.characterClassId],
          ['Уровень', profile.level], ['Сила снаряжения', profile.gear_score]
        ])),
        dataCard('Ресурсы и текущий бой', kvList([
          ['Золото', profile.goldAmount], ['Рубины', profile.rubyAmount],
          ['Аркстоун', profile.arcstone ?? profile.account_arcstone], ['Мастерство монстров', profile.monsterLevel ?? profile.ml],
          ['Текущий монстр', currentMonster && (currentMonster.name || currentMonster.title)],
          ['Активный питомец', activePet && (activePet.custom_name || activePet.name || profile.activePetType)]
        ]))
      ),
      el('div', { class: 'grid-2', style: { marginTop: '14px' } },
        profile.levelProgress != null ? dataCard('Прогресс уровня', progressBar('До следующего уровня', profile.levelProgress, 100, 'gold')) : null,
        profile.monsterLevelProgress ? dataCard('Прогресс мастерства', progressBar('Прогресс монстр-уровня', profile.monsterLevelProgress.progress_percent, 100, 'green')) : null
      ),
      el('div', { class: 'actions', style: { marginTop: '15px' } },
        actionButton('Открыть персонажа', () => showResource('character'), { className: 'primary' }),
        actionButton('Материалы и снаряжение', () => showResource('character')))
    ));
    setConnected(true);
  }

  async function ensureGameConfig(force = false) {
    if (gameConfig && !force) return gameConfig;
    const payload = await request('/api/config/game', { authenticated: false });
    const config = entity(payload);
    if (!config || !config.itemization) throw new Error('Конфиг игры не содержит itemization.');
    gameConfig = config;
    configError = '';
    return config;
  }

  async function startSession(token) {
    authToken = token;
    resetAccount();
    const generation = sessionGeneration;
    const configPromise = ensureGameConfig(true).catch((error) => {
      if (generation === sessionGeneration) configError = errorMessage(error);
      return null;
    });
    const data = await apiGet('/api/dashboard');
    if (generation !== sessionGeneration || token !== authToken) return null;
    renderDashboard(data);
    await configPromise;
    if (generation !== sessionGeneration || token !== authToken) return null;
    storeAuthToken(token);
    setConnected(true);
    return data;
  }

  function restoreSession() {
    const token = readStoredAuthToken();
    if (!token) {
      resetAccount();
      return;
    }
    setStatus('auth-status', 'Восстанавливаем сессию после обновления…', 'info');
    startSession(token).then((data) => {
      if (data) setStatus('auth-status', 'Сессия восстановлена. Данные аккаунта загружены.', 'success');
    }).catch((error) => {
      if (authToken !== token) return;
      const unauthorized = error && (error.status === 401 || error.status === 403);
      if (unauthorized) {
        authToken = '';
        clearStoredAuthToken();
        resetAccount();
        setStatus('auth-status', 'Сессия истекла. Войдите заново. ' + errorMessage(error), 'error');
        return;
      }
      // Сетевой сбой не должен стирать сохранённую сессию: можно повторить после обновления.
      storeAuthToken(token);
      resetAccount();
      setStatus('auth-status', 'Не удалось восстановить сессию. Токен сохранён для повторной попытки. ' + errorMessage(error), 'error');
    });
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
    clearStoredAuthToken();
    resetAccount();
    setStatus('auth-status', 'Выполняем вход через /api/login…', 'info');
    try {
      const payload = await request('/api/login', {
        method: 'POST', authenticated: false,
        body: { email, password, device_name: 'IdleArc Web Client' }
      });
      const token = extractToken(payload);
      if (!token) throw new Error('Сервер не вернул токен при входе.');
      const data = await startSession(token);
      if (!data) return;
      setStatus('auth-status', 'Вход выполнен. Данные получены с idlearc.com.', 'success');
    } catch (error) {
      authToken = '';
      clearStoredAuthToken();
      resetAccount();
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
      const data = await startSession(token);
      if (!data) return;
      setStatus('auth-status', 'Токен проверен. Данные получены с idlearc.com.', 'success');
    } catch (error) {
      authToken = '';
      clearStoredAuthToken();
      resetAccount();
      setStatus('auth-status', errorMessage(error), 'error');
    } finally {
      button.disabled = false;
    }
  });

  async function refreshDashboardData() {
    const token = authToken;
    const generation = sessionGeneration;
    const data = await apiGet('/api/dashboard');
    if (token !== authToken || generation !== sessionGeneration) return null;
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
      if (activeView === 'resource' && (currentResource === 'character' || currentResource === 'stats')) {
        renderResourceContent(currentResource, dashboardData);
      }
      setStatus('auth-status', 'Данные обновлены.', 'success');
    } catch (error) {
      setStatus('auth-status', errorMessage(error), 'error');
    }
  });

  byId('logout').addEventListener('click', () => {
    authToken = '';
    clearStoredAuthToken();
    byId('token').value = '';
    byId('password').value = '';
    resetAccount();
    clearStatus('auth-status');
    actionLog.length = 0;
    renderActionLog();
    closeModal();
    showToast('Аккаунт отключён. Токен удалён из памяти страницы.');
  });

  function normalizeInventoryPage(payload) {
    const root = entity(payload);
    const page = root.characterItemsPaginated && typeof root.characterItemsPaginated === 'object' ? root.characterItemsPaginated : root;
    const raw = Array.isArray(page.data) ? page.data : Array.isArray(root.data) ? root.data : [];
    const items = raw.map((row) => row && (row.item || row.character_item) ? (row.item || row.character_item) : row).filter(Boolean);
    return {
      items,
      lastPage: Math.max(1, finite(page.last_page ?? root.last_page, 1)),
      total: finite(page.total ?? root.total, items.length)
    };
  }

  function populateInventoryFilters() {
    const slotSelect = byId('inventory-slot');
    const tierSelect = byId('inventory-tier');
    const slots = [...new Set([...inventoryItems, ...inventoryEquipped].map((item) => item && item.slot).filter(Boolean))].sort();
    const tiers = [...new Set([...inventoryItems, ...inventoryEquipped].map((item) => item && item.tier).filter((tier) => tier != null))].sort((a, b) => a - b);
    const fill = (select, values, label) => {
      const current = select.value;
      clear(select);
      select.append(el('option', { value: '', text: label }));
      values.forEach((value) => select.append(el('option', { value: String(value), text: label === 'Все слоты' ? slotName(value) : 'T' + value })));
      select.value = values.map(String).includes(current) ? current : '';
    };
    fill(slotSelect, slots, 'Все слоты');
    fill(tierSelect, tiers, 'Все тиры');
  }

  function itemDetails(item, equipped) {
    const rows = [
      ['ID', item.id], ['Слот', slotName(item.slot)], ['Тип', item.type], ['Тир', item.tier ? 'T' + item.tier + ' · ' + (item.tier_name || rarityNames[item.tier] || '') : '—'],
      ['Уровень предмета', item.level], ['Уровень кузницы', item.tier_level ?? 0], ['Предел уровня', item.max_tier_level],
      ['Пробуждение', item.awaken_level ?? 0], ['Статус', equipped || item.equipped ? 'Надето' : 'В инвентаре'],
      ['Защита', item.locked ? 'Заблокирован' : 'Нет'], ['Можно надеть', item.can_equip === false ? 'Нет' : 'Да']
    ];
    const affixes = Array.isArray(item.affixes) && item.affixes.length ? el('div', {},
      el('h3', { text: 'Аффиксы' }),
      ...item.affixes.map((affix) => el('div', { class: 'list-row' }, el('div', {},
        el('strong', { text: affix.readable_bonus_name || affix.display_name || affix.name || titleCase(affix.stat) }),
        el('small', { text: '+' + fmt(affix.value) + (affix.bonus_type === 'percentage' || affix.value_type === 'percent' ? '%' : '') + (affix.roll_quality != null ? ' · качество ' + fmt(affix.roll_quality) : '') })
      )))) : el('p', { class: 'muted-small', text: 'Аффиксы не указаны сервером.' });
    const implicit = [item.implicit_bonus, item.secondary_implicit_bonus, ...(item.inherent_implicits || [])].filter((row) => row && (row.display_name || row.name));
    const actions = el('div', { class: 'actions' });
    if (!equipped && !item.equipped && item.can_equip !== false && item.id != null) {
      if (item.slot === 'ring') {
        actions.append(actionButton('Надеть 1', () => performEquip(item, 1), { write: true }), actionButton('Надеть 2', () => performEquip(item, 2), { write: true }));
      } else actions.append(actionButton('Надеть', () => performEquip(item, null), { className: 'primary', write: true }));
    }
    if (equipped || item.equipped) actions.append(actionButton('Снять', () => performUnequip(item), { className: 'secondary', write: true }));
    openModal(item.name || item.title || 'Предмет',
      kvList(rows), implicit.length ? el('div', {}, el('h3', { text: 'Бонусы' }), ...implicit.map((row) => el('p', { text: row.display_name || row.name }))) : null,
      affixes, actions);
  }

  function renderItemCard(item, equipped = false) {
    const isEquipped = equipped || !!item.equipped;
    const card = el('article', { class: 'data-card item-card' },
      el('div', { class: 'item-title', text: item.name || item.title || 'Без названия' }),
      el('div', { class: 'item-meta' }, 'T' + finite(item.tier, 1) + ' · +' + finite(item.tier_level, 0) + ' · уровень ' + fmt(item.level) + (item.awaken_level ? ' · пробуждение ' + item.awaken_level : '')),
      el('div', { class: 'chip-row' }, chip(slotName(item.slot)), chip(isEquipped ? 'Надето' : 'В инвентаре', isEquipped ? 'good' : ''), item.locked ? chip('Защита', 'warn') : null),
      el('div', { class: 'item-actions actions' },
        actionButton('Подробнее', () => itemDetails(item, isEquipped)),
        !isEquipped && item.can_equip !== false && item.id != null ? (item.slot === 'ring' ?
          el('span', { class: 'actions' }, actionButton('Надеть 1', () => performEquip(item, 1), { write: true }), actionButton('Надеть 2', () => performEquip(item, 2), { write: true })) :
          actionButton('Надеть', () => performEquip(item, null), { className: 'primary', write: true })) : null,
        isEquipped ? actionButton('Снять', () => performUnequip(item), { write: true }) : null)
    );
    return card;
  }

  function renderInventory() {
    populateInventoryFilters();
    const query = byId('inventory-search').value.trim().toLocaleLowerCase('ru');
    const slot = byId('inventory-slot').value;
    const tier = byId('inventory-tier').value;
    const filtered = inventoryItems.filter((item) => {
      const name = String(item.name || item.title || '').toLocaleLowerCase('ru');
      return (!query || name.includes(query)) && (!slot || item.slot === slot) && (!tier || String(item.tier) === tier);
    });
    const content = byId('inventory-content');
    clear(content);
    content.className = '';
    if (!filtered.length) {
      content.className = 'empty';
      content.textContent = inventoryItems.length ? 'По выбранным фильтрам предметов нет.' : 'На этой странице нет предметов.';
    } else {
      content.append(el('div', { class: 'card-grid' }, ...filtered.map((item) => renderItemCard(item))));
    }
    const equippedCard = byId('inventory-equipped-card');
    equippedCard.hidden = !inventoryEquipped.length;
    const equipped = byId('inventory-equipped');
    clear(equipped);
    if (inventoryEquipped.length) equipped.append(...inventoryEquipped.map((item) => renderItemCard(item, true)));
    byId('inventory-pagination').hidden = false;
    byId('inventory-page-label').textContent = 'Страница ' + inventoryPage + ' из ' + inventoryLastPage + ' · всего ' + fmt(inventoryTotal);
    byId('inventory-prev').disabled = inventoryPage <= 1;
    byId('inventory-next').disabled = inventoryPage >= inventoryLastPage;
  }

  async function loadInventory(page = inventoryPage, { silent = false } = {}) {
    if (!authToken) {
      if (!silent) setStatus('inventory-status', 'Сначала выполните вход на вкладке «Обзор».', 'error');
      return;
    }
    const requestId = ++inventoryRequest;
    const token = authToken;
    const generation = sessionGeneration;
    if (!silent) setStatus('inventory-status', 'Загружаем инвентарь…', 'info');
    byId('inventory-refresh').disabled = true;
    try {
      const [inventoryResult, dashboardResult] = await Promise.allSettled([apiGet('/api/items-page/' + page), apiGet('/api/dashboard')]);
      if (requestId !== inventoryRequest || token !== authToken || generation !== sessionGeneration) return;
      if (inventoryResult.status === 'rejected') throw inventoryResult.reason;
      if (dashboardResult.status === 'fulfilled') renderDashboard(dashboardResult.value);
      const normalized = normalizeInventoryPage(inventoryResult.value);
      inventoryItems = normalized.items;
      inventoryEquipped = dashboardResult.status === 'fulfilled' && entity(dashboardResult.value).characterEquippedItems ?
        entity(dashboardResult.value).characterEquippedItems : (dashboardData && dashboardData.characterEquippedItems) || [];
      inventoryPage = page;
      inventoryLastPage = normalized.lastPage;
      inventoryTotal = normalized.total;
      renderInventory();
      setStatus('inventory-status', 'Инвентарь загружен с idlearc.com.', 'success');
    } catch (error) {
      if (requestId !== inventoryRequest || token !== authToken || generation !== sessionGeneration) return;
      if (!silent) {
        byId('inventory-content').className = 'empty';
        byId('inventory-content').textContent = 'Не удалось загрузить инвентарь. Попробуйте обновить.';
      }
      setStatus('inventory-status', errorMessage(error), 'error');
    } finally {
      if (requestId === inventoryRequest) byId('inventory-refresh').disabled = false;
    }
  }

  byId('inventory-refresh').addEventListener('click', () => loadInventory(inventoryPage));
  byId('inventory-prev').addEventListener('click', () => loadInventory(Math.max(1, inventoryPage - 1)));
  byId('inventory-next').addEventListener('click', () => loadInventory(inventoryPage + 1));
  ['inventory-search', 'inventory-slot', 'inventory-tier'].forEach((id) => {
    byId(id).addEventListener(id === 'inventory-search' ? 'input' : 'change', renderInventory);
  });

  async function performEquip(item, subSlot) {
    if (!authToken || item.id == null) return;
    if (blockGameWrite('inventory-status')) return;
    const name = item.name || item.title || 'предмет';
    const slotText = subSlot ? ' в слот ' + subSlot : '';
    if (!window.confirm('Надеть «' + name + '»' + slotText + ' в вашем аккаунте IdleArc? Это изменит снаряжение. Запрос будет отправлен напрямую в API. Продолжить?')) return;
    setStatus('inventory-status', 'Отправляем equip-запрос…', 'info');
    try {
      const result = await apiPost('/api/equip-item/' + encodeURIComponent(String(item.id)), subSlot ? { sub_slot: String(subSlot) } : null);
      closeModal();
      logAction('Надеть «' + name + '»' + slotText + ': HTTP-ответ получен');
      await loadInventory(inventoryPage, { silent: true });
      setStatus('inventory-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : 'Инвентарь и снаряжение перезагружены.'), 'success');
      showToast('Equip-запрос выполнен через API.');
    } catch (error) {
      setStatus('inventory-status', errorMessage(error), 'error');
      logAction('Надеть «' + name + '»: ошибка — ' + errorMessage(error));
    }
  }

  async function performUnequip(item) {
    if (!authToken || !item.slot) return;
    if (blockGameWrite('inventory-status')) return;
    const name = item.name || item.title || 'предмет';
    const body = { slot: item.slot, item_id: item.id };
    if (item.slot === 'ring') body.sub_slot = String(item.equipped_sub_slot || 1);
    if (!window.confirm('Снять «' + name + '» с экипировки? Будет отправлен POST /api/unequip с(slot=' + item.slot + (body.sub_slot ? ', под-слот=' + body.sub_slot : '') + '). Это изменит ваш аккаунт. Продолжить?')) return;
    setStatus('inventory-status', 'Отправляем unequip-запрос…', 'info');
    try {
      const result = await apiPost('/api/unequip', body);
      closeModal();
      logAction('Снять «' + name + '»: HTTP-ответ получен');
      await loadInventory(inventoryPage, { silent: true });
      setStatus('inventory-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : 'Снаряжение перезагружено.'), 'success');
      showToast('Unequip-запрос выполнен через API.');
    } catch (error) {
      setStatus('inventory-status', errorMessage(error), 'error');
      logAction('Снять «' + name + '»: ошибка — ' + errorMessage(error));
    }
  }

  function renderForgeAction(item, action, tracks) {
    const afford = action.afford;
    const goldText = afford ? 'Золото: ' + (afford.goldHave == null ? '?' : fmt(afford.goldHave)) + ' / ' + fmt(action.cost.gold) +
      (afford.goldMissing > 0 ? ' · не хватает ' + fmt(afford.goldMissing) : '') : 'Золото: стоимость не рассчитана';
    const chance = action.chance == null ? '' : ' · оценка провала ' + Math.round(action.chance * 100) + '%';
    const button = actionButton(action.label, () => performForge(item, action, tracks), {
      className: action.canPerform ? 'primary' : 'secondary', disabled: !action.canPerform, write: true,
      title: action.canPerform ? 'Отправить запрос после подтверждения' : action.reason || 'Действие недоступно'
    });
    const stepText = action.from != null && action.to != null ? 'Шаг ' + action.from + ' → ' + action.to + chance : 'Действие недоступно на текущем шаге';
    return el('div', { class: 'forge-action' },
      el('div', {}, el('strong', { text: action.label }), el('div', { class: 'muted-small', text: stepText })),
      el('div', { class: 'action-cost' }, el('div', { text: goldText }), afford ? materialRows(action.cost, afford) : el('span', { class: 'muted-small', text: 'Стоимость текущего шага не рассчитана.' })),
      button,
      el('div', { class: 'action-reason ' + (action.canPerform && GAME_WRITES_ENABLED ? 'good' : ''), style: { gridColumn: '1 / -1' }, text: !GAME_WRITES_ENABLED ? WRITE_BLOCK_MESSAGE : action.canPerform ? 'Можно выполнить после подтверждения.' : (action.reason || 'Действие недоступно.') })
    );
  }

  function renderForge(items) {
    const summary = byId('forge-summary');
    const content = byId('forge-content');
    clear(summary);
    clear(content);
    content.className = '';
    if (!gameConfig) {
      summary.append(el('div', { class: 'notice warning-text', text: configError || 'Конфиг игры не загружен.' }));
      content.className = 'empty';
      content.textContent = 'Для расчёта стоимости нужен живой /api/config/game. Действия не отправляются без него.';
      return;
    }
    const plans = items.map((item) => ({ item, plan: FORGE.forgeActions(item, gameConfig, dashboardData) }));
    const available = plans.reduce((sum, row) => sum + row.plan.actions.filter((action) => action.canPerform).length, 0);
    summary.append(el('div', { class: 'grid-3' },
      dataCard(GAME_WRITES_ENABLED ? 'Доступно действий' : 'Действий по расчёту', el('div', { class: 'stat-value green', text: String(available) }), el('p', { class: 'muted-small', text: GAME_WRITES_ENABLED ? 'С учётом уровней, тиров, пробуждения и баланса.' : WRITE_BLOCK_MESSAGE })),
      dataCard('Золото аккаунта', el('div', { class: 'stat-value gold', text: fmt(dashboardData && dashboardData.goldAmount) })),
      dataCard('Версия игры', el('div', { class: 'muted-small', text: String((gameConfig && gameConfig.version) || 'версия не указана') }), el('p', { class: 'muted-small', text: 'Данные о текущих правилах улучшения.' }))
    ),
    el('p', { class: 'muted-small', text: 'Стоимость и шанс провала — расчёт по полученному конфигу, не подтверждённый ответ сервера. ' + WRITE_BLOCK_MESSAGE }));
    const trackCard = dashboardData ? renderForgeTracks(dashboardData) : null;
    if (!items.length) {
      if (trackCard) content.append(trackCard);
      content.append(el('p', { class: 'empty', text: 'В dashboard нет надетого снаряжения для Forge.' }));
      return;
    }
    content.append(trackCard, el('h2', { class: 'section-title', text: 'Надетые предметы' }), el('div', { class: 'card-grid' }, ...plans.map(({ item, plan }) => el('article', { class: 'data-card forge-item' },
      el('div', { class: 'item-title', text: item.name || item.title || 'Без названия' }),
      el('div', { class: 'item-meta', text: slotName(item.slot) + ' · T' + plan.tier + ' · уровень кузницы ' + plan.level + '/' + plan.maxLevel + ' · пробуждение ' + plan.awaken }),
      el('div', { class: 'forge-actions' }, ...plan.actions.map((action) => renderForgeAction(item, action, forgeTrackMap(dashboardData))))
    ))));
  }

  async function loadForge() {
    if (!authToken) {
      setStatus('forge-status', 'Сначала выполните вход.', 'error');
      return;
    }
    const token = authToken;
    const generation = sessionGeneration;
    setStatus('forge-status', 'Загружаем снаряжение и конфиг…', 'info');
    byId('forge-refresh').disabled = true;
    try {
      const [dashboardResult, configResult] = await Promise.allSettled([apiGet('/api/dashboard'), ensureGameConfig(false)]);
      if (token !== authToken || generation !== sessionGeneration) return;
      if (dashboardResult.status === 'rejected') throw dashboardResult.reason;
      renderDashboard(dashboardResult.value);
      if (configResult.status === 'rejected') configError = errorMessage(configResult.reason);
      const items = dashboardData && Array.isArray(dashboardData.characterEquippedItems) ? dashboardData.characterEquippedItems : [];
      renderForge(items);
      setStatus('forge-status', configResult.status === 'fulfilled' ? 'Снаряжение, баланс и конфиг получены с idlearc.com.' : 'Снаряжение получено, но конфиг недоступен: ' + configError, configResult.status === 'fulfilled' ? 'success' : 'error');
    } catch (error) {
      if (token === authToken && generation === sessionGeneration) setStatus('forge-status', errorMessage(error), 'error');
    } finally {
      if (token === authToken && generation === sessionGeneration) byId('forge-refresh').disabled = false;
    }
  }

  byId('forge-refresh').addEventListener('click', loadForge);

  async function performForge(item, action, tracks) {
    if (!authToken || !action.canPerform) {
      setStatus('forge-status', action.reason || 'Действие сейчас недоступно.', 'error');
      return;
    }
    if (blockGameWrite('forge-status')) return;
    const target = item.forge_track || item.forgeTrack || resolveForgeTrack(item, tracks || {});
    if (!target) {
      setStatus('forge-status', 'Forge track предмета не определён по dashboard; запрос не отправляется.', 'error');
      return;
    }
    const name = item.name || item.title || 'предмет';
    const gold = action.afford && action.afford.goldNeed != null ? ' Золото: ' + fmt(action.afford.goldNeed) + '.' : '';
    const chance = action.chance != null ? ' Оценка шансa провала по конфигу: ' + Math.round(action.chance * 100) + '%.' : '';
    if (!window.confirm(action.label + ' для «' + name + '» (цель ' + target + ')?' + gold + chance + ' Запрос будет отправлен напрямую в API и изменит аккаунт. Продолжить?')) return;
    setStatus('forge-status', 'Отправляем Forge-запрос…', 'info');
    try {
      const result = await apiPost('/api/forge/' + action.kind + '/' + encodeURIComponent(String(target)), {});
      logAction(action.label + ' «' + name + '»: HTTP-ответ получен');
      await loadForge();
      setStatus('forge-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : 'Снаряжение и баланс перезагружены.'), 'success');
      showToast('Forge-запрос выполнен через API.');
    } catch (error) {
      setStatus('forge-status', errorMessage(error), 'error');
      logAction(action.label + ' «' + name + '»: ошибка — ' + errorMessage(error));
    }
  }

  /* ---------- Структурированные экраны ---------- */

  function forgeTrackMap(profile) {
    const tracks = profile && profile.forge_set_tracks;
    return tracks && typeof tracks === 'object' && !Array.isArray(tracks) ? tracks : {};
  }

  function resolveForgeTrack(item, tracks) {
    const explicit = item && (item.forge_track || item.forgeTrack);
    if (explicit && Object.prototype.hasOwnProperty.call(tracks, explicit)) return explicit;
    if (!item) return '';
    const candidates = [item.type, item.slot];
    const aliases = {
      chest: 'chest_armor', head: 'helmet', hands: 'gloves', feet: 'boots',
      main_hand: 'weapon_1', off_hand: 'shield'
    };
    if (aliases[item.slot]) candidates.unshift(aliases[item.slot]);
    if (item.slot === 'ring') candidates.unshift('ring_' + (item.equipped_sub_slot || 1));
    return candidates.find((candidate) => candidate && Object.prototype.hasOwnProperty.call(tracks, candidate)) || '';
  }

  function renderForgeTracks(profile) {
    const tracks = forgeTrackMap(profile);
    const equipped = profile && Array.isArray(profile.characterEquippedItems) ? profile.characterEquippedItems : [];
    const rows = Object.entries(tracks).map(([track, state]) => {
      const item = equipped.find((candidate) => resolveForgeTrack(candidate, tracks) === track);
      const value = state && typeof state === 'object' ? state : {};
      return el('div', { class: 'list-row' },
        el('div', {}, el('strong', { text: titleCase(track) }), el('small', { text: item ? item.name || item.title || 'Предмет' : 'Предмет не сопоставлен' })),
        el('span', { text: 'T' + fmt(value.tier) + ' · пробуждение ' + fmt(value.awaken) })
      );
    });
    return rows.length ? dataCard('Треки набора Forge', ...rows) : null;
  }

  function renderAccountResource(data) {
    const profile = entity(data);
    const bonus = profile.bonusStats || {};
    const primary = bonus.primaryStats || {};
    const gearSet = profile.gearSetStatus || {};
    const gearRarity = gearSet.rarity || {};
    const equipped = Array.isArray(profile.characterEquippedItems) ? profile.characterEquippedItems : [];
    const materials = FORGE.materialsMap(profile.craftingMaterials) || {};
    const materialCards = Object.entries(materials).filter(([, quantity]) => +quantity > 0).map(([slug, quantity]) =>
      el('div', { class: 'list-row' }, el('span', { text: materialName(slug) }), el('strong', { text: '×' + fmt(quantity) })));
    return fragment(
      el('div', { class: 'grid-2' },
        dataCard('Основные характеристики', kvList([
          ['Персонаж', profile.characterName], ['Класс', profile.characterClassName], ['Уровень', profile.level],
          ['Монстр-уровень', profile.monsterLevel], ['Сила снаряжения', profile.gear_score], ['Золото', profile.goldAmount],
          ['Рубины', profile.rubyAmount], ['Аркстоун', profile.arcstone ?? profile.account_arcstone]
        ])),
        dataCard('Боевые параметры', kvList([
          ['Здоровье', fmt(profile.currentHealth) + ' / ' + fmt(profile.maxHealth)],
          ['Урон', profile.attackDamage ? fmt(profile.attackDamage.min) + '–' + fmt(profile.attackDamage.max) : profile.attackPower],
          ['Защита', profile.defense], ['Снижение урона', profile.damageReduction],
          ['Шанс крита', profile.criticalStrikeChance], ['Критический урон', profile.criticalDamage],
          ['Двойной удар', profile.doubleHitChance], ['Двойной урон', profile.doubleDamageChance]
        ]))
      ),
      currentResource === 'stats' ? fragment(
        dataCard('Бонусы и первичные статы',
          el('div', { class: 'grid-2' },
            dataCard('Бонусы', kvList(Object.entries(bonus).filter(([, value]) => value == null || typeof value !== 'object').map(([key, value]) => [statName(key), value]))),
            dataCard('Первичные статы', kvList(Object.entries(primary).map(([key, value]) => [statName(key), value && typeof value === 'object' ? (value.value ?? '—') : value])))
          )),
        dataCard('Сет снаряжения', kvList([
          ['Включен', gearSet.enabled], ['Полный', gearSet.complete],
          ['Слоты', fmt(gearSet.slots_filled) + ' / ' + fmt(gearSet.slots_required)],
          ['Тир', gearRarity.tier ? 'T' + gearRarity.tier + ' · ' + (gearRarity.tier_name || '') : '—'],
          ['Следующий тир', gearRarity.next_tier], ['До следующего', gearRarity.items_below_next],
          ['Пробуждение', gearSet.awaken && gearSet.awaken.level]
        ]))
      ) : null,
      renderForgeTracks(profile),
      el('h2', { class: 'section-title', text: 'Надетое снаряжение' }),
      equipped.length ? el('div', { class: 'card-grid' }, ...equipped.map((item) => renderItemCard(item, true))) : el('p', { class: 'empty', text: 'Надетых предметов в ответе нет.' }),
      el('h2', { class: 'section-title', text: 'Материалы' }),
      materialCards.length ? dataCard('Запасы материалов', ...materialCards) : el('p', { class: 'empty', text: 'Сервер не вернул ненулевые материалы.' })
    );
  }

  function petCard(pet) {
    const growth = pet.growth || {};
    return el('article', { class: 'data-card item-card' },
      el('div', { class: 'item-title', text: pet.custom_name || pet.name || 'Питомец' }),
      el('div', { class: 'item-meta', text: (pet.rarity ? titleCase(pet.rarity) : '—') + ' · ' + (pet.type ? titleCase(pet.type) : '—') + (growth.stars ? ' · ' + '★'.repeat(growth.stars) : '') }),
      pet.damage ? el('div', { class: 'item-meta', text: 'Урон: ' + fmt(pet.damage.min) + '–' + fmt(pet.damage.max) }) : null,
      growth.step != null ? progressBar('Шаг роста ' + (growth.step + 1), growth.progress || 0, growth.step_cost || 1, 'green') : null,
      el('div', { class: 'item-actions' }, actionButton('Открыть карточку', () => {
        const affixes = Array.isArray(pet.affixes) && pet.affixes.length
          ? el('div', {}, el('h3', { text: 'Аффиксы' }), ...pet.affixes.map((affix) => el('p', {
            text: (affix.display_name || affix.name || titleCase(affix.stat)) + ' · +' + fmt(affix.value) + (affix.value_type === 'percent' ? '%' : '')
          })))
          : null;
        openModal(pet.custom_name || pet.name || 'Питомец',
          kvList([
            ['Статус', pet.is_equipped ? 'В команде' : 'В хранилище'], ['Редкость', pet.rarity], ['Стихия', pet.type],
            ['Уровень', pet.compound_level ?? pet.level], ['Шаг роста', growth.step], ['Качество', growth.quality],
            ['Специальный бонус', pet.special_bonus_type ? statName(pet.special_bonus_type) + ' +' + fmt(pet.special_bonus_value) : '—'],
            ['Следующая стоимость', pet.next_shard_cost]
          ]),
          affixes,
          el('p', { class: 'muted-small', text: 'Карточка использует реальные поля /api/pets. Изменение команды выполняется отдельным подтверждённым запросом.' })
        );
      }))
    );
  }

  function renderPets(data) {
    const petsData = entity(data.pets || data);
    const dashboard = entity(data.dashboard || dashboardData || {});
    const pets = Array.isArray(petsData.characterPets) ? petsData.characterPets : Array.isArray(dashboard.characterPets) ? dashboard.characterPets : [];
    const team = pets.filter((pet) => pet.is_equipped);
    const storage = pets.filter((pet) => !pet.is_equipped);
    return fragment(
      el('div', { class: 'grid-3' },
        dataCard('Уровень питомцев', el('div', { class: 'stat-value', text: fmt(petsData.petLevel ?? '—') }), petsData.petXpProgress != null ? progressBar('Опыт', petsData.petXpProgress, petsData.xpToNextLevel || 1, 'green') : null),
        dataCard('Команда', el('div', { class: 'stat-value', text: team.length + ' / ' + fmt(petsData.maxPetSlots ?? dashboard.characterPets?.length ?? '—') })),
        dataCard('Эссенция роста', el('div', { class: 'stat-value gold', text: fmt(petsData.pet_growth && petsData.pet_growth.essence) }))
      ),
      el('h2', { class: 'section-title', text: 'Команда' }),
      team.length ? el('div', { class: 'card-grid' }, ...team.map(petCard)) : el('p', { class: 'empty', text: 'В команде нет питомцев.' }),
      el('h2', { class: 'section-title', text: 'Хранилище · ' + storage.length }),
      storage.length ? el('div', { class: 'card-grid' }, ...storage.map(petCard)) : el('p', { class: 'empty', text: 'Других питомцев нет.' })
    );
  }

  function renderGuild(data) {
    const root = entity(data);
    const guild = root.guild && typeof root.guild === 'object' ? root.guild : root;
    if (!guild || !guild.name) return fragment(dataCard('Гильдия', el('p', { class: 'empty', text: 'Сервер сообщает, что вы не состоите в гильдии, или не вернул её данные.' })));
    const next = guild.next_level_cost || {};
    const bonuses = guild.bonuses || {};
    const members = Array.isArray(guild.members) ? guild.members : Array.isArray(root.members) ? root.members : [];
    const posts = Array.isArray(guild.posts) ? guild.posts : Array.isArray(guild.my_posts) ? guild.my_posts : Array.isArray(guild.hall_posts) ? guild.hall_posts : [];
    return fragment(
      dataCard((guild.tag ? '[' + guild.tag + '] ' : '') + guild.name,
        el('div', { class: 'chip-row' }, chip('Уровень ' + fmt(guild.level)), chip(fmt(guild.member_count ?? members.length) + ' / ' + fmt(guild.max_members ?? '—') + ' участников')),
        guild.announcement ? el('p', { text: guild.announcement }) : null,
        el('div', { class: 'grid-2', style: { marginTop: '14px' } },
          dataCard('Пул гильдии', kvList([['Золото', guild.gold_pool], ['Рубины', guild.ruby_pool], ['Камни гильдии', guild.guildstone_pool]])),
          dataCard('Следующий уровень', next.gold != null || next.rubies != null || next.guildstone != null ? kvList([['Золото', next.gold], ['Рубины', next.rubies], ['Камни гильдии', next.guildstone]]) : el('p', { class: 'muted-small', text: 'Стоимость следующего уровня не указана.' })))
      ),
      el('h2', { class: 'section-title', text: 'Бонусы гильдии' }),
      dataCard('Текущие бонусы', Object.keys(bonuses).length ? kvList(Object.entries(bonuses).map(([key, value]) => [statName(key), value])) : el('p', { class: 'muted-small', text: 'Бонусы не указаны.' })),
      el('h2', { class: 'section-title', text: 'Участники' }),
      members.length ? dataCard('Состав', ...members.map((member) => el('div', { class: 'list-row' }, el('div', {}, el('strong', { text: member.name || member.character_name || 'Участник' }), el('small', { text: 'Уровень ' + fmt(member.level) + ' · ' + (member.role || 'участник') })), el('span', { text: 'Сила ' + fmt(member.gear_score) })))) : el('p', { class: 'empty', text: 'Список участников не вернулся сервером.' }),
      el('h2', { class: 'section-title', text: 'Посты' }),
      posts.length ? dataCard('Зал гильдии', ...posts.map((post) => el('div', { class: 'list-row' }, el('div', {}, el('strong', { text: post.author || post.name || 'Пост' }), el('small', { text: post.text || post.content || post.body || '' }))))) : el('p', { class: 'empty', text: 'Постов нет.' })
    );
  }

  function renderActivities(data) {
    const dungeon = entity(data.dungeon || data);
    const tower = data.tower ? entity(data.tower) : null;
    const boss = data.boss ? entity(data.boss) : null;
    const season = data.season ? entity(data.season) : null;
    const cooldown = finite(dungeon.dungeonCooldownExpirationTime, 0) * 1000;
    const cooldownLeft = Math.max(0, cooldown - Date.now());
    const kinds = Array.isArray(dungeon.kinds) ? dungeon.kinds : [];
    const startButtons = kinds.flatMap((kind) => Object.keys(kind.durations || {}).map((duration) => {
      const locked = !!kind.locked || !!dungeon.isDungeonOnCooldown || !!dungeon.manual_locked_by_auto || finite(dungeon.dungeon_tickets, 0) <= 0;
      return actionButton((kind.key || kind.name || 'Поход') + ' · ' + duration, () => performDungeon(kind.key, duration), {
        disabled: locked, write: true, title: locked ? 'Проверьте билеты, кулдаун и авторежим на сервере' : 'Запустить поход после подтверждения'
      });
    }));
    return fragment(
      el('div', { class: 'grid-3' },
        dataCard('Билеты', el('div', { class: 'stat-value', text: fmt(dungeon.dungeon_tickets) }), el('p', { class: 'muted-small', text: 'Стоимость: ' + fmt(dungeon.dungeon_ticket_cost) })),
        dataCard('Кулдаун', el('div', { class: 'stat-value', text: cooldownLeft > 0 ? formatDuration(cooldownLeft) : 'Готов' })),
        dataCard('Авторежим', el('div', { class: 'stat-value', text: dungeon.auto_dungeon_enabled ? 'Включен' : 'Выключен' }), el('p', { class: 'muted-small', text: 'Сегодня: ' + fmt(dungeon.daily_auto_dungeon_count) + ' / ' + fmt(dungeon.daily_auto_dungeon_cap) }))
      ),
      dataCard('Управление подземельем',
        el('div', { class: 'actions' },
          dungeon.auto_dungeon_enabled !== undefined ? actionButton(dungeon.auto_dungeon_enabled ? 'Выключить авторежим' : 'Включить авторежим', () => performDungeonToggle(!dungeon.auto_dungeon_enabled), { write: true }) : null,
          finite(dungeon.dungeon_ticket_cost, 0) > 0 ? actionButton('Купить билет · ' + fmt(dungeon.dungeon_ticket_cost), performBuyDungeonTicket, { write: true }) : null,
          cooldownLeft > 0 ? actionButton('Сбросить кулдаун', performResetDungeonCooldown, { write: true }) : null)),
      el('h2', { class: 'section-title', text: 'Походы' }),
      kinds.length ? dataCard('Доступные походы', el('div', { class: 'actions' }, ...startButtons), el('p', { class: 'muted-small', text: 'Кнопки блокируются по реальным флагам сервера; перед запуском требуется подтверждение.' })) : el('p', { class: 'empty', text: 'Сервер не вернул виды подземелий.' }),
      tower ? dataCard('Башня', structuredFields(tower)) : null,
      boss ? dataCard('Босс', structuredFields(boss)) : null,
      season ? dataCard('Пропуск сезона', structuredFields(season)) : null
    );
  }

  function formatDuration(milliseconds) {
    const seconds = Math.max(0, Math.ceil(finite(milliseconds, 0) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    return hours ? hours + 'ч ' + minutes + 'м' : minutes + ':' + String(rest).padStart(2, '0');
  }

  function structuredFields(value, max = 30) {
    if (value == null) return el('p', { class: 'empty', text: 'Данные не указаны.' });
    if (typeof value !== 'object') return el('p', { text: fmt(value) });
    const entries = Object.entries(value).slice(0, max);
    if (!entries.length) return el('p', { class: 'empty', text: 'Нет данных для отображения.' });
    return el('div', { class: 'structured-fields' }, ...entries.map(([key, field]) => {
      const label = titleCase(key);
      if (Array.isArray(field)) {
        return el('section', { class: 'structured-group' },
          el('h4', { text: label + (field.length ? ' · ' + field.length : '') }),
          field.length ? el('div', {}, ...field.slice(0, 20).map((entry, index) =>
            entry && typeof entry === 'object'
              ? dataCard('Элемент ' + (index + 1), structuredFields(entry, 12))
              : el('div', { class: 'list-row' }, el('span', { text: 'Элемент ' + (index + 1) }), el('strong', { text: fmt(entry) }))
          )) : el('p', { class: 'muted-small', text: 'Нет элементов.' }));
      }
      if (field && typeof field === 'object') return dataCard(label, structuredFields(field, 12));
      return el('div', { class: 'list-row' }, el('span', { text: label }), el('strong', { text: fmt(field) }));
    }));
  }

  async function performDungeon(kind, duration) {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Отправиться в подземелье «' + kind + '» на ' + duration + '? Это изменит аккаунт через POST /api/dungeon/go/' + duration + '. Продолжить?')) return;
    setStatus('resource-status', 'Запускаем подземелье…', 'info');
    try {
      const result = await apiPost('/api/dungeon/go/' + encodeURIComponent(duration), { kind });
      logAction('Подземелье ' + kind + ' ' + duration + ': HTTP-ответ получен');
      await loadResource('activities', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  async function performDungeonToggle(enabled) {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm((enabled ? 'Включить' : 'Выключить') + ' авторежим подземелья? Запрос изменит настройки аккаунта. Продолжить?')) return;
    try {
      const result = await apiPost('/api/dungeon/auto/toggle', { enabled });
      logAction('Авторежим подземелья: ' + (enabled ? 'включён' : 'выключен'));
      await loadResource('activities', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  async function performBuyDungeonTicket() {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Купить билет подземелья за ' + fmt(dashboardData && dashboardData.goldAmount) + ' золота? Сумма будет проверена сервером. Продолжить?')) return;
    try {
      const result = await apiPost('/api/dungeon/auto/buy-tickets', {});
      logAction('Покупка билета подземелья: HTTP-ответ получен');
      await loadResource('activities', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  async function performResetDungeonCooldown() {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Сбросить кулдаун билета подземелья? Это изменит аккаунт. Продолжить?')) return;
    try {
      const result = await apiPost('/api/dungeon/reset-cooldown', {});
      logAction('Сброс кулдауна подземелья: HTTP-ответ получен');
      await loadResource('activities', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  function runeCard(rune, equipped) {
    const awaken = rune.awaken || {};
    const canUpgrade = !rune.locked && rune.id != null;
    const canAwaken = !rune.locked && rune.id != null && awaken.can_awaken !== false;
    return el('article', { class: 'data-card item-card' },
      el('div', { class: 'item-title', text: (rune.type && (rune.type.name || rune.type.primary_stat)) || 'Руна #' + rune.id }),
      el('div', { class: 'item-meta', text: 'Уровень ' + fmt(rune.level) + ' · ' + (equipped || rune.is_equipped ? 'надета' : 'в инвентаре') + (rune.grid_x != null ? ' · клетка ' + rune.grid_x + ',' + rune.grid_y : '') }),
      awaken.rank != null ? el('div', { class: 'item-meta', text: 'Пробуждение: ' + awaken.rank }) : null,
      el('div', { class: 'item-actions actions' },
        actionButton('Подробнее', () => openModal(
          'Руна #' + rune.id,
          kvList([
            ['Уровень', rune.level], ['Статус', rune.is_equipped ? 'Надета' : 'В инвентаре'], ['Форма', rune.shape],
            ['Тип', rune.type && (rune.type.name || rune.type.primary_stat)], ['Стоимость улучшения', rune.upgrade_cost],
            ['Следующее пробуждение', awaken.next_core_cost], ['Заблокирована', rune.locked ? 'Да' : 'Нет']
          ]),
          dataCard('Бонус руны', structuredFields(rune.bonus || {}))
        )),
        actionButton('Улучшить', () => performRuneUpgrade(rune), { disabled: !canUpgrade, write: true }),
        actionButton('Пробудить', () => performRuneAwaken(rune), { disabled: !canAwaken, write: true }))
    );
  }

  function renderRunes(data) {
    const runes = entity(data);
    const equipped = Array.isArray(runes.equipped_runes) ? runes.equipped_runes : [];
    const inventory = Array.isArray(runes.inventory_runes) ? runes.inventory_runes : [];
    const words = Array.isArray(runes.active_rune_words) ? runes.active_rune_words : [];
    return fragment(
      el('div', { class: 'grid-3' },
        dataCard('Рунная пыль', el('div', { class: 'stat-value gold', text: fmt(runes.rune_dust ?? runes.rune_dust_total) })),
        dataCard('Рунные ядра', el('div', { class: 'stat-value', text: fmt(runes.runic_cores ?? runes.runic_cores_total) })),
        dataCard('Коллекция', el('div', { class: 'stat-value', text: fmt(runes.total_rune_count) + ' / ' + fmt(runes.max_runes) }))
      ),
      Array.isArray(runes.stats_summary) && runes.stats_summary.length ? dataCard('Суммарные статы', kvList(runes.stats_summary.map((row) => [statName(row.stat), row.formatted ?? row.value]))) : null,
      el('h2', { class: 'section-title', text: 'Надетые руны' }),
      equipped.length ? el('div', { class: 'card-grid' }, ...equipped.map((rune) => runeCard(rune, true))) : el('p', { class: 'empty', text: 'Надетых рун нет.' }),
      el('h2', { class: 'section-title', text: 'Инвентарь рун' }),
      inventory.length ? el('div', { class: 'card-grid' }, ...inventory.map((rune) => runeCard(rune, false))) : el('p', { class: 'empty', text: 'Рун в инвентаре нет.' }),
      el('h2', { class: 'section-title', text: 'Активные рунные слова' }),
      words.length ? dataCard('Слова', ...words.map((word) => {
        return el('div', { class: 'list-row' },
          el('div', {}, el('strong', { text: word.name || word.key }), el('small', { text: 'Мин. уровень ' + fmt(word.min_level) + ' · пробуждение ' + fmt(word.min_awaken_rank) })),
          chip(word.locked ? 'Заблокировано' : 'Активно', word.locked ? 'warn' : 'good')
        );
      })) : el('p', { class: 'empty', text: 'Активных слов нет.' })
    );
  }

  async function performRuneUpgrade(rune) {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Улучшить руну #' + rune.id + ' на один уровень? Будет отправлен POST /api/runes/bulk-upgrade. Продолжить?')) return;
    try {
      const result = await apiPost('/api/runes/bulk-upgrade', { rune_ids: [rune.id], levels_per_rune: 1 });
      logAction('Улучшение руны #' + rune.id + ': HTTP-ответ получен');
      await loadResource('runes', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  async function performRuneAwaken(rune) {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Пробудить руну #' + rune.id + '? Это изменит аккаунт через POST /api/runes/bulk-awaken. Продолжить?')) return;
    try {
      const result = await apiPost('/api/runes/bulk-awaken', { rune_ids: [rune.id] });
      logAction('Пробуждение руны #' + rune.id + ': HTTP-ответ получен');
      await loadResource('runes', { silent: true });
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  function renderSkills(data) {
    const skills = entity(data);
    const ranks = skills.characterClassSkills || {};
    const tabs = Array.isArray(skills.classSkillTabs) ? skills.classSkillTabs : [];
    const summary = el('div', { class: 'grid-3' },
      dataCard('Класс', el('div', { class: 'stat-value', text: skills.characterClassName || '—' })),
      dataCard('Свободные очки', el('div', { class: 'stat-value green', text: fmt(skills.availableSkillPoints) })),
      dataCard('Очки дерева', el('div', { class: 'stat-value', text: fmt(skills.treePoints) }))
    );
    if (!tabs.length) return fragment(summary, el('p', { class: 'empty', text: 'Деревья навыков не вернулись сервером.' }));
    return fragment(summary, ...tabs.map((tab) => {
      const cards = (Array.isArray(tab.skills) ? tab.skills : []).map((skill) => {
        const rank = finite(ranks[skill.id], 0);
        const max = finite(skill.max_rank ?? skill.max_level, 0);
        const requiredLevel = finite(skill.level_requirement ?? skill.level, 0);
        const levelOkay = !requiredLevel || finite(dashboardData && dashboardData.level, 0) >= requiredLevel;
        const canUpgrade = rank < max && finite(skills.availableSkillPoints, 0) > 0 && levelOkay && skill.id != null;
        const reason = !levelOkay ? 'Недостаточный уровень персонажа' : rank >= max ? 'Максимальный ранг' : finite(skills.availableSkillPoints, 0) <= 0 ? 'Нет свободных очков' : '';
        return el('article', { class: 'data-card' },
          el('div', { class: 'item-title', text: skill.name || 'Навык #' + skill.id }),
          el('p', { class: 'muted-small', text: skill.description || '' }),
          el('div', { class: 'item-meta', text: 'Ранг ' + rank + ' / ' + max + ' · требуется уровень ' + requiredLevel }),
          actionButton('Улучшить', () => performSkillUpgrade(skill), { disabled: !canUpgrade, write: true, title: reason })
        );
      });
      return fragment(el('h2', { class: 'section-title', text: tab.name || 'Дерево навыков' }), cards.length
        ? el('div', { class: 'card-grid' }, ...cards)
        : el('p', { class: 'empty', text: 'В этом дереве нет навыков.' }));
    }));
  }

  async function performSkillUpgrade(skill) {
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Улучшить навык «' + (skill.name || skill.id) + '»? Будет отправлен POST /api/characters/skills/level-up. Продолжить?')) return;
    try {
      const result = await apiPost('/api/characters/skills/level-up', { skill_id: skill.id });
      logAction('Улучшение навыка «' + (skill.name || skill.id) + '»: HTTP-ответ получен');
      await Promise.allSettled([loadResource('skills', { silent: true }), refreshDashboardData()]);
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  function renderResourceContent(key, data) {
    const content = byId('resource-content');
    clear(content);
    let view;
    if (key === 'character' || key === 'stats') view = renderAccountResource(data);
    else if (key === 'pets') view = renderPets(data);
    else if (key === 'guild') view = renderGuild(data);
    else if (key === 'activities') view = renderActivities(data);
    else if (key === 'runes') view = renderRunes(data);
    else if (key === 'skills') view = renderSkills(data);
    else view = dataCard('Данные', structuredFields(entity(data)));
    content.append(view);
  }

  function scheduleResourceRefresh() {
    stopResourceTimer();
    if (activeView !== 'resource' || currentResource === 'battle' || !authToken || document.hidden) return;
    resourceTimer = setTimeout(() => loadResource(currentResource, { silent: true }), 20000);
  }

  async function loadResource(key, { silent = false } = {}) {
    const config = resources[key];
    if (!config) return;
    if (key === 'battle') return loadBattle({ silent });
    if (!authToken) {
      if (!silent) setStatus('resource-status', 'Сначала выполните вход.', 'error');
      byId('resource-content').textContent = 'Подключите аккаунт, чтобы загрузить данные раздела.';
      return;
    }
    if (resourceBusy) { scheduleResourceRefresh(); return; }
    resourceBusy = true;
    const generation = ++resourceGeneration;
    const token = authToken;
    const session = sessionGeneration;
    if (!silent) setStatus('resource-status', 'Загружаем данные…', 'info');
    byId('resource-refresh').disabled = true;
    try {
      let data;
      if (key === 'character' || key === 'stats') {
        const dashboard = await apiGet('/api/dashboard');
        renderDashboard(dashboard);
        data = entity(dashboard);
      } else if (key === 'pets') {
        const [pets, dashboard] = await Promise.all([apiGet('/api/pets'), apiGet('/api/dashboard').catch(() => dashboardData)]);
        if (dashboard) renderDashboard(dashboard);
        data = { pets: entity(pets), dashboard: entity(dashboard || dashboardData || {}) };
      } else if (key === 'activities') {
        const dungeon = await apiGet('/api/dungeon');
        const optional = await Promise.allSettled([apiGet('/api/tower/status'), apiGet('/api/boss-fight/status'), apiGet('/api/season-pass')]);
        data = {
          dungeon: entity(dungeon),
          tower: optional[0].status === 'fulfilled' ? entity(optional[0].value) : null,
          boss: optional[1].status === 'fulfilled' ? entity(optional[1].value) : null,
          season: optional[2].status === 'fulfilled' ? entity(optional[2].value) : null
        };
      } else data = entity(await apiGet(config.path));
      if (generation !== resourceGeneration || token !== authToken || session !== sessionGeneration) return;
      resourceData[key] = data;
      renderResourceContent(key, data);
      setStatus('resource-status', 'Данные обновлены ' + new Date().toLocaleTimeString('ru-RU') + ' · ' + config.title, 'success');
    } catch (error) {
      if (generation !== resourceGeneration || token !== authToken || session !== sessionGeneration) return;
      if (silent && resourceData[key]) setStatus('resource-status', 'Обновление не удалось; показаны последние данные. ' + errorMessage(error), 'error');
      else {
        byId('resource-content').replaceChildren(dataCard('Не удалось загрузить раздел', el('p', { class: 'resource-error', text: errorMessage(error) }), actionButton('Повторить', () => loadResource(key))));
        setStatus('resource-status', errorMessage(error), 'error');
      }
    } finally {
      if (generation === resourceGeneration && session === sessionGeneration) {
        resourceBusy = false;
        byId('resource-refresh').disabled = false;
        scheduleResourceRefresh();
      }
    }
  }

  function showResource(key) {
    if (!resources[key]) return;
    if (activeView === 'resource' && currentResource === 'battle') stopBattlePolling();
    stopResourceTimer();
    activeView = 'resource';
    currentResource = key;
    resourceGeneration += 1;
    resourceBusy = false;
    document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.resource === key));
    document.querySelectorAll('.view').forEach((view) => { view.hidden = view.id !== 'view-resource'; });
    byId('resource-title').textContent = resources[key].title;
    byId('resource-path').textContent = resources[key].description || resources[key].path;
    byId('resource-content').textContent = authToken ? 'Загружаем реальные данные…' : 'Подключите аккаунт, чтобы загрузить данные раздела.';
    loadResource(key);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- Живой бой ---------- */

  function nextTickWait(timing, fallbackMs) {
    const next = timing && +timing.ms_until_next_attack;
    if (next != null && Number.isFinite(next) && next >= 0) return next;
    const interval = timing && +timing.attack_interval_ms;
    if (interval > 0) return interval;
    return fallbackMs > 0 ? fallbackMs : 1000;
  }

  function invalidateBattleRequests() {
    battleState.generation += 1;
    battleState.request += 1;
    battleState.pollRequest += 1;
    battleState.busy = false;
    battleState.nextAt = 0;
    clearTimeout(battleState.timer);
    battleState.timer = null;
  }

  function stopBattlePolling() {
    battleState.live = false;
    invalidateBattleRequests();
    clearInterval(battleState.uiTimer);
    battleState.uiTimer = null;
  }

  function battleMonsterList(data) {
    const status = data && data.status || {};
    const dashboard = data && data.dashboard || {};
    if (status.pack && Array.isArray(status.pack.members) && status.pack.members.length) return status.pack.members;
    if (status.current_monster) return [status.current_monster];
    if (dashboard.currentMonsterInstance) return [dashboard.currentMonsterInstance];
    return [];
  }

  function renderBattle() {
    if (activeView !== 'resource' || currentResource !== 'battle') return;
    const content = byId('resource-content');
    clear(content);
    const data = battleState.data || {};
    const status = entity(data.status || {});
    const dashboard = entity(data.dashboard || dashboardData || {});
    const petsData = entity(data.pets || {});
    const monsters = battleMonsterList(data);
    const pack = status.pack || null;
    const targetSlot = pack ? (pack.picked_slot ?? pack.target_slot ?? 0) : 0;
    const current = monsters.find((monster) => monster.slot === targetSlot && monster.alive !== false) || monsters.find((monster) => monster.alive !== false) || monsters[0];
    const monsterInfo = current && (current.monster || current);
    const heroHp = status.character_hp ?? dashboard.currentHealth;
    const heroMax = status.max_health ?? dashboard.maxHealth;
    const controls = el('div', { class: 'actions' },
      battleState.live ? actionButton('Остановить live-опрос', () => { stopBattlePolling(); renderBattle(); setStatus('resource-status', 'Live-опрос остановлен. Состояние сервера не изменялось этой кнопкой.', 'info'); }) :
        actionButton('Вести бой здесь', startBattleLive, { className: 'primary', write: true }),
      actionButton('Обновить состояние', () => loadBattle()),
      dashboard.autoProgressEnabled !== undefined ? actionButton(dashboard.autoProgressEnabled ? 'Приостановить рост ML' : 'Возобновить рост ML', performProgressionToggle, { write: true }) : null
    );
    content.append(
      dataCard('Состояние боя',
        el('div', { class: 'section-head' }, el('span', { class: 'live-indicator ' + (battleState.live ? 'on' : ''), text: battleState.live ? 'Live-опрос активен' : 'Только чтение состояния' }), controls),
        el('p', { class: 'muted-small', id: 'battle-countdown', text: battleState.live ? 'Следующий серверный тик: ' + battleCountdownText() : GAME_WRITES_ENABLED ? 'Live-опрос не запущен. Нажатие «Вести бой здесь» требует подтверждения, потому что tick меняет бой и награды.' : WRITE_BLOCK_MESSAGE }),
        battleState.lastError ? el('p', { class: 'resource-error', text: battleState.lastError }) : null),
      el('div', { class: 'battle-hero', style: { marginTop: '16px' } },
        el('section', { class: 'battle-monster' },
          el('p', { class: 'eyebrow', text: dashboard.currentBiome && dashboard.currentBiome.name || 'АРЕНА' }),
          el('h2', { text: monsterInfo && monsterInfo.name || 'Монстр не найден' }),
          el('div', { class: 'chip-row' }, current && current.rarity ? chip(titleCase(current.rarity), 'warn') : null, monsterInfo && Array.isArray(monsterInfo.weakness) ? chip('Уязвимость: ' + monsterInfo.weakness.join(', '), 'bad') : null),
          el('div', { class: 'battle-hp' }, progressBar('Здоровье монстра', current && current.current_health, current && current.max_health, 'red')),
          monsters.length > 1 ? el('div', { class: 'battle-monsters' }, ...monsters.map((monster) => {
            const info = monster.monster || monster;
            const selected = pack && monster.slot === targetSlot;
            return el('button', { type: 'button', class: 'battle-monster-choice ' + (selected ? 'target' : ''), disabled: !pack || battleState.actionBusy || !GAME_WRITES_ENABLED,
              title: !GAME_WRITES_ENABLED ? WRITE_BLOCK_MESSAGE : '', onclick: () => performBattleTarget(monster, pack) },
              el('strong', { text: info.name || 'Монстр' }), el('div', { class: 'muted-small', text: 'Слот ' + monster.slot + ' · ' + fmt(monster.current_health) + ' / ' + fmt(monster.max_health) + (monster.alive === false ? ' · повержен' : '') }));
          })) : null),
        el('section', { class: 'battle-monster' },
          el('p', { class: 'eyebrow', text: 'ПЕРСОНАЖ' }),
          el('h2', { text: dashboard.characterName || '—' }),
          progressBar('Здоровье персонажа', heroHp, heroMax, 'green'),
          el('div', { class: 'grid-2', style: { marginTop: '15px' } },
            el('div', { class: 'battle-stat' }, el('span', { class: 'muted-small', text: 'Уровень монстров' }), el('b', { text: fmt(status.monster_level ?? dashboard.monsterLevel) })),
            el('div', { class: 'battle-stat' }, el('span', { class: 'muted-small', text: 'Активный питомец' }), el('b', { text: fmt(status.active_pet_id ?? dashboard.activePet?.character_pet_id ?? '—') }))),
          el('p', { class: 'muted-small', text: status.respawning ? 'Возрождение: ' + formatDuration(status.respawn_remaining_ms || 0) : 'Серверный статус: ' + (status.active ? 'активен' : 'не активен') })
        )
      ),
      el('h2', { class: 'section-title', text: 'Последние удары и награды' }),
      Array.isArray(status.attacks) && status.attacks.length ? dataCard('Последние события боя', ...status.attacks.slice(-5).reverse().map((attack) => el('div', { class: 'list-row' }, el('div', {}, el('strong', { text: 'Урон: ' + fmt(attack.character_damage ?? attack.damage_dealt ?? 0) }), el('small', { text: [attack.is_crit ? 'крит' : '', attack.is_titanic_blow ? 'титанический удар' : '', attack.pet_damage ? 'питомец: ' + fmt(attack.pet_damage) : '', attack.monster_damage ? 'урон по вам: ' + fmt(attack.monster_damage) : ''].filter(Boolean).join(' · ') })), attack.damage_dealt != null ? chip(fmt(attack.damage_dealt), 'warn') : null))) : el('p', { class: 'empty', text: 'В последнем ответе нет новых ударов.' }),
      status.session_stats ? el('h2', { class: 'section-title', text: 'Статистика сессии' }) : null,
      status.session_stats ? dataCard('Сессия', kvList([
        ['Убито монстров', status.session_stats.total_monsters_killed], ['Опыт', status.session_stats.total_exp_earned],
        ['Золото', status.session_stats.total_gold_earned], ['Предметы', status.session_stats.total_items_dropped],
        ['Материалы', status.session_stats.total_materials_dropped], ['Руны', status.session_stats.total_runes_dropped],
        ['Смерти', status.session_stats.total_deaths]
      ])) : null,
      el('p', { class: 'muted-small', style: { marginTop: '16px' }, text: 'Live-опрос использует серверный тайминг боя. При уходе со вкладки опрос приостанавливается.' })
    );
    clearInterval(battleState.uiTimer);
    battleState.uiTimer = setInterval(updateBattleCountdown, 250);
  }

  function battleCountdownText() {
    if (!battleState.live || !battleState.nextAt) return 'ожидание первого тика';
    return formatDuration(Math.max(0, battleState.nextAt - Date.now()));
  }

  function updateBattleCountdown() {
    const node = byId('battle-countdown');
    if (node && battleState.live) node.textContent = 'Следующий серверный тик: ' + battleCountdownText();
  }

  async function loadBattle({ silent = false } = {}) {
    if (!authToken) {
      if (!silent) setStatus('resource-status', 'Сначала выполните вход.', 'error');
      return;
    }
    const requestId = ++battleState.request;
    const token = authToken;
    if (!silent) setStatus('resource-status', 'Загружаем состояние боя…', 'info');
    try {
      const status = await apiGet('/api/combat/tick/status?packs=1');
      const [dashboard, pets, boosts] = await Promise.allSettled([apiGet('/api/dashboard'), apiGet('/api/pets'), apiGet('/api/time-boosts')]);
      if (requestId !== battleState.request || token !== authToken || !authToken ||
          activeView !== 'resource' || currentResource !== 'battle') return;
      if (dashboard.status === 'fulfilled') renderDashboard(dashboard.value);
      battleState.data = {
        status: entity(status),
        dashboard: dashboard.status === 'fulfilled' ? entity(dashboard.value) : entity(dashboardData || {}),
        pets: pets.status === 'fulfilled' ? entity(pets.value) : {},
        boosts: boosts.status === 'fulfilled' ? entity(boosts.value) : {}
      };
      battleState.lastError = '';
      renderBattle();
      setStatus('resource-status', 'Состояние боя получено с idlearc.com.', 'success');
    } catch (error) {
      if (requestId !== battleState.request || token !== authToken ||
          activeView !== 'resource' || currentResource !== 'battle') return;
      battleState.lastError = errorMessage(error);
      if (!silent || !battleState.data) renderBattle();
      setStatus('resource-status', errorMessage(error), 'error');
    }
  }

  async function startBattleLive() {
    if (!authToken || battleState.live) return;
    if (blockGameWrite('resource-status')) return;
    if (!window.confirm('Вести бой из этого проекта? Будет выполняться GET /api/combat/tick?packs=1 по серверному таймингу; это может менять бой, ресурсы и награды вашего аккаунта. Не держите официальный клиент одновременно открытым. Продолжить?')) return;
    invalidateBattleRequests();
    battleState.live = true;
    battleState.lastError = '';
    renderBattle();
    setStatus('resource-status', 'Live-опрос запущен с вашего подтверждения.', 'info');
    battleTick();
  }

  async function battleTick() {
    if (!battleState.live || battleState.busy || battleState.actionBusy || document.hidden || activeView !== 'resource' || currentResource !== 'battle') return;
    clearTimeout(battleState.timer);
    battleState.timer = null;
    battleState.busy = true;
    const generation = battleState.generation;
    const requestId = ++battleState.pollRequest;
    const token = authToken;
    const isCurrent = () => battleState.live && generation === battleState.generation &&
      requestId === battleState.pollRequest && token === authToken && !document.hidden &&
      activeView === 'resource' && currentResource === 'battle';
    let wait = battleState.interval || 1000;
    try {
      const payload = await apiGet('/api/combat/tick?packs=1');
      if (!isCurrent()) return;
      const tick = entity(payload);
      battleState.data = { ...(battleState.data || {}), status: { ...(battleState.data && battleState.data.status || {}), ...tick } };
      battleState.interval = finite(tick.timing && tick.timing.attack_interval_ms, battleState.interval) || 1000;
      wait = nextTickWait(tick.timing, battleState.interval);
      battleState.nextAt = Date.now() + wait;
      battleState.lastError = '';
      renderBattle();
    } catch (error) {
      if (!isCurrent()) return;
      battleState.lastError = errorMessage(error);
      wait = error.status === 429 ? 30000 : 8000;
      if (error.status === 401) {
        stopBattlePolling();
        authToken = '';
        clearStoredAuthToken();
        resetAccount();
        setStatus('auth-status', 'Сессия истекла. Войдите заново.', 'error');
        return;
      }
      renderBattle();
    } finally {
      if (requestId === battleState.pollRequest) {
        battleState.busy = false;
        clearTimeout(battleState.timer);
        battleState.timer = null;
        if (isCurrent()) battleState.timer = setTimeout(battleTick, wait);
      }
    }
  }

  async function performBattleTarget(monster, pack) {
    if (!pack || battleState.actionBusy) return;
    if (blockGameWrite('resource-status')) return;
    const slot = finite(monster.slot, 0);
    if (!window.confirm('Изменить цель боя на слот ' + slot + '? Будет отправлен POST /api/combat/tick/target с pack_seq=' + pack.seq + '. Продолжить?')) return;
    battleState.actionBusy = true;
    const generation = battleState.generation;
    const token = authToken;
    const isCurrent = () => generation === battleState.generation && token === authToken &&
      activeView === 'resource' && currentResource === 'battle';
    try {
      const result = await apiPost('/api/combat/tick/target', { slot, pack_seq: pack.seq });
      logAction('Цель боя: слот ' + slot);
      if (isCurrent()) {
        await loadBattle({ silent: true });
        setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
      }
    } catch (error) {
      if (isCurrent()) setStatus('resource-status', errorMessage(error), 'error');
    } finally {
      battleState.actionBusy = false;
      if (isCurrent()) {
        renderBattle();
        if (battleState.live && !battleState.busy) battleTick();
      }
    }
  }

  async function performProgressionToggle() {
    if (blockGameWrite('resource-status')) return;
    const enabled = dashboardData && dashboardData.autoProgressEnabled;
    if (!window.confirm((enabled ? 'Приостановить' : 'Возобновить') + ' рост monster level? Будет отправлен POST /api/progression/toggle-pause. Продолжить?')) return;
    try {
      const result = await apiPost('/api/progression/toggle-pause', {});
      logAction('Рост ML: ' + (enabled ? 'приостановлен' : 'возобновлён'));
      await Promise.allSettled([refreshDashboardData(), loadBattle({ silent: true })]);
      setStatus('resource-status', 'Сервер ответил успешно. ' + (result && result.message ? result.message : ''), 'success');
    } catch (error) { setStatus('resource-status', errorMessage(error), 'error'); }
  }

  /* ---------- Навигация ---------- */

  function showView(name) {
    if (activeView === 'resource' && currentResource === 'battle') stopBattlePolling();
    stopResourceTimer();
    resourceGeneration += 1;
    resourceBusy = false;
    byId('resource-refresh').disabled = false;
    activeView = name;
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
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopResourceTimer();
      resourceGeneration += 1;
      resourceBusy = false;
      byId('resource-refresh').disabled = false;
      // Не даём ответу скрытой вкладки запустить следующий тик.
      invalidateBattleRequests();
      return;
    }
    if (activeView === 'resource' && currentResource === 'battle' && battleState.live) {
      invalidateBattleRequests();
      battleTick();
    } else if (activeView === 'resource' && authToken) loadResource(currentResource, { silent: true });
  });
  window.addEventListener('focus', () => {
    if (!document.hidden && activeView === 'resource' && currentResource !== 'battle' && authToken) loadResource(currentResource, { silent: true });
  });

  renderActionLog();
  restoreSession();
})();
