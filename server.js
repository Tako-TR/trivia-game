const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const QUESTION_DURATION = 15;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

if (pool) {
  pool.on('error', (err) => {
    console.error('Unexpected error on idle PostgreSQL client', err);
  });
}

const memoryPlayers = {};
const memoryRoomScores = {};
const memoryCategoryScores = {};

async function initDb() {
  if (!pool) {
    console.warn('DATABASE_URL not detected. Persistent stats running in memory only.');
    return;
  }
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS players (
        username VARCHAR(30) PRIMARY KEY,
        pin VARCHAR(10) NOT NULL,
        badge VARCHAR(10) DEFAULT '',
        high_score INT DEFAULT 0,
        career_score INT DEFAULT 0,
        games_played INT DEFAULT 0,
        achievements TEXT[] DEFAULT ARRAY[]::TEXT[],
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE players ADD COLUMN IF NOT EXISTS badge VARCHAR(10) DEFAULT '';
      ALTER TABLE players ADD COLUMN IF NOT EXISTS achievements TEXT[] DEFAULT ARRAY[]::TEXT[];

      CREATE TABLE IF NOT EXISTS room_scores (
        username VARCHAR(30) NOT NULL,
        room_code VARCHAR(20) NOT NULL,
        high_score INT DEFAULT 0,
        career_score INT DEFAULT 0,
        games_played INT DEFAULT 0,
        PRIMARY KEY (username, room_code)
      );

      CREATE TABLE IF NOT EXISTS category_scores (
        username VARCHAR(30) NOT NULL,
        category VARCHAR(30) NOT NULL,
        high_score INT DEFAULT 0,
        career_score INT DEFAULT 0,
        games_played INT DEFAULT 0,
        PRIMARY KEY (username, category)
      );
    `);
    console.log('Database initialized successfully.');
  } catch (err) {
    console.error('Error initializing database tables:', err);
  }
}
initDb();

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/host', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'host.html'));
});

const questionsFilePath = path.join(__dirname, 'questions.json');
const christmasQuestionsFilePath = path.join(__dirname, 'christmas_questions.json');
const presetsFilePath = path.join(__dirname, 'presets.json');

function normalizeQuestionKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

let masterQuestions = [];
function loadAllQuestions() {
  const seenHashes = new Set();
  const deduped = [];

  const filesToLoad = [questionsFilePath, christmasQuestionsFilePath];
  filesToLoad.forEach((filePath) => {
    try {
      if (fs.existsSync(filePath)) {
        const rawQuestions = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(rawQuestions)) {
          rawQuestions.forEach((q) => {
            const cat = (q.category || '').toLowerCase();
            if (cat.includes('logo')) return;

            const hash = normalizeQuestionKey(q.question);
            if (hash && !seenHashes.has(hash)) {
              seenHashes.add(hash);
              deduped.push(q);
            }
          });
        }
      }
    } catch (err) {
      console.error(`Error loading ${path.basename(filePath)}:`, err);
    }
  });

  masterQuestions = deduped;
  console.log(`Questions loaded: ${masterQuestions.length} unique questions ready (auto-deduplicated).`);
}
loadAllQuestions();

let gamePresets = {};
try {
  if (fs.existsSync(presetsFilePath)) {
    gamePresets = JSON.parse(fs.readFileSync(presetsFilePath, 'utf8'));
  }
} catch (err) {
  console.error('Error loading presets.json:', err);
}

function saveQuestionsToFile(res, successPayload) {
  fs.writeFile(questionsFilePath, JSON.stringify(masterQuestions, null, 2), 'utf8', (err) => {
    if (err) return res.status(500).json({ success: false, message: 'Failed to write questions.json' });
    return res.json({ ...successPayload, questions: masterQuestions });
  });
}

function savePresetsToFile(res, successPayload) {
  fs.writeFile(presetsFilePath, JSON.stringify(gamePresets, null, 2), 'utf8', (err) => {
    if (err) return res.status(500).json({ success: false, message: 'Failed to write presets.json' });
    return res.json(successPayload);
  });
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const MAX_ROOMS = 6;
const ROOM_NAMES = {
  ROOM1: 'Fremont Main',
  ROOM2: 'Fremont HS',
  ROOM3: 'Fremont MS',
  ROOM4: 'Tiffin',
  ROOM5: 'Sandusky',
  ROOM6: 'Northwood'
};

const DRAW_WAVE_SIZE = 6;
const DRAW_TIME_SECONDS = 35;
const DRAW_VOTE_SECONDS = 15;

const DRAW_PROMPTS = [
  'A slice of pizza',
  'A smiling sun wearing sunglasses',
  'A taco',
  'A rubber duck',
  'A hamburger',
  'An ice cream cone',
  'A donut with sprinkles',
  'A slice of watermelon',
  'A pineapple',
  'A banana',
  'A cactus in a pot',
  'A palm tree on an island',
  'A campfire',
  'A tent',
  'A snowman',
  'A snowflake',
  'A lightning bolt',
  'A rainbow',
  'A hot air balloon',
  'A sailboat',
  'A rocket ship',
  'A UFO',
  'A robot head',
  'A friendly ghost',
  'A smiley face sticking its tongue out',
  'A pair of glasses',
  'A crown',
  'A coffee mug',
  'A teapot',
  'A birthday cake with candles',
  'A cupcake',
  'A cookie with chocolate chips',
  'French fries',
  'A hot dog',
  'A fish',
  'A starfish',
  'A jellyfish',
  'A turtle',
  'A snail',
  'A butterfly',
  'A bee',
  'A ladybug',
  'A frog',
  'A cat face',
  'A dog bone',
  'A basketball',
  'A football',
  'A soccer ball',
  'A skateboard',
  'A guitar'
];

const COLOR_HUNT_ROUNDS_MIN = 1;
const COLOR_HUNT_ROUNDS_MAX = 10;
const COLOR_HUNT_TIME_SECONDS = 30;

function hexToRgb(hex) {
  const clean = String(hex || '#000000').replace('#', '');
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

function rgbToLab({ r, g, b }) {
  let rn = r / 255;
  let gn = g / 255;
  let bn = b / 255;

  rn = rn > 0.04045 ? Math.pow((rn + 0.055) / 1.055, 2.4) : rn / 12.92;
  gn = gn > 0.04045 ? Math.pow((gn + 0.055) / 1.055, 2.4) : gn / 12.92;
  bn = bn > 0.04045 ? Math.pow((bn + 0.055) / 1.055, 2.4) : bn / 12.92;

  const x = (rn * 0.4124 + gn * 0.3576 + bn * 0.1805) / 0.95047;
  const y = (rn * 0.2126 + gn * 0.7152 + bn * 0.0722) / 1.00000;
  const z = (rn * 0.0193 + gn * 0.1192 + bn * 0.9505) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : (7.787 * t) + (16 / 116));
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return {
    L: (116 * fy) - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz)
  };
}

function deltaE76(rgbA, rgbB) {
  const labA = rgbToLab(rgbA);
  const labB = rgbToLab(rgbB);
  return Math.sqrt(
    Math.pow(labA.L - labB.L, 2) +
    Math.pow(labA.a - labB.a, 2) +
    Math.pow(labA.b - labB.b, 2)
  );
}

const COLOR_HUNT_FAMILIES = [
  { family: 'Red', shades: [
    ['Crimson', '#DC143C'], ['Ruby', '#E0115F'], ['Scarlet', '#FF2400'], ['Cherry', '#DE3163'],
    ['Rosewood', '#65000B'], ['Brick', '#CB4154'], ['Garnet', '#733635'], ['Oxblood', '#4A0000'],
    ['Coral Red', '#FF4040'], ['Vermilion', '#E34234'], ['Candy Apple', '#FF0800'], ['Burgundy', '#800020'],
    ['Carmine', '#960018'], ['Hibiscus', '#B43757']
  ]},
  { family: 'Orange', shades: [
    ['Tangerine', '#F28500'], ['Amber', '#FFBF00'], ['Apricot', '#FBCEB1'], ['Rust', '#B7410E'],
    ['Persimmon', '#EC5800'], ['Burnt Orange', '#CC5500'], ['Marigold', '#EAA221'], ['Carrot', '#ED9121'],
    ['Pumpkin', '#FF7518'], ['Peach', '#FFE5B4'], ['Cinnamon', '#D2691E'], ['Copper', '#B87333'],
    ['Terracotta', '#E2725B'], ['Sienna', '#A0522D']
  ]},
  { family: 'Yellow', shades: [
    ['Lemon', '#FFF44F'], ['Canary', '#FFEF00'], ['Gold', '#FFD700'], ['Mustard', '#FFDB58'],
    ['Chartreuse', '#DFFF00'], ['Butter', '#FFF8DC'], ['Saffron', '#F4C430'], ['Honey', '#EB9605'],
    ['Flax', '#EEDC82'], ['Daffodil', '#FFFF31'], ['Ochre', '#CC7722'], ['Cream', '#FFFDD0'],
    ['Champagne', '#F7E7CE'], ['Straw', '#E4D96F']
  ]},
  { family: 'Green', shades: [
    ['Emerald', '#50C878'], ['Mint', '#98FF98'], ['Olive', '#808000'], ['Forest', '#228B22'],
    ['Lime', '#32CD32'], ['Sage', '#9DC183'], ['Hunter', '#355E3B'], ['Jade', '#00A86B'],
    ['Moss', '#8A9A5B'], ['Pine', '#01796F'], ['Pistachio', '#93C572'], ['Chartreuse Green', '#7FFF00'],
    ['Shamrock', '#009E60'], ['Avocado', '#568203']
  ]},
  { family: 'Teal & Cyan', shades: [
    ['Teal', '#008080'], ['Turquoise', '#40E0D0'], ['Aqua', '#00FFFF'], ['Seafoam', '#93E9BE'],
    ['Cyan', '#00B7EB'], ['Lagoon', '#2E8B57'], ['Peacock', '#005F69'], ['Ice Blue', '#AFEEEE'],
    ['Spruce', '#2C5E4F'], ['Caribbean', '#1CCAD8'], ['Cerulean', '#007BA7'], ['Glacier', '#78B1BF']
  ]},
  { family: 'Blue', shades: [
    ['Cobalt', '#0047AB'], ['Navy', '#000080'], ['Sky', '#87CEEB'], ['Royal', '#4169E1'],
    ['Sapphire', '#0F52BA'], ['Indigo', '#4B0082'], ['Denim', '#1560BD'], ['Periwinkle', '#CCCCFF'],
    ['Slate Blue', '#6A5ACD'], ['Ultramarine', '#3F00FF'], ['Powder Blue', '#B0E0E6'], ['Midnight', '#191970']
  ]},
  { family: 'Purple', shades: [
    ['Amethyst', '#9966CC'], ['Lavender', '#B57EDC'], ['Plum', '#8E4585'], ['Eggplant', '#614051'],
    ['Violet', '#8F00FF'], ['Orchid', '#DA70D6'], ['Grape', '#6F2DA8'], ['Lilac', '#C8A2C8'],
    ['Mulberry', '#C54B8C'], ['Iris', '#5A4FCF'], ['Thistle', '#D8BFD8'], ['Byzantium', '#702963']
  ]},
  { family: 'Pink & Neutral', shades: [
    ['Magenta', '#FF00FF'], ['Hot Pink', '#FF69B4'], ['Blush', '#DE5D83'], ['Salmon', '#FA8072'],
    ['Charcoal', '#36454F'], ['Slate', '#708090'], ['Taupe', '#483C32'], ['Sand', '#C2B280'],
    ['Espresso', '#3C280D'], ['Ivory', '#FFFFF0'], ['Pewter', '#8E9294'], ['Ash', '#B2BEB5']
  ]}
];

const COLOR_HUNT_SWATCHES = COLOR_HUNT_FAMILIES.flatMap(({ family, shades }) =>
  shades.map(([name, hex]) => ({
    name: name.trim(),
    family,
    hex,
    rgb: hexToRgb(hex)
  }))
);

const rooms = {};

function getOrCreateRoom(rawRoomCode) {
  const code = (rawRoomCode || 'ROOM1').trim().toUpperCase();
  if (!rooms[code]) {
    if (Object.keys(rooms).length >= MAX_ROOMS && !rooms[code]) return null;
    rooms[code] = {
      code: code,
      name: ROOM_NAMES[code] || code,
      activeSockets: {},
      activeQuestions: [],
      currentQuestionIndex: -1,
      questionTimer: null,
      intermissionTimer: null,
      timeLeft: QUESTION_DURATION,
      questionStartTime: 0,
      roundActive: false,
      isPaused: false,
      currentGameCategory: 'all',
      sabotageEnabled: true,
      previousRankings: {},
      playedQuestionHashes: [],
      isDemoMode: false,
      demoBotCount: 0,
      demoBotTimeouts: [],
      draw: {
        active: false,
        phase: 'idle',
        prompt: '',
        submissions: {},
        waves: [],
        currentWaveIndex: -1,
        votesByVoter: {},
        timer: null,
        timeLeft: 0
      },
      colorHunt: {
        active: false,
        phase: 'idle',
        roundNumber: 0,
        totalRounds: 1,
        usedNames: [],
        target: null,
        submissions: {},
        timer: null,
        nextRoundTimer: null,
        timeLeft: 0
      }
    };
  }
  return rooms[code];
}

function getSocketRoom(socket) {
  for (const code of Object.keys(rooms)) {
    if (rooms[code].activeSockets[socket.id]) return rooms[code];
  }
  return null;
}

function removeExistingPlayerSockets(username, currentSocketId) {
  let existingState = null;
  for (const code of Object.keys(rooms)) {
    for (const [id, player] of Object.entries(rooms[code].activeSockets)) {
      if (player.username === username && id !== currentSocketId) {
        existingState = { ...player };
        delete rooms[code].activeSockets[id];
        const oldSock = io.sockets.sockets.get(id);
        if (oldSock) {
          oldSock.leave(code);
          oldSock.disconnect(true);
        }
      }
    }
  }
  return existingState;
}

/* =========================================================
   ADMIN API
========================================================= */

app.post('/api/questions/list', (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  return res.json({ success: true, questions: masterQuestions });
});

app.post('/api/questions/add', (req, res) => {
  const { password, category, difficulty, question, options, answer, image } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!category || !difficulty || !question || !Array.isArray(options) || options.length !== 4 || answer === undefined) {
    return res.status(400).json({ success: false, message: 'Missing required fields.' });
  }

  const newQuestion = {
    category: `${category}: ${difficulty}`,
    question: question.trim(),
    options: options.map((opt) => opt.trim()),
    answer: parseInt(answer, 10)
  };
  if (image && image.trim() !== '') newQuestion.image = image.trim();

  masterQuestions.push(newQuestion);
  saveQuestionsToFile(res, { success: true, totalQuestions: masterQuestions.length });
});

app.post('/api/questions/edit', (req, res) => {
  const { password, index, category, question, options, answer, image } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });

  const qIndex = parseInt(index, 10);
  if (isNaN(qIndex) || qIndex < 0 || qIndex >= masterQuestions.length) {
    return res.status(400).json({ success: false, message: 'Invalid question index.' });
  }
  if (!category || !question || !Array.isArray(options) || options.length !== 4 || answer === undefined) {
    return res.status(400).json({ success: false, message: 'Missing required fields.' });
  }

  const updatedQ = {
    category: category.trim(),
    question: question.trim(),
    options: options.map((opt) => String(opt).trim()),
    answer: parseInt(answer, 10)
  };
  if (image && String(image).trim() !== '') updatedQ.image = String(image).trim();

  masterQuestions[qIndex] = updatedQ;
  saveQuestionsToFile(res, { success: true, message: 'Question updated successfully.' });
});

app.post('/api/questions/bulk', (req, res) => {
  const { password, questions } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ success: false, message: 'No questions provided.' });
  }

  const validQuestions = [];
  const existingHashes = new Set(masterQuestions.map((q) => normalizeQuestionKey(q.question)));

  for (const q of questions) {
    if (q.category && q.question && Array.isArray(q.options) && q.options.length >= 2 && q.answer !== undefined) {
      const hash = normalizeQuestionKey(q.question);
      if (!existingHashes.has(hash)) {
        existingHashes.add(hash);
        const formatted = {
          category: q.category.trim(),
          question: q.question.trim(),
          options: q.options.map((opt) => String(opt).trim()),
          answer: parseInt(q.answer, 10)
        };
        if (q.image && String(q.image).trim() !== '') formatted.image = String(q.image).trim();
        validQuestions.push(formatted);
      }
    }
  }

  if (validQuestions.length === 0) return res.status(400).json({ success: false, message: 'No unique new rows found.' });

  masterQuestions.push(...validQuestions);
  saveQuestionsToFile(res, { success: true, addedCount: validQuestions.length, totalQuestions: masterQuestions.length });
});

app.post('/api/questions/delete', (req, res) => {
  const { password, index } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  const qIndex = parseInt(index, 10);
  if (isNaN(qIndex) || qIndex < 0 || qIndex >= masterQuestions.length) {
    return res.status(400).json({ success: false, message: 'Invalid index.' });
  }

  masterQuestions.splice(qIndex, 1);
  saveQuestionsToFile(res, { success: true, totalQuestions: masterQuestions.length });
});

app.post('/api/questions/bulk-delete', (req, res) => {
  const { password, indices } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!Array.isArray(indices) || indices.length === 0) {
    return res.status(400).json({ success: false, message: 'No indices provided.' });
  }

  const sortedIndices = [...indices].map((i) => parseInt(i, 10)).filter((i) => !isNaN(i)).sort((a, b) => b - a);

  let deletedCount = 0;
  for (const idx of sortedIndices) {
    if (idx >= 0 && idx < masterQuestions.length) {
      masterQuestions.splice(idx, 1);
      deletedCount++;
    }
  }

  saveQuestionsToFile(res, { success: true, deletedCount, totalQuestions: masterQuestions.length });
});

app.get('/api/presets/list', (req, res) => {
  return res.json({ success: true, presets: gamePresets });
});

app.post('/api/presets/save', (req, res) => {
  const { password, name, questionIndices } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });

  const cleanName = (name || '').trim();
  if (!cleanName || !Array.isArray(questionIndices) || questionIndices.length === 0) {
    return res.status(400).json({ success: false, message: 'Name and questions required.' });
  }

  const presetQuestions = [];
  questionIndices.forEach((idx) => {
    if (masterQuestions[idx]) presetQuestions.push(masterQuestions[idx]);
  });

  if (presetQuestions.length === 0) {
    return res.status(400).json({ success: false, message: 'No valid questions found.' });
  }

  gamePresets[cleanName] = presetQuestions;
  savePresetsToFile(res, { success: true, name: cleanName, count: presetQuestions.length, presets: gamePresets });
});

app.post('/api/presets/delete', (req, res) => {
  const { password, name } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!name || !gamePresets[name]) return res.status(400).json({ success: false, message: 'Preset not found.' });

  delete gamePresets[name];
  savePresetsToFile(res, { success: true, presets: gamePresets });
});

app.post('/api/players/list', async (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!pool) {
    const list = Object.values(memoryPlayers).sort((a, b) => b.career_score - a.career_score);
    return res.json({ success: true, players: list });
  }

  try {
    const result = await pool.query('SELECT username, badge, high_score, career_score, games_played, achievements, updated_at FROM players ORDER BY career_score DESC;');
    res.json({ success: true, players: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/players/action', async (req, res) => {
  const { password, username, action } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });
  if (!username) return res.status(400).json({ success: false, message: 'Username required.' });

  const cleanUser = username.trim().toLowerCase();

  try {
    if (action === 'reset_scores') {
      if (pool) {
        await pool.query('UPDATE players SET high_score = 0, updated_at = NOW() WHERE username = $1;', [cleanUser]);
        await pool.query('UPDATE room_scores SET high_score = 0 WHERE username = $1;', [cleanUser]);
        await pool.query('UPDATE category_scores SET high_score = 0 WHERE username = $1;', [cleanUser]);
      } else if (memoryPlayers[cleanUser]) {
        memoryPlayers[cleanUser].high_score = 0;
        Object.keys(memoryRoomScores).forEach((k) => {
          if (k.startsWith(`${cleanUser}:`)) memoryRoomScores[k].high_score = 0;
        });
        Object.keys(memoryCategoryScores).forEach((k) => {
          if (k.startsWith(`${cleanUser}:`)) memoryCategoryScores[k].high_score = 0;
        });
      }
      return res.json({ success: true, message: `High scores reset for ${cleanUser}. Career XP and badges preserved.` });
    } else if (action === 'delete_ban') {
      if (pool) {
        await pool.query('DELETE FROM players WHERE username = $1;', [cleanUser]);
        await pool.query('DELETE FROM room_scores WHERE username = $1;', [cleanUser]);
        await pool.query('DELETE FROM category_scores WHERE username = $1;', [cleanUser]);
      }
      delete memoryPlayers[cleanUser];
      Object.keys(memoryRoomScores).forEach((k) => {
        if (k.startsWith(`${cleanUser}:`)) delete memoryRoomScores[k];
      });
      Object.keys(memoryCategoryScores).forEach((k) => {
        if (k.startsWith(`${cleanUser}:`)) delete memoryCategoryScores[k];
      });

      for (const code of Object.keys(rooms)) {
        disconnectPlayerByUsername(rooms[code], cleanUser, 'Your profile was removed by the administrator.');
      }
      return res.json({ success: true, message: `Player ${cleanUser} deleted and banned.` });
    }
    return res.status(400).json({ success: false, message: 'Invalid action.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/players/bulk', async (req, res) => {
  const { password, action } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ success: false, message: 'Invalid admin passcode.' });

  try {
    if (action === 'reset_all_scores') {
      if (pool) {
        await pool.query('UPDATE players SET high_score = 0, updated_at = NOW();');
        await pool.query('UPDATE room_scores SET high_score = 0;');
        await pool.query('UPDATE category_scores SET high_score = 0;');
      }
      Object.keys(memoryPlayers).forEach((u) => {
        memoryPlayers[u].high_score = 0;
      });
      Object.keys(memoryRoomScores).forEach((k) => {
        memoryRoomScores[k].high_score = 0;
      });
      Object.keys(memoryCategoryScores).forEach((k) => {
        memoryCategoryScores[k].high_score = 0;
      });
      return res.json({ success: true, message: 'Leaderboards reset to 0. All player career XP and badges have been preserved.' });
    } else if (action === 'wipe_all_players') {
      if (pool) {
        await pool.query('TRUNCATE TABLE category_scores;');
        await pool.query('TRUNCATE TABLE room_scores;');
        await pool.query('TRUNCATE TABLE players;');
      }
      Object.keys(memoryPlayers).forEach((k) => delete memoryPlayers[k]);
      Object.keys(memoryRoomScores).forEach((k) => delete memoryRoomScores[k]);
      Object.keys(memoryCategoryScores).forEach((k) => delete memoryCategoryScores[k]);

      for (const code of Object.keys(rooms)) {
        Object.keys(rooms[code].activeSockets).forEach((id) => {
          const sock = io.sockets.sockets.get(id);
          if (sock) {
            sock.emit('player:kicked', 'All player accounts were reset by the host.');
            sock.disconnect(true);
          }
        });
        rooms[code].activeSockets = {};
        io.to(code).emit('game:player_list', []);
      }
      return res.json({ success: true, message: 'All player profiles wiped.' });
    }
    return res.status(400).json({ success: false, message: 'Invalid bulk action.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function disconnectPlayerByUsername(room, username, reason) {
  if (!room) return;
  Object.keys(room.activeSockets).forEach((id) => {
    if (room.activeSockets[id].username === username) {
      const sock = io.sockets.sockets.get(id);
      if (sock) {
        sock.emit('player:kicked', reason || 'You were kicked from the match.');
        sock.disconnect(true);
      }
      delete room.activeSockets[id];
    }
  });
  io.to(room.code).emit('game:player_list', getLobbyPlayers(room));
}

app.get('/api/leaderboards', async (req, res) => {
  const roomScope = (req.query.room || 'all').toUpperCase();
  const category = (req.query.category || 'all').toLowerCase();

  if (!pool) {
    let list = [];
    if (category !== 'all') {
      list = Object.values(memoryCategoryScores).filter((c) => c.category === category);
      if (roomScope !== 'ALL') {
        const roomUsers = new Set(Object.values(memoryRoomScores).filter((r) => r.room_code === roomScope).map((r) => r.username));
        list = list.filter((item) => roomUsers.has(item.username));
      }
    } else if (roomScope !== 'ALL') {
      list = Object.values(memoryRoomScores).filter((r) => r.room_code === roomScope);
    } else {
      list = Object.values(memoryPlayers);
    }

    const highScores = [...list]
      .sort((a, b) => b.high_score - a.high_score)
      .slice(0, 100)
      .map((p) => ({
        username: p.username,
        badge: (memoryPlayers[p.username] || {}).badge || p.badge || '',
        score: p.high_score,
        games_played: p.games_played || 1
      }));

    const careerScores = [...list]
      .sort((a, b) => b.career_score - a.career_score)
      .slice(0, 100)
      .map((p) => ({
        username: p.username,
        badge: (memoryPlayers[p.username] || {}).badge || p.badge || '',
        score: p.career_score,
        games_played: p.games_played || 1
      }));

    return res.json({ highScores, careerScores });
  }

  try {
    let highQuery = '';
    let careerQuery = '';
    let params = [];

    if (category !== 'all') {
      if (roomScope === 'ALL') {
        highQuery = `
          SELECT p.username, p.badge, c.high_score AS score, c.games_played
          FROM category_scores c
          JOIN players p ON c.username = p.username
          WHERE c.category = $1
          ORDER BY c.high_score DESC LIMIT 100;
        `;
        careerQuery = `
          SELECT p.username, p.badge, c.career_score AS score, c.games_played
          FROM category_scores c
          JOIN players p ON c.username = p.username
          WHERE c.category = $1
          ORDER BY c.career_score DESC LIMIT 100;
        `;
        params = [category];
      } else {
        highQuery = `
          SELECT p.username, p.badge, c.high_score AS score, c.games_played
          FROM category_scores c
          JOIN players p ON c.username = p.username
          JOIN room_scores r ON r.username = p.username
          WHERE c.category = $1 AND r.room_code = $2
          ORDER BY c.high_score DESC LIMIT 100;
        `;
        careerQuery = `
          SELECT p.username, p.badge, c.career_score AS score, c.games_played
          FROM category_scores c
          JOIN players p ON c.username = p.username
          JOIN room_scores r ON r.username = p.username
          WHERE c.category = $1 AND r.room_code = $2
          ORDER BY c.career_score DESC LIMIT 100;
        `;
        params = [category, roomScope];
      }
    } else if (roomScope === 'ALL') {
      highQuery = 'SELECT username, badge, high_score AS score, games_played FROM players ORDER BY high_score DESC LIMIT 100;';
      careerQuery = 'SELECT username, badge, career_score AS score, games_played FROM players ORDER BY career_score DESC LIMIT 100;';
      params = [];
    } else {
      highQuery = `
        SELECT r.username, p.badge, r.high_score AS score, r.games_played
        FROM room_scores r
        LEFT JOIN players p ON r.username = p.username
        WHERE r.room_code = $1
        ORDER BY r.high_score DESC LIMIT 100;
      `;
      careerQuery = `
        SELECT r.username, p.badge, r.career_score AS score, r.games_played
        FROM room_scores r
        LEFT JOIN players p ON r.username = p.username
        WHERE r.room_code = $1
        ORDER BY r.career_score DESC LIMIT 100;
      `;
      params = [roomScope];
    }

    const highScores = (await pool.query(highQuery, params)).rows;
    const careerScores = (await pool.query(careerQuery, params)).rows;

    return res.json({ highScores, careerScores });
  } catch (err) {
    console.error('Leaderboard query error:', err);
    res.status(500).json({ error: err.message });
  }
});

function getStreakMultiplier(streak) {
  if (streak >= 20) return 3.0;
  if (streak >= 10) return 2.0;
  if (streak >= 5) return 1.5;
  if (streak >= 2) return 1.2;
  return 1.0;
}

function getStreakLabel(streak) {
  if (streak >= 20) return 'Trivia Legend (3.0x)';
  if (streak >= 10) return 'Unstoppable (2.0x)';
  if (streak >= 5) return 'On Fire (1.5x)';
  if (streak >= 2) return 'Warm Up (1.2x)';
  return '';
}

const ACHIEVEMENTS_DEF = {
  flawless: { name: 'Flawless Victory', icon: '🎯', desc: 'Answer every question correctly in a match' },
  lightning: { name: 'Lightning Fast', icon: '💨', desc: 'Submit a correct answer in under 1.0s' },
  elevator: { name: 'The Elevator', icon: '🧗‍♂️', desc: 'Climb 5+ spots during final 3 questions' },
  ice: { name: 'Ice in the Veins', icon: '🧊', desc: 'Win match on the very last question' },
  lucky: { name: 'Lucky Guess', icon: '🍀', desc: 'Correct answer with <1s remaining' },
  speed_demon: { name: 'Speed Demon', icon: '⚡', desc: 'Answer correctly in under 1.5s' },
  comeback: { name: 'The Comeback Kid', icon: '🛡️', desc: 'Climb from bottom 50% to top 3' },
  brainiac: { name: 'Brainiac', icon: '🧠', desc: 'Answer 3 hard questions correctly in a match' },
  sniper: { name: 'Sniper', icon: '🎯', desc: 'Avg reaction <2s with 80%+ accuracy' },
  last_hero: { name: 'Last Second Hero', icon: '⏰', desc: 'Correct within final 0.5s three times' },
  neck_neck: { name: 'Neck and Neck', icon: '🤝', desc: 'Finish match tied for 1st place' },
  clean_sweep: { name: 'Clean Sweep', icon: '🧹', desc: 'Get a correct answer where <20% of room did' },
  wave_rider: { name: 'Wave Rider', icon: '🌊', desc: 'Move up/down rank 3+ times and finish Top 3' },
  streak_master: { name: 'Streak Master', icon: '🔥', desc: 'Maintain streak across games' },
  magma: { name: 'Magma Flow', icon: '🌋', desc: 'Reach a 2.0x streak multiplier (10 streak)' },
  wall: { name: 'The Wall', icon: '🧱', desc: 'Maintain active streak for 5 games' },
  double_trouble: { name: 'Double Trouble', icon: '💥', desc: 'Earn two streak boosts in one match' },
  space_cadet: { name: 'Space Cadet', icon: '🚀', desc: 'Cross 10,000 Career XP' },
  snack_master: { name: 'Snack Master', icon: '🍕', desc: 'Cross 30,000 Career XP' },
  trailblazer: { name: 'Trailblazer', icon: '🤠', desc: 'Cross 75,000 Career XP' },
  speed_racer: { name: 'Speed Racer', icon: '🏎️', desc: 'Cross 175,000 Career XP' },
  clever_fox: { name: 'Clever Fox', icon: '🦊', desc: 'Cross 400,000 Career XP' },
  monarch: { name: 'Trivia Monarch', icon: '👑', desc: 'Cross 1,000,000 Career XP' },
  night_owl: { name: 'Night Owl', icon: '🦉', desc: 'Play a match past 9:00 PM' },
  early_bird: { name: 'Early Bird', icon: '🌱', desc: 'Play a match before 10:00 AM' },
  marathon: { name: 'Marathon Runner', icon: '🕹️', desc: 'Complete 10 matches in one day' },
  high_roller: { name: 'High Roller', icon: '🌟', desc: 'Score over 8,000 points in a single match' },
  centurion: { name: 'Centurion', icon: '🏆', desc: 'Complete 100 lifetime matches' },
  gold_digger: { name: 'Gold Digger', icon: '🥇', desc: 'Secure 1st place in 5 different matches' }
};

/* =========================================================
   SCALABLE DEMO SIMULATION & SABOTAGE ENGINE
========================================================= */
const BOT_NAMES = [
  'Alex', 'Maya', 'Jordan', 'Sam', 'Riley', 'Taylor', 'Morgan', 'Casey', 'Avery', 'Dakota',
  'Skyler', 'Quinn', 'Peyton', 'Reese', 'Cameron', 'Logan', 'Parker', 'Kendall', 'Rowan', 'Hayden',
  'Finley', 'Emerson', 'Harper', 'Sawyer', 'Eden', 'Elliot', 'Amari', 'Kai', 'River', 'Dallas',
  'Phoenix', 'Remy', 'Sage', 'Milan', 'Tatum', 'Shiloh', 'Lennon', 'Charlie', 'Blake', 'Harley',
  'Jessie', 'Frankie', 'Sloan', 'Sterling', 'Micah', 'Nico', 'Rory', 'Winter', 'Justice', 'Oakley'
];
const BOT_BADGES = ['⚡', '🧠', '🎯', '🔥', '🤠', '🚀', '🍕', '🏎️', '🦊', '👑', '🦉', '🌟', '🏆', '🥇', '🧊', '🍀'];

function clearDemoBotTimeouts(room) {
  if (room && room.demoBotTimeouts) {
    room.demoBotTimeouts.forEach(clearTimeout);
    room.demoBotTimeouts = [];
  }
}

function seedDemoBots(room, count = 50) {
  const targetCount = Math.min(count, BOT_NAMES.length);
  for (let i = 0; i < targetCount; i++) {
    const id = `bot_${i + 1}`;
    const name = BOT_NAMES[i];
    const badge = BOT_BADGES[i % BOT_BADGES.length];
    const skill = parseFloat((0.45 + Math.random() * 0.45).toFixed(2));

    room.activeSockets[id] = {
      username: name,
      badge: badge,
      score: 0,
      sabotageEnergy: 0,
      currentAnswer: null,
      answerTimeLeft: 0,
      reactionSeconds: null,
      roundPointsEarned: 0,
      streak: 0,
      bestStreak: 0,
      reactionTimes: [],
      lowestRankDuringGame: 1,
      finalQuestionsPoints: 0,
      correctAnswersCount: 0,
      totalQuestionsAnswered: 0,
      hardQuestionsCorrect: 0,
      isBot: true,
      skill: skill
    };
  }
}

function scheduleBotAnswers(room, correctIdx) {
  clearDemoBotTimeouts(room);
  if (!room.isDemoMode || !room.roundActive) return;

  Object.keys(room.activeSockets).forEach((id) => {
    const p = room.activeSockets[id];
    if (!p || !p.isBot) return;

    const delay = Math.floor(Math.random() * 8800) + 700;

    const t = setTimeout(() => {
      if (!room.roundActive || p.currentAnswer !== null) return;

      const answerTimeLeft = Math.max(1, room.timeLeft);
      const elapsedSeconds = parseFloat((delay / 1000).toFixed(2));

      const isCorrect = Math.random() < p.skill;
      let chosenAnswer = correctIdx;
      if (!isCorrect) {
        const wrongAnswers = [0, 1, 2, 3].filter((idx) => idx !== correctIdx);
        chosenAnswer = wrongAnswers[Math.floor(Math.random() * wrongAnswers.length)];
      }

      p.currentAnswer = chosenAnswer;
      p.answerTimeLeft = answerTimeLeft;
      p.reactionSeconds = elapsedSeconds;
      p.reactionTimes.push(elapsedSeconds);
      p.totalQuestionsAnswered++;

      if (isCorrect) {
        p.sabotageEnergy = Math.min(3, (p.sabotageEnergy || 0) + 1);
      }

      const totalPlayers = Object.keys(room.activeSockets).length;
      const answeredPlayers = Object.values(room.activeSockets).filter((pl) => pl.currentAnswer !== null).length;

      io.to(room.code).emit('game:submission_update', {
        username: p.username,
        badge: p.badge,
        socketId: id,
        submittedCount: answeredPlayers,
        totalCount: totalPlayers
      });

      if (totalPlayers > 0 && answeredPlayers >= totalPlayers && room.timeLeft > 2) {
        room.timeLeft = 2;
      }
    }, delay);

    room.demoBotTimeouts.push(t);
  });
}

io.on('connection', (socket) => {
  socket.on('host:join_room', (roomCode) => {
    const room = getOrCreateRoom(roomCode);
    if (!room) return socket.emit('room:error', `Maximum active rooms (${MAX_ROOMS}) reached.`);
    socket.join(room.code);
    socket.emit('host:room_joined', {
      roomCode: room.code,
      roomName: room.name,
      players: getLobbyPlayers(room)
    });
  });

  socket.on('player:auth', async ({ username, pin, roomCode }) => {
    const cleanUser = (username || '').trim().toLowerCase();
    const cleanPin = (pin || '').trim();
    const targetRoomCode = (roomCode || 'ROOM1').trim().toUpperCase();

    if (!cleanUser || !cleanPin || cleanUser.length < 2 || cleanPin.length < 4) {
      return socket.emit('player:auth_error', 'Username (2+ chars) and 4-digit PIN required.');
    }

    const room = getOrCreateRoom(targetRoomCode);
    if (!room) return socket.emit('player:auth_error', `Room ${targetRoomCode} unavailable.`);

    try {
      let playerProfile = { username: cleanUser, pin: cleanPin, badge: '', high_score: 0, career_score: 0, games_played: 0, achievements: [] };

      if (pool) {
        const existing = await pool.query('SELECT * FROM players WHERE username = $1;', [cleanUser]);
        if (existing.rows.length > 0) {
          if (existing.rows[0].pin !== cleanPin) {
            return socket.emit('player:auth_error', `Username "${cleanUser}" taken. Enter correct PIN.`);
          }
          playerProfile = existing.rows[0];
          playerProfile.achievements = playerProfile.achievements || [];
        } else {
          await pool.query(
            'INSERT INTO players (username, pin, badge, high_score, career_score, games_played, achievements) VALUES ($1, $2, $3, 0, 0, 0, ARRAY[]::TEXT[]);',
            [cleanUser, cleanPin, '']
          );
        }
      } else if (memoryPlayers[cleanUser]) {
        if (memoryPlayers[cleanUser].pin !== cleanPin) {
          return socket.emit('player:auth_error', `Username "${cleanUser}" taken. Enter correct PIN.`);
        }
        playerProfile = memoryPlayers[cleanUser];
      } else {
        memoryPlayers[cleanUser] = playerProfile;
      }

      const previousState = removeExistingPlayerSockets(cleanUser, socket.id);

      socket.join(room.code);

      room.activeSockets[socket.id] = {
        username: cleanUser,
        badge: playerProfile.badge || '',
        score: previousState ? previousState.score : 0,
        sabotageEnergy: previousState ? previousState.sabotageEnergy : 0,
        currentAnswer: previousState ? previousState.currentAnswer : null,
        answerTimeLeft: previousState ? previousState.answerTimeLeft : 0,
        reactionSeconds: previousState ? previousState.reactionSeconds : null,
        roundPointsEarned: previousState ? previousState.roundPointsEarned : 0,
        streak: previousState ? previousState.streak : 0,
        bestStreak: previousState ? previousState.bestStreak : 0,
        reactionTimes: previousState ? previousState.reactionTimes : [],
        lowestRankDuringGame: previousState ? previousState.lowestRankDuringGame : 1,
        finalQuestionsPoints: previousState ? previousState.finalQuestionsPoints : 0,
        correctAnswersCount: previousState ? previousState.correctAnswersCount : 0,
        totalQuestionsAnswered: previousState ? previousState.totalQuestionsAnswered : 0,
        hardQuestionsCorrect: previousState ? previousState.hardQuestionsCorrect : 0
      };

      socket.emit('player:authenticated', {
        username: cleanUser,
        badge: playerProfile.badge || '',
        roomCode: room.code,
        roomName: room.name,
        highScore: playerProfile.high_score,
        careerScore: playerProfile.career_score,
        gamesPlayed: playerProfile.games_played,
        achievements: playerProfile.achievements || [],
        inProgress: room.roundActive
      });

      io.to(room.code).emit('game:player_list', getLobbyPlayers(room));

      if (room.roundActive && room.currentQuestionIndex >= 0 && room.activeQuestions[room.currentQuestionIndex]) {
        const currentQ = room.activeQuestions[room.currentQuestionIndex];
        const connectedList = Object.values(room.activeSockets).map((p) => ({
          name: p.username,
          badge: p.badge,
          answered: p.currentAnswer !== null
        }));
        const standings = getCurrentGameStandings(room);
        const myRank = standings.findIndex((s) => s.id === socket.id) + 1;

        socket.emit('game:new_question', {
          category: currentQ.category,
          question: currentQ.question,
          image: currentQ.image || null,
          options: currentQ.options,
          questionNumber: room.currentQuestionIndex + 1,
          totalQuestions: room.activeQuestions.length,
          timeLeft: room.timeLeft,
          duration: QUESTION_DURATION,
          connectedPlayers: connectedList,
          alreadyAnswered: room.activeSockets[socket.id].currentAnswer !== null,
          sabotageEnergy: room.activeSockets[socket.id].sabotageEnergy,
          sabotageEnabled: room.sabotageEnabled !== false,
          myRank: myRank
        });
      }
    } catch (err) {
      console.error('Login error detail:', err);
      socket.emit('player:auth_error', 'Server error logging in.');
    }
  });

  socket.on('player:set_badge', async (badgeIcon) => {
    const room = getSocketRoom(socket);
    if (!room || !room.activeSockets[socket.id]) return;
    const p = room.activeSockets[socket.id];
    const cleanBadge = (badgeIcon || '').trim();

    try {
      let unlocked = [];
      if (pool) {
        const res = await pool.query('SELECT achievements FROM players WHERE username = $1;', [p.username]);
        if (res.rows.length > 0) unlocked = res.rows[0].achievements || [];
        await pool.query('UPDATE players SET badge = $1 WHERE username = $2;', [cleanBadge, p.username]);
      } else {
        const profile = memoryPlayers[p.username];
        if (profile) {
          unlocked = profile.achievements || [];
          profile.badge = cleanBadge;
        }
      }

      const isValid = cleanBadge === '' || Object.values(ACHIEVEMENTS_DEF).some((a) => a.icon === cleanBadge && unlocked.includes(a.name));
      if (isValid) {
        p.badge = cleanBadge;
        socket.emit('player:badge_updated', cleanBadge);
        io.to(room.code).emit('game:player_list', getLobbyPlayers(room));
      }
    } catch (e) {
      console.error('Error setting badge:', e);
    }
  });

  socket.on('player:launch_sabotage', ({ targetRank, sabotageType }) => {
    const room = getSocketRoom(socket);
    if (!room || !room.roundActive || room.sabotageEnabled === false) return;

    const sender = room.activeSockets[socket.id];
    if (!sender) return;

    const standings = getCurrentGameStandings(room);
    const totalPlayers = standings.length;
    if (totalPlayers < 2) return;

    const senderIndex = standings.findIndex((s) => s.id === socket.id);
    const myRank = senderIndex + 1;

    if (myRank === 1) {
      return socket.emit('sabotage:error', '1st place cannot sabotage. Defend your crown.');
    }

    let requiredEnergy = 3;
    if (targetRank === 1) requiredEnergy = 3;
    else if (targetRank === 2) requiredEnergy = 2;
    else if (targetRank === 3) requiredEnergy = 1;

    if ((sender.sabotageEnergy || 0) < requiredEnergy) {
      return socket.emit('sabotage:error', `Need ${requiredEnergy} energy to target #${targetRank}.`);
    }

    const targetIdx = targetRank - 1;
    if (targetIdx < 0 || targetIdx >= standings.length) {
      return socket.emit('sabotage:error', `Target #${targetRank} not found in game.`);
    }

    const targetItem = standings[targetIdx];
    if (targetItem.id === socket.id) {
      return socket.emit('sabotage:error', "You can't sabotage yourself.");
    }

    sender.sabotageEnergy -= requiredEnergy;
    socket.emit('sabotage:success', { remainingEnergy: sender.sabotageEnergy, targetName: targetItem.name });

    const targetSocket = io.sockets.sockets.get(targetItem.id);
    if (targetSocket) {
      targetSocket.emit('game:incoming_sabotage', {
        sabotageType: sabotageType,
        attackerName: sender.username
      });
    }

    io.to(room.code).emit('game:sabotage_triggered', {
      targetName: targetItem.name,
      targetRank: targetRank,
      sabotageType: sabotageType
    });
  });

  socket.on('player:submit_answer', (answerIndex) => {
    const room = getSocketRoom(socket);
    if (!room) return;

    if (room.roundActive && room.activeSockets[socket.id] && room.activeSockets[socket.id].currentAnswer === null) {
      const now = Date.now();
      const elapsedSeconds = Math.max(0.1, (now - room.questionStartTime) / 1000);

      const p = room.activeSockets[socket.id];
      p.currentAnswer = answerIndex;
      p.answerTimeLeft = room.timeLeft;
      p.reactionSeconds = parseFloat(elapsedSeconds.toFixed(2));
      p.reactionTimes.push(p.reactionSeconds);
      p.totalQuestionsAnswered++;

      socket.emit('player:answer_received', answerIndex);

      const totalPlayers = Object.keys(room.activeSockets).length;
      const answeredPlayers = Object.values(room.activeSockets).filter((pl) => pl.currentAnswer !== null).length;

      io.to(room.code).emit('game:submission_update', {
        username: p.username,
        badge: p.badge,
        socketId: socket.id,
        submittedCount: answeredPlayers,
        totalCount: totalPlayers
      });

      if (totalPlayers > 0 && answeredPlayers >= totalPlayers && room.timeLeft > 2) {
        room.timeLeft = 2;
      }
    }
  });

  socket.on('host:kick_player', (targetUsername) => {
    const room = getSocketRoom(socket) || getOrCreateRoom('ROOM1');
    if (room) disconnectPlayerByUsername(room, targetUsername, 'You were removed by the host.');
  });

  socket.on('host:reset_leaderboards', async () => {
    try {
      if (pool) {
        await pool.query('UPDATE players SET high_score = 0, updated_at = NOW();');
        await pool.query('UPDATE room_scores SET high_score = 0;');
        await pool.query('UPDATE category_scores SET high_score = 0;');
      }
      Object.keys(memoryPlayers).forEach((u) => {
        memoryPlayers[u].high_score = 0;
      });
      Object.keys(memoryRoomScores).forEach((k) => {
        memoryRoomScores[k].high_score = 0;
      });
      Object.keys(memoryCategoryScores).forEach((k) => {
        memoryCategoryScores[k].high_score = 0;
      });
      socket.emit('host:action_feedback', 'Leaderboard high scores reset. Career XP and achievement badges have been preserved.');
    } catch (e) {
      socket.emit('host:action_feedback', 'Error resetting leaderboards.');
    }
  });

  socket.on('host:start_game', (config) => {
    const roomCode = (config.roomCode || 'ROOM1').trim().toUpperCase();
    const room = getOrCreateRoom(roomCode);
    if (!room) return;

    clearInterval(room.questionTimer);
    clearTimeout(room.intermissionTimer);
    clearInterval(room.draw.timer);
    clearInterval(room.colorHunt.timer);
    clearTimeout(room.colorHunt.nextRoundTimer);
    clearDemoBotTimeouts(room);
    room.draw.active = false;
    room.draw.phase = 'idle';
    room.colorHunt.active = false;
    room.colorHunt.phase = 'idle';

    room.isDemoMode = !!config.isDemo;
    room.sabotageEnabled = config.sabotageEnabled !== false;
    const requestedBotCount = parseInt(config.botCount, 10) || 50;

    Object.keys(room.activeSockets).forEach((id) => {
      const p = room.activeSockets[id];
      if (p.isBot) {
        delete room.activeSockets[id];
        return;
      }
      p.score = 0;
      p.sabotageEnergy = 0;
      p.currentAnswer = null;
      p.answerTimeLeft = 0;
      p.reactionSeconds = null;
      p.roundPointsEarned = 0;
      p.streak = 0;
      p.bestStreak = 0;
      p.reactionTimes = [];
      p.lowestRankDuringGame = 1;
      p.finalQuestionsPoints = 0;
      p.correctAnswersCount = 0;
      p.totalQuestionsAnswered = 0;
      p.hardQuestionsCorrect = 0;
    });

    if (room.isDemoMode) {
      seedDemoBots(room, requestedBotCount);
    }

    io.to(room.code).emit('game:player_list', getLobbyPlayers(room));

    room.previousRankings = {};
    room.isPaused = false;

    const chosenPreset = config.preset && config.preset !== 'none' ? gamePresets[config.preset] : null;
    let eligible = [];

    if (chosenPreset && chosenPreset.length > 0) {
      room.currentGameCategory = `Preset: ${config.preset}`;
      eligible = chosenPreset;
    } else {
      room.currentGameCategory = config.category || 'all';
      const requestedDifficulty = config.difficulty || 'all';

      eligible = masterQuestions.filter((q) => {
        const cat = (q.category || '').toLowerCase();
        let matchCat = false;
        if (room.currentGameCategory === 'all') matchCat = true;
        else if (room.currentGameCategory === 'christmas_quotes') matchCat = cat.includes('christmas movie quotes');
        else if (room.currentGameCategory === 'christmas') matchCat = cat.includes('christmas');
        else if (room.currentGameCategory === 'bible') matchCat = cat.includes('bible');
        else if (room.currentGameCategory === 'movie') matchCat = cat.includes('movie');
        else if (room.currentGameCategory === 'music') matchCat = cat.includes('music') || cat.includes('pop culture');
        else if (room.currentGameCategory === 'food') matchCat = cat.includes('food') || cat.includes('snack');
        else if (room.currentGameCategory === 'superhero') matchCat = cat.includes('superhero') || cat.includes('marvel') || cat.includes('sci-fi') || cat.includes('star wars');
        else if (room.currentGameCategory === 'sports') matchCat = cat.includes('sport') || cat.includes('record');
        else if (room.currentGameCategory === 'factorcap') matchCat = cat.includes('cap') || cat.includes('fact');
        else if (room.currentGameCategory === 'disney') matchCat = cat.includes('disney') || cat.includes('pixar') || cat.includes('animation');
        if (!matchCat) return false;

        switch (requestedDifficulty) {
          case 'easy': return cat.includes('easy');
          case 'medium': return cat.includes('medium');
          case 'hard': return cat.includes('hard');
          case 'easy_medium': return cat.includes('easy') || cat.includes('medium');
          case 'medium_hard': return cat.includes('medium') || cat.includes('hard');
          default: return true;
        }
      });

      if (eligible.length === 0) {
        const searchTerm = room.currentGameCategory === 'christmas_quotes' ? 'christmas' : room.currentGameCategory;
        const catOnly = masterQuestions.filter((q) => (q.category || '').toLowerCase().includes(searchTerm));
        eligible = catOnly.length > 0 ? catOnly : masterQuestions;
      }
    }

    const requestedCount = parseInt(config.count, 10) || 10;
    if (!room.playedQuestionHashes) room.playedQuestionHashes = [];

    let poolCandidates = eligible.filter((q) => !room.playedQuestionHashes.includes(normalizeQuestionKey(q.question)));

    if (poolCandidates.length < requestedCount) {
      const halfSize = Math.max(1, Math.floor(eligible.length / 2));
      room.playedQuestionHashes = room.playedQuestionHashes.slice(-halfSize);
      poolCandidates = eligible.filter((q) => !room.playedQuestionHashes.includes(normalizeQuestionKey(q.question)));
      if (poolCandidates.length === 0) poolCandidates = eligible;
    }

    const shuffled = shuffle(poolCandidates);
    const selected = shuffled.slice(0, Math.min(requestedCount, shuffled.length));

    selected.forEach((q) => {
      room.playedQuestionHashes.push(normalizeQuestionKey(q.question));
    });

    if (room.playedQuestionHashes.length > 250) {
      room.playedQuestionHashes = room.playedQuestionHashes.slice(-125);
    }

    room.activeQuestions = selected;
    room.currentQuestionIndex = -1;
    startNextQuestion(room);
  });

  socket.on('host:stop_game', (roomCode) => {
    const targetRoomCode = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[targetRoomCode];
    if (!room) return;

    clearInterval(room.questionTimer);
    clearTimeout(room.intermissionTimer);
    clearDemoBotTimeouts(room);
    room.roundActive = false;
    finishGameAndSaveStats(room);
  });

  socket.on('host:next_question', (roomCode) => {
    const targetRoomCode = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[targetRoomCode];
    if (room && room.roundActive) {
      clearInterval(room.questionTimer);
      clearDemoBotTimeouts(room);
      endRound(room);
    }
  });

  socket.on('host:skip_question', (roomCode) => {
    const targetRoomCode = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[targetRoomCode];
    if (room && room.roundActive) {
      clearInterval(room.questionTimer);
      clearDemoBotTimeouts(room);
      startNextQuestion(room);
    }
  });

  socket.on('host:toggle_pause', (roomCode) => {
    const targetRoomCode = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[targetRoomCode];
    if (room && room.roundActive) {
      room.isPaused = !room.isPaused;
    }
  });

  socket.on('host:start_draw', ({ roomCode, prompt } = {}) => {
    const code = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = getOrCreateRoom(code);
    if (!room) return;

    clearInterval(room.draw.timer);
    clearInterval(room.colorHunt.timer);
    clearTimeout(room.colorHunt.nextRoundTimer);
    clearInterval(room.questionTimer);
    clearTimeout(room.intermissionTimer);
    clearDemoBotTimeouts(room);
    room.roundActive = false;
    room.colorHunt.active = false;

    const chosenPrompt = prompt && prompt.trim()
      ? prompt.trim()
      : DRAW_PROMPTS[Math.floor(Math.random() * DRAW_PROMPTS.length)];

    room.draw.active = true;
    room.draw.phase = 'drawing';
    room.draw.prompt = chosenPrompt;
    room.draw.submissions = {};
    room.draw.waves = [];
    room.draw.currentWaveIndex = -1;
    room.draw.votesByVoter = {};
    room.draw.timeLeft = DRAW_TIME_SECONDS;

    io.to(room.code).emit('draw:start', {
      prompt: chosenPrompt,
      timeLeft: room.draw.timeLeft
    });

    room.draw.timer = setInterval(() => {
      room.draw.timeLeft--;
      io.to(room.code).emit('draw:timer_tick', {
        phase: 'drawing',
        timeLeft: room.draw.timeLeft
      });

      if (room.draw.timeLeft <= 0) {
        clearInterval(room.draw.timer);
        startNextDrawWave(room);
      }
    }, 1000);
  });

  socket.on('draw:submit', (dataUrl) => {
    const room = getSocketRoom(socket);
    if (!room || !room.draw.active || room.draw.phase !== 'drawing') return;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.length > 180000) return;

    const p = room.activeSockets[socket.id];
    if (!p) return;

    room.draw.submissions[socket.id] = {
      id: socket.id,
      name: p.username,
      badge: p.badge || '',
      dataUrl,
      votes: 0
    };

    const totalPlayers = Object.keys(room.activeSockets).length;
    const submittedCount = Object.keys(room.draw.submissions).length;

    io.to(room.code).emit('draw:submission_count', {
      submittedCount,
      totalPlayers
    });

    if (totalPlayers > 0 && submittedCount >= totalPlayers && room.draw.timeLeft > 2) {
      room.draw.timeLeft = 2;
    }
  });

  socket.on('draw:vote', (targetId) => {
    const room = getSocketRoom(socket);
    if (!room || !room.draw.active || room.draw.phase !== 'voting') return;
    if (!targetId || targetId === socket.id) {
      return socket.emit('draw:vote_error', 'You cannot vote for your own drawing.');
    }
    if (room.draw.votesByVoter[socket.id]) return;

    const currentWaveIds = room.draw.waves[room.draw.currentWaveIndex] || [];
    if (!currentWaveIds.includes(targetId)) return;

    const entry = room.draw.submissions[targetId];
    if (!entry) return;

    room.draw.votesByVoter[socket.id] = targetId;
    entry.votes++;

    io.to(room.code).emit('draw:vote_update', {
      targetId,
      votes: entry.votes
    });
  });

  socket.on('host:next_draw_wave', (roomCode) => {
    const code = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[code];
    if (!room || !room.draw.active) return;
    clearInterval(room.draw.timer);
    startNextDrawWave(room);
  });

  socket.on('host:stop_draw', (roomCode) => {
    const code = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[code];
    if (!room) return;
    clearInterval(room.draw.timer);
    room.draw.active = false;
    room.draw.phase = 'idle';
    io.to(room.code).emit('draw:ended', { leaderboard: getCurrentGameStandings(room) });
  });

  socket.on('host:start_color_hunt', ({ roomCode, rounds } = {}) => {
    const code = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = getOrCreateRoom(code);
    if (!room) return;

    const clampedRounds = Math.min(
      COLOR_HUNT_ROUNDS_MAX,
      Math.max(COLOR_HUNT_ROUNDS_MIN, parseInt(rounds, 10) || 1)
    );

    room.colorHunt.roundNumber = 0;
    room.colorHunt.totalRounds = clampedRounds;
    room.colorHunt.usedNames = [];

    startColorHuntRound(room);
  });

  socket.on('color_hunt:submit', (payload = {}) => {
    const room = getSocketRoom(socket);
    if (!room || !room.colorHunt.active || room.colorHunt.phase !== 'hunting' || !room.colorHunt.target) return;

    const p = room.activeSockets[socket.id];
    if (!p) return;

    const r = Math.min(255, Math.max(0, Number(payload.r) || 0));
    const g = Math.min(255, Math.max(0, Number(payload.g) || 0));
    const b = Math.min(255, Math.max(0, Number(payload.b) || 0));
    const thumbUrl = typeof payload.thumbUrl === 'string' && payload.thumbUrl.startsWith('data:image/') && payload.thumbUrl.length < 60000
      ? payload.thumbUrl
      : '';

    const sampledRgb = { r, g, b };
    const dist = deltaE76(room.colorHunt.target.rgb, sampledRgb);
    const accuracyScore = Math.max(0, Math.round(1000 * Math.exp(-Math.pow(dist / 36, 2))));

    room.colorHunt.submissions[socket.id] = {
      id: socket.id,
      name: p.username,
      badge: p.badge || '',
      rgb: sampledRgb,
      deltaE: Number(dist.toFixed(1)),
      points: accuracyScore,
      thumbUrl
    };

    const totalPlayers = Object.keys(room.activeSockets).length;
    const submittedCount = Object.keys(room.colorHunt.submissions).length;

    io.to(room.code).emit('color_hunt:submission_count', { submittedCount, totalPlayers });
    socket.emit('color_hunt:graded', {
      deltaE: Number(dist.toFixed(1)),
      points: accuracyScore,
      rgb: sampledRgb
    });
  });

  socket.on('host:stop_color_hunt', (roomCode) => {
    const code = (roomCode || 'ROOM1').trim().toUpperCase();
    const room = rooms[code];
    if (!room) return;
    clearInterval(room.colorHunt.timer);
    clearTimeout(room.colorHunt.nextRoundTimer);
    room.colorHunt.active = false;
    room.colorHunt.phase = 'idle';
    io.to(room.code).emit('color_hunt:ended', { leaderboard: getCurrentGameStandings(room) });
  });

  socket.on('disconnect', () => {
    const room = getSocketRoom(socket);
    if (room && room.activeSockets[socket.id]) {
      delete room.activeSockets[socket.id];
      io.to(room.code).emit('game:player_list', getLobbyPlayers(room));

      if (room.roundActive) {
        const totalPlayers = Object.keys(room.activeSockets).length;
        const answeredPlayers = Object.values(room.activeSockets).filter((pl) => pl.currentAnswer !== null).length;
        if (totalPlayers > 0 && answeredPlayers >= totalPlayers) {
          clearInterval(room.questionTimer);
          clearDemoBotTimeouts(room);
          endRound(room);
        }
      }
    }
  });
});

