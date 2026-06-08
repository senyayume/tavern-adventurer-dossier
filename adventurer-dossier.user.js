"use strict";

(() => {
"use strict";

// 活跃时长统计 v3.2 (终极主题适配版)
// 完全适配 SillyTavern 主题变量 (磨砂/透明/自定义颜色)

const USAGE_KEY = 'st_usage_tracker_local';
const META_KEY = 'st_usage_tracker_meta';
const PANEL_ID = 'usage-tracker-local-panel';
const INTERVAL = 15000; 
const FLUSH_INTERVAL = 60000;
const RUNTIME_KEY = '__stUsageTrackerLocalRuntime';

if (window[RUNTIME_KEY]) {
    window[RUNTIME_KEY].cleanup();
}

const runtime = window[RUNTIME_KEY] = {
    usageCache: null,
    metaCache: null,
    lastSavedData: null,
    lastSavedMeta: null,
    dirty: false,
    metaDirty: false,
    active: true,
    tickTimer: null,
    panelTimer: null,
    flushTimer: null,
    initTimer: null,
    listeners: [],
    charts: {},
    chartLoadState: 'idle',
    chartCallbacks: [],
    lastLevel: null,
    cleanup() {
        try { flushUsage(true); } catch (e) { console.warn('Usage flush before cleanup error:', e); }
        try { flushMeta(true); } catch (e) { console.warn('Meta flush before cleanup error:', e); }
        [this.tickTimer, this.panelTimer, this.flushTimer, this.initTimer].forEach(timer => {
            if (timer) clearInterval(timer);
        });
        this.listeners.forEach(({ target, type, handler }) => target.removeEventListener(type, handler));
        Object.values(this.charts).forEach(chart => {
            try { chart.destroy(); } catch (e) { console.warn('Chart destroy error:', e); }
        });
        this.listeners = [];
        this.charts = {};
        this.chartCallbacks = [];
    }
};

function stableStringify(data) {
    return JSON.stringify(Object.keys(data || {}).sort().reduce((result, key) => {
        result[key] = data[key];
        return result;
    }, {}));
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[char]));
}

function normalizeUsageData(rawData, mode = 'max') {
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return {};
    const normalized = {};
    Object.entries(rawData).forEach(([date, value]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        const ms = Number(value);
        if (!Number.isFinite(ms) || ms <= 0) return;
        const safeMs = Math.floor(ms);
        normalized[date] = mode === 'sum'
            ? (normalized[date] || 0) + safeMs
            : Math.max(normalized[date] || 0, safeMs);
    });
    return normalized;
}

function createDefaultMeta() {
    return {
        version: 2,
        theme: 'tavern',
        titleMode: 'auto',
        equippedTitle: '',
        coins: 0,
        totalCoinHours: 0,
        unlockedAchievements: {},
        achievementRanks: {},
        eventCounts: { dashboardOpen: 0, export: 0, import: 0, dailyGoal: 0, recordBreak: 0 },
        records: { bestDayMs: 0, bestDayDate: '', longestStreak: 0, favoriteMonth: '', favoriteWeekday: '' },
        equipment: {},
        companions: {},
        loadout: { weapon: '', cloak: '', badge: '', charm: '', companion: '' },
        quests: {},
        settings: { dailyGoalMinutes: 60, achievementFilter: 'all', achievementSort: 'rarity' },
        lastToastAt: {}
    };
}

function normalizeMeta(rawMeta) {
    const base = createDefaultMeta();
    const raw = rawMeta && typeof rawMeta === 'object' ? rawMeta : {};
    return {
        ...base,
        ...raw,
        eventCounts: { ...base.eventCounts, ...(raw.eventCounts || {}) },
        records: { ...base.records, ...(raw.records || {}) },
        equipment: { ...base.equipment, ...(raw.equipment || {}) },
        companions: { ...base.companions, ...(raw.companions || {}) },
        loadout: { ...base.loadout, ...(raw.loadout || {}) },
        quests: { ...base.quests, ...(raw.quests || {}) },
        settings: { ...base.settings, ...(raw.settings || {}) },
        lastToastAt: { ...base.lastToastAt, ...(raw.lastToastAt || {}) },
        unlockedAchievements: { ...base.unlockedAchievements, ...(raw.unlockedAchievements || {}) },
        achievementRanks: { ...base.achievementRanks, ...(raw.achievementRanks || {}) }
    };
}

function loadMeta() {
    if (runtime.metaCache) return runtime.metaCache;
    let localMeta = {};
    let serverMeta = {};
    try { localMeta = JSON.parse(localStorage.getItem(META_KEY) || '{}'); } catch (e) { console.error('Meta load error:', e); }
    const ctx = getSTContext();
    if (ctx && ctx.settings && ctx.settings[META_KEY]) serverMeta = normalizeMeta(ctx.settings[META_KEY]);
    runtime.metaCache = normalizeMeta({ ...serverMeta, ...localMeta });
    runtime.lastSavedMeta = stableStringify(runtime.metaCache);
    if (stableStringify(serverMeta) !== runtime.lastSavedMeta) {
        runtime.metaDirty = true;
        flushMeta(true);
    }
    return runtime.metaCache;
}

function flushMeta(force = false) {
    if (!runtime.metaCache) return;
    const meta = normalizeMeta(runtime.metaCache);
    const nextSavedMeta = stableStringify(meta);
    if (!force && (!runtime.metaDirty || nextSavedMeta === runtime.lastSavedMeta)) return;
    localStorage.setItem(META_KEY, JSON.stringify(meta));
    runtime.metaCache = meta;
    runtime.lastSavedMeta = nextSavedMeta;
    runtime.metaDirty = false;
    const ctx = getSTContext();
    if (ctx && ctx.save) {
        if (stableStringify(normalizeMeta(ctx.settings[META_KEY])) !== nextSavedMeta) {
            ctx.settings[META_KEY] = meta;
            ctx.save();
        }
    }
}

function updateMeta(mutator) {
    const meta = loadMeta();
    mutator(meta);
    runtime.metaDirty = true;
    flushMeta(true);
    return meta;
}

function toast(message, type = 'info') {
    const parentDoc = window.parent.document;
    const id = 'st-usage-toast';
    let box = parentDoc.getElementById(id);
    if (!box) {
        box = parentDoc.createElement('div');
        box.id = id;
        box.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:100001;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        parentDoc.body.appendChild(box);
    }
    const item = parentDoc.createElement('div');
    const bg = type === 'success' ? '#80b895' : type === 'rare' ? '#7aa2f7' : type === 'epic' ? '#bb9af7' : type === 'legendary' ? '#e0af68' : '#2ab3c0';
    item.style.cssText = `background:${bg};color:#1d1d1d;border:2px solid #1d1d1d;border-radius:12px;padding:10px 14px;font-weight:800;box-shadow:4px 4px 0 #1d1d1d;max-width:320px;`;
    item.textContent = message;
    box.appendChild(item);
    setTimeout(() => item.remove(), 4200);
}

function recordEvent(name, amount = 1) {
    updateMeta(meta => {
        meta.eventCounts[name] = (meta.eventCounts[name] || 0) + amount;
    });
}

function getPrestigeTier(totalHours) {
    const tiers = [
        { name: '青铜', h: 0 },
        { name: '白银', h: 100 },
        { name: '黄金', h: 300 },
        { name: '白金', h: 700 },
        { name: '钻石', h: 1200 },
        { name: '星辉', h: 2000 }
    ];
    return tiers.reduce((current, tier) => totalHours >= tier.h ? tier : current, tiers[0]);
}

function getCurrentMonthKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getSeasonLevel(totalHours) {
    const month = getCurrentMonthKey();
    const usage = loadUsage();
    const monthHours = Object.entries(usage).filter(([day]) => day.startsWith(month)).reduce((sum, [, ms]) => sum + ms / 3600000, 0);
    return { month, hours: monthHours, level: Math.floor(monthHours / 5) + 1 };
}

function getHourBucket(hour) {
    if (hour >= 0 && hour < 5) return 'lateNightMs';
    if (hour >= 5 && hour < 9) return 'morningMs';
    if (hour >= 9 && hour < 18) return 'daytimeMs';
    return 'eveningMs';
}

function awardCoinsForTime(ms) {
    const hours = ms / 3600000;
    updateMeta(meta => {
        meta.totalCoinHours += hours;
        const targetCoins = Math.floor(meta.totalCoinHours * 10);
        if (targetCoins > meta.coins) meta.coins = targetCoins;
        const bucket = getHourBucket(new Date().getHours());
        meta.records[bucket] = (meta.records[bucket] || 0) + ms;
    });
}

function refreshRecordsAndRewards() {
    const usage = loadUsage();
    const entries = Object.entries(usage).map(([date, ms]) => {
        const obj = parseDateKey(date);
        return { date, ms, hours: ms / 3600000, day: obj.getDay(), obj };
    }).sort((a, b) => a.obj - b.obj);
    const best = entries.reduce((current, entry) => entry.ms > current.ms ? entry : current, { date: '', ms: 0 });
    const longest = getLongestStreak(entries, 0.5);
    const monthHours = {};
    const weekdayHours = {};
    entries.forEach(entry => {
        const month = entry.date.substring(0, 7);
        monthHours[month] = (monthHours[month] || 0) + entry.hours;
        weekdayHours[entry.day] = (weekdayHours[entry.day] || 0) + entry.hours;
    });
    updateMeta(meta => {
        if (best.ms > (meta.records.bestDayMs || 0)) {
            meta.records.bestDayMs = best.ms;
            meta.records.bestDayDate = best.date;
            meta.eventCounts.recordBreak = (meta.eventCounts.recordBreak || 0) + 1;
            toast(`新的高光日：${best.date} · ${formatDuration(best.ms, true)}`, 'success');
        }
        meta.records.longestStreak = Math.max(meta.records.longestStreak || 0, longest);
        meta.records.favoriteMonth = Object.keys(monthHours).sort((a, b) => monthHours[b] - monthHours[a])[0] || '';
        meta.records.favoriteWeekday = Object.keys(weekdayHours).sort((a, b) => weekdayHours[b] - weekdayHours[a])[0] || '';
    });
}

function syncAchievementUnlocks(achievementStates) {
    updateMeta(meta => {
        const hadUnlocked = Object.keys(meta.unlockedAchievements || {}).length > 0;
        let toastCount = 0;
        achievementStates.forEach(({ ach, isUnlocked }) => {
            if (isUnlocked && !meta.unlockedAchievements[ach.id]) {
                meta.unlockedAchievements[ach.id] = new Date().toISOString();
                meta.coins += ach.rarity === 'legendary' ? 100 : ach.rarity === 'epic' ? 60 : ach.rarity === 'rare' ? 30 : 10;
                if (hadUnlocked && toastCount < 3) {
                    toast(`成就解锁：${ach.name}`, ach.rarity || 'success');
                    toastCount++;
                }
            }
        });
    });
}

// --- 核心：智能获取存储对象 ---
function getSTContext() {
    if (window.SillyTavern && window.SillyTavern.extensionSettings) {
        return { settings: window.SillyTavern.extensionSettings, save: window.SillyTavern.saveSettingsDebounced };
    }
    if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
        const ctx = window.SillyTavern.getContext();
        if (ctx.extensionSettings) { return { settings: ctx.extensionSettings, save: ctx.saveSettingsDebounced }; }
    }
    if (window.extension_settings && typeof window.saveSettingsDebounced === 'function') {
        return { settings: window.extension_settings, save: window.saveSettingsDebounced };
    }
    return null;
}

// --- 数据处理 ---
function getToday() {
    const now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

function loadUsage() {
    if (runtime.usageCache) return runtime.usageCache;
    let localData = {};
    let serverData = {};
    try { localData = normalizeUsageData(JSON.parse(localStorage.getItem(USAGE_KEY) || '{}')); } catch (e) { console.error("Local load error:", e); }
    const ctx = getSTContext();
    if (ctx && ctx.settings && ctx.settings[USAGE_KEY]) { serverData = normalizeUsageData(ctx.settings[USAGE_KEY]); }
    const mergedData = {};
    const allDays = new Set([...Object.keys(localData), ...Object.keys(serverData)]);
    allDays.forEach(day => {
        const localVal = localData[day] || 0;
        const serverVal = serverData[day] || 0;
        mergedData[day] = Math.max(localVal, serverVal);
    });
    runtime.usageCache = mergedData;
    runtime.lastSavedData = stableStringify(localData);
    const mergedSavedData = stableStringify(mergedData);
    const serverSavedData = stableStringify(serverData);
    if (mergedSavedData !== runtime.lastSavedData || mergedSavedData !== serverSavedData) {
        runtime.dirty = true;
        flushUsage(true);
    }
    return runtime.usageCache;
}

function flushUsage(force = false) {
    if (!runtime.usageCache) return;
    const finalData = normalizeUsageData(runtime.usageCache);
    const nextSavedData = stableStringify(finalData);
    if (!force && (!runtime.dirty || nextSavedData === runtime.lastSavedData)) return;
    localStorage.setItem(USAGE_KEY, JSON.stringify(finalData));
    runtime.usageCache = finalData;
    runtime.lastSavedData = nextSavedData;
    runtime.dirty = false;
    const ctx = getSTContext();
    if (ctx && ctx.save) {
        if (stableStringify(normalizeUsageData(ctx.settings[USAGE_KEY])) !== nextSavedData) {
            ctx.settings[USAGE_KEY] = finalData;
            ctx.save(); 
        }
    }
}

function saveUsage(data, options = {}) {
    const mode = options.mode || 'merge';
    const incomingData = normalizeUsageData(data);
    if (mode === 'replace') {
        runtime.usageCache = incomingData;
    } else {
        const currentData = loadUsage();
        Object.entries(incomingData).forEach(([day, ms]) => {
            currentData[day] = Math.max(currentData[day] || 0, ms);
        });
        runtime.usageCache = currentData;
    }
    runtime.dirty = true;
    flushUsage(true);
}

function addActiveTime(ms) {
    const usage = loadUsage();
    const today = getToday();
    if (!usage[today]) usage[today] = 0;
    usage[today] += ms;
    runtime.dirty = true;
    awardCoinsForTime(ms);
    const goalMs = (loadMeta().settings.dailyGoalMinutes || 60) * 60000;
    if (usage[today] >= goalMs) {
        updateMeta(meta => {
            if (meta.records.lastDailyGoalDate !== today) {
                meta.records.lastDailyGoalDate = today;
                meta.eventCounts.dailyGoal = (meta.eventCounts.dailyGoal || 0) + 1;
                meta.coins += 25;
                toast('今日目标达成，金币 +25', 'success');
            }
        });
    }
}

function msToHourMin(ms) {
    const totalMin = Math.floor(ms / 60000);
    const hours = Math.floor(totalMin / 60);
    const minutes = totalMin % 60;
    return { hours, minutes };
}

function formatDuration(ms, compact = false) {
    const { hours, minutes } = msToHourMin(ms);
    if (compact) return `${hours}h ${minutes}m`;
    return `${hours}小时${minutes}分钟`;
}

function dateKey(date) {
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

function parseDateKey(key) {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day);
}

function addDays(date, days) {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
}

function getStartOfWeek(date) {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = start.getDay();
    start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
    return start;
}

function getRangeTotal(usage, startDate, endDate) {
    let total = 0;
    const cursor = new Date(startDate);
    while (cursor <= endDate) {
        total += usage[dateKey(cursor)] || 0;
        cursor.setDate(cursor.getDate() + 1);
    }
    return total;
}

function getRecentSummary(usage, days) {
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const start = addDays(end, -(days - 1));
    let totalMs = 0;
    let best = { date: '-', ms: 0 };
    let activeDays = 0;
    for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 1)) {
        const key = dateKey(cursor);
        const ms = usage[key] || 0;
        totalMs += ms;
        if (ms > 0) activeDays++;
        if (ms > best.ms) best = { date: key, ms };
    }
    return { days, totalMs, activeDays, avgMs: totalMs / days, best };
}

