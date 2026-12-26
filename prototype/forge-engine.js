(() => {
  'use strict';

  /* Чистые расчёты поверх живого /api/config/game и dashboard.
     Никаких account-данных в этом файле нет: баланс передаётся вызывающему коду. */
  const MAX_TIER = 6;
  const MAX_AWAKEN = 30;
  const number = (value, fallback) => value == null || value === '' || Number.isNaN(+value) ? fallback : +value;
  const integer = (value, fallback) => Math.round(number(value, fallback));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function materialsMap(value) {
    if (!value) return null;
    if (Array.isArray(value)) {
      return value.reduce((result, row) => {
        if (!row || !row.slug) return result;
        result[row.slug] = number(row.quantity ?? row.count, 0);
        return result;
      }, {});
    }
    if (typeof value === 'object') return { ...value };
    return null;
  }

  function maxLevel(config, tier, item) {
    const itemization = (config || {}).itemization || {};
    const tierData = (itemization.tiers || {})[String(tier)];
    const configured = number(tierData && tierData.max_level, null);
    // max_tier_level приходит с текущим предметом и помогает при смене конфига.
    const fromItem = item && number(item.max_tier_level, null);
    return number(fromItem, number(configured, 30)) || 30;
  }

  /* Стоимость перехода level -> level + 1. Для нового предмета level = 0,
     поэтому первый шаг использует первую строку таблицы. */
  function levelStepGold(config, level) {
    const itemization = (config || {}).itemization || {};
    const table = itemization.level_upgrade_costs || {};
    const step = Math.max(1, integer(level, 1));
    const growth = number(itemization.level_cost_growth_rate, 0);
    const base = number(table[String(step)], number(table[String(Math.min(step, 6))], number(table['6'], null)));
    if (base == null) return null;
    return Math.round(base * Math.pow(1 + growth, Math.max(0, step - 6)));
  }

  function levelStepMats(config, tier, level) {
    const itemization = (config || {}).itemization || {};
    const requirements = itemization.monster_material_requirements || {};
    const override = (((requirements.tier_overrides || {})[String(tier)] || {})[String(Math.max(1, integer(level, 1)))]);
    if (override) return { ...override };
    let fragment = (itemization.level_upgrade_materials || {})[String(tier)];
    if (!fragment && Array.isArray(config && config.materials)) {
      const material = config.materials.find((row) => row && row.type === 'fragment' && +row.tier === +tier);
      fragment = material && material.slug;
    }
    const multiplier = number((itemization.fragment_cost_multipliers || {})[String(tier)], 1);
    return fragment ? { [fragment]: multiplier } : {};
  }

  function tierStepCost(config, tier) {
    const itemization = (config || {}).itemization || {};
    const mats = {};
    const essence = (itemization.tier_upgrade_materials || {})[String(tier)];
    if (essence && essence.slug) mats[essence.slug] = (mats[essence.slug] || 0) + number(essence.quantity, 0);
    const monsterMats = ((itemization.monster_material_requirements || {}).tier_upgrades || {})[String(tier)];
    if (monsterMats) {
      Object.entries(monsterMats).forEach(([slug, quantity]) => {
        mats[slug] = (mats[slug] || 0) + number(quantity, 0);
      });
    }
    const fixed = (((config || {}).gold || {}).fixed_prices || {}).tier_up || {};
    const gold = number((itemization.tier_upgrade_costs || {})[String(tier)], number(fixed[String(tier)], null));
    return { gold, mats };
  }

  function awakenStepCost(config, step) {
    const fixed = (((config || {}).gold || {}).fixed_prices || {});
    const growth = fixed.awaken_growth || {};
    const from = number(growth.from, 5);
    const rate = number(growth.rate, 1);
    const base = number(fixed.awaken, null);
    const gold = base == null ? null : Math.round(base * (step > from ? Math.pow(rate, step - from) : 1));
    const requirements = ((config || {}).itemization || {}).monster_material_requirements || {};
    const mats = (requirements.awaken_overrides || {})[String(step)] || {};
    return { gold, mats: { ...mats } };
  }

  function checkAffordability(cost, dashboard) {
    const goldHave = dashboard && dashboard.goldAmount != null && !Number.isNaN(+dashboard.goldAmount)
      ? +dashboard.goldAmount : null;
    const materialsHave = dashboard ? materialsMap(dashboard.craftingMaterials) : null;
    const missingMaterials = Object.entries((cost && cost.mats) || {}).map(([slug, needed]) => {
      const need = number(needed, 0);
      const have = materialsHave ? number(materialsHave[slug], 0) : null;
      return { slug, needed: need, have, missing: have == null ? null : Math.max(0, need - have) };
    });
    const goldNeed = cost && cost.gold != null ? number(cost.gold, 0) : null;
    const goldMissing = goldHave == null || goldNeed == null ? null : Math.max(0, goldNeed - goldHave);
    const materialsKnown = materialsHave != null;
    const canAfford = goldHave != null && goldNeed != null && goldMissing === 0 && materialsKnown &&
      missingMaterials.every((row) => row.missing === 0);
    return { goldNeed, goldHave, goldMissing, missingMaterials, materialsKnown, canAfford };
  }

  function failureChance(config, action, tier, level) {
    const itemization = (config || {}).itemization || {};
    if (action === 'upgrade-tier') {
      const chance = number((itemization.tier_upgrade_failure || {})[String(tier)], null);
      return chance == null ? null : clamp(chance, 0, 1);
    }
    if (action !== 'upgrade-level') return null;
    const failure = itemization.upgrade_failure || {};
    const base = number((failure.tier_base || {})[String(tier)], 0);
    const threshold = number((failure.tier_threshold || {})[String(tier)], 999);
    const above = Math.max(0, +level - threshold);
    const perLevel = number(failure.per_level_increase, 0.025);
    const maximum = number(failure.max_failure_chance, 0.85);
    return clamp(base + above * perLevel, 0, maximum);
  }

  function unavailable(kind, label, reason) {
    return { kind, label, available: false, canPerform: false, reason, cost: { gold: null, mats: {} }, afford: null };
  }

  function actionReasons(action, structuralReason, serverReason) {
    const reasons = [];
    if (structuralReason) reasons.push(structuralReason);
    if (serverReason) reasons.push(serverReason);
    const afford = action.afford;
    if (!afford) {
      reasons.push('Стоимость не рассчитана: конфигурация игры не загружена.');
      return reasons;
    }
    if (afford.goldHave == null) reasons.push('Баланс золота не получен.');
    else if (afford.goldMissing > 0) reasons.push('Не хватает золота: ' + afford.goldMissing + '.');
    if (!afford.materialsKnown) reasons.push('Баланс материалов не получен.');
    else afford.missingMaterials.forEach((row) => {
      if (row.missing > 0) reasons.push('Не хватает ' + row.slug + ': ' + row.missing + '.');
    });
    if (action.cost.gold == null) reasons.push('Для этого шага не найдена стоимость золота.');
    return reasons;
  }

  function forgeActions(item, config, dashboard) {
    item = item || {};
    if (!config || !config.itemization) {
      return { error: 'Живой конфиг /api/config/game не загружен; действия заблокированы, чтобы не показывать выдуманную доступность.', tier: 0, level: 0, maxLevel: 0, awaken: 0, actions: [] };
    }
    const tier = clamp(integer(item.tier, 1), 1, MAX_TIER);
    const level = Math.max(0, integer(item.tier_level ?? item.level, 0));
    const awaken = clamp(integer(item.awaken_level ?? item.awaken, 0), 0, MAX_AWAKEN);
    const cap = maxLevel(config, tier, item);
    const actions = [];

    if (level < cap) {
      const step = Math.max(1, level);
      const cost = { gold: levelStepGold(config, step), mats: levelStepMats(config, tier, step) };
      const action = {
        kind: 'upgrade-level', label: 'Улучшить уровень', from: level, to: level + 1,
        cost, afford: checkAffordability(cost, dashboard),
        chance: failureChance(config, 'upgrade-level', tier, level),
        serverReady: item.upgrade_ready !== false
      };
      const structuralReason = '';
      const serverReason = item.upgrade_ready === false ? 'Сервер вернул upgrade_ready=false для этого предмета.' : '';
      action.reason = actionReasons(action, structuralReason, serverReason).join(' ');
      action.canPerform = action.afford.canAfford && action.serverReady && action.cost.gold != null;
      action.available = level < cap;
      actions.push(action);
    } else {
      actions.push(unavailable('upgrade-level', 'Улучшить уровень', 'Достигнут предел уровня тира (' + cap + ').'));
    }

    if (tier < MAX_TIER) {
      if (level >= cap) {
        const cost = tierStepCost(config, tier);
        const action = {
          kind: 'upgrade-tier', label: 'Повысить тир', from: tier, to: tier + 1,
          cost, afford: checkAffordability(cost, dashboard),
          chance: failureChance(config, 'upgrade-tier', tier, level), serverReady: true
        };
        action.reason = actionReasons(action, '', '').join(' ');
        action.canPerform = action.afford.canAfford && action.cost.gold != null;
        action.available = true;
        actions.push(action);
      } else {
        actions.push(unavailable('upgrade-tier', 'Повысить тир', 'Сначала доведите уровень до предела тира: ' + level + '/' + cap + '.'));
      }
    } else {
      actions.push(unavailable('upgrade-tier', 'Повысить тир', 'Это максимальный тир (T6).'));
    }

    if (awaken >= MAX_AWAKEN) {
      actions.push(unavailable('awaken', 'Пробудить', 'Достигнут предел пробуждения (' + MAX_AWAKEN + ').'));
    } else {
      const step = awaken + 1;
      const cost = awakenStepCost(config, step);
      const action = {
        kind: 'awaken', label: 'Пробудить', from: awaken, to: step,
        cost, afford: checkAffordability(cost, dashboard), chance: null,
        serverReady: item.awaken_ready
      };
      let structuralReason = '';
      if (item.awaken_ready === true) {
        // Явный серверный флаг имеет приоритет над эвристикой клиента.
      } else if (item.awaken_ready === false) {
        structuralReason = 'Сервер вернул awaken_ready=false для этого предмета.';
      } else if (tier < MAX_TIER || level < cap) {
        structuralReason = 'По правилам клиента пробуждение доступно после T6 и предела уровня; серверный флаг не получен.';
      }
      action.reason = actionReasons(action, structuralReason, '').join(' ');
      action.canPerform = action.afford.canAfford && action.cost.gold != null && item.awaken_ready !== false &&
        (item.awaken_ready === true || (tier >= MAX_TIER && level >= cap));
      action.available = true;
      actions.push(action);
    }

    return { tier, level, maxLevel: cap, awaken, actions };
  }

  const api = {
    MAX_TIER, MAX_AWAKEN, materialsMap, maxLevel, levelStepGold, levelStepMats,
    tierStepCost, awakenStepCost, checkAffordability, failureChance, forgeActions
  };
  if (typeof window !== 'undefined') window.IdleArcForge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