function startNextQuestion(room) {
  room.currentQuestionIndex++;
  if (room.currentQuestionIndex >= room.activeQuestions.length) {
    room.roundActive = false;
    finishGameAndSaveStats(room);
    return;
  }

  Object.keys(room.activeSockets).forEach((id) => {
    room.activeSockets[id].currentAnswer = null;
    room.activeSockets[id].answerTimeLeft = 0;
    room.activeSockets[id].reactionSeconds = null;
    room.activeSockets[id].roundPointsEarned = 0;
  });

  const currentQ = room.activeQuestions[room.currentQuestionIndex];
  room.roundActive = true;
  room.isPaused = false;
  room.timeLeft = QUESTION_DURATION;
  room.questionStartTime = Date.now();

  const connectedList = Object.values(room.activeSockets).map((p) => ({
    name: p.username,
    badge: p.badge,
    answered: false
  }));

  io.to(room.code).emit('game:new_question', {
    category: currentQ.category,
    question: currentQ.question,
    image: currentQ.image || null,
    options: currentQ.options,
    correctAnswer: currentQ.answer,
    questionNumber: room.currentQuestionIndex + 1,
    totalQuestions: room.activeQuestions.length,
    timeLeft: room.timeLeft,
    duration: QUESTION_DURATION,
    connectedPlayers: connectedList,
    sabotageEnabled: room.sabotageEnabled !== false
  });

  const standings = getCurrentGameStandings(room);
  Object.keys(room.activeSockets).forEach((sockId) => {
    const sock = io.sockets.sockets.get(sockId);
    if (sock) {
      const p = room.activeSockets[sockId];
      const myRank = standings.findIndex((s) => s.id === sockId) + 1;

      sock.emit('game:new_question', {
        category: currentQ.category,
        question: currentQ.question,
        image: currentQ.image || null,
        options: currentQ.options,
        correctAnswer: currentQ.answer,
        questionNumber: room.currentQuestionIndex + 1,
        totalQuestions: room.activeQuestions.length,
        timeLeft: room.timeLeft,
        duration: QUESTION_DURATION,
        connectedPlayers: connectedList,
        sabotageEnergy: p.sabotageEnergy || 0,
        sabotageEnabled: room.sabotageEnabled !== false,
        myRank: myRank
      });
    }
  });

  if (room.isDemoMode) {
    scheduleBotAnswers(room, currentQ.answer);
  }

  clearInterval(room.questionTimer);
  room.questionTimer = setInterval(() => {
    if (room.isPaused) return;

    room.timeLeft--;
    io.to(room.code).emit('game:timer_tick', {
      timeLeft: room.timeLeft,
      duration: QUESTION_DURATION
    });
    if (room.timeLeft <= 0) {
      clearInterval(room.questionTimer);
      clearDemoBotTimeouts(room);
      endRound(room);
    }
  }, 1000);
}