function getPanelOverview() {
    const usage = loadUsage();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const weekStart = getStartOfWeek(today);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    return {
        todayMs: usage[dateKey(today)] || 0,
        weekMs: getRangeTotal(usage, weekStart, today),
        monthMs: getRangeTotal(usage, monthStart, today)
    };
}

function getTodayHours(entries) {
    const today = getToday();
    const entry = entries.find(item => item.date === today);
    return entry ? entry.hours : 0;
}

function getCurrentWeekHours(entries) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = getStartOfWeek(today);
    return entries.filter(item => item.obj >= start && item.obj <= today).reduce((sum, item) => sum + item.hours, 0);
}

function getCurrentMonthHours(entries) {
    const month = getCurrentMonthKey();
    return entries.filter(item => item.date.startsWith(month)).reduce((sum, item) => sum + item.hours, 0);
}

function getCurrentMonthActiveDays(entries) {
    const month = getCurrentMonthKey();
    return entries.filter(item => item.date.startsWith(month)).length;
}

function getWeekdayHours(entries) {
    return entries.filter(entry => entry.day >= 1 && entry.day <= 5).reduce((sum, entry) => sum + entry.hours, 0);
}

function getGentleDays(entries) {
    return entries.filter(i => i.hours >= 0.5 && i.hours <= 3).length;
}

function getHeatmapData(usage, totalDays = 98) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = addDays(today, -(totalDays - 1));
    const cells = [];
    let maxMs = 0;
    for (let cursor = new Date(start); cursor <= today; cursor = addDays(cursor, 1)) {
        const date = dateKey(cursor);
        const ms = usage[date] || 0;
        maxMs = Math.max(maxMs, ms);
        cells.push({ date, ms });
    }
    return { cells, maxMs };
}

function renderHeatmapHtml(usage) {
    const { cells, maxMs } = getHeatmapData(usage);
    return cells.map(cell => {
        const level = !cell.ms || !maxMs ? 0 : Math.min(4, Math.ceil((cell.ms / maxMs) * 4));
        return `<span class="st-heat-cell level-${level}" title="${escapeHtml(cell.date)} · ${formatDuration(cell.ms)}"></span>`;
    }).join('');
}

function renderTrendCard(summary) {
    return `
        <div class="st-trend-title">最近 ${summary.days} 天</div>
        <div class="st-trend-line"><span>总时长</span><b>${formatDuration(summary.totalMs, true)}</b></div>
        <div class="st-trend-line"><span>日均</span><b>${formatDuration(summary.avgMs, true)}</b></div>
        <div class="st-trend-line"><span>活跃天数</span><b>${summary.activeDays} / ${summary.days}</b></div>
        <div class="st-trend-line"><span>最高日</span><b>${escapeHtml(summary.best.date)} · ${formatDuration(summary.best.ms, true)}</b></div>
    `;
}

function renderMiniProgress(value, goal, unit = '') {
    const pct = goal ? Math.min(100, (value / goal) * 100) : 0;
    const text = unit === 'h' ? `${value.toFixed(1)} / ${goal}h` : `${Math.floor(value)} / ${goal}${unit === 'd' ? '天' : ''}`;
    return `<div class="st-progress"><div class="st-progress-fill" style="width:${pct}%"></div></div><div class="st-progress-text">${text}</div>`;
}

function getEquipmentUnlockState(item, index, unlockedCount, totalHours) {
    return unlockedCount >= (index + 1) * 4 || totalHours >= [10, 100, 300, 700][index];
}

function getCompanionUnlockState(index, unlockedCount, totalHours) {
    return unlockedCount >= [8, 12, 20][index] || totalHours >= [50, 200, 500][index];
}

function getLoadoutXpBonus(meta) {
    const equipmentById = Object.fromEntries(REWARD_CONFIG.equipment.map(item => [item.id, item]));
    const companionById = Object.fromEntries(REWARD_CONFIG.companions.map(item => [item.id, item]));
    const equippedIds = ['weapon', 'cloak', 'badge', 'charm'].map(slot => meta.loadout?.[slot]).filter(Boolean);
    const equipmentBonus = equippedIds.reduce((sum, id) => sum + (equipmentById[id]?.xpBonus || 0), 0);
    const companionBonus = companionById[meta.loadout?.companion]?.xpBonus || 0;
    return { equipmentBonus, companionBonus, totalBonus: equipmentBonus + companionBonus };
}

function hasConsecutiveDays(entries, neededDays, minHours) {
    const hoursByDate = new Map(entries.map(entry => [entry.date, entry.hours]));
    if (!hoursByDate.size) return false;
    const sortedDates = [...hoursByDate.keys()].sort();
    let cursor = parseDateKey(sortedDates[0]);
    const end = parseDateKey(sortedDates[sortedDates.length - 1]);
    let streak = 0;
    while (cursor <= end) {
        const hours = hoursByDate.get(dateKey(cursor)) || 0;
        streak = hours >= minHours ? streak + 1 : 0;
        if (streak >= neededDays) return true;
        cursor = addDays(cursor, 1);
    }
    return false;
}

function getLongestStreak(entries, minHours) {
    const hoursByDate = new Map(entries.map(entry => [entry.date, entry.hours]));
    if (!hoursByDate.size) return 0;
    const sortedDates = [...hoursByDate.keys()].sort();
    let cursor = parseDateKey(sortedDates[0]);
    const end = parseDateKey(sortedDates[sortedDates.length - 1]);
    let streak = 0;
    let best = 0;
    while (cursor <= end) {
        const hours = hoursByDate.get(dateKey(cursor)) || 0;
        streak = hours >= minHours ? streak + 1 : 0;
        best = Math.max(best, streak);
        cursor = addDays(cursor, 1);
    }
    return best;
}

function getBestDailyHours(entries) {
    return entries.reduce((best, entry) => Math.max(best, entry.hours), 0);
}

function getBestWeekHours(entries) {
    const weekStats = {};
    entries.forEach(entry => {
        const date = parseDateKey(entry.date);
        const weekStart = dateKey(getStartOfWeek(date));
        weekStats[weekStart] = (weekStats[weekStart] || 0) + entry.hours;
    });
    return Math.max(0, ...Object.values(weekStats));
}

function getBestMonthHours(entries) {
    const monthStats = {};
    entries.forEach(entry => {
        const month = entry.date.substring(0, 7);
        monthStats[month] = (monthStats[month] || 0) + entry.hours;
    });
    return Math.max(0, ...Object.values(monthStats));
}

function getWeekendHours(entries) {
    return entries.filter(entry => entry.day === 0 || entry.day === 6).reduce((sum, entry) => sum + entry.hours, 0);
}

function getAchievementProgress(ach, entries, totalHours, usage, unlockedCount, meta) {
    const value = typeof ach.progress === 'function' ? ach.progress(entries, totalHours, usage, unlockedCount, meta) : 0;
    return Math.max(0, Number.isFinite(value) ? value : 0);
}

function formatAchievementProgress(value, goal, unit) {
    const safeValue = Math.min(value, goal);
    if (unit === 'h') return `${safeValue.toFixed(1)} / ${goal}h`;
    if (unit === 'd') return `${Math.floor(safeValue)} / ${goal}天`;
    if (unit === 'w') return `${Math.floor(safeValue)} / ${goal}`;
    if (unit === 'ach') return `${Math.floor(safeValue)} / ${goal}`;
    if (unit === 'count') return `${Math.floor(safeValue)} / ${goal}`;
    return `${Math.floor(safeValue)} / ${goal}`;
}

function getStats(all = false) {
    const usage = loadUsage();
    const days = Object.keys(usage).sort().reverse();
    let totalMs = 0;
    let dailyStats = [];
    let monthlyStats = {};
    days.forEach(day => {
        totalMs += usage[day];
        const month = day.substring(0, 7);
        if (!monthlyStats[month]) monthlyStats[month] = { totalMs: 0, daily: [] };
        monthlyStats[month].totalMs += usage[day];
        monthlyStats[month].daily.push({ date: day, ms: usage[day] });
        dailyStats.push({ date: day, ms: usage[day] });
    });
    const sortedMonths = Object.keys(monthlyStats).sort().reverse();
    const total = msToHourMin(totalMs);
    return { monthly: monthlyStats, sortedMonths: sortedMonths, daily: dailyStats, total: { hours: total.hours, minutes: total.minutes, days: days.length }, rawTotalMs: totalMs };
}

