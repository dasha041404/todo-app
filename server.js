import express from 'express';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

const { PORT = 3000, API_TOKEN, MONGODB_URI, AUTHOR_LOGIN, AUTHOR_FULLNAME } = process.env;
if (!API_TOKEN || !MONGODB_URI || !AUTHOR_LOGIN || !AUTHOR_FULLNAME) {
  console.error('Не заданы переменные окружения: API_TOKEN, MONGODB_URI, AUTHOR_LOGIN, AUTHOR_FULLNAME');
  process.exit(1);
}

const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
const tasks = client.db().collection('tasks'); // имя БД берётся из строки подключения
tasks.createIndex({ ownerLogin: 1, runId: 1 }).catch(() => {});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_RE = /^[A-Za-z0-9_-]{1,64}$/;

const isObj = (b) => b !== null && typeof b === 'object' && !Array.isArray(b);
const cleanTitle = (t) => {
  if (typeof t !== 'string') return null;
  const s = t.trim();
  return s.length >= 1 && s.length <= 200 ? s : null;
};
// сопоставление: _id (БД) -> id (API); createdAt (Date) -> строка ISO 8601 UTC
const out = (d) => ({
  id: d._id,
  ownerLogin: d.ownerLogin,
  title: d.title,
  done: d.done,
  runId: d.runId,
  createdAt: d.createdAt.toISOString(),
});

const bad = (res, msg) => res.status(400).json({ error: msg });
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    console.error(e);
    res.status(503).json({ error: 'Ошибка базы данных' });
  }
};

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/login/', (req, res) => res.type('text/plain').send(AUTHOR_LOGIN));

app.use(express.static('public'));

// защита всех маршрутов /api/
app.use('/api', (req, res, next) => {
  if (req.get('Authorization') !== `Bearer ${API_TOKEN}`) {
    return res.status(401).json({ error: 'Нужен корректный Bearer-токен' });
  }
  next();
});
app.use('/api', express.json({ limit: '10kb' }));

app.get('/api/author/', (req, res) =>
  res.json({ login: AUTHOR_LOGIN, fullName: AUTHOR_FULLNAME }));

app.post('/api/tasks/', wrap(async (req, res) => {
  const b = req.body;
  if (!isObj(b)) return bad(res, 'Ожидается JSON-объект');
  if (Object.keys(b).some((k) => !['title', 'runId'].includes(k))) return bad(res, 'Лишние поля');
  const title = cleanTitle(b.title);
  if (title === null) return bad(res, 'title: от 1 до 200 символов');
  if (typeof b.runId !== 'string' || !RUN_RE.test(b.runId)) return bad(res, 'Некорректный runId');
  const doc = {
    _id: randomUUID(),
    ownerLogin: AUTHOR_LOGIN,
    title,
    done: false,
    runId: b.runId,
    createdAt: new Date(),
  };
  await tasks.insertOne(doc);
  res.status(201).json(out(doc));
}));

app.get('/api/tasks/', wrap(async (req, res) => {
  const { runId } = req.query;
  if (typeof runId !== 'string' || !RUN_RE.test(runId)) return bad(res, 'Нужен корректный runId');
  const list = await tasks.find({ ownerLogin: AUTHOR_LOGIN, runId }).sort({ createdAt: 1 }).toArray();
  res.json(list.map(out));
}));

app.get('/api/tasks/:id/', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return bad(res, 'Некорректный UUID');
  const d = await tasks.findOne({ _id: req.params.id, ownerLogin: AUTHOR_LOGIN });
  if (!d) return res.status(404).json({ error: 'Дело не найдено' });
  res.json(out(d));
}));

app.patch('/api/tasks/:id/', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return bad(res, 'Некорректный UUID');
  const b = req.body;
  if (!isObj(b) || Object.keys(b).length === 0) return bad(res, 'Нужен непустой JSON-объект');
  if (Object.keys(b).some((k) => !['title', 'done'].includes(k))) return bad(res, 'Лишние поля');
  const set = {};
  if ('title' in b) {
    const t = cleanTitle(b.title);
    if (t === null) return bad(res, 'title: от 1 до 200 символов');
    set.title = t;
  }
  if ('done' in b) {
    if (typeof b.done !== 'boolean') return bad(res, 'done должно быть boolean');
    set.done = b.done;
  }
  const d = await tasks.findOneAndUpdate(
    { _id: req.params.id, ownerLogin: AUTHOR_LOGIN },
    { $set: set },
    { returnDocument: 'after' },
  );
  if (!d) return res.status(404).json({ error: 'Дело не найдено' });
  res.json(out(d));
}));

app.delete('/api/tasks/:id/', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return bad(res, 'Некорректный UUID');
  const r = await tasks.deleteOne({ _id: req.params.id, ownerLogin: AUTHOR_LOGIN });
  if (r.deletedCount === 0) return res.status(404).json({ error: 'Дело не найдено' });
  res.status(204).end();
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Маршрут не найден' }));

// ошибки разбора JSON -> 400
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return bad(res, 'Некорректный JSON');
  }
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Listening on ${PORT}`);
});