function endRound(room) {
  room.roundActive = false;
  clearDemoBotTimeouts(room);

  const currentQ = room.activeQuestions[room.currentQuestionIndex];
  const correctIdx = currentQ.answer;
  const isFinalThree = room.activeQuestions.length - (room.currentQuestionIndex + 1) < 3;
  const isHardQ = (currentQ.category || '').toLowerCase().includes('hard');

  const distribution = currentQ.options.map(() => 0);
  let unansweredCount = 0;

  let fastestPlayer = null;
  let slowestPlayer = null;

  Object.keys(room.activeSockets).forEach((id) => {
    const p = room.activeSockets[id];

    if (p.currentAnswer === correctIdx) {
      p.correctAnswersCount++;
      if (isHardQ) p.hardQuestionsCorrect++;
      p.streak = (p.streak || 0) + 1;
      p.bestStreak = Math.max(p.bestStreak || 0, p.streak);
      p.sabotageEnergy = Math.min(3, (p.sabotageEnergy || 0) + 1);

      const multiplier = getStreakMultiplier(p.streak);
      const baseSpeedBonus = Math.round((Math.max(1, p.answerTimeLeft) / QUESTION_DURATION) * 500);
      const rawPoints = 500 + baseSpeedBonus;
      const earned = Math.round(rawPoints * multiplier);

      p.roundPointsEarned = earned;
      p.score += earned;
      if (isFinalThree) p.finalQuestionsPoints += earned;

      if (p.reactionSeconds !== null) {
        if (!fastestPlayer || p.reactionSeconds < fastestPlayer.time) {
          fastestPlayer = { name: p.username, badge: p.badge, time: p.reactionSeconds };
        }
      }
    } else {
      p.streak = 0;
      p.roundPointsEarned = 0;
    }

    if (p.reactionSeconds !== null) {
      if (!slowestPlayer || p.reactionSeconds > slowestPlayer.time) {
        slowestPlayer = { name: p.username, badge: p.badge, time: p.reactionSeconds };
      }
    }

    if (p.currentAnswer !== null && p.currentAnswer >= 0 && p.currentAnswer < distribution.length) {
      distribution[p.currentAnswer]++;
    } else {
      unansweredCount++;
    }
  });

  const leaderboard = getCurrentGameStandings(room);
  const finishedQuestionNum = room.currentQuestionIndex + 1;
  const totalQuestions = room.activeQuestions.length;
  const totalResponders = Object.keys(room.activeSockets).length;

  leaderboard.forEach((player, currentIdx) => {
    const currentRank = currentIdx + 1;
    const socketPlayer = room.activeSockets[player.id];
    if (socketPlayer) {
      socketPlayer.lowestRankDuringGame = Math.max(socketPlayer.lowestRankDuringGame || 1, currentRank);
    }
    const prevRank = room.previousRankings[player.name];
    if (prevRank === undefined) {
      player.rankDelta = 0;
    } else {
      player.rankDelta = prevRank - currentRank;
    }
  });

  const nextRankings = {};
  leaderboard.forEach((p, idx) => {
    nextRankings[p.name] = idx + 1;
  });
  room.previousRankings = nextRankings;

  const isMilestone = totalQuestions > 10 && finishedQuestionNum % 10 === 0 && finishedQuestionNum < totalQuestions;

  io.to(room.code).emit('game:round_ended', {
    correctAnswer: correctIdx,
    correctAnswerText: currentQ.options[correctIdx],
    questionText: currentQ.question,
    options: currentQ.options,
    distribution: distribution,
    totalResponders: totalResponders,
    unansweredCount: unansweredCount,
    leaderboard: leaderboard,
    fastestPlayer: fastestPlayer,
    slowestPlayer: slowestPlayer,
    isMilestone: isMilestone,
    milestoneNumber: finishedQuestionNum
  });

  Object.keys(room.activeSockets).forEach((sockId) => {
    const socket = io.sockets.sockets.get(sockId);
    if (socket) {
      const p = room.activeSockets[sockId];
      const rankIndex = leaderboard.findIndex((item) => item.id === sockId);
      const playerItem = leaderboard[rankIndex];

      socket.emit('game:round_ended', {
        correctAnswer: correctIdx,
        correctAnswerText: currentQ.options[correctIdx],
        questionText: currentQ.question,
        options: currentQ.options,
        distribution: distribution,
        totalResponders: totalResponders,
        unansweredCount: unansweredCount,
        leaderboard: leaderboard,
        myRank: rankIndex !== -1 ? rankIndex + 1 : null,
        myRankDelta: playerItem ? playerItem.rankDelta : 0,
        myPointsEarned: p ? p.roundPointsEarned : 0,
        myTotalScore: p ? p.score : 0,
        myStreak: p ? p.streak : 0,
        myReactionTime: p ? p.reactionSeconds : null,
        streakMultiplier: p ? getStreakMultiplier(p.streak) : 1.0,
        streakLabel: p ? getStreakLabel(p.streak) : '',
        fastestPlayer: fastestPlayer,
        slowestPlayer: slowestPlayer,
        isMilestone: isMilestone,
        milestoneNumber: finishedQuestionNum,
        sabotageEnergy: p ? p.sabotageEnergy : 0
      });
    }
  });

  const revealDuration = 7000;

  if (isMilestone) {
    room.intermissionTimer = setTimeout(() => {
      io.to(room.code).emit('game:milestone_leaderboard', {
        questionNumber: finishedQuestionNum,
        leaderboard: leaderboard
      });

      room.intermissionTimer = setTimeout(() => {
        startNextQuestion(room);
      }, 10000);
    }, revealDuration);
  } else {
    room.intermissionTimer = setTimeout(() => {
      startNextQuestion(room);
    }, revealDuration);
  }
}

