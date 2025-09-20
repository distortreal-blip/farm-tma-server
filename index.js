require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(bodyParser.json());

// Разрешаем запросы только с твоего фронта
app.use(cors({
  origin: process.env.ALLOWED_ORIGIN,
  credentials: true
}));

// --- Валидация initData по спецификации Telegram ---
function validateTelegramInitData(initDataQuery, botToken) {
  try {
    const url = new URLSearchParams(initDataQuery);
    const hash = url.get('hash') || '';
    url.delete('hash');

    const pairs = [];
    url.forEach((v, k) => pairs.push(`${k}=${v}`));
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();

    const hmac = crypto.createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    return crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(hash));
  } catch {
    return false;
  }
}

function parseUserId(initDataQuery) {
  const params = new URLSearchParams(initDataQuery);
  const userJSON = params.get('user');
  if (!userJSON) return null;
  try {
    const user = JSON.parse(userJSON);
    return user?.id || null;
  } catch {
    return null;
  }
}

// --- ПИНГ ---
app.get('/ping', (_req, res) => res.json({ ok: true, pong: Date.now() }));

// --- AUTH: проверяем подпись и возвращаем базовую «сессию» ---
app.post('/auth/telegram', (req, res) => {
  const { initData } = req.body || {};
  if (!initData) return res.status(400).json({ ok: false, error: 'No initData' });

  const ok = validateTelegramInitData(initData, process.env.BOT_TOKEN);
  if (!ok) return res.status(401).json({ ok: false, error: 'Bad signature' });

  const params = new URLSearchParams(initData);
  const userJSON = params.get('user');
  const user = userJSON ? JSON.parse(userJSON) : null;

  res.json({
    ok: true,
    user: { id: user?.id, name: user?.username || user?.first_name || '' },
    token: 'demo-session-token'
  });
});

// --- Мини-ферма в памяти (MVP) ---
const GROWTH = { wheat: 60 }; // 60 сек на рост
// state: userId -> { plots: { "x,y": { seed_type, planted_at } }, inv: { item: amount } }
const state = new Map();

function ensureUser(uid) {
  if (!state.has(uid)) {
    state.set(uid, {
      plots: {},                   // пустая сетка, ключи типа "0,0"
      inv: { wheat_seed: 10, wheat: 0 } // стартовые семена
    });
  }
  return state.get(uid);
}

// Получить состояние фермы
app.post('/farm/state', (req, res) => {
  const { initData } = req.body || {};
  if (!initData || !validateTelegramInitData(initData, process.env.BOT_TOKEN))
    return res.status(401).json({ ok: false });

  const uid = parseUserId(initData);
  if (!uid) return res.status(400).json({ ok: false, error: 'No user' });

  const s = ensureUser(uid);
  res.json({ ok: true, plots: s.plots, inv: s.inv, growth: GROWTH });
});

// Посадить семя
app.post('/farm/plant', (req, res) => {
  const { initData, x, y, seed } = req.body || {};
  if (!initData || !validateTelegramInitData(initData, process.env.BOT_TOKEN))
    return res.status(401).json({ ok: false });

  const uid = parseUserId(initData);
  if (!uid) return res.status(400).json({ ok: false, error: 'No user' });

  const s = ensureUser(uid);
  const key = `${x},${y}`;
  if (s.plots[key]?.seed_type) return res.status(400).json({ ok: false, error: 'occupied' });
  if ((s.inv[`${seed}_seed`] || 0) <= 0) return res.status(400).json({ ok: false, error: 'no seeds' });

  s.inv[`${seed}_seed`] -= 1;
  s.plots[key] = { seed_type: seed, planted_at: Date.now() };
  res.json({ ok: true, plot: s.plots[key], inv: s.inv });
});

// Собрать урожай
app.post('/farm/harvest', (req, res) => {
  const { initData, x, y } = req.body || {};
  if (!initData || !validateTelegramInitData(initData, process.env.BOT_TOKEN))
    return res.status(401).json({ ok: false });

  const uid = parseUserId(initData);
  if (!uid) return res.status(400).json({ ok: false, error: 'No user' });

  const s = ensureUser(uid);
  const key = `${x},${y}`;
  const plot = s.plots[key];
  if (!plot?.seed_type) return res.status(400).json({ ok: false, error: 'empty' });

  const readyAt = plot.planted_at + (GROWTH[plot.seed_type] * 1000);
  if (Date.now() < readyAt) return res.status(400).json({ ok: false, error: 'not ready' });

  const item = plot.seed_type; // напр. 'wheat'
  s.inv[item] = (s.inv[item] || 0) + 1;
  s.plots[key] = {}; // очистили
  res.json({ ok: true, inv: s.inv, cleared: key });
});

const port = process.env.PORT || 3001;
app.listen(port, () => console.log(`API listening on :${port}`));