// --- 导出/导入 ---
function exportData() {
    flushUsage(true);
    const data = localStorage.getItem(USAGE_KEY);
    if (!data || data === '{}') { alert('无数据可导出'); return; }
    try {
        const uri = 'data:application/json;charset=utf-8,' + encodeURIComponent(data);
        const a = document.createElement('a');
        a.href = uri;
        const now = new Date();
        const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}_${String(now.getHours()).padStart(2,'0')}-${String(now.getMinutes()).padStart(2,'0')}`;
        a.download = `usage-tracker-${timeStr}.json`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        recordEvent('export');
        toast('数据已导出，旅程备份完成。', 'success');
    } catch (e) { alert('导出失败: ' + e); }
}

function handleImport(event) {
    const file = event.target.files[0];
    if (!file) return;
    const replace = confirm('导入模式选择：\n\n确定 = 覆盖当前记录\n取消 = 合并导入，同一天取较大值');
    if (!replace && !confirm('确定以合并模式导入吗？')) { event.target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const data = normalizeUsageData(JSON.parse(e.target.result));
            const count = Object.keys(data).length;
            if (!count) throw new Error('没有找到有效记录。记录格式应为 {"YYYY-MM-DD": 毫秒数}。');
            saveUsage(data, { mode: replace ? 'replace' : 'merge' });
            recordEvent('import');
            refreshRecordsAndRewards();
            alert(`${replace ? '覆盖' : '合并'}导入成功！有效记录 ${count} 条，已同步至服务端。`);
            showPanel();
        } catch (err) { alert('导入失败: ' + err.message); } finally { event.target.value = ''; }
    };
    reader.readAsText(file);
}

// ==========================================
// Part 1: 原版列表视图 (Legacy)
// ==========================================

function showLegacyListModal() {
    const stats = getStats(true);
    let modalHtml = '';
    if (stats.sortedMonths.length) {
        stats.sortedMonths.forEach(month => {
            const { hours, minutes } = msToHourMin(stats.monthly[month].totalMs);
            const safeMonth = escapeHtml(month);
            modalHtml += `
                <div class='usage-tracker-month-header' data-month='${safeMonth}'>
                    <span>${safeMonth}</span>
                    <span class='month-total'>总时长: ${hours}小时${minutes}分钟</span>
                    <span class='toggle-icon'>▼</span>
                </div>
                <table class='usage-tracker-monthly-table' data-month='${safeMonth}' style='display:none; width:100%; border-collapse:collapse; margin-bottom:10px;'>
                    <thead><tr style='background:rgba(0,0,0,0.2); text-align:left;'><th>日期</th><th>时长</th></tr></thead>
                    <tbody>
            `;
            stats.monthly[month].daily.forEach(d => {
                const { hours, minutes } = msToHourMin(d.ms);
                modalHtml += `<tr style='border-bottom:1px solid var(--SmartThemeBorderColor);'><td>${escapeHtml(d.date)}</td><td>${hours}h ${minutes}m</td></tr>`;
            });
            modalHtml += `</tbody></table>`;
        });
    } else { modalHtml = `<div style='text-align:center; padding:20px;'>暂无数据</div>`; }
    
    const parentDoc = window.parent.document;
    injectLegacyStyles();
    const $modalBody = $(parentDoc).find('#usage-tracker-modal-body');
    $modalBody.html(modalHtml);
    $(parentDoc).find('#usage-tracker-modal-overlay').css('display', 'block').hide().fadeIn(200);
    
    $modalBody.find('.usage-tracker-month-header').each(function() {
        $(this).off('click').on('click', function(e) {
            e.stopPropagation();
            const month = $(this).data('month');
            $(parentDoc).find(`.usage-tracker-monthly-table[data-month='${month}']`).slideToggle(200);
        });
    });
}

function injectLegacyStyles() {
    const parentDoc = window.parent.document;
    if ($(parentDoc).find('#usage-tracker-modal-overlay').length > 0) return;
    const styles = `
        #usage-tracker-modal-overlay { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background-color: rgba(0,0,0,0.7); z-index: 99990; display: none; overflow-y: auto; padding: 20px; box-sizing: border-box; }
        #usage-tracker-modal-content { background-color: var(--SmartThemeBlurTintColor, rgba(44, 47, 51, 0.9)); backdrop-filter: blur(var(--SmartThemeBlurStrength, 10px)); color: var(--SmartThemeBodyColor, #fff); padding: 20px; border-radius: 10px; width: calc(100% - 40px); max-width: 500px; margin: 0 auto; position: relative; box-sizing: border-box; border: 1px solid var(--SmartThemeBorderColor); }
        .usage-tracker-month-header { cursor: pointer; display: flex; justify-content: space-between; background: rgba(0,0,0,0.2); padding: 10px; margin-top: 5px; border-radius: 5px; }
        #usage-tracker-modal-body { max-height: 60vh; overflow-y: auto; }
    `;
    $(parentDoc.head).append(`<style>${styles}</style>`);
    $(parentDoc.body).append(`<div id="usage-tracker-modal-overlay"><div id="usage-tracker-modal-content"><div style="display:flex;justify-content:space-between;margin-bottom:10px;"><h3>全部记录</h3><span id="usage-tracker-modal-close" style="cursor:pointer;font-size:24px;">&times;</span></div><div id="usage-tracker-modal-body" style="overflow-y:auto;"></div></div></div>`);
    
    const overlay = parentDoc.getElementById('usage-tracker-modal-overlay');
    const content = parentDoc.getElementById('usage-tracker-modal-content');
    const closeBtn = parentDoc.getElementById('usage-tracker-modal-close');
    
    ['mousedown', 'mouseup', 'click'].forEach(eventType => {
        overlay.addEventListener(eventType, function(e) { e.stopPropagation(); if(e.target===overlay && eventType==='click') $(overlay).fadeOut(200); }, false);
        content.addEventListener(eventType, function(e) { e.stopPropagation(); }, false);
    });
    closeBtn.addEventListener('click', function(e) { e.stopPropagation(); $(overlay).fadeOut(200); }, false);
}


// ==========================================
// Part 2: 新版仪表盘 (Dashboard)
// ==========================================

function loadChartJs(callback) {
    if (window.Chart) {
        runtime.chartLoadState = 'loaded';
        callback(true);
        return;
    }
    if (runtime.chartLoadState === 'failed') {
        callback(false);
        return;
    }
    runtime.chartCallbacks.push(callback);
    if (runtime.chartLoadState === 'loading') return;
    runtime.chartLoadState = 'loading';
    
    const urls = [
        'https://cdn.jsdelivr.net/npm/chart.js',
        'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js',
        'https://unpkg.com/chart.js'
    ];
    
    function tryLoad(index) {
        if (index >= urls.length) {
            runtime.chartLoadState = 'failed';
            const callbacks = runtime.chartCallbacks.splice(0);
            callbacks.forEach(fn => fn(false));
            return;
        }
        
        const script = document.createElement('script');
        script.src = urls[index];
        script.onload = () => {
            runtime.chartLoadState = 'loaded';
            const callbacks = runtime.chartCallbacks.splice(0);
            callbacks.forEach(fn => fn(true));
        };
        script.onerror = () => {
            console.warn(`Failed to load Chart.js from ${urls[index]}, trying next...`);
            document.head.removeChild(script);
            tryLoad(index + 1);
        };
        document.head.appendChild(script);
    }
    
    tryLoad(0);
}

const RPG_CONFIG = {
    titles: [
        { h: 0, t: "迷途旅人", desc: "初次踏入这间赛博酒馆，一切都是未知的。" },
        { h: 10, t: "烛火访客", desc: "桌上的灯为你留了一点温暖。" },
        { h: 20, t: "酒馆常客", desc: "老板娘已经记住了你喜欢的饮品。" },
        { h: 35, t: "灵感拾荒者", desc: "你总能从一句话里捡到新的故事火花。" },
        { h: 50, t: "见习编剧", desc: "你开始试图掌控角色的命运走向。" },
        { h: 75, t: "对白织手", desc: "每一次回应都像给人物添上一针纹理。" },
        { h: 100, t: "角色塑造者", desc: "你的文字赋予了纸片人灵魂。" },
        { h: 150, t: "剧情巡游者", desc: "你已经熟悉了转折、伏笔与余韵的路标。" },
        { h: 200, t: "世界架构师", desc: "世界书的条目在你的脑海中构建成型。" },
        { h: 300, t: "记忆编录员", desc: "你把零散片段整理成可被再次点亮的档案。" },
        { h: 400, t: "提示词大师", desc: "你掌握了与机魂沟通的咒语。" },
        { h: 550, t: "长篇守夜人", desc: "漫长故事里的灯，由你安静照看。" },
        { h: 700, t: "破壁人", desc: "第四面墙对你来说形同虚设。" },
        { h: 850, t: "群星记录者", desc: "你记录过许多微小宇宙的发光时刻。" },
        { h: 1000, t: "时间领主", desc: "你可以随意回溯时间，修改因果。" },
        { h: 1250, t: "星轨编年官", desc: "你把一次次相遇写进自己的星图。" },
        { h: 1500, t: "虚空行者", desc: "你游走在上下文的边缘，窥视代码的深渊。" },
        { h: 1750, t: "叙事炼金术士", desc: "你能把普通片段炼成闪光的记忆。" },
        { h: 2000, t: "奇点见证者", desc: "你即是这片虚拟宇宙的终极主宰。" }
    ],
    achievements: [
        { id: 'total_10', name: '初次链接', rarity: 'common', desc: '累计时长达到 10 小时', goal: 10, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 10 },
        { id: 'total_50', name: '沉浸体验', rarity: 'common', desc: '累计时长达到 50 小时', goal: 50, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 50 },
        { id: 'total_100', name: '百小时书签', rarity: 'rare', desc: '累计时长达到 100 小时', goal: 100, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 100 },
        { id: 'total_200', name: '长篇旅伴', rarity: 'rare', desc: '累计时长达到 200 小时', goal: 200, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 200 },
        { id: 'total_500', name: '半千星辉', rarity: 'epic', desc: '累计时长达到 500 小时', goal: 500, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 500 },
        { id: 'total_1000', name: '数字飞升', rarity: 'legendary', desc: '累计时长达到 1000 小时', goal: 1000, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 1000 },
        { id: 'daily_1', name: '一杯热茶', rarity: 'common', desc: '任意一天活跃超过 1 小时', goal: 1, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 1 },
        { id: 'daily_3', name: '三幕小剧场', rarity: 'common', desc: '任意一天活跃超过 3 小时', goal: 3, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 3 },
        { id: 'daily_6', name: '半日远航', rarity: 'rare', desc: '任意一天活跃超过 6 小时', goal: 6, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 6 },
        { id: 'daily_10', name: '星夜长谈', rarity: 'epic', desc: '任意一天活跃超过 10 小时', goal: 10, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 10 },
        { id: 'days_7', name: '七日留声', rarity: 'common', desc: '累计活跃 7 天', goal: 7, unit: 'd', progress: (e) => e.length, check: (e) => e.length >= 7 },
        { id: 'days_14', name: '双周档案', rarity: 'common', desc: '累计活跃 14 天', goal: 14, unit: 'd', progress: (e) => e.length, check: (e) => e.length >= 14 },
        { id: 'days_30', name: '细水长流', rarity: 'rare', desc: '累计活跃 30 天', goal: 30, unit: 'd', progress: (e) => e.length, check: (e) => e.length >= 30 },
        { id: 'days_60', name: '两月灯塔', rarity: 'epic', desc: '累计活跃 60 天', goal: 60, unit: 'd', progress: (e) => e.length, check: (e) => e.length >= 60 },
        { id: 'streak_3', name: '三日小径', rarity: 'common', desc: '连续 3 天每天超过 30 分钟', goal: 3, unit: 'd', progress: (e) => getLongestStreak(e, 0.5), check: (e) => hasConsecutiveDays(e, 3, 0.5) },
        { id: 'streak_5', name: '无限续杯', rarity: 'rare', desc: '连续 5 天每天超过 1 小时', goal: 5, unit: 'd', progress: (e) => getLongestStreak(e, 1), check: (e) => hasConsecutiveDays(e, 5, 1) },
        { id: 'streak_14', name: '命运羁绊', rarity: 'epic', desc: '连续 14 天每天超过 1 小时', goal: 14, unit: 'd', progress: (e) => getLongestStreak(e, 1), check: (e) => hasConsecutiveDays(e, 14, 1) },
        { id: 'week_5', name: '本周暖炉', rarity: 'common', desc: '任意自然周累计超过 5 小时', goal: 5, unit: 'h', progress: (e) => getBestWeekHours(e), check: (e) => getBestWeekHours(e) >= 5 },
        { id: 'week_15', name: '周记编纂者', rarity: 'rare', desc: '任意自然周累计超过 15 小时', goal: 15, unit: 'h', progress: (e) => getBestWeekHours(e), check: (e) => getBestWeekHours(e) >= 15 },
        { id: 'month_20', name: '月光书页', rarity: 'rare', desc: '任意月份累计超过 20 小时', goal: 20, unit: 'h', progress: (e) => getBestMonthHours(e), check: (e) => getBestMonthHours(e) >= 20 },
        { id: 'month_50', name: '满月编年', rarity: 'epic', desc: '任意月份累计超过 50 小时', goal: 50, unit: 'h', progress: (e) => getBestMonthHours(e), check: (e) => getBestMonthHours(e) >= 50 },
        { id: 'weekday_all', name: '七曜日巡礼', rarity: 'rare', desc: '七个星期几都留下过活跃记录', goal: 7, unit: 'w', progress: (e) => new Set(e.map(i => i.day)).size, check: (e) => new Set(e.map(i => i.day)).size >= 7 },
        { id: 'weekend_glow', name: '周末花窗', rarity: 'common', desc: '周末累计活跃超过 8 小时', goal: 8, unit: 'h', progress: (e) => getWeekendHours(e), check: (e) => getWeekendHours(e) >= 8 },
        { id: 'balance_10', name: '均衡脚步', rarity: 'rare', desc: '累计 10 天活跃时长在 30 分钟到 3 小时之间', goal: 10, unit: 'd', progress: (e) => e.filter(i => i.hours >= 0.5 && i.hours <= 3).length, check: (e) => e.filter(i => i.hours >= 0.5 && i.hours <= 3).length >= 10 },
        { id: 'total_2000', name: '奇点长卷', rarity: 'legendary', desc: '累计时长达到 2000 小时', goal: 2000, unit: 'h', progress: (e,total) => total, check: (e,total) => total >= 2000 },
        { id: 'daily_2', name: '双杯续谈', rarity: 'common', desc: '今日或任意一天活跃超过 2 小时', goal: 2, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 2 },
        { id: 'daily_4', name: '四幕回廊', rarity: 'rare', desc: '今日或任意一天活跃超过 4 小时', goal: 4, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 4 },
        { id: 'daily_8', name: '整夜星图', rarity: 'epic', desc: '今日或任意一天活跃超过 8 小时', goal: 8, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 8 },
        { id: 'daily_12', name: '长谈纪念', rarity: 'epic', desc: '任意一天活跃超过 12 小时', goal: 12, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 12 },
        { id: 'daily_16', name: '星河远航', rarity: 'legendary', desc: '任意一天活跃超过 16 小时', goal: 16, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 16 },
        { id: 'streak_7_1h', name: '七日暖灯', rarity: 'rare', desc: '连续 7 天每天超过 1 小时', goal: 7, unit: 'd', progress: (e) => getLongestStreak(e, 1), check: (e) => hasConsecutiveDays(e, 7, 1) },
        { id: 'streak_7_2h', name: '七日长谈', rarity: 'epic', desc: '连续 7 天每天超过 2 小时', goal: 7, unit: 'd', progress: (e) => getLongestStreak(e, 2), check: (e) => hasConsecutiveDays(e, 7, 2) },
        { id: 'streak_30', name: '三十日灯塔', rarity: 'legendary', desc: '连续 30 天每天超过 30 分钟', goal: 30, unit: 'd', progress: (e) => getLongestStreak(e, 0.5), check: (e) => hasConsecutiveDays(e, 30, 0.5) },
        { id: 'streak_60', name: '双月星桥', rarity: 'legendary', desc: '连续 60 天每天超过 30 分钟', goal: 60, unit: 'd', progress: (e) => getLongestStreak(e, 0.5), check: (e) => hasConsecutiveDays(e, 60, 0.5) },
        { id: 'streak_100', name: '百日编年', rarity: 'legendary', desc: '连续 100 天每天超过 30 分钟', goal: 100, unit: 'd', progress: (e) => getLongestStreak(e, 0.5), check: (e) => hasConsecutiveDays(e, 100, 0.5) },
        { id: 'week_10', name: '周间小章', rarity: 'common', desc: '本周或任意自然周累计超过 10 小时', goal: 10, unit: 'h', progress: (e) => getBestWeekHours(e), check: (e) => getBestWeekHours(e) >= 10 },
        { id: 'week_20', name: '周记长卷', rarity: 'rare', desc: '本周或任意自然周累计超过 20 小时', goal: 20, unit: 'h', progress: (e) => getBestWeekHours(e), check: (e) => getBestWeekHours(e) >= 20 },
        { id: 'week_40', name: '一周星潮', rarity: 'epic', desc: '本周或任意自然周累计超过 40 小时', goal: 40, unit: 'h', progress: (e) => getBestWeekHours(e), check: (e) => getBestWeekHours(e) >= 40 },
        { id: 'month_30', name: '月章渐满', rarity: 'rare', desc: '任意月份累计超过 30 小时', goal: 30, unit: 'h', progress: (e) => getBestMonthHours(e), check: (e) => getBestMonthHours(e) >= 30 },
        { id: 'month_60', name: '满月灯会', rarity: 'epic', desc: '任意月份累计超过 60 小时', goal: 60, unit: 'h', progress: (e) => getBestMonthHours(e), check: (e) => getBestMonthHours(e) >= 60 },
        { id: 'month_100', name: '月冠编年', rarity: 'legendary', desc: '任意月份累计超过 100 小时', goal: 100, unit: 'h', progress: (e) => getBestMonthHours(e), check: (e) => getBestMonthHours(e) >= 100 },
        { id: 'first_dashboard', name: '档案初启', rarity: 'common', desc: '第一次打开统计面板', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.dashboardOpen || 0, check: (e,t,u,c,m) => (m.eventCounts.dashboardOpen || 0) >= 1 },
        { id: 'first_export', name: '备份书签', rarity: 'common', desc: '第一次导出数据', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.export || 0, check: (e,t,u,c,m) => (m.eventCounts.export || 0) >= 1 },
        { id: 'first_import', name: '档案归位', rarity: 'common', desc: '第一次导入数据', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.import || 0, check: (e,t,u,c,m) => (m.eventCounts.import || 0) >= 1 },
        { id: 'daily_goal_first', name: '今日目标达成', rarity: 'rare', desc: '第一次达成每日目标', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.dailyGoal || 0, check: (e,t,u,c,m) => (m.eventCounts.dailyGoal || 0) >= 1 },
        { id: 'record_break_first', name: '新纪录火花', rarity: 'rare', desc: '第一次超过历史最高日', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.recordBreak || 0, check: (e,t,u,c,m) => (m.eventCounts.recordBreak || 0) >= 1 },
        { id: 'best_day_badge', name: '单日高光徽章', rarity: 'rare', desc: '拥有一枚单日最高纪录', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.records.bestDayMs > 0 ? 1 : 0, check: (e,t,u,c,m) => m.records.bestDayMs > 0 },
        { id: 'longest_streak_badge', name: '最长连续徽章', rarity: 'rare', desc: '拥有一段连续活跃记录', goal: 3, unit: 'd', progress: (e,t,u,c,m) => m.records.longestStreak || getLongestStreak(e, 0.5), check: (e,t,u,c,m) => (m.records.longestStreak || getLongestStreak(e, 0.5)) >= 3 },
        { id: 'favorite_month_badge', name: '最活跃月份徽章', rarity: 'rare', desc: '形成一个最活跃月份', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.records.favoriteMonth ? 1 : 0, check: (e,t,u,c,m) => !!m.records.favoriteMonth },
        { id: 'favorite_weekday_badge', name: '最活跃星期徽章', rarity: 'rare', desc: '形成一个最活跃星期', goal: 1, unit: 'count', progress: (e,t,u,c,m) => m.records.favoriteWeekday !== '' ? 1 : 0, check: (e,t,u,c,m) => m.records.favoriteWeekday !== '' },
        { id: 'late_night_badge', name: '深夜星窗', rarity: 'epic', desc: '深夜时段累计记录超过 2 小时', goal: 2, unit: 'h', progress: (e,t,u,c,m) => (m.records.lateNightMs || 0) / 3600000, check: (e,t,u,c,m) => (m.records.lateNightMs || 0) >= 7200000 },
        { id: 'morning_badge', name: '清晨晨星', rarity: 'rare', desc: '清晨时段累计记录超过 2 小时', goal: 2, unit: 'h', progress: (e,t,u,c,m) => (m.records.morningMs || 0) / 3600000, check: (e,t,u,c,m) => (m.records.morningMs || 0) >= 7200000 },
        { id: 'weekday_steady', name: '工作日织光者', rarity: 'rare', desc: '工作日累计活跃超过 20 小时', goal: 20, unit: 'h', progress: (e) => getWeekdayHours(e), check: (e) => getWeekdayHours(e) >= 20 },
        { id: 'month_full_attend', name: '月度全勤纪念', rarity: 'legendary', desc: '任意月份活跃 28 天', goal: 28, unit: 'd', progress: (e) => getCurrentMonthActiveDays(e), check: (e) => getCurrentMonthActiveDays(e) >= 28 },
        { id: 'gentle_longterm', name: '低强度长伴', rarity: 'rare', desc: '累计 20 天温和活跃 30 分钟到 3 小时', goal: 20, unit: 'd', progress: (e) => getGentleDays(e), check: (e) => getGentleDays(e) >= 20 },
        { id: 'burst_glow', name: '灵感爆发', rarity: 'epic', desc: '任意一天活跃超过 12 小时', goal: 12, unit: 'h', progress: (e) => getBestDailyHours(e), check: (e) => getBestDailyHours(e) >= 12 },
        { id: 'reunion_badge', name: '重逢纪念', rarity: 'common', desc: '隔了一段时间再次留下记录，一枚温柔纪念。', goal: 1, unit: 'count', progress: (e) => e.length >= 2 ? 1 : 0, check: (e) => e.length >= 2 },
        { id: 'record_chain', name: '纪录升级', rarity: 'epic', desc: '刷新历史最高日 3 次', goal: 3, unit: 'count', progress: (e,t,u,c,m) => m.eventCounts.recordBreak || 0, check: (e,t,u,c,m) => (m.eventCounts.recordBreak || 0) >= 3 },
        { id: 'festival_badge', name: '节日来信', rarity: 'rare', desc: '在节日月份留下活跃记录', goal: 1, unit: 'count', progress: (e) => e.some(i => /-(01|02|10|12)-/.test(i.date)) ? 1 : 0, check: (e) => e.some(i => /-(01|02|10|12)-/.test(i.date)) },
        { id: 'month_badge', name: '本月纪念徽章', rarity: 'common', desc: '本月留下活跃记录', goal: 1, unit: 'count', progress: (e) => e.some(i => i.date.startsWith(getCurrentMonthKey())) ? 1 : 0, check: (e) => e.some(i => i.date.startsWith(getCurrentMonthKey())) },
        { id: 'year_summary', name: '年度卷轴', rarity: 'legendary', desc: '一年内累计活跃 100 天', goal: 100, unit: 'd', progress: (e) => e.filter(i => i.date.startsWith(String(new Date().getFullYear()))).length, check: (e) => e.filter(i => i.date.startsWith(String(new Date().getFullYear()))).length >= 100 },
        { id: 'collector_12', name: '徽章收藏家', rarity: 'epic', desc: '解锁 12 个成就', goal: 12, unit: 'ach', progress: (e,total,usage,unlocked) => unlocked, check: (e,total,usage,unlocked) => unlocked >= 12 },
        { id: 'collector_30', name: '星章收藏家', rarity: 'legendary', desc: '解锁 30 个成就', goal: 30, unit: 'ach', progress: (e,total,usage,unlocked) => unlocked, check: (e,total,usage,unlocked) => unlocked >= 30 }
    ]
};

const THEME_OPTIONS = [
    { id: 'tavern', name: '暖木酒馆', series: '基础系列', rarity: 'common', desc: '木纹、烛光、冒险档案', unlock: '默认持有', swatches: ['#f7d58b', '#a66a3f', '#27313f'] },
    { id: 'notebook', name: '奶油手账', series: '记录系列', rarity: 'common', desc: '纸张、便签、浅色记录', unlock: '默认持有', swatches: ['#fff7df', '#2ab3c0', '#f9bc73'] },
    { id: 'garden', name: '温室花园', series: '自然系列', rarity: 'rare', desc: '绿叶、浅纸、柔和收藏', unlock: '累计 10 小时纪念', swatches: ['#f4fbef', '#4f8f68', '#d68f3c'] },
    { id: 'arcade', name: '像素街机', series: '霓虹系列', rarity: 'rare', desc: '高对比、霓虹、游戏面板', unlock: '解锁任意 8 个成就纪念', swatches: ['#16121f', '#ff5c8a', '#ffd166'] },
    { id: 'midnight', name: '星舰夜航', series: '星际系列', rarity: 'epic', desc: '深夜、蓝紫、安静发光', unlock: '累计 50 小时纪念', swatches: ['#111827', '#7aa2f7', '#bb9af7'] },
    { id: 'royal', name: '蓝金档案', series: '典藏系列', rarity: 'epic', desc: '深蓝、金线、典藏感', unlock: '解锁任意 15 个成就纪念', swatches: ['#102033', '#e7b85c', '#dce8f7'] },
    { id: 'aurora', name: '极光秘匣', series: '限定系列', rarity: 'legendary', desc: '极光渐层、冷色辉光、稀有收藏', unlock: '累计 100 小时纪念', swatches: ['#10243d', '#63e6be', '#c084fc'] },
    { id: 'obsidian', name: '黑曜剧场', series: '限定系列', rarity: 'legendary', desc: '黑曜舞台、红金幕布、强烈戏剧感', unlock: '收藏 30 枚成就纪念', swatches: ['#121013', '#d9463e', '#f0c36a'] }
];

const THEME_RARITY_LABELS = {
    common: '普通',
    rare: '稀有',
    epic: '史诗',
    legendary: '传说'
};

const REWARD_CONFIG = {
    equipment: [
        { id: 'quill', rarity: 'common', xpBonus: 0.1, loadout: 'weapon', slot: '武器', name: '记忆羽笔', unlock: '解锁 5 个成就', effect: '角色页显示羽笔标记' },
        { id: 'cloak', rarity: 'common', xpBonus: 0.1, loadout: 'cloak', slot: '披风', name: '星屑披风', unlock: '累计 100 小时', effect: '角色页显示星屑披风' },
        { id: 'badge', rarity: 'common', xpBonus: 0.1, loadout: 'badge', slot: '徽章', name: '暖灯徽章', unlock: '连续 7 天活跃', effect: '身份牌显示暖灯徽记' },
        { id: 'charm', rarity: 'common', xpBonus: 0.1, loadout: 'charm', slot: '饰品', name: '月光书签', unlock: '任意月份 30 小时', effect: '今日状态显示书签装饰' }
    ],
    companions: [
        { id: 'muse', rarity: 'common', xpBonus: 0.1, name: '灵感伙伴', unlock: '累计 30 天活跃', line: '灵感伙伴正在旁边翻找新的句子。' },
        { id: 'archive_cat', rarity: 'common', xpBonus: 0.1, name: '档案守护者', unlock: '解锁 12 个成就', line: '档案守护者替你把今日记录夹进册页。' },
        { id: 'star_mount', rarity: 'common', xpBonus: 0.1, name: '星轨坐骑', unlock: '累计 500 小时', line: '星轨坐骑停在门口，准备载着记录驶向下一页。' }
    ],
    quests: [
        { id: 'daily_30m', name: '每日任务', desc: '今日活跃 30 分钟', goal: 0.5, unit: 'h', progress: (entries) => getTodayHours(entries), reward: 10 },
        { id: 'weekly_7h', name: '每周任务', desc: '本周累计 7 小时', goal: 7, unit: 'h', progress: (entries) => getCurrentWeekHours(entries), reward: 30 },
        { id: 'monthly_20d', name: '月度任务', desc: '本月活跃 20 天', goal: 20, unit: 'd', progress: (entries) => getCurrentMonthActiveDays(entries), reward: 80 },
        { id: 'boss_week', name: '本周 Boss', desc: '本周累计时长造成伤害', goal: 20, unit: 'h', progress: (entries) => getCurrentWeekHours(entries), reward: 120 },
        { id: 'world_boss', name: '世界 Boss', desc: '本月累计时长推进进度', goal: 60, unit: 'h', progress: (entries) => getCurrentMonthHours(entries), reward: 200 }
    ]
};

// 适配 ST 主题的 CSS (使用透明度叠加，适应亮/暗色)
const DASHBOARD_CSS = `
#st-dashboard-container {
    --accent: var(--SmartThemeQuoteColor, #7aa2f7); 
    --gold: #e0af68; --green: #9ece6a;
    --panel-bg: var(--SmartThemeBlurTintColor, rgba(20, 20, 25, 0.9));
    --neo-shadow: rgba(0,0,0,0.35);
    font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
    color: var(--SmartThemeBodyColor, #a9b1d6);
    padding: 10px;
    height: 100%; overflow-y: auto;
}
#st-dashboard-container.st-theme-notebook { --accent:#2ab3c0; --gold:#f9bc73; --green:#80b895; --panel-bg:#fcfdfe; --neo-shadow:#1d1d1d; color:#1d1d1d; }
#st-dashboard-container.st-theme-arcade { --accent:#ff5c8a; --gold:#ffd166; --green:#06d6a0; --panel-bg:#15131f; --neo-shadow:#050505; }
#st-dashboard-container.st-theme-midnight { --accent:#7aa2f7; --gold:#bb9af7; --green:#9ece6a; --panel-bg:#1a1b26; --neo-shadow:#000; }
#st-dashboard-container.st-theme-garden { --accent:#4a825f; --gold:#d68f3c; --green:#80b895; --panel-bg:#f7fbf4; --neo-shadow:#2f3b2f; color:#1d1d1d; }
#st-dashboard-container * { box-sizing: border-box; }
#st-dashboard-container h1, #st-dashboard-container h2, #st-dashboard-container h3 { color: var(--SmartThemeBodyColor, #fff); margin: 0; }
#st-dashboard-container h2 { margin-bottom: 15px; border-left: 4px solid var(--gold); padding-left: 10px; font-size: 1.2rem; margin-top: 30px; }

/* 导航 */
.st-dash-nav { display: flex; justify-content: center; margin-bottom: 20px; background: rgba(0,0,0,0.2); border-radius: 12px; padding: 5px; }
.st-dash-nav-item { flex: 1; text-align: center; padding: 10px; cursor: pointer; opacity: 0.6; transition: all 0.3s; border-radius: 8px; }
.st-dash-nav-item.active { opacity: 1; color: var(--SmartThemeBodyColor); background: rgba(127,127,127,0.2); font-weight: bold; }
.st-theme-notebook .st-dash-nav-item.active, .st-theme-garden .st-dash-nav-item.active { color:#1d1d1d; }
.st-theme-chip { border:2px solid #1d1d1d; border-radius:10px; padding:7px 10px; cursor:pointer; font-weight:800; box-shadow:3px 3px 0 var(--neo-shadow); background:var(--panel-bg); color:inherit; }
.st-theme-chip.active { background:var(--gold); color:#1d1d1d; }

/* 页面切换 */
.st-dash-page { display: none; animation: stFadeIn 0.4s ease; }
.st-dash-page.active { display: block; }
@keyframes stFadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }

/* RPG 卡片 */
.st-char-card {
    background: linear-gradient(135deg, rgba(0,0,0,0.2) 0%, rgba(0,0,0,0.4) 100%);
    border-radius: 16px; padding: 20px; border: 1px solid var(--SmartThemeBorderColor, #414868);
    box-shadow: 0 10px 30px rgba(0,0,0,0.1); margin-bottom: 25px; position: relative; overflow: hidden;
}
.st-char-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
.st-level-circle {
    width: 60px; height: 60px; border-radius: 50%;
    background: rgba(0,0,0,0.3); border: 3px solid var(--gold);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    font-weight: bold; color: var(--gold);
}
.st-main-stat { font-size: 2.5rem; color: var(--SmartThemeBodyColor); font-weight: bold; }
.st-exp-bar { height: 10px; background: rgba(0,0,0,0.3); border-radius: 5px; overflow: hidden; margin: 20px 0 10px 0; border: 1px solid var(--SmartThemeBorderColor); }
.st-exp-fill { height: 100%; background: linear-gradient(90deg, var(--gold), #ffbf00); width: 0%; transition: width 1s; }

/* 统计网格 */
.st-grid-stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 15px; margin-bottom: 20px; }
.st-stat-card { background: rgba(0,0,0,0.1); padding: 15px; border-radius: 16px; text-align: center; border: 1px solid var(--SmartThemeBorderColor); }
.st-neo-card { background: var(--panel-bg); border:2px solid #1d1d1d; border-radius:15px; padding:14px; box-shadow:4px 4px 0 var(--neo-shadow); margin-bottom:14px; }
.st-neo-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:12px; }
.st-stat-val { font-size: 1.2rem; font-weight: bold; color: var(--accent); margin-bottom: 5px; }
.st-stat-label { font-size: 0.8rem; opacity: 0.7; }
.st-trend-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 20px; }
.st-trend-card { background: rgba(0,0,0,0.1); border: 1px solid var(--SmartThemeBorderColor); border-radius: 12px; padding: 12px; }
.st-trend-title { font-weight: bold; color: var(--SmartThemeBodyColor); margin-bottom: 8px; }
.st-trend-line { display: flex; justify-content: space-between; gap: 10px; font-size: 0.85rem; padding: 4px 0; border-top: 1px solid rgba(127,127,127,0.15); }
.st-trend-line span:first-child { opacity: 0.7; }
.st-heatmap-wrap { background: rgba(0,0,0,0.1); border: 1px solid var(--SmartThemeBorderColor); border-radius: 16px; padding: 12px; margin-bottom: 20px; overflow-x: auto; }
.st-heatmap { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 12px); grid-auto-columns: 12px; gap: 4px; align-items: center; width: max-content; min-width: 100%; }
.st-heat-cell { width: 12px; height: 12px; border-radius: 3px; background: rgba(127,127,127,0.18); border: 1px solid rgba(127,127,127,0.12); }
.st-heat-cell.level-1 { background: rgba(158, 206, 106, 0.30); }
.st-heat-cell.level-2 { background: rgba(158, 206, 106, 0.50); }
.st-heat-cell.level-3 { background: rgba(158, 206, 106, 0.72); }
.st-heat-cell.level-4 { background: rgba(158, 206, 106, 0.95); }
.st-heat-legend { display: flex; align-items: center; justify-content: flex-end; gap: 5px; margin-top: 10px; font-size: 0.75rem; opacity: 0.75; }

/* 表格 */
.st-table-wrapper { overflow-x: auto; background: rgba(0,0,0,0.1); border-radius: 16px; margin-bottom: 20px; border: 1px solid var(--SmartThemeBorderColor); }
.st-table { width: 100%; border-collapse: collapse; min-width: 300px; }
.st-table th, .st-table td { padding: 12px; text-align: left; border-bottom: 1px solid var(--SmartThemeBorderColor); color: var(--SmartThemeBodyColor); }
.st-table th { background: rgba(0,0,0,0.2); color: var(--accent); font-size: 0.9rem; }

/* 指南 */
.st-guide-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
.st-guide-item { background: rgba(0,0,0,0.1); padding: 15px; border-radius: 12px; border: 1px solid var(--SmartThemeBorderColor); }
.st-guide-item.unlocked { background: linear-gradient(145deg, rgba(0,0,0,0.2), rgba(0,0,0,0.3)); border: 1px solid var(--gold); }
.st-guide-header { display: flex; justify-content: space-between; margin-bottom: 8px; font-weight: bold; font-size: 0.9rem; color: var(--SmartThemeBodyColor); }
.st-guide-desc { font-size: 0.8rem; opacity: 0.7; line-height: 1.4; }
.st-rarity { display: inline-flex; align-items: center; padding: 2px 6px; border-radius: 999px; font-size: 0.7rem; margin-top: 8px; background: rgba(127,127,127,0.18); }
.st-rarity.common { color: var(--SmartThemeBodyColor); }
.st-rarity.rare { color: #7aa2f7; }
.st-rarity.epic { color: #bb9af7; }
.st-rarity.legendary { color: #e0af68; }
.st-progress { height: 6px; background: rgba(0,0,0,0.25); border-radius: 999px; overflow: hidden; margin-top: 10px; border: 1px solid rgba(127,127,127,0.2); }
.st-progress-fill { height: 100%; background: linear-gradient(90deg, var(--accent), var(--gold)); width: 0%; }
.st-progress-text { margin-top: 5px; font-size: 0.75rem; opacity: 0.7; text-align: right; }
.st-unlock-summary { display: flex; justify-content: space-between; gap: 12px; align-items: center; background: rgba(0,0,0,0.1); border: 1px solid var(--SmartThemeBorderColor); border-radius: 12px; padding: 12px; margin-bottom: 15px; }

/* 移动端适配 */
@media (max-width: 768px) {
    .st-grid-stats { grid-template-columns: 1fr; }
    .st-trend-grid { grid-template-columns: 1fr; }
    .st-main-stat { font-size: 2rem; }
}

/* v4.1.1 panel redesign: distinct shell, tabs, theme surfaces */
#st-dashboard-modal-overlay { background: rgba(6, 8, 14, 0.58) !important; backdrop-filter: blur(5px) saturate(1.05) !important; }
#st-dashboard-modal-content {
    --st-paper: #fff8e7;
    --st-paper-2: #f0dec3;
    --st-ink: #1d1d1d;
    --st-muted: #665d50;
    --st-line: #1d1d1d;
    --st-primary: #c97b42;
    --st-primary-2: #f7d58b;
    --st-good: #6f9f73;
    --st-heat-1: #d9e7c8;
    --st-heat-2: #a9c989;
    --st-heat-3: #79aa5b;
    --st-heat-4: #4f873e;
    --st-danger: #dc5f56;
    --st-shadow: #1d1d1d;
    --st-soft: rgba(29, 29, 29, 0.08);
    background:
        radial-gradient(circle at 14% 0%, rgba(247, 213, 139, 0.45), transparent 28%),
        linear-gradient(135deg, var(--st-paper), var(--st-paper-2)) !important;
    color: var(--st-ink) !important;
    border: 3px solid var(--st-line) !important;
    border-radius: 22px !important;
    box-shadow: 0 0 0 8px rgba(255,255,255,0.18), 10px 12px 0 var(--st-shadow), 0 24px 60px rgba(0,0,0,0.45) !important;
    max-width: 960px !important;
    width: min(94vw, 960px) !important;
    height: min(86vh, 820px) !important;
    margin: 4vh auto !important;
    overflow: hidden !important;
}
#st-dashboard-modal-content.st-modal-theme-notebook { --st-paper:#fffaf0; --st-paper-2:#f1eadb; --st-primary:#2ab3c0; --st-primary-2:#f9bc73; --st-good:#80b895; --st-heat-1:#d8eee7; --st-heat-2:#a8d7cb; --st-heat-3:#70bba9; --st-heat-4:#2ab3c0; --st-muted:#5f5f5f; }
#st-dashboard-modal-content.st-modal-theme-arcade { --st-paper:#211a31; --st-paper-2:#0f0d18; --st-ink:#fffaff; --st-muted:#d4c9e8; --st-line:#050505; --st-primary:#ff5c8a; --st-primary-2:#ffd166; --st-good:#06d6a0; --st-heat-1:#31384a; --st-heat-2:#315f74; --st-heat-3:#1b9d92; --st-heat-4:#06d6a0; --st-shadow:#050505; --st-soft:rgba(255,255,255,0.12); }
#st-dashboard-modal-content.st-modal-theme-midnight { --st-paper:#1d2a42; --st-paper-2:#0f1626; --st-ink:#f6fbff; --st-muted:#cad6ea; --st-line:#070b12; --st-primary:#7aa2f7; --st-primary-2:#bb9af7; --st-good:#9ece6a; --st-heat-1:#273650; --st-heat-2:#395779; --st-heat-3:#6386d2; --st-heat-4:#9ece6a; --st-shadow:#05070b; --st-soft:rgba(255,255,255,0.12); }
#st-dashboard-modal-content.st-modal-theme-garden { --st-paper:#f4fbef; --st-paper-2:#dfead8; --st-primary:#4f8f68; --st-primary-2:#d68f3c; --st-good:#6aa36f; --st-heat-1:#dcebd2; --st-heat-2:#b6d1a6; --st-heat-3:#85b474; --st-heat-4:#4f8f68; --st-muted:#53624f; }
#st-dashboard-modal-content.st-modal-theme-royal { --st-paper:#162b45; --st-paper-2:#07121f; --st-ink:#f7fbff; --st-muted:#d0deef; --st-line:#02060a; --st-primary:#e7b85c; --st-primary-2:#78a7d8; --st-good:#87d4b0; --st-heat-1:#1e3957; --st-heat-2:#385d82; --st-heat-3:#6d97bf; --st-heat-4:#e7b85c; --st-shadow:#02060a; --st-soft:rgba(255,255,255,0.12); }
#st-dashboard-modal-content.st-modal-theme-aurora { --st-paper:#153153; --st-paper-2:#071828; --st-ink:#f6fffd; --st-muted:#cce9ed; --st-line:#020a12; --st-primary:#63e6be; --st-primary-2:#c084fc; --st-good:#5eead4; --st-heat-1:#173b4b; --st-heat-2:#1f6570; --st-heat-3:#3bb89e; --st-heat-4:#c084fc; --st-shadow:#020a12; --st-soft:rgba(255,255,255,0.12); }
#st-dashboard-modal-content.st-modal-theme-obsidian { --st-paper:#231719; --st-paper-2:#090708; --st-ink:#fff8ef; --st-muted:#efcdbb; --st-line:#030202; --st-primary:#d9463e; --st-primary-2:#f0c36a; --st-good:#ef9f76; --st-heat-1:#392023; --st-heat-2:#6f2b2d; --st-heat-3:#b83b38; --st-heat-4:#f0c36a; --st-shadow:#030202; --st-soft:rgba(255,255,255,0.12); }
#st-dashboard-modal-header {
    min-height: 74px !important;
    padding: 16px 20px !important;
    border-bottom: 3px solid var(--st-line) !important;
    background: var(--st-paper) !important;
    color: var(--st-ink) !important;
    border-radius: 0 !important;
}
#st-dashboard-modal-header h3 {
    color: var(--st-ink) !important;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 1.25rem;
    font-weight: 900;
}
#st-dashboard-modal-header h3::before {
    content: "";
    width: 42px;
    height: 42px;
    border: 3px solid var(--st-line);
    border-radius: 12px;
    background: linear-gradient(135deg, var(--st-primary-2), var(--st-primary));
    box-shadow: 4px 4px 0 var(--st-shadow);
}
#st-dashboard-modal-close {
    width: 40px;
    height: 40px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 3px solid var(--st-line);
    border-radius: 10px;
    background: var(--st-primary-2);
    color: var(--st-ink);
    box-shadow: 3px 3px 0 var(--st-shadow);
    opacity: 1 !important;
    line-height: 1;
}
#st-dashboard-modal-body { background: var(--st-paper-2) !important; color: var(--st-ink) !important; }
#st-dashboard-container {
    color: var(--st-ink) !important;
    padding: 18px !important;
    background:
        linear-gradient(90deg, rgba(0,0,0,0.035) 1px, transparent 1px),
        linear-gradient(rgba(0,0,0,0.035) 1px, transparent 1px),
        var(--st-paper-2) !important;
    background-size: 22px 22px;
}
#st-dashboard-container h1, #st-dashboard-container h2, #st-dashboard-container h3 { color: var(--st-ink) !important; letter-spacing: 0; }
#st-dashboard-container h2 {
    border-left: 0 !important;
    margin: 24px 0 12px 0 !important;
    padding: 0 !important;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 1rem !important;
    font-weight: 900;
}
.st-dash-nav {
    position: sticky;
    top: 0;
    z-index: 5;
    display: grid !important;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    margin: 0 0 18px 0 !important;
    padding: 8px !important;
    background: var(--st-paper) !important;
    border: 3px solid var(--st-line);
    border-radius: 16px !important;
    box-shadow: 5px 5px 0 var(--st-shadow);
}
.st-dash-nav-item {
    min-height: 42px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 8px 10px !important;
    opacity: 1 !important;
    border: 2px solid transparent;
    border-radius: 10px !important;
    color: var(--st-ink) !important;
    font-weight: 900;
    font-size: 0.88rem;
}
.st-dash-nav-item.active {
    background: var(--st-primary-2) !important;
    border-color: var(--st-line);
    color: var(--st-ink) !important;
    box-shadow: 3px 3px 0 var(--st-shadow);
    transform: translate(-1px, -1px);
}
.st-char-card {
    background:
        linear-gradient(135deg, rgba(255,255,255,0.28), transparent 28%),
        var(--st-paper) !important;
    border: 3px solid var(--st-line) !important;
    border-radius: 18px !important;
    padding: 22px !important;
    box-shadow: 7px 7px 0 var(--st-shadow) !important;
    color: var(--st-ink) !important;
}
.st-char-card::after {
    content: "";
    position: absolute;
    right: -26px;
    top: -26px;
    width: 120px;
    height: 120px;
    border: 3px solid var(--st-line);
    border-radius: 30px;
    background: var(--st-primary-2);
    transform: rotate(14deg);
    opacity: 0.65;
}
.st-char-card > * { position: relative; z-index: 1; }
.st-level-circle {
    border-radius: 14px !important;
    background: var(--st-primary) !important;
    color: var(--st-ink) !important;
    border: 3px solid var(--st-line) !important;
    box-shadow: 4px 4px 0 var(--st-shadow);
}
.st-main-stat { color: var(--st-ink) !important; line-height: 1; }
.st-exp-bar, .st-progress {
    background: var(--st-soft) !important;
    border: 2px solid var(--st-line) !important;
    border-radius: 999px !important;
}
.st-exp-fill, .st-progress-fill { background: linear-gradient(90deg, var(--st-primary), var(--st-primary-2)) !important; }
.st-grid-stats, .st-trend-grid { gap: 12px !important; }
.st-stat-card, .st-trend-card, .st-heatmap-wrap, .st-table-wrapper, .st-unlock-summary, .st-chart-box {
    background: var(--st-paper) !important;
    border: 3px solid var(--st-line) !important;
    border-radius: 16px !important;
    box-shadow: 5px 5px 0 var(--st-shadow);
    color: var(--st-ink) !important;
}
.st-stat-val { color: var(--st-primary) !important; font-weight: 900 !important; }
.st-stat-label, .st-guide-desc, .st-progress-text, .st-trend-line span:first-child { color: var(--st-muted) !important; opacity: 1 !important; }
.st-trend-title, .st-guide-header { color: var(--st-ink) !important; font-weight: 900 !important; }
.st-trend-line { border-top: 2px dashed rgba(0,0,0,0.18) !important; }
.st-neo-grid { grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)) !important; }
.st-neo-card, .st-guide-item {
    position: relative;
    background: var(--st-paper) !important;
    border: 3px solid var(--st-line) !important;
    border-radius: 16px !important;
    box-shadow: 5px 5px 0 var(--st-shadow) !important;
    color: var(--st-ink) !important;
}
.st-neo-card.unlocked, .st-guide-item.unlocked {
    background: linear-gradient(135deg, rgba(255,255,255,0.22), transparent 34%), var(--st-paper) !important;
    border-color: var(--st-line) !important;
}
.st-neo-card.unlocked::after, .st-guide-item.unlocked::after {
    content: "";
    position: absolute;
    inset: auto 10px 10px auto;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--st-good);
    border: 2px solid var(--st-line);
}
.st-table th, .st-table td { color: var(--st-ink) !important; border-bottom: 2px dashed rgba(0,0,0,0.16) !important; }
.st-table th { background: var(--st-primary-2) !important; color: var(--st-ink) !important; }
.st-heat-cell { border: 2px solid rgba(0,0,0,0.16) !important; background: rgba(0,0,0,0.12) !important; }
.st-heat-cell.level-1 { background: var(--st-heat-1) !important; }
.st-heat-cell.level-2 { background: var(--st-heat-2) !important; }
.st-heat-cell.level-3 { background: var(--st-heat-3) !important; }
.st-heat-cell.level-4 { background: var(--st-heat-4) !important; }
.st-theme-chip {
    flex: 1 1 220px;
    min-height: 154px;
    display: grid;
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr auto;
    align-items: stretch;
    gap: 10px;
    text-align: left;
    border: 3px solid var(--st-line) !important;
    border-radius: 16px !important;
    padding: 12px 14px !important;
    background: var(--st-paper) !important;
    color: var(--st-ink) !important;
    box-shadow: 5px 5px 0 var(--st-shadow) !important;
    position: relative;
    overflow: hidden;
}
.st-theme-chip::before {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(120deg, rgba(255,255,255,0.28), transparent 34%, rgba(255,255,255,0.12));
    pointer-events: none;
    opacity: 0.55;
}
.st-theme-chip.active { background: var(--st-primary-2) !important; transform: translate(-2px, -2px); }
.st-theme-chip.active::after {
    content: "EQUIPPED";
    position: absolute;
    right: 10px;
    bottom: 9px;
    border: 2px solid var(--st-line);
    border-radius: 999px;
    background: var(--st-paper);
    padding: 2px 7px;
    font-size: 0.62rem;
    font-weight: 900;
}
.st-theme-chip[data-rarity="rare"] { --theme-rarity:#4aa3ff; }
.st-theme-chip[data-rarity="epic"] { --theme-rarity:#a56bff; }
.st-theme-chip[data-rarity="legendary"] { --theme-rarity:#f0b94d; }
.st-theme-chip[data-rarity="rare"],
.st-theme-chip[data-rarity="epic"],
.st-theme-chip[data-rarity="legendary"] { border-color: var(--theme-rarity) !important; }
.st-theme-chip[data-rarity="epic"] { box-shadow: 5px 5px 0 var(--st-shadow), 0 0 0 3px rgba(165,107,255,0.18) !important; }
.st-theme-chip[data-rarity="legendary"] { box-shadow: 5px 5px 0 var(--st-shadow), 0 0 18px rgba(240,185,77,0.38) !important; }
.st-theme-chip[data-rarity="legendary"]::before {
    background: linear-gradient(120deg, rgba(255,255,255,0.36), transparent 30%, rgba(240,185,77,0.24), transparent 76%);
    opacity: 0.85;
}
.st-theme-card-top, .st-theme-card-bottom { position: relative; z-index: 1; }
.st-theme-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.st-theme-chip-name { font-weight: 900; font-size: 1rem; }
.st-theme-chip-desc { color: var(--st-muted); font-size: 0.78rem; font-weight: 700; line-height: 1.4; }
.st-theme-meta { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.st-theme-series, .st-theme-rarity, .st-theme-unlock {
    display: inline-flex;
    align-items: center;
    width: fit-content;
    border: 2px solid var(--st-line);
    border-radius: 999px;
    padding: 2px 7px;
    background: var(--st-soft);
    font-size: 0.68rem;
    font-weight: 900;
}
.st-theme-rarity { background: var(--theme-rarity, var(--st-primary-2)); color: var(--st-ink); }
.st-theme-unlock { color: var(--st-muted); border-style: dashed; }
.st-theme-preview {
    position: relative;
    z-index: 1;
    min-height: 54px;
    border: 2px solid var(--st-line);
    border-radius: 12px;
    background: linear-gradient(135deg, var(--preview-a), var(--preview-b));
    box-shadow: inset 0 0 0 3px rgba(255,255,255,0.16);
    overflow: hidden;
}
.st-theme-preview::before {
    content: "";
    position: absolute;
    left: 9px;
    top: 9px;
    width: 34px;
    height: 34px;
    border: 2px solid var(--st-line);
    border-radius: 9px;
    background: var(--preview-c);
}
.st-theme-preview::after {
    content: "";
    position: absolute;
    left: 54px;
    right: 10px;
    top: 12px;
    height: 8px;
    border-radius: 999px;
    background: var(--preview-c);
    box-shadow: 0 17px 0 rgba(255,255,255,0.48);
}
.st-theme-swatches { display: inline-flex; gap: 4px; align-items: center; }
.st-theme-swatch {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid var(--st-line);
}
.st-dash-nav-item i { font-size: 1rem; margin-right: 6px; }
.st-dash-nav-item span { white-space: nowrap; }
.st-character-layout {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.9fr);
    gap: 16px;
    align-items: stretch;
}
.st-hero-card { min-height: 330px; display: flex; flex-direction: column; justify-content: space-between; }
.st-kicker {
    display: inline-flex;
    width: fit-content;
    padding: 3px 8px;
    border: 2px solid var(--st-line);
    border-radius: 999px;
    background: var(--st-primary-2);
    color: var(--st-ink);
    font-size: 0.74rem;
    font-weight: 900;
    margin-bottom: 8px;
}
.st-muted-title { color: var(--st-muted); font-size: 0.82rem; font-weight: 800; margin-bottom: 5px; }
.st-total-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    margin: 22px 0 8px;
}
.st-main-stat span:last-child { font-size: 0.92rem; margin-left: 8px; color: var(--st-muted); }
.st-next-level {
    max-width: 150px;
    padding: 8px 10px;
    border: 2px dashed var(--st-line);
    border-radius: 12px;
    font-size: 0.8rem;
    font-weight: 900;
    text-align: center;
    color: var(--st-muted);
    background: var(--st-soft);
}
.st-exp-caption {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    color: var(--st-muted);
    font-size: 0.78rem;
    font-weight: 800;
}
#st-flavorText {
    margin: 20px 0 0;
    padding-top: 16px;
    border-top: 2px dashed rgba(0,0,0,0.16);
    color: var(--st-muted);
    font-style: italic;
    text-align: center;
    font-size: 0.9rem;
}
.st-loadout-strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    margin-top: 14px;
}
.st-loadout-slot {
    min-height: 62px;
    border: 2px solid var(--st-line);
    border-radius: 12px;
    background: var(--st-soft);
    padding: 8px;
}
.st-loadout-slot b {
    display: block;
    color: var(--st-ink);
    font-size: 0.78rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.st-loadout-slot span {
    display: block;
    margin-bottom: 4px;
    color: var(--st-muted);
    font-size: 0.68rem;
    font-weight: 900;
}
.st-companion-display {
    min-height: 92px;
    border: 2px solid var(--st-line);
    border-radius: 14px;
    background: linear-gradient(135deg, var(--st-soft), transparent);
    padding: 12px 12px 12px 58px;
    position: relative;
}
.st-companion-display::before {
    content: "";
    position: absolute;
    left: 12px;
    top: 14px;
    width: 34px;
    height: 34px;
    border: 2px solid var(--st-line);
    border-radius: 50%;
    background: var(--st-good);
    box-shadow: 3px 3px 0 var(--st-shadow);
}
.st-companion-display b { display: block; color: var(--st-ink); margin-bottom: 6px; }
.st-companion-display span { display: block; color: var(--st-muted); font-size: 0.8rem; font-weight: 750; line-height: 1.45; }
.st-side-stack { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.st-panel-section {
    background: var(--st-paper);
    border: 3px solid var(--st-line);
    border-radius: 18px;
    box-shadow: 5px 5px 0 var(--st-shadow);
    padding: 14px;
    color: var(--st-ink);
    min-width: 0;
}
.st-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
}
.st-section-head span { font-weight: 900; }
.st-section-head small { color: var(--st-muted); font-weight: 800; text-align: right; }
.st-vital-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.st-vital-card {
    min-height: 74px;
    padding: 10px;
    border: 2px solid var(--st-line);
    border-radius: 12px;
    background: var(--st-soft);
    display: flex;
    flex-direction: column;
    justify-content: center;
}
.st-vital-card b { font-size: 1rem; color: var(--st-primary); }
.st-vital-card span { color: var(--st-muted); font-size: 0.75rem; font-weight: 800; margin-top: 4px; }
.st-identity-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.st-identity-grid .st-neo-card { margin: 0 !important; box-shadow: none !important; border-width: 2px !important; border-radius: 12px !important; padding: 10px !important; }
.st-dashboard-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    margin-top: 16px;
}
.st-recent-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.st-recent-grid .st-stat-card { margin: 0; box-shadow: none !important; min-height: 92px; }
.st-compact-chart { height: 210px !important; padding: 10px !important; margin: 0 !important; }
.st-tall-chart { height: 260px !important; padding: 10px !important; margin: 0 !important; }
.st-page-title {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 20px;
    background: var(--st-paper);
    border: 3px solid var(--st-line);
    border-radius: 18px;
    box-shadow: 6px 6px 0 var(--st-shadow);
    padding: 18px;
    margin-bottom: 16px;
}
.st-page-title h2 { margin: 0 !important; font-size: 1.45rem !important; }
.st-page-title p { max-width: 440px; margin: 0; color: var(--st-muted); font-size: 0.88rem; font-weight: 700; line-height: 1.5; }
.st-page-title.compact-title {
    margin-bottom: 0;
    min-height: 164px;
    align-items: center;
}
.st-page-title.compact-title p { display: none; }
.st-index-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 16px;
    margin-bottom: 16px;
}
.st-index-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
}
.st-index-card {
    min-height: 164px;
    border: 3px solid var(--st-line);
    border-radius: 18px;
    background: var(--st-paper);
    color: var(--st-ink);
    box-shadow: 5px 5px 0 var(--st-shadow);
    padding: 16px;
    cursor: pointer;
    text-align: left;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
}
.st-index-card:hover {
    transform: translate(-2px, -2px);
    box-shadow: 7px 7px 0 var(--st-shadow);
}
.st-index-card b { display: block; font-size: 1.05rem; margin-bottom: 8px; }
.st-index-card span { color: var(--st-muted); font-size: 0.82rem; font-weight: 800; line-height: 1.45; }
.st-index-count {
    width: fit-content;
    border: 2px solid var(--st-line);
    border-radius: 999px;
    background: var(--st-primary-2);
    color: var(--st-ink) !important;
    padding: 3px 8px;
    font-size: 0.72rem !important;
    font-weight: 900 !important;
}
.st-subview { display: none; }
.st-subview.active { display: block; }
.st-back-button {
    border: 2px solid var(--st-line);
    border-radius: 999px;
    background: var(--st-primary-2);
    color: var(--st-ink);
    font-size: 0.76rem;
    font-weight: 900;
    padding: 5px 10px;
    cursor: pointer;
    box-shadow: 2px 2px 0 var(--st-shadow);
}
.st-map-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 180px;
    gap: 16px;
    margin-bottom: 16px;
}
.st-map-main .st-heatmap-wrap { box-shadow: none !important; margin-bottom: 0; border-width: 2px !important; }
.st-rule-strip {
    display: grid;
    grid-template-columns: minmax(130px, 0.8fr) minmax(130px, 0.8fr) minmax(220px, 1.4fr);
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
}
.st-rule-strip > div:not(.st-unlock-summary) {
    border: 2px solid var(--st-line);
    border-radius: 12px;
    padding: 10px;
    background: var(--st-soft);
}
.st-rule-strip b, .st-rule-strip span { display: block; }
.st-rule-strip b { font-size: 0.78rem; color: var(--st-muted); }
.st-rule-strip span { font-weight: 900; margin-top: 3px; }
.st-rule-strip .st-unlock-summary { margin: 0 !important; box-shadow: none !important; border-width: 2px !important; }
.st-title-book { max-height: 520px; overflow-y: auto; padding-right: 4px; }
.st-medal-book { max-height: 680px; overflow-y: auto; padding-right: 4px; }
.st-theme-grid { display: flex; gap: 10px; flex-wrap: wrap; }
.st-quest-board .st-neo-card, .st-slot-grid .st-neo-card, .st-companion-grid .st-neo-card { margin-bottom: 0 !important; }
.st-slot-grid {
    display: grid !important;
    grid-template-columns: repeat(4, minmax(180px, 1fr)) !important;
    align-items: start;
}
.st-slot-column {
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.st-slot-column-title {
    border: 2px solid var(--st-line);
    border-radius: 12px;
    background: var(--st-primary-2);
    color: var(--st-ink);
    padding: 8px 10px;
    font-weight: 900;
    box-shadow: 3px 3px 0 var(--st-shadow);
}
.st-slot-grid .st-neo-card::before {
    content: "";
    display: block;
    width: 34px;
    height: 34px;
    border: 2px solid var(--st-line);
    border-radius: 10px;
    background: var(--st-primary-2);
    box-shadow: 3px 3px 0 var(--st-shadow);
    margin-bottom: 10px;
}
.st-card-title-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
}
.st-card-title-row strong {
    color: var(--st-ink);
    font-size: 0.98rem;
    line-height: 1.25;
}
.st-status-badge, .st-reward-badge, .st-need-badge, .st-slot-badge {
    display: inline-flex;
    align-items: center;
    width: fit-content;
    border: 2px solid var(--st-line);
    border-radius: 999px;
    padding: 2px 8px;
    background: var(--st-soft);
    color: var(--st-ink);
    font-size: 0.68rem;
    font-weight: 900;
    white-space: nowrap;
}
.st-status-badge.done { background: var(--st-good); color: var(--st-ink); }
.st-status-badge.todo { background: var(--st-paper-2); color: var(--st-muted); border-style: dashed; }
.st-status-badge.equipped { background: var(--st-primary-2); color: var(--st-ink); }
.st-reward-badge { background: var(--st-primary-2); }
.st-need-badge { background: var(--st-paper-2); }
.st-card-desc {
    color: var(--st-muted);
    font-size: 0.82rem;
    font-weight: 750;
    line-height: 1.48;
    margin: 8px 0 10px;
}
.st-quest-card, .st-title-card, .st-medal-card, .st-slot-card, .st-companion-card {
    min-height: 132px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
}
.st-quest-card.done { border-color: var(--st-good) !important; }
.st-card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 10px;
}
.st-progress-pack { flex: 1; min-width: 0; }
.st-progress-pack .st-progress { margin: 0 !important; }
.st-progress-pack .st-progress-text {
    text-align: left;
    margin-top: 5px;
    color: var(--st-ink) !important;
    font-weight: 900;
}
.st-title-card {
    border-left: 8px solid var(--st-primary) !important;
}
.st-title-card.unlocked { border-left-color: var(--st-good) !important; }
.st-title-card .st-card-desc {
    padding-top: 8px;
    border-top: 2px dashed rgba(0,0,0,0.18);
}
.st-medal-card { overflow: hidden; }
.st-medal-card::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 7px;
    background: var(--medal-color, var(--st-primary));
}
.st-medal-card[data-rarity="common"] { --medal-color:#8d99a6; }
.st-medal-card[data-rarity="rare"] { --medal-color:#4aa3ff; }
.st-medal-card[data-rarity="epic"] { --medal-color:#a56bff; }
.st-medal-card[data-rarity="legendary"] { --medal-color:#f0b94d; }
.st-medal-card .st-rarity {
    color: var(--st-ink) !important;
    background: var(--medal-color, var(--st-primary-2));
    border: 2px solid var(--st-line);
    font-weight: 900;
}
.st-slot-card, .st-companion-card {
    padding-left: 58px !important;
}
.st-slot-card::before, .st-companion-card::before {
    content: "";
    position: absolute;
    left: 14px;
    top: 14px;
    width: 32px;
    height: 32px;
    border: 2px solid var(--st-line);
    border-radius: 10px;
    background: var(--st-primary-2);
    box-shadow: 3px 3px 0 var(--st-shadow);
}
.st-companion-card::before {
    border-radius: 50%;
    background: var(--st-good);
}
.st-equip-button {
    border: 2px solid var(--st-line);
    border-radius: 999px;
    padding: 4px 9px;
    background: var(--st-primary-2);
    color: var(--st-ink);
    font-size: 0.72rem;
    font-weight: 900;
    cursor: pointer;
    box-shadow: 2px 2px 0 var(--st-shadow);
}
.st-equip-button:disabled {
    cursor: default;
    opacity: 0.7;
    box-shadow: none;
}
.st-locked-soft {
    opacity: 0.82;
    filter: saturate(0.78);
}
.st-locked-soft .st-card-title-row strong { color: var(--st-muted); }
@media (max-width: 700px) {
    #st-dashboard-modal-content { width: 96vw !important; height: 90vh !important; margin: 3vh auto !important; border-radius: 16px !important; }
    #st-dashboard-modal-header { padding: 12px !important; min-height: 62px !important; }
    #st-dashboard-modal-header h3 { font-size: 1rem; }
    #st-dashboard-modal-header h3::before { width: 34px; height: 34px; border-radius: 10px; }
    #st-dashboard-container { padding: 12px !important; }
    .st-dash-nav { grid-template-columns: repeat(2, minmax(0, 1fr)); position: static; }
    .st-theme-chip { flex-basis: 100%; }
    .st-character-layout, .st-dashboard-row, .st-map-layout, .st-rule-strip, .st-index-layout, .st-index-actions, .st-slot-grid { grid-template-columns: 1fr !important; }
    .st-page-title { align-items: flex-start; flex-direction: column; }
    .st-vital-grid { grid-template-columns: 1fr; }
    .st-identity-grid, .st-recent-grid { grid-template-columns: 1fr; }
    .st-loadout-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;

const DASHBOARD_HTML = `
<div id="st-dashboard-container">
    <div class="st-dash-nav">
        <div class="st-dash-nav-item active" data-page="home"><i class="fa-solid fa-id-card"></i><span>角色</span></div>
        <div class="st-dash-nav-item" data-page="data"><i class="fa-solid fa-map-location-dot"></i><span>星图</span></div>
        <div class="st-dash-nav-item" data-page="guide"><i class="fa-solid fa-medal"></i><span>勋章</span></div>
        <div class="st-dash-nav-item" data-page="rewards"><i class="fa-solid fa-box-archive"></i><span>行囊</span></div>
    </div>

    <div id="st-page-home" class="st-dash-page active">
        <div class="st-character-layout">
            <div class="st-char-card st-hero-card">
                <div class="st-char-header">
                    <div>
                        <div class="st-kicker">当前称号</div>
                        <h1 id="st-rpgTitle">迷途旅人</h1>
                    </div>
                    <div class="st-level-circle">
                        <span>LV.</span>
                        <strong id="st-rpgLevel">1</strong>
                    </div>
                </div>
                <div class="st-total-row">
                    <div>
                        <div class="st-muted-title">累计经验</div>
                        <div class="st-main-stat"><span id="st-rpgTotalHours">0</span><span>XP</span></div>
                    </div>
                    <div class="st-next-level" id="st-nextLevelText">距离下一级 10h</div>
                </div>
                <div class="st-exp-bar"><div class="st-exp-fill" id="st-expFill"></div></div>
                <div class="st-exp-caption">
                    <span>等级进度</span>
                    <span id="st-expText">0 / 10 Hours</span>
                </div>
                <p id="st-flavorText">"..."</p>
                <div class="st-loadout-strip" id="st-loadoutStrip"></div>
            </div>

            <div class="st-side-stack">
                <div class="st-panel-section">
                    <div class="st-section-head"><span>今日状态</span><small id="st-todayLine">记录中</small></div>
                    <div class="st-vital-grid">
                        <div class="st-vital-card"><b id="st-todayHours">0h</b><span>今日</span></div>
                        <div class="st-vital-card"><b id="st-weekHours">0h</b><span>本周</span></div>
                        <div class="st-vital-card"><b id="st-monthHours">0h</b><span>本月</span></div>
                    </div>
                </div>
                <div class="st-panel-section">
                    <div class="st-section-head"><span>身份牌</span><small>声望 / 赛季 / 收藏</small></div>
                    <div class="st-identity-grid" id="st-rpgSummary"></div>
                </div>
                <div class="st-panel-section">
                    <div class="st-section-head"><span>同行伙伴</span><small id="st-companionStatus">未设置</small></div>
                    <div class="st-companion-display" id="st-activeCompanion"></div>
                </div>
            </div>
        </div>

        <div class="st-dashboard-row">
            <div class="st-panel-section">
                <div class="st-section-head"><span>最近获得</span><small id="st-achievementMeter">0 / 0</small></div>
                <div class="st-recent-grid" id="st-recentAchievements"></div>
            </div>
            <div class="st-panel-section">
                <div class="st-section-head"><span>七日脉冲</span><small>最近活跃曲线</small></div>
                <div class="st-chart-box st-compact-chart"><canvas id="st-miniChart"></canvas></div>
            </div>
        </div>
    </div>

    <div id="st-page-data" class="st-dash-page">
        <div class="st-index-layout">
            <div class="st-page-title compact-title">
                <div>
                    <span class="st-kicker">Activity Map</span>
                    <h2>时光星图</h2>
                </div>
            </div>
            <div class="st-index-actions">
                <div class="st-index-card st-trend-card" id="st-trend7"></div>
                <div class="st-index-card st-trend-card" id="st-trend30"></div>
            </div>
        </div>
        <div class="st-map-layout">
            <div class="st-panel-section st-map-main">
                <div class="st-section-head"><span>活跃日历</span><small>最近 98 天</small></div>
                <div class="st-heatmap-wrap">
                    <div class="st-heatmap" id="st-heatmap"></div>
                    <div class="st-heat-legend">
                        <span>少</span>
                        <span class="st-heat-cell level-0"></span>
                        <span class="st-heat-cell level-1"></span>
                        <span class="st-heat-cell level-2"></span>
                        <span class="st-heat-cell level-3"></span>
                        <span class="st-heat-cell level-4"></span>
                        <span>多</span>
                    </div>
                </div>
            </div>
            <div class="st-side-stack">
                <div class="st-stat-card"><div class="st-stat-val" id="st-actualTotalHours">0</div><div class="st-stat-label">实际总时长</div></div>
                <div class="st-stat-card"><div class="st-stat-val" id="st-statTotalDays">0</div><div class="st-stat-label">活跃天数</div></div>
                <div class="st-stat-card"><div class="st-stat-val" id="st-statAvgHours">0</div><div class="st-stat-label">日均时长</div></div>
            </div>
        </div>
        <div class="st-dashboard-row">
            <div class="st-panel-section">
                <div class="st-section-head"><span>月度轨迹</span><small>按月累计</small></div>
                <div class="st-chart-box st-tall-chart"><canvas id="st-annualChart"></canvas></div>
            </div>
            <div class="st-panel-section">
                <div class="st-section-head"><span>高光日</span><small>Top 5</small></div>
                <div class="st-table-wrapper">
                    <table class="st-table" id="st-topTable"><thead><tr><th>日期</th><th>星期</th><th>时长</th></tr></thead><tbody></tbody></table>
                </div>
            </div>
        </div>
    </div>

    <div id="st-page-guide" class="st-dash-page">
        <div class="st-subview active" data-subview="guide-index">
            <div class="st-index-layout">
                <div class="st-page-title compact-title">
                    <div>
                        <span class="st-kicker">Medal Book</span>
                        <h2>勋章册</h2>
                    </div>
                </div>
                <div class="st-index-actions">
                    <button class="st-index-card" data-open-subview="guide-titles">
                        <span class="st-index-count" id="st-titleCount">0 / 0</span>
                        <b>称号收藏</b>
                        <span>查看已获得和未获得的称号。</span>
                    </button>
                    <button class="st-index-card" data-open-subview="guide-achievements">
                        <span class="st-index-count" id="st-medalCount">0 / 0</span>
                        <b>成就图鉴</b>
                        <span>查看成就进度、稀有度和解锁状态。</span>
                    </button>
                </div>
            </div>
            <div class="st-panel-section st-rule-strip">
                <div><b>等级规则</b><span>每 10 小时提升 1 级</span></div>
                <div><b>当前 XP</b><span><span id="st-guideXP">0</span> XP</span></div>
                <div id="st-achieveSummary" class="st-unlock-summary"></div>
            </div>
        </div>
        <div class="st-subview" data-subview="guide-titles">
            <div class="st-panel-section">
                <div class="st-section-head"><span>称号收藏</span><button class="st-back-button" data-open-subview="guide-index">返回</button></div>
                <div id="st-titleList" class="st-guide-grid st-title-book"></div>
            </div>
        </div>
        <div class="st-subview" data-subview="guide-achievements">
            <div class="st-panel-section">
                <div class="st-section-head"><span>成就图鉴</span><button class="st-back-button" data-open-subview="guide-index">返回</button></div>
                <div id="st-achieveList" class="st-guide-grid st-medal-book"></div>
            </div>
        </div>
    </div>
    
    <div id="st-page-rewards" class="st-dash-page">
        <div class="st-subview active" data-subview="rewards-index">
            <div class="st-index-layout">
                <div class="st-page-title compact-title">
                    <div>
                        <span class="st-kicker">Inventory</span>
                        <h2>行囊与外观</h2>
                    </div>
                </div>
                <div class="st-index-actions">
                    <button class="st-index-card" data-open-subview="rewards-equipment">
                        <span class="st-index-count" id="st-equipmentCount">0 / 0</span>
                        <b>衣装柜</b>
                        <span>选择角色页展示的武器、披风、徽记和饰物。</span>
                    </button>
                    <button class="st-index-card" data-open-subview="rewards-companions">
                        <span class="st-index-count" id="st-companionCount">0 / 0</span>
                        <b>伙伴图鉴</b>
                        <span>选择同行伙伴和角色页旁白。</span>
                    </button>
                </div>
            </div>
            <div class="st-panel-section">
                <div class="st-section-head"><span>主题外观</span><small>整体面板换装</small></div>
                <div id="st-themeList" class="st-theme-grid"></div>
            </div>
            <div class="st-panel-section">
                <div class="st-section-head"><span>任务板</span><small>完成不惩罚，达成有奖励</small></div>
                <div class="st-neo-grid st-quest-board" id="st-questList"></div>
            </div>
        </div>
        <div class="st-subview" data-subview="rewards-equipment">
            <div class="st-panel-section">
                <div class="st-section-head"><span>衣装柜</span><button class="st-back-button" data-open-subview="rewards-index">返回</button></div>
                <div class="st-neo-grid st-slot-grid" id="st-equipmentList"></div>
            </div>
        </div>
        <div class="st-subview" data-subview="rewards-companions">
            <div class="st-panel-section">
                <div class="st-section-head"><span>伙伴图鉴</span><button class="st-back-button" data-open-subview="rewards-index">返回</button></div>
                <div class="st-neo-grid st-companion-grid" id="st-companionList"></div>
            </div>
        </div>
    </div>
</div>
`;

function renderDashboard(stats) {
    const parentDoc = window.parent.document;
    const $container = $(parentDoc).find('#st-dashboard-container');
    const usage = loadUsage();
    const meta = loadMeta();
    
    const globalEntries = stats.daily.map(d => {
        const obj = parseDateKey(d.date);
        return { date: d.date, hours: d.ms/3600000, day: obj.getDay(), obj };
    }).sort((a,b) => a.obj - b.obj);
    const totalHours = stats.rawTotalMs / 3600000;
    const prestige = getPrestigeTier(totalHours);
    const season = getSeasonLevel(totalHours);

    const overview = getPanelOverview();
    $container.find('#st-todayHours').text(formatDuration(overview.todayMs, true));
    $container.find('#st-weekHours').text(formatDuration(overview.weekMs, true));
    $container.find('#st-monthHours').text(formatDuration(overview.monthMs, true));
    $container.find('#st-todayLine').text(overview.todayMs > 0 ? '今日已有记录' : '今日尚未记录');

    let myTitle = RPG_CONFIG.titles[0];
    $container.removeClass(THEME_OPTIONS.map(t => `st-theme-${t.id}`).join(' ')).addClass(`st-theme-${meta.theme || 'tavern'}`);
    $(parentDoc).find('#st-dashboard-modal-content')
        .removeClass(THEME_OPTIONS.map(t => `st-modal-theme-${t.id}`).join(' '))
        .addClass(`st-modal-theme-${meta.theme || 'tavern'}`);

    const $achieveList = $container.find('#st-achieveList');
    const $recentBox = $container.find('#st-recentAchievements');
    const $achieveSummary = $container.find('#st-achieveSummary');
    $achieveList.empty(); $recentBox.empty();
    let baseUnlockedCount = RPG_CONFIG.achievements.filter(ach => !ach.id.startsWith('collector_') && ach.check(globalEntries, totalHours, usage, 0, meta)).length;
    const achievementStates = RPG_CONFIG.achievements.map(ach => {
        const unlockedCountForCheck = ach.id.startsWith('collector_') ? baseUnlockedCount : 0;
        const isUnlocked = ach.check(globalEntries, totalHours, usage, unlockedCountForCheck, meta);
        return { ach, isUnlocked };
    });
    syncAchievementUnlocks(achievementStates);
    const unlockedCount = achievementStates.filter(item => item.isUnlocked).length;
    const rarityMap = { common: '普通', rare: '稀有', epic: '史诗', legendary: '传说' };
    let metaChanged = false;
    REWARD_CONFIG.equipment.forEach((item, index) => {
        const unlocked = getEquipmentUnlockState(item, index, unlockedCount, totalHours);
        if (unlocked && !meta.equipment[item.id]) { meta.equipment[item.id] = true; metaChanged = true; }
        if (unlocked && item.loadout && !meta.loadout[item.loadout]) { meta.loadout[item.loadout] = item.id; metaChanged = true; }
    });
    REWARD_CONFIG.companions.forEach((item, index) => {
        const unlocked = getCompanionUnlockState(index, unlockedCount, totalHours);
        if (unlocked && !meta.companions[item.id]) { meta.companions[item.id] = true; metaChanged = true; }
        if (unlocked && !meta.loadout.companion) { meta.loadout.companion = item.id; metaChanged = true; }
    });
    if (metaChanged) updateMeta(m => {
        m.equipment = { ...m.equipment, ...meta.equipment };
        m.companions = { ...m.companions, ...meta.companions };
        m.loadout = { ...m.loadout, ...meta.loadout };
    });
    const equipmentById = Object.fromEntries(REWARD_CONFIG.equipment.map(item => [item.id, item]));
    const companionById = Object.fromEntries(REWARD_CONFIG.companions.map(item => [item.id, item]));
    const unlockedEquipmentCount = REWARD_CONFIG.equipment.filter((item, index) => getEquipmentUnlockState(item, index, unlockedCount, totalHours)).length;
    const unlockedCompanionCount = REWARD_CONFIG.companions.filter((item, index) => getCompanionUnlockState(index, unlockedCount, totalHours)).length;
    $container.find('#st-medalCount').text(`${unlockedCount} / ${RPG_CONFIG.achievements.length}`);
    $container.find('#st-equipmentCount').text(`${unlockedEquipmentCount} / ${REWARD_CONFIG.equipment.length}`);
    $container.find('#st-companionCount').text(`${unlockedCompanionCount} / ${REWARD_CONFIG.companions.length}`);
    const loadoutSlots = [
        { key: 'weapon', label: '武器' },
        { key: 'cloak', label: '披风' },
        { key: 'badge', label: '徽章' },
        { key: 'charm', label: '饰品' }
    ];
    $container.find('#st-loadoutStrip').html(loadoutSlots.map(slot => {
        const item = equipmentById[meta.loadout[slot.key]];
        return `<div class="st-loadout-slot"><span>${escapeHtml(slot.label)}</span><b>${item ? escapeHtml(item.name) : '未装备'}</b></div>`;
    }).join(''));
    const activeCompanion = companionById[meta.loadout.companion];
    $container.find('#st-companionStatus').text(activeCompanion ? '同行中' : '未设置');
    $container.find('#st-activeCompanion').html(activeCompanion
        ? `<b>${escapeHtml(activeCompanion.name)}</b><span>${escapeHtml(activeCompanion.line || activeCompanion.unlock)}</span>`
        : '<b>暂无同行伙伴</b><span>在行囊里选择一位已获得的伙伴同行。</span>');
    const xpBonus = getLoadoutXpBonus(meta);
    const totalXp = totalHours + xpBonus.totalBonus;
    const level = Math.floor(totalXp / 10) + 1;
    const currentExp = totalXp % 10;
    $container.find('#st-rpgTotalHours').text(totalXp.toFixed(1));
    $container.find('#st-rpgLevel').text(level);
    $container.find('#st-expFill').css('width', (currentExp * 10) + '%');
    $container.find('#st-expText').text(`${currentExp.toFixed(1)} / 10 XP · 装备加成 +${xpBonus.totalBonus.toFixed(1)}`);
    $container.find('#st-nextLevelText').text(`距离下一级 ${(10 - currentExp).toFixed(1)} XP`);
    $container.find('#st-guideXP').text(totalXp.toFixed(1));
    for(let t of RPG_CONFIG.titles) { if(totalXp >= t.h) myTitle = t; }
    $container.find('#st-rpgTitle').text(myTitle.t);
    $container.find('#st-flavorText').text(`"${myTitle.desc}"`);
    $container.find('#st-rpgSummary').html(`
        <div class="st-neo-card"><div class="st-stat-label">金币</div><div class="st-stat-val">${Math.floor(meta.coins || 0)}</div></div>
        <div class="st-neo-card"><div class="st-stat-label">阶位</div><div class="st-stat-val">${escapeHtml(prestige.name)}</div></div>
        <div class="st-neo-card"><div class="st-stat-label">赛季等级</div><div class="st-stat-val">Lv.${season.level}</div><div class="st-stat-label">${escapeHtml(season.month)} · ${season.hours.toFixed(1)}h</div></div>
        <div class="st-neo-card"><div class="st-stat-label">XP 加成</div><div class="st-stat-val">+${xpBonus.totalBonus.toFixed(1)}</div><div class="st-stat-label">普通装备/伙伴</div></div>
    `);
    const unlockedTitleCount = RPG_CONFIG.titles.filter(t => totalXp >= t.h).length;
    $container.find('#st-titleCount').text(`${unlockedTitleCount} / ${RPG_CONFIG.titles.length}`);
    const $titleList = $container.find('#st-titleList');
    $titleList.empty();
    RPG_CONFIG.titles.forEach(t => {
        const unlocked = totalXp >= t.h;
        $titleList.append(`
            <div class="st-guide-item st-title-card ${unlocked?'unlocked':'st-locked-soft'}">
                <div class="st-card-title-row">
                    <strong>${escapeHtml(t.t)}</strong>
                    <span class="st-status-badge ${unlocked ? 'done' : 'todo'}">${unlocked ? '已获得' : '未获得'}</span>
                </div>
                <span class="st-need-badge">需求 ${t.h} XP</span>
                <div class="st-card-desc">${escapeHtml(t.desc)}</div>
            </div>`);
    });
    $achieveSummary.html(`
        <div>
            <div style="font-weight:bold;">收藏进度</div>
            <div style="font-size:0.85rem; opacity:0.75;">已解锁 ${unlockedCount} / ${RPG_CONFIG.achievements.length} 个成就</div>
        </div>
        <div style="min-width:120px; flex:1;">
            <div class="st-progress" style="margin-top:0;"><div class="st-progress-fill" style="width:${(unlockedCount / RPG_CONFIG.achievements.length) * 100}%"></div></div>
        </div>
    `);
    $container.find('#st-achievementMeter').text(`${unlockedCount} / ${RPG_CONFIG.achievements.length}`);
    achievementStates.forEach(({ ach, isUnlocked }) => {
        const progressValue = getAchievementProgress(ach, globalEntries, totalHours, usage, baseUnlockedCount, meta);
        const progressPct = ach.goal ? Math.min(100, (progressValue / ach.goal) * 100) : (isUnlocked ? 100 : 0);
        $achieveList.append(`
            <div class="st-guide-item st-medal-card ${isUnlocked?'unlocked':'st-locked-soft'}" data-rarity="${escapeHtml(ach.rarity || 'common')}">
                <div class="st-card-title-row">
                    <strong>${escapeHtml(ach.name)}</strong>
                    <span class="st-status-badge ${isUnlocked ? 'done' : 'todo'}">${isUnlocked ? '已解锁' : '进行中'}</span>
                </div>
                <div class="st-card-desc">${escapeHtml(ach.desc)}</div>
                <div class="st-card-footer">
                    <span class="st-rarity ${escapeHtml(ach.rarity || 'common')}">${rarityMap[ach.rarity] || '普通'}</span>
                    <div class="st-progress-pack">
                        <div class="st-progress"><div class="st-progress-fill" style="width:${progressPct}%"></div></div>
                        <div class="st-progress-text">${formatAchievementProgress(progressValue, ach.goal || 1, ach.unit || '')}</div>
                    </div>
                </div>
            </div>`);
    });
    let recentShown = 0;
    achievementStates.filter(item => item.isUnlocked).slice(0, 4).forEach(({ ach }) => {
            $recentBox.append(`
                <div class="st-stat-card" style="padding:10px; border:1px solid var(--gold); background:rgba(224, 175, 104, 0.05);">
                    <div style="font-size:1.5rem;">🏆</div>
                    <div style="font-size:0.8rem; font-weight:bold; color:var(--gold)">${escapeHtml(ach.name)}</div>
                    <div style="font-size:0.72rem; opacity:0.7; margin-top:4px;">${rarityMap[ach.rarity] || '普通'}</div>
                </div>`);
            recentShown++;
    });
    if(recentShown === 0) $recentBox.html('<div style="grid-column:1/-1; text-align:center; opacity:0.5;">暂无成就</div>');

    $container.find('#st-statTotalDays').text(globalEntries.length);
    $container.find('#st-statAvgHours').text((totalHours/globalEntries.length || 0).toFixed(1));
    $container.find('#st-actualTotalHours').text(`${totalHours.toFixed(1)}h`);
    $container.find('#st-trend7').html(renderTrendCard(getRecentSummary(usage, 7)));
    $container.find('#st-trend30').html(renderTrendCard(getRecentSummary(usage, 30)));
    $container.find('#st-heatmap').html(renderHeatmapHtml(usage));
    const themeCardsHtml = THEME_OPTIONS.map(theme => {
        const swatches = theme.swatches || ['#ffffff', '#999999', '#111111'];
        return `
        <button class="st-theme-chip ${(meta.theme || 'tavern') === theme.id ? 'active' : ''}" data-theme="${theme.id}" data-rarity="${escapeHtml(theme.rarity || 'common')}" style="--preview-a:${escapeHtml(swatches[0])};--preview-b:${escapeHtml(swatches[1] || swatches[0])};--preview-c:${escapeHtml(swatches[2] || swatches[0])};">
            <span class="st-theme-card-top">
                <span>
                    <span class="st-theme-chip-name">${escapeHtml(theme.name)}</span>
                    <span class="st-theme-meta">
                        <span class="st-theme-series">${escapeHtml(theme.series || '主题')}</span>
                        <span class="st-theme-rarity">${escapeHtml(THEME_RARITY_LABELS[theme.rarity] || '普通')}</span>
                    </span>
                </span>
                <span class="st-theme-swatches">${swatches.map(color => `<span class="st-theme-swatch" style="background:${escapeHtml(color)}"></span>`).join('')}</span>
            </span>
            <span class="st-theme-preview"></span>
            <span class="st-theme-card-bottom">
                <span class="st-theme-chip-desc">${escapeHtml(theme.desc || '')}</span>
                <span class="st-theme-unlock">${escapeHtml(theme.unlock || '默认持有')}</span>
            </span>
        </button>`;
    }).join('');
    $container.find('#st-themeList').html(themeCardsHtml);
    $container.find('#st-questList').html(REWARD_CONFIG.quests.map(quest => {
        const value = quest.progress(globalEntries);
        const done = value >= quest.goal;
        return `<div class="st-neo-card st-quest-card ${done ? 'unlocked done' : 'st-locked-soft'}">
            <div>
                <div class="st-card-title-row">
                    <strong>${escapeHtml(quest.name)}</strong>
                    <span class="st-status-badge ${done ? 'done' : 'todo'}">${done ? '已完成' : '进行中'}</span>
                </div>
                <div class="st-card-desc">${escapeHtml(quest.desc)}</div>
            </div>
            <div>
                <span class="st-reward-badge">奖励 ${quest.reward} 金币</span>
                <div class="st-progress-pack">${renderMiniProgress(value, quest.goal, quest.unit)}</div>
            </div>
        </div>`;
    }).join(''));
    $container.find('#st-equipmentList').html(loadoutSlots.map(slot => {
        const items = REWARD_CONFIG.equipment.filter(item => item.loadout === slot.key);
        return `<div class="st-slot-column">
            <div class="st-slot-column-title">${escapeHtml(slot.label)}</div>
            ${items.map(item => {
                const index = REWARD_CONFIG.equipment.indexOf(item);
                const unlocked = getEquipmentUnlockState(item, index, unlockedCount, totalHours);
                const equipped = item.loadout && meta.loadout[item.loadout] === item.id;
                return `<div class="st-neo-card st-slot-card ${unlocked ? 'unlocked' : 'st-locked-soft'}">
                    <div class="st-card-title-row">
                        <strong>${escapeHtml(item.name)}</strong>
                        <span class="st-status-badge ${equipped ? 'equipped' : unlocked ? 'done' : 'todo'}">${equipped ? '已装备' : unlocked ? '已入柜' : '待收集'}</span>
                    </div>
                    <span class="st-slot-badge">${escapeHtml(THEME_RARITY_LABELS[item.rarity] || '普通')} · XP +${(item.xpBonus || 0).toFixed(1)}</span>
                    <div class="st-card-desc">${escapeHtml(unlocked ? item.effect : item.unlock)}</div>
                    ${unlocked ? `<button class="st-equip-button" data-equip="${escapeHtml(item.id)}" ${equipped ? 'disabled' : ''}>${equipped ? '装备中' : '装备'}</button>` : ''}
                </div>`;
            }).join('')}
        </div>`;
    }).join(''));
    $container.find('#st-companionList').html(REWARD_CONFIG.companions.map((item, index) => {
        const unlocked = getCompanionUnlockState(index, unlockedCount, totalHours);
        const active = meta.loadout.companion === item.id;
        return `<div class="st-neo-card st-companion-card ${unlocked ? 'unlocked' : 'st-locked-soft'}">
            <div class="st-card-title-row">
                <strong>${escapeHtml(item.name)}</strong>
                <span class="st-status-badge ${active ? 'equipped' : unlocked ? 'done' : 'todo'}">${active ? '同行中' : unlocked ? '已相遇' : '未相遇'}</span>
            </div>
            <span class="st-slot-badge">${escapeHtml(THEME_RARITY_LABELS[item.rarity] || '普通')} · XP +${(item.xpBonus || 0).toFixed(1)}</span>
            <div class="st-card-desc">${escapeHtml(unlocked ? item.line : item.unlock)}</div>
            ${unlocked ? `<button class="st-equip-button" data-companion="${escapeHtml(item.id)}" ${active ? 'disabled' : ''}>${active ? '同行中' : '同行'}</button>` : ''}
        </div>`;
    }).join(''));

    const top5 = [...globalEntries].sort((a,b)=>b.hours-a.hours).slice(0,5);
    const weekMap = ['周日','周一','周二','周三','周四','周五','周六'];
    const $topTable = $container.find('#st-topTable tbody');
    $topTable.empty();
    top5.forEach(e => {
        $topTable.append(`<tr><td>${escapeHtml(e.date)}</td><td>${weekMap[e.day]}</td><td style="color:var(--accent);font-weight:bold">${e.hours.toFixed(1)}h</td></tr>`);
    });

}

function renderDashboardCharts(stats) {
    const globalEntries = stats.daily.map(d => ({
        date: d.date, hours: d.ms/3600000, obj: parseDateKey(d.date)
    })).sort((a,b) => a.obj - b.obj);
    renderChart('st-miniChart', 'line', globalEntries.slice(-7).map(e=>e.date.substring(5)), globalEntries.slice(-7).map(e=>e.hours));

    const monthStats = {};
    globalEntries.forEach(e => { const m = e.date.substring(0,7); monthStats[m] = (monthStats[m]||0) + e.hours; });
    renderChart('st-annualChart', 'bar', Object.keys(monthStats), Object.values(monthStats));
}

function showChartFallback() {
    const parentDoc = window.parent.document;
    $(parentDoc).find('.st-chart-box').html('<div style="height:100%; display:flex; align-items:center; justify-content:center; text-align:center; opacity:0.65; font-size:0.9rem;">图表库加载失败，统计卡片与热力图仍可正常使用。</div>');
}

function renderChart(id, type, labels, data) {
    const parentDoc = window.parent.document;
    const canvas = $(parentDoc).find('#'+id)[0];
    if (!canvas || !window.Chart) return;
    if (runtime.charts[id]) {
        try { runtime.charts[id].destroy(); } catch (e) { console.warn('Chart destroy error:', e); }
        delete runtime.charts[id];
    }
    const ctx = canvas.getContext('2d');
    
    // 动态获取当前主题颜色
    const computedStyle = getComputedStyle(parentDoc.body);
    const bodyColor = computedStyle.getPropertyValue('--SmartThemeBodyColor').trim() || '#a9b1d6';
    const borderColor = computedStyle.getPropertyValue('--SmartThemeBorderColor').trim() || 'rgba(255,255,255,0.1)';
    
    const color = type==='bar' ? '#7aa2f7' : '#e0af68';
    const bg = type==='bar' ? 'rgba(122, 162, 247, 0.5)' : 'rgba(224, 175, 104, 0.1)';
    
    runtime.charts[id] = new Chart(ctx, {
        type: type,
        data: {
            labels: labels,
            datasets: [{
                label: '时长', data: data,
                backgroundColor: bg, borderColor: color, borderWidth: 2,
                tension: 0.3, fill: true, pointRadius: type==='line'?3:0
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { color: bodyColor } },
                y: { grid: { color: borderColor }, ticks: { color: bodyColor }, beginAtZero: true }
            }
        }
    });
}

function showDashboardModal() {
    const parentDoc = window.parent.document;
    injectDashboardStyles();

    const $modalBody = $(parentDoc).find('#st-dashboard-modal-body');
    $modalBody.html(DASHBOARD_HTML);

    $modalBody.find('.st-dash-nav-item').on('click', function() {
        const page = $(this).data('page');
        $modalBody.find('.st-dash-nav-item').removeClass('active');
        $(this).addClass('active');
        $modalBody.find('.st-dash-page').removeClass('active');
        $modalBody.find('#st-page-'+page).addClass('active');
    });
    $modalBody.on('click', '[data-open-subview]', function() {
        const target = String($(this).data('openSubview'));
        const group = target.startsWith('guide-') ? 'guide' : target.startsWith('rewards-') ? 'rewards' : '';
        if (!group) return;
        $modalBody.find(`#st-page-${group} .st-subview`).removeClass('active');
        $modalBody.find(`#st-page-${group} .st-subview[data-subview="${target}"]`).addClass('active');
    });
    $modalBody.on('click', '.st-theme-chip', function() {
        const theme = $(this).data('theme');
        updateMeta(meta => { meta.theme = theme; });
        showDashboardModal();
    });
    $modalBody.on('click', '.st-equip-button[data-equip]', function() {
        const itemId = String($(this).data('equip'));
        const item = REWARD_CONFIG.equipment.find(entry => entry.id === itemId);
        if (!item || !item.loadout) return;
        updateMeta(meta => { meta.loadout[item.loadout] = item.id; });
        toast(`已装备：${item.name}`, 'success');
        showDashboardModal();
    });
    $modalBody.on('click', '.st-equip-button[data-companion]', function() {
        const companionId = String($(this).data('companion'));
        const companion = REWARD_CONFIG.companions.find(entry => entry.id === companionId);
        if (!companion) return;
        updateMeta(meta => { meta.loadout.companion = companion.id; });
        toast(`同行伙伴：${companion.name}`, 'success');
        showDashboardModal();
    });

    $(parentDoc).find('#st-dashboard-modal-overlay').css('display', 'block').hide().fadeIn(200);

    const stats = getStats(true);
    renderDashboard(stats);
    loadChartJs((loaded) => {
        if (loaded) renderDashboardCharts(stats);
        else showChartFallback();
    });
}

function injectDashboardStyles() {
    const parentDoc = window.parent.document;
    if ($(parentDoc).find('#st-dashboard-modal-overlay').length > 0) return;
    
    const styles = `
        #st-dashboard-modal-overlay { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background-color: rgba(0,0,0,0.5); z-index: 99999; display: none; backdrop-filter: blur(2px); }
        #st-dashboard-modal-content { 
            background-color: var(--SmartThemeBlurTintColor, rgba(20, 20, 25, 0.9)); 
            backdrop-filter: blur(var(--SmartThemeBlurStrength, 10px));
            color: var(--SmartThemeBodyColor, #fff); 
            border-radius: 16px; width: 90%; max-width: 800px; height: 85vh; margin: 5vh auto; 
            position: relative; display: flex; flex-direction: column; 
            border: 1px solid var(--SmartThemeBorderColor, #2f3549); 
            box-shadow: 0 0 50px rgba(0,0,0,0.5); 
        }
        #st-dashboard-modal-header { padding: 15px 20px; border-bottom: 1px solid var(--SmartThemeBorderColor); display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.2); border-radius: 16px 16px 0 0; }
        #st-dashboard-modal-body { flex: 1; overflow-y: auto; padding: 0; }
        ${DASHBOARD_CSS}
    `;
    
    $(parentDoc.head).append(`<style>${styles}</style>`);
    $(parentDoc.body).append(`
        <div id="st-dashboard-modal-overlay">
            <div id="st-dashboard-modal-content">
                <div id="st-dashboard-modal-header">
                    <h3 style="margin:0; color:var(--SmartThemeBodyColor);">📊 冒险者档案</h3>
                    <span id="st-dashboard-modal-close" style="cursor:pointer;font-size:24px;opacity:0.7;">&times;</span>
                </div>
                <div id="st-dashboard-modal-body"></div>
            </div>
        </div>`);
    
    const overlay = parentDoc.getElementById('st-dashboard-modal-overlay');
    const content = parentDoc.getElementById('st-dashboard-modal-content');
    const closeBtn = parentDoc.getElementById('st-dashboard-modal-close');
    
    ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'touchmove', 'click'].forEach(eventType => {
        content.addEventListener(eventType, e => e.stopPropagation(), false);
    });
    
    overlay.addEventListener('click', () => $(overlay).fadeOut(200));
    closeBtn.addEventListener('click', () => $(overlay).fadeOut(200));
}

// ==========================================
// Part 3: 主面板
// ==========================================

function renderPanel() {
    const ctx = getSTContext();
    const statusText = ctx ? '开启' : '仅本地模式';
    let html = `
    <div id="${PANEL_ID}-container">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b style="color: var(--SmartThemeBodyColor);">冒险档案</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down"></div>
            </div>
            <div class="inline-drawer-content" style="padding: 15px;">
                <div style='display:grid; gap:10px; font-size:0.95em;'>
                    <div>当前版本: <b>2.0.0</b></div>
                    <button id='usage-tracker-check-update' class='menu_button' style='width: fit-content; padding: 5px 12px;'>检查更新</button>
                    <div>插件状态:</div>
                    <div style='font-weight:bold; color:var(--SmartThemeQuoteColor);'>${escapeHtml(statusText)}</div>
                    <div style='opacity:0.8; line-height:1.5;'>点击魔棒按钮中的冒险档案按钮，即可打开面板</div>
                </div>
            </div>
        </div>
    </div>`;
    return html;
}

function showPanel() {
    const parentDoc = window.parent.document;
    // 注入两种模态框的样式
    injectLegacyStyles();
    injectDashboardStyles();
    
    let $panelContainer = $(parentDoc).find(`#${PANEL_ID}`);
    if ($panelContainer.length === 0) {
        const $extSettings = $(parentDoc).find('#extensions_settings');
        if ($extSettings.length) { $extSettings.append(`<div id='${PANEL_ID}'></div>`); $panelContainer = $(parentDoc).find(`#${PANEL_ID}`); }
    }
    if ($panelContainer.length) {
        $panelContainer.html(renderPanel());
        const $panel = $panelContainer.find(`#${PANEL_ID}-container`);
        $panel.find('#usage-tracker-check-update').on('click', function() {
            toast('当前已是本地版本 2.0.0', 'info');
        });
    }
}

function injectWandEntry() {
    const parentDoc = window.parent.document;
    const $wand = $(parentDoc).find('#data_bank_wand_container');
    if (!$wand.length || $(parentDoc).find('#usage-tracker-wand-entry').length) return;
    const $entry = $(`
        <div id="usage-tracker-wand-entry" class="databank_button" title="冒险档案">
            <i class="fa-solid fa-hourglass-half"></i>
            <span>冒险档案</span>
        </div>
    `);
    $entry.on('click', showDashboardModal);
    $wand.append($entry);
}

// --- 初始化与轮询 ---
function tick() { if (runtime.active) addActiveTime(INTERVAL); }

function addRuntimeListener(target, type, handler) {
    target.addEventListener(type, handler);
    runtime.listeners.push({ target, type, handler });
}

addRuntimeListener(window, 'focus', () => { runtime.active = true; });
addRuntimeListener(window, 'blur', () => { runtime.active = false; flushUsage(true); });
addRuntimeListener(window, 'beforeunload', () => flushUsage(true));
addRuntimeListener(document, 'visibilitychange', () => {
    runtime.active = !document.hidden;
    if (document.hidden) flushUsage(true);
});

let initAttempts = 0;
function initSmart() {
    injectWandEntry();
    if (getSTContext()) { showPanel(); } 
    else {
        initAttempts++;
        if (initAttempts < 30) runtime.initTimer = setTimeout(initSmart, 500);
        else showPanel(); 
    }
}
initSmart();
runtime.tickTimer = setInterval(tick, INTERVAL);
runtime.flushTimer = setInterval(() => flushUsage(false), FLUSH_INTERVAL);
runtime.panelTimer = setInterval(() => { showPanel(); injectWandEntry(); }, 60000);

})();