function calculateSuperlatives(room, standings) {
  const players = Object.values(room.activeSockets);
  if (!players || players.length === 0) return {};

  let gunslinger = null;
  let bestAvgTime = Infinity;
  players.forEach((p) => {
    if (p.reactionTimes && p.reactionTimes.length > 0) {
      const avg = p.reactionTimes.reduce((a, b) => a + b, 0) / p.reactionTimes.length;
      if (avg < bestAvgTime) {
        bestAvgTime = avg;
        gunslinger = { name: p.username, badge: p.badge, stat: `${avg.toFixed(2)}s avg` };
      }
    }
  });

  let clutch = null;
  let maxClutchPts = 0;
  players.forEach((p) => {
    if (p.finalQuestionsPoints > maxClutchPts) {
      maxClutchPts = p.finalQuestionsPoints;
      clutch = { name: p.username, badge: p.badge, stat: `+${maxClutchPts} pts late` };
    }
  });

  let comeback = null;
  let maxComeback = 0;
  standings.forEach((p, finalIdx) => {
    const finalRank = finalIdx + 1;
    const socketP = room.activeSockets[p.id];
    if (socketP && socketP.lowestRankDuringGame) {
      const jump = socketP.lowestRankDuringGame - finalRank;
      if (jump > maxComeback && jump >= 2) {
        maxComeback = jump;
        comeback = { name: p.name, badge: p.badge, stat: `Climbed +${jump} ranks` };
      }
    }
  });

  return { gunslinger, clutch, comeback };
}

async function evaluateAchievements(p, matchRank, totalPlayers, room) {
  if (p.isBot) return;
  const newUnlocks = [];
  let existingUnlocks = [];

  if (pool) {
    const res = await pool.query('SELECT career_score, games_played, achievements FROM players WHERE username = $1;', [p.username]);
    if (res.rows.length > 0) existingUnlocks = res.rows[0].achievements || [];
  } else {
    const profile = memoryPlayers[p.username];
    if (profile) existingUnlocks = profile.achievements || [];
  }

  function unlock(key) {
    const badgeName = ACHIEVEMENTS_DEF[key].name;
    if (!existingUnlocks.includes(badgeName) && !newUnlocks.includes(badgeName)) {
      newUnlocks.push(badgeName);
    }
  }

  if (p.correctAnswersCount === room.activeQuestions.length && room.activeQuestions.length > 0) unlock('flawless');
  if (p.reactionTimes.some((t) => t < 1.0)) unlock('lightning');
  if (p.answerTimeLeft <= 1 && p.currentAnswer !== null) unlock('lucky');
  if (p.reactionTimes.some((t) => t < 1.5)) unlock('speed_demon');
  if (p.hardQuestionsCorrect >= 3) unlock('brainiac');
  const avgReact = p.reactionTimes.length ? p.reactionTimes.reduce((a, b) => a + b, 0) / p.reactionTimes.length : 99;
  const accuracy = p.totalQuestionsAnswered ? p.correctAnswersCount / p.totalQuestionsAnswered : 0;
  if (avgReact < 2.0 && accuracy >= 0.8) unlock('sniper');
  if (p.answerTimeLeft <= 0.5) unlock('last_hero');
  if (p.correctAnswersCount === room.activeQuestions.length) unlock('clean_sweep');
  if (p.streak >= 5) unlock('streak_master');
  if (p.streak >= 10) unlock('magma');
  if (p.streak >= 5) unlock('double_trouble');

  if (totalPlayers >= 3) {
    if (matchRank <= 3 && p.finalQuestionsPoints > 0) unlock('elevator');
    if (matchRank === 1) unlock('ice');
    if (matchRank <= 3 && p.lowestRankDuringGame >= Math.ceil(totalPlayers / 2)) unlock('comeback');
    if (matchRank === 1) unlock('neck_neck');
    if (matchRank <= 3) unlock('wave_rider');
    if (matchRank === 1) unlock('gold_digger');
  }

  let currentCareerXP = p.score;
  let totalGamesPlayed = 1;
  if (pool) {
    const res = await pool.query('SELECT career_score, games_played FROM players WHERE username = $1;', [p.username]);
    if (res.rows.length > 0) {
      currentCareerXP = res.rows[0].career_score;
      totalGamesPlayed = res.rows[0].games_played;
    }
  } else if (memoryPlayers[p.username]) {
    currentCareerXP = memoryPlayers[p.username].career_score;
    totalGamesPlayed = memoryPlayers[p.username].games_played;
  }

  if (currentCareerXP >= 10000) unlock('space_cadet');
  if (currentCareerXP >= 30000) unlock('snack_master');
  if (currentCareerXP >= 75000) unlock('trailblazer');
  if (currentCareerXP >= 175000) unlock('speed_racer');
  if (currentCareerXP >= 400000) unlock('clever_fox');
  if (currentCareerXP >= 1000000) unlock('monarch');

  const currentHour = new Date().getHours();
  if (currentHour >= 21) unlock('night_owl');
  if (currentHour < 10) unlock('early_bird');
  if (p.score >= 8000) unlock('high_roller');

  if (totalGamesPlayed >= 5) unlock('wall');
  if (totalGamesPlayed >= 10) unlock('marathon');
  if (totalGamesPlayed >= 100) unlock('centurion');

  if (newUnlocks.length > 0) {
    const updatedUnlocks = [...existingUnlocks, ...newUnlocks];
    if (pool) {
      await pool.query('UPDATE players SET achievements = $1 WHERE username = $2;', [updatedUnlocks, p.username]);
    } else if (memoryPlayers[p.username]) {
      memoryPlayers[p.username].achievements = updatedUnlocks;
    }
  }
}

async function finishGameAndSaveStats(room) {
  const standings = getCurrentGameStandings(room);
  const superlatives = calculateSuperlatives(room, standings);
  const totalQuestions = room.activeQuestions.length;

  for (let idx = 0; idx < standings.length; idx++) {
    const sItem = standings[idx];
    const p = room.activeSockets[sItem.id];
    if (p && p.username && !p.isBot) {
      const matchRank = idx + 1;
      const totalPlayers = standings.length;

      if (pool) {
        try {
          await pool.query(
            `UPDATE players
             SET high_score = GREATEST(high_score, $1),
                 career_score = career_score + $1,
                 games_played = games_played + 1,
                 updated_at = NOW()
             WHERE username = $2;`,
            [p.score, p.username]
          );

          await pool.query(
            `INSERT INTO room_scores (username, room_code, high_score, career_score, games_played)
             VALUES ($1, $2, $3, $3, 1)
             ON CONFLICT (username, room_code)
             DO UPDATE SET
               high_score = GREATEST(room_scores.high_score, EXCLUDED.high_score),
               career_score = room_scores.career_score + EXCLUDED.career_score,
               games_played = room_scores.games_played + 1;`,
            [p.username, room.code, p.score]
          );

          if (room.currentGameCategory && !room.currentGameCategory.startsWith('Preset:') && room.currentGameCategory !== 'all') {
            await pool.query(
              `INSERT INTO category_scores (username, category, high_score, career_score, games_played)
                VALUES ($1, $2, $3, $3, 1)
                ON CONFLICT (username, category)
                DO UPDATE SET
                  high_score = GREATEST(category_scores.high_score, EXCLUDED.high_score),
                  career_score = category_scores.career_score + EXCLUDED.career_score,
                  games_played = category_scores.games_played + 1;`,
              [p.username, room.currentGameCategory, p.score]
            );
          }
        } catch (err) {
          console.error(`Error saving stats for ${p.username}:`, err);
        }
      } else {
        if (memoryPlayers[p.username]) {
          memoryPlayers[p.username].high_score = Math.max(memoryPlayers[p.username].high_score, p.score);
          memoryPlayers[p.username].career_score += p.score;
          memoryPlayers[p.username].games_played += 1;
        }
        const roomKey = `${p.username}:${room.code}`;
        if (!memoryRoomScores[roomKey]) {
          memoryRoomScores[roomKey] = { username: p.username, room_code: room.code, high_score: p.score, career_score: p.score, games_played: 1 };
        } else {
          memoryRoomScores[roomKey].high_score = Math.max(memoryRoomScores[roomKey].high_score, p.score);
          memoryRoomScores[roomKey].career_score += p.score;
          memoryRoomScores[roomKey].games_played += 1;
        }

        if (room.currentGameCategory && !room.currentGameCategory.startsWith('Preset:') && room.currentGameCategory !== 'all') {
          const catKey = `${p.username}:${room.currentGameCategory}`;
          if (!memoryCategoryScores[catKey]) {
            memoryCategoryScores[catKey] = { username: p.username, category: room.currentGameCategory, high_score: p.score, career_score: p.score, games_played: 1 };
          } else {
            memoryCategoryScores[catKey].high_score = Math.max(memoryCategoryScores[catKey].high_score, p.score);
            memoryCategoryScores[catKey].career_score += p.score;
            memoryCategoryScores[catKey].games_played += 1;
          }
        }
      }

      await evaluateAchievements(p, matchRank, totalPlayers, room);
    }
  }

  io.to(room.code).emit('game:over', {
    roomCode: room.code,
    roomName: room.name,
    category: room.currentGameCategory,
    leaderboard: standings,
    superlatives: superlatives
  });

  Object.keys(room.activeSockets).forEach((sockId) => {
    const socket = io.sockets.sockets.get(sockId);
    if (socket) {
      const p = room.activeSockets[sockId];
      const rankIndex = standings.findIndex((item) => item.id === sockId);

      const fastestTime = p && p.reactionTimes && p.reactionTimes.length > 0
        ? Math.min(...p.reactionTimes)
        : null;

      const accuracyPct = p && totalQuestions > 0
        ? Math.round((p.correctAnswersCount / totalQuestions) * 100)
        : 0;

      socket.emit('game:over', {
        roomCode: room.code,
        roomName: room.name,
        category: room.currentGameCategory,
        leaderboard: standings,
        superlatives: superlatives,
        myRank: rankIndex !== -1 ? rankIndex + 1 : null,
        totalPlayers: standings.length,
        receipt: {
          username: p ? p.username : '',
          badge: p ? p.badge : '',
          rank: rankIndex !== -1 ? rankIndex + 1 : null,
          totalPlayers: standings.length,
          score: p ? p.score : 0,
          correctCount: p ? p.correctAnswersCount : 0,
          totalQuestions: totalQuestions,
          accuracy: accuracyPct,
          bestStreak: p ? p.bestStreak || p.streak || 0 : 0,
          fastestReaction: fastestTime,
          roomName: room.name,
          categoryName: room.currentGameCategory
        }
      });
    }
  });
}

function getCurrentGameStandings(room) {
  return Object.keys(room.activeSockets)
    .map((id) => ({
      id: id,
      name: room.activeSockets[id].username,
      badge: room.activeSockets[id].badge || '',
      score: room.activeSockets[id].score,
      streak: room.activeSockets[id].streak || 0
    }))
    .sort((a, b) => b.score - a.score);
}

function getLobbyPlayers(room) {
  return Object.values(room.activeSockets).map((p) => ({
    name: p.username,
    badge: p.badge || ''
  }));
}

function startNextDrawWave(room) {
  if (room.draw.waves.length === 0) {
    const ids = shuffle(Object.keys(room.draw.submissions));
    if (ids.length === 0) {
      room.draw.active = false;
      room.draw.phase = 'idle';
      io.to(room.code).emit('draw:ended', { leaderboard: getCurrentGameStandings(room) });
      return;
    }
    for (let i = 0; i < ids.length; i += DRAW_WAVE_SIZE) {
      room.draw.waves.push(ids.slice(i, i + DRAW_WAVE_SIZE));
    }
  }

  room.draw.currentWaveIndex++;

  if (room.draw.currentWaveIndex >= room.draw.waves.length) {
    room.draw.active = false;
    room.draw.phase = 'idle';
    io.to(room.code).emit('draw:ended', { leaderboard: getCurrentGameStandings(room) });
    return;
  }

  room.draw.phase = 'voting';
  room.draw.votesByVoter = {};
  room.draw.timeLeft = DRAW_VOTE_SECONDS;

  const waveIds = room.draw.waves[room.draw.currentWaveIndex];
  const entries = waveIds.map((id) => room.draw.submissions[id]).filter(Boolean);

  io.to(room.code).emit('draw:wave_vote', {
    prompt: room.draw.prompt,
    waveNumber: room.draw.currentWaveIndex + 1,
    totalWaves: room.draw.waves.length,
    timeLeft: room.draw.timeLeft,
    entries
  });

  room.draw.timer = setInterval(() => {
    room.draw.timeLeft--;
    io.to(room.code).emit('draw:timer_tick', {
      phase: 'voting',
      timeLeft: room.draw.timeLeft
    });

    if (room.draw.timeLeft <= 0) {
      clearInterval(room.draw.timer);

      let topVotes = 0;
      entries.forEach((e) => {
        if (e.votes > topVotes) topVotes = e.votes;
      });

      entries.forEach((e) => {
        const player = room.activeSockets[e.id];
        if (player) {
          player.score += e.votes * 100;
          if (topVotes > 0 && e.votes === topVotes) {
            player.score += 250;
          }
        }
      });

      room.draw.phase = 'results';
      io.to(room.code).emit('draw:wave_results', {
        entries,
        topVotes,
        leaderboard: getCurrentGameStandings(room)
      });
    }
  }, 1000);
}

function startColorHuntRound(room) {
  clearInterval(room.colorHunt.timer);
  clearTimeout(room.colorHunt.nextRoundTimer);
  clearInterval(room.questionTimer);
  clearTimeout(room.intermissionTimer);
  clearInterval(room.draw.timer);
  clearDemoBotTimeouts(room);
  room.roundActive = false;
  room.draw.active = false;

  room.colorHunt.roundNumber += 1;

  const available = COLOR_HUNT_SWATCHES.filter((s) => !room.colorHunt.usedNames.includes(s.name));
  const poolList = available.length > 0 ? available : COLOR_HUNT_SWATCHES;
  if (available.length === 0) room.colorHunt.usedNames = [];

  const target = poolList[Math.floor(Math.random() * poolList.length)];
  room.colorHunt.usedNames.push(target.name);

  room.colorHunt.active = true;
  room.colorHunt.phase = 'hunting';
  room.colorHunt.target = target;
  room.colorHunt.submissions = {};
  room.colorHunt.timeLeft = COLOR_HUNT_TIME_SECONDS;

  io.to(room.code).emit('color_hunt:start', {
    roundNumber: room.colorHunt.roundNumber,
    totalRounds: room.colorHunt.totalRounds,
    timeLeft: room.colorHunt.timeLeft,
    target
  });

  room.colorHunt.timer = setInterval(() => {
    room.colorHunt.timeLeft--;
    io.to(room.code).emit('color_hunt:timer_tick', { timeLeft: room.colorHunt.timeLeft });

    if (room.colorHunt.timeLeft <= 0) {
      clearInterval(room.colorHunt.timer);
      room.colorHunt.phase = 'results';

      const ranked = Object.values(room.colorHunt.submissions).sort((a, b) => a.deltaE - b.deltaE);
      if (ranked.length > 0) {
        ranked[0].points += 250;
      }

      ranked.forEach((entry) => {
        const player = room.activeSockets[entry.id];
        if (player) player.score += entry.points;
      });

      const hasMoreRounds = room.colorHunt.roundNumber < room.colorHunt.totalRounds;
      io.to(room.code).emit('color_hunt:results', {
        roundNumber: room.colorHunt.roundNumber,
        totalRounds: room.colorHunt.totalRounds,
        hasMoreRounds,
        target,
        entries: ranked.slice(0, 12),
        leaderboard: getCurrentGameStandings(room)
      });

      if (hasMoreRounds) {
        room.colorHunt.nextRoundTimer = setTimeout(() => {
          startColorHuntRound(room);
        }, 7000);
      } else {
        room.colorHunt.nextRoundTimer = setTimeout(() => {
          room.colorHunt.active = false;
          room.colorHunt.phase = 'idle';
          io.to(room.code).emit('color_hunt:ended', { leaderboard: getCurrentGameStandings(room) });
        }, 9000);
      }
    }
  }, 1000);
}

server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
